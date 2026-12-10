import { HttpStatus, Injectable, Logger } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { DeepPartial } from "typeorm";
import {
  FormSubmissionStatus,
  FormSubmissionEntity,
} from "@/database/entities/form-submission.entity";
import { AppError } from "@/common/errors";
import { writeBusinessLog } from "@/common/business-log";
import { isFormClosed, v2, type Processor } from "@govtech-bb/form-types";
import { evaluateExpression, type PlacedForm } from "@govtech-bb/form-runtime";
import { ExpressionsService } from "@/expressions/expressions.service";
import { FormDefinitionsService } from "@/forms/form-definitions/form-definitions.service";
import {
  CatchmentRoutingService,
  type CatchmentResolution,
} from "@/catchment/catchment-routing.service";
import {
  fillParishRoutingCoordinate,
  isRoutingCoordinate,
} from "@/catchment/parish-routing-point";
import { FormSubmissionRepository } from "./form-submission.repository";
import { SubmissionPipelineService } from "./submission-pipeline.service";
import { readBackV2 } from "./read-back-v2";
import { ProcessorFactory } from "./processors/processor-factory.service";
import {
  generateReferenceCode,
  referencePrefixFromProcessors,
} from "./reference-code";
import {
  catchmentRoutingOf,
  programmeCodeFromProcessors,
  readPath,
  smokeAllowedProcessors,
  sendsToCams,
} from "./processors/webhook-mapping";
import {
  formSchemaVersionOf,
  type SubmitDto,
  type SubmitResult,
  type SubmissionCreatedEvent,
  type SubmissionValues,
} from "./submissions.types";

@Injectable()
export class SubmissionsService {
  private readonly logger = new Logger(SubmissionsService.name);

  constructor(
    private readonly submissionRepo: FormSubmissionRepository,
    private readonly pipeline: SubmissionPipelineService,
    private readonly eventEmitter: EventEmitter2,
    private readonly processorFactory: ProcessorFactory,
    private readonly expressions: ExpressionsService,
    private readonly catchmentRouting: CatchmentRoutingService,
    private readonly formDefs: FormDefinitionsService,
  ) {}

  async submit(dto: SubmitDto): Promise<SubmitResult> {
    const { idempotencyKey } = dto;

    if (!idempotencyKey || !idempotencyKey.trim()) {
      throw AppError.badRequest("Idempotency-Key header is required");
    }

    // Bound to the form (#182): a key stored for another form must never
    // replay that form's row. The insert below refuses such a key with a 409.
    const existing = await this.submissionRepo.findOne({
      where: { idempotencyKey, formId: dto.formId },
    });

    if (existing) return this.replay(existing);

    const {
      draft,
      contract,
      auditTrail,
      normalizedValues: pipelineValues,
    } = await this.pipeline.run(dto);

    // A v2 form (#57, #219), whose answers the shared runtime has already
    // judged and cleaned (#59). It differs from v1 in four places: its
    // closing date is in its settings, its processors are its definition's,
    // its payment is decided by `resolvePaymentV2` (#21), and its catchment
    // routing is its CAMS connector's (#82).
    const definition = "schemaVersion" in contract ? contract : undefined;

    // #1936: reject a submission whose form has closed. The UI gates this too,
    // but a direct POST would otherwise slip through. Smoke submissions bypass
    // so the live-smoke gate is never blocked by a form's deadline.
    if (
      !dto.isSmokeSubmission &&
      isFormClosed(
        "schemaVersion" in contract
          ? contract.settings.closingDateTime
          : contract.closingDateTime,
        new Date(),
      )
    ) {
      throw AppError.badRequest("Applications for this form have closed");
    }

    // A catchment-routed form MUST end up with a coordinate: the polyclinic
    // named on the confirmation page, the CMS programme code and the MDA inbox
    // all come from resolving one. The coordinate is written by an address
    // lookup, which a free-typed address or a /geocode outage skips — so fill it
    // from the parish the citizen selected, and reject the submission when there
    // is no routable parish either, rather than routing it nowhere and telling
    // the citizen to contact "your local polyclinic".
    const routing = catchmentRoutingOf(contract);
    const normalizedValues = routing
      ? fillParishRoutingCoordinate(pipelineValues, routing)
      : pipelineValues;

    if (
      routing &&
      !isRoutingCoordinate(readPath(normalizedValues, routing.coordinatesField))
    ) {
      const { parishField } = routing;
      const dot = parishField.indexOf(".");
      throw AppError.unprocessable({
        [parishField.slice(0, dot)]: {
          [parishField.slice(dot + 1)]: [
            "Select the parish so we can send your application to the right Environmental Health office",
          ],
        },
      });
    }

    // #1196: versionless submissions persist form_version = NULL (the recipe
    // resolves to the canonical flat file). A draft-sourced submission carries
    // its draft's pin (may itself be null) for the legacy fallback window.
    const pinnedVersion = draft?.formVersion ?? dto.formVersion ?? null;

    // Smoke submissions exercise the full persist/validate/reference-code path
    // but must fire zero real side-effects — dropping the `processors[]` array
    // here, the single choke point, makes hasGating false (→ SUBMITTED +
    // submittedAt), emits an event carrying no processors, and the
    // SubmissionProcessorListener dispatch loop iterates nothing (#1252).
    //
    // The one exception (#3533, amends ADR 0087): a mapped (CaMS) webhook whose
    // effective programme code is a reserved TEST code is kept, so E2E J4 (#3011)
    // can follow a submission into a CaMS test programme. Everything else —
    // email, payment, any real-programme webhook — is still dropped, so a smoke
    // submission can never create a real case or email a citizen.
    //
    // Classify the code the webhook actually SENDS: when catchment routing
    // resolves, that is the catchment-composed override (applied to every mapped
    // webhook, webhook.processor.ts), not the static mapping code — so resolve
    // catchment BEFORE the filter and pass the override in.
    const resolvedCatchment = routing
      ? (this.catchmentRouting.resolve({
          formId: dto.formId,
          // The recipe's own programme code, which the per-catchment code is
          // composed from. Read from `contract.processors`, not the
          // smoke-emptied `rawProcessors` — the code is the form's identity,
          // not a side effect of which processors happen to fire.
          programmeCode: programmeCodeFromProcessors(contract.processors ?? []),
          coordinates:
            readPath(normalizedValues, routing.coordinatesField) ?? undefined,
          parish: readPath(normalizedValues, routing.parishField) ?? undefined,
        }) ?? undefined)
      : undefined;

    // A v2 snapshot rides as `Processor[]`; its handlers read it as v2 by
    // the audit trail's `formSchemaVersion`.
    const allProcessors = (contract.processors ?? []) as Processor[];
    const allowedProcessors = dto.isSmokeSubmission
      ? smokeAllowedProcessors(allProcessors, resolvedCatchment?.programmeCode)
      : allProcessors;
    // v2's payment (#21), decided before anything is stored: a 400 stores
    // nothing and opens no EZPay session. A smoke submission has none left
    // to decide, as in v1. A waived fee's entry leaves the snapshot, so the
    // listener doesn't evaluate it again.
    const paymentV2 =
      definition && allowedProcessors.some((p) => p.type === "payment")
        ? this.resolvePaymentV2(definition, {
            values: normalizedValues,
            meta: auditTrail,
            resolvedCatchment,
          })
        : undefined;
    const rawProcessors =
      definition && !paymentV2
        ? allowedProcessors.filter((p) => p.type !== "payment")
        : allowedProcessors;
    const split = this.processorFactory.resolveSplit(rawProcessors);

    // A payment whose fee resolves to 0 (a fee-waiver branch / dynamic
    // expression) is not a real payment: gating it would create a Payment row,
    // open an EzPay session, and email the citizen "Amount due: $0.00 — Pay
    // now" (#1449). Resolve the amount up front (ResolutionContext.submission is
    // optional, so values + meta suffice before the entity exists) and drop the
    // zero-amount payment from the gating set, so the submission proceeds as a
    // normal SUBMITTED submission. Only the exact number 0 un-gates; a negative
    // / non-numeric amount stays gated and is rejected by the processor's
    // existing post-resolution validation. Dropping only the payment entry
    // (rather than clearing all gating) leaves any other gating processor
    // intact — payment is the only gatesPipeline type today, but this does not
    // rely on that.
    const paymentConfig = definition
      ? undefined
      : rawProcessors.find((p) => p.type === "payment");
    const paymentIsNoOp =
      paymentConfig !== undefined &&
      this.expressions.resolveConfig(
        paymentConfig.config as Record<string, unknown>,
        {
          values: normalizedValues,
          meta: auditTrail as unknown as Record<string, unknown>,
        },
      ).amount === 0;
    const gatingProcessors = paymentIsNoOp
      ? split.gating.filter((p) => p.type !== "payment")
      : split.gating;
    const hasGating = gatingProcessors.length > 0;

    // The MDA-PROG prefix is declared on the recipe (#2318), so it costs no DB
    // read and is identical in every environment. Resolved once, outside the
    // mint retry loop.
    const referencePrefix = referencePrefixFromProcessors(rawProcessors);

    const { row: saved, inserted } = await this.saveWithUniqueReference(
      dto.formId,
      idempotencyKey,
      {
        idempotencyKey,
        formId: dto.formId,
        formVersion: pinnedVersion,
        values: normalizedValues,
        meta: auditTrail as unknown as Record<string, unknown>,
        status: hasGating
          ? FormSubmissionStatus.PENDING_PAYMENT
          : FormSubmissionStatus.SUBMITTED,
        ...(hasGating ? {} : { submittedAt: new Date() }),
      },
      referencePrefix,
    );
    // A concurrent request with the same key inserted first: answer as its
    // replay, so its side effects run once.
    if (!inserted) return this.replay(saved);

    // Server-side ground truth for business metrics: one line per NEW accepted
    // submission (replays return above and are not counted). The browser's
    // "form-submit" journey event is reconciled against this count. No values,
    // and no reference code, which unlocks the public tracker.
    writeBusinessLog("business_event", {
      message: `submission accepted for ${dto.formId}`,
      event: "submission_accepted",
      form_id: dto.formId,
      form_version: pinnedVersion,
      submission_id: saved.id,
      payment_required: hasGating,
      smoke: dto.isSmokeSubmission === true,
      // Same name and value as the /journey events' journey_id (#3507).
      // Undefined, and so left out of the line, when the request had none.
      journey_id: dto.journeyId,
    });

    // Whether the chat's receipt can offer tracking (#3419). From the recipe,
    // like the programme code above, so a smoke submission (processors dropped)
    // or one waiting on payment (CaMS not called yet) still reports its form.
    const trackable = sendsToCams(contract.processors ?? []);

    const event: SubmissionCreatedEvent = {
      submissionId: saved.id,
      referenceCode: saved.referenceCode,
      formId: dto.formId,
      formVersion: pinnedVersion ?? undefined,
      idempotencyKey: dto.idempotencyKey,
      processors: rawProcessors,
      values: normalizedValues,
      meta: auditTrail,
      isSmokeSubmission: dto.isSmokeSubmission,
      resolvedCatchment,
    };

    if (hasGating) {
      // v2's payment entry is the one `resolvePaymentV2` returned.
      const resolvedForGating = paymentV2
        ? rawProcessors.map((p) =>
            p.type === "payment" ? (paymentV2 as unknown as Processor) : p,
          )
        : this.expressions.resolveProcessors(rawProcessors, {
            values: normalizedValues,
            meta: auditTrail as unknown as Record<string, unknown>,
            submission: {
              id: saved.id,
              formId: dto.formId,
              idempotencyKey: dto.idempotencyKey,
            },
          });
      const gatingEvent: SubmissionCreatedEvent = {
        ...event,
        processors: resolvedForGating,
      };

      // First deferred wins; later gating processors still run for their side-effects
      // (e.g. persisting their own state) but their `data` is discarded.
      let deferred: SubmitResult["deferred"];
      for (const processor of gatingProcessors) {
        const output = await processor.process(gatingEvent);
        if (output.kind === "deferred" && !deferred) {
          deferred = output.data;
        }
      }

      return {
        outcome: "created",
        data: saved,
        message: "Payment required",
        statusCode: HttpStatus.OK,
        deferred,
        trackable,
        ...(resolvedCatchment && {
          resolvedPolyclinic: resolvedCatchment.polyclinic,
          resolvedPolyclinicContact: resolvedCatchment.polyclinicContact,
        }),
      };
    }

    this.eventEmitter.emit("submission.created", event);

    return {
      outcome: "created",
      data: saved,
      message: "Submission created",
      statusCode: HttpStatus.CREATED,
      trackable,
      ...(resolvedCatchment && {
        resolvedPolyclinic: resolvedCatchment.polyclinic,
        resolvedPolyclinicContact: resolvedCatchment.polyclinicContact,
      }),
    };
  }

  /**
   * A v2 submission's payment (#21), decided before the submission is
   * stored, as v1's is. A payment it returns gates the submission
   * (PENDING_PAYMENT) and goes to the payment processor in place of the
   * definition's entry; undefined stores it as SUBMITTED (#219).
   *
   * - No payment, or an amount of exactly 0 (a fee waiver, #1449):
   *   undefined. The amount is read on its own first, so a waived fee needs
   *   no customer details, as in v1.
   * - Otherwise its expressions are evaluated as the listener's are (#218),
   *   over the stored answers and audit trail. The reference isn't minted
   *   yet, so `submissionReference` is missing. A payment that can't be
   *   evaluated refuses the submission, so no EZPay session opens and
   *   nothing is stored. The log names the failing fields, never a value:
   *   they can hold answers.
   */
  resolvePaymentV2(
    definition: PlacedForm,
    submission: Pick<
      SubmissionCreatedEvent,
      "values" | "meta" | "resolvedCatchment"
    >,
  ): v2.ResolvedProcessor | undefined {
    // At most one (`processorsSchema`).
    const payment = definition.processors?.find((p) => p.type === "payment");
    if (payment?.type !== "payment") return undefined;
    const { context } = readBackV2(definition, submission);
    if (evaluateExpression(payment.config.amount, context) === 0)
      return undefined;
    const [resolved] = this.expressions.resolveProcessorsV2([payment], context);
    if (!(resolved instanceof Error)) return resolved;
    this.logger.error(
      `Payment could not be resolved for a submission to form ${definition.id}`,
      resolved,
    );
    throw AppError.badRequest(
      "The payment for this form could not be worked out from your answers",
    );
  }

  /** The answer to a submission whose idempotency key is already stored. */
  private async replay(existing: FormSubmissionEntity): Promise<SubmitResult> {
    const isProcessing = existing.status === FormSubmissionStatus.PROCESSING;
    // A replay is a refresh or a retry of a submission that already routed, so
    // it has to name the same polyclinic (and show the same contact line) the
    // first response did — otherwise the confirmation page falls back to the
    // generic phrase for a submission that went somewhere specific. Re-derived
    // from the stored values, which is why the coordinate is persisted. The
    // same holds for `trackable`: a retry must show the same receipt.
    const { resolvedCatchment, trackable } = await this.replayOutcome(existing);
    // Only what clients read (#187): never the stored answers (`values`) or
    // audit trail (`meta`), as anyone holding the key and the form id gets
    // this answer, whatever body they send.
    const {
      id,
      referenceCode,
      formId,
      status,
      submittedAt,
      createdAt,
      updatedAt,
      idempotencyKey,
    } = existing;
    return {
      outcome: isProcessing ? "in_progress" : "duplicate",
      data: {
        id,
        referenceCode,
        formId,
        status,
        submittedAt,
        // For forms bundles built before #187, whose parser requires these.
        // Empty placeholders: never the stored answers or audit trail. Remove in #199.
        createdAt,
        updatedAt,
        idempotencyKey,
        values: {},
        meta: null,
      },
      message: isProcessing
        ? "Submission is currently being processed"
        : "Submission already exists",
      statusCode: isProcessing ? HttpStatus.ACCEPTED : HttpStatus.OK,
      ...(trackable !== undefined && { trackable }),
      ...(resolvedCatchment && {
        resolvedPolyclinic: resolvedCatchment.polyclinic,
        resolvedPolyclinicContact: resolvedCatchment.polyclinicContact,
      }),
    };
  }

  /**
   * What a replay re-derives from the recipe for an already-persisted
   * submission: the catchment it routed to (undefined when the form is not
   * catchment-routed) and whether it is trackable. Both are undefined when the
   * recipe can no longer be resolved — a replay must not fail just because the
   * lookup did, and an unknown `trackable` is left out rather than sent as false.
   */
  private async replayOutcome(submission: FormSubmissionEntity): Promise<{
    resolvedCatchment?: CatchmentResolution;
    trackable?: boolean;
  }> {
    try {
      // Read the published recipe the way the status lookup does, not through
      // the submit path: the submission was already accepted, so neither the
      // visibility gate nor the builder-draft check for new submissions applies.
      // A v2 submission's definition is found by its own lookup (#82):
      // `findByFormId` serves only v1 recipes.
      const contract =
        formSchemaVersionOf(
          submission.meta as unknown as SubmissionCreatedEvent["meta"],
        ) === 2
          ? (
              await this.formDefs.findV2ByFormId({
                formId: submission.formId,
                bypassVisibility: true,
              })
            )?.definition
          : await this.formDefs.findByFormId({
              formId: submission.formId,
              includeProcessors: true,
              bypassVisibility: true,
            });
      if (!contract) throw new Error("no v2 definition");
      const trackable = sendsToCams(contract.processors ?? []);
      const routing = catchmentRoutingOf(contract);
      if (!routing) return { trackable };
      const values = submission.values as SubmissionValues;
      const resolvedCatchment =
        this.catchmentRouting.resolve({
          formId: submission.formId,
          programmeCode: programmeCodeFromProcessors(contract.processors ?? []),
          coordinates: readPath(values, routing.coordinatesField) ?? undefined,
          parish: readPath(values, routing.parishField) ?? undefined,
        }) ?? undefined;
      return { resolvedCatchment, trackable };
    } catch (err) {
      // Degrade to the generic confirmation copy rather than failing a replay of
      // a submission the API has already accepted — but say so, because it means
      // the recipe no longer resolves for a form that has live submissions.
      this.logger.warn(
        `[replay] could not re-derive the polyclinic or trackable for submission "${submission.id}" (form "${submission.formId}"): ${String(err)}`,
      );
      return {};
    }
  }

  /**
   * Persist a submission with a freshly minted, unique reference code.
   *
   * Both uniqueness rules live in the DB, so a plain insert is enough and two
   * citizens submitting at once never block each other: a reference collision
   * (`UQ_form_submissions_reference_code`) regenerates and retries, and an
   * idempotency-key collision (`UQ_form_submissions_idempotency_key`) means a
   * concurrent request with the same key won. Its row comes back with
   * `inserted: false`, and the caller answers as a replay, running no side
   * effects: the winner runs them.
   */
  private async saveWithUniqueReference(
    formId: string,
    idempotencyKey: string,
    entityData: DeepPartial<FormSubmissionEntity>,
    referencePrefix?: string,
  ): Promise<{ row: FormSubmissionEntity; inserted: boolean }> {
    const MAX_ATTEMPTS = 5;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const referenceCode = generateReferenceCode(formId, {
        prefix: referencePrefix,
      });
      try {
        const row = await this.submissionRepo.save(
          this.submissionRepo.create({ ...entityData, referenceCode }),
        );
        return { row, inserted: true };
      } catch (err) {
        const constraint = violatedUniqueConstraint(err);
        if (constraint?.includes("idempotency_key")) {
          const winner = await this.submissionRepo.findOne({
            where: { idempotencyKey, formId },
          });
          if (winner) return { row: winner, inserted: false };
          // The key is unique on its own, so it is taken by another form's
          // submission: refuse it rather than replay that row (#182).
          throw AppError.conflict("Idempotency-Key");
        }
        if (
          constraint?.includes("reference_code") &&
          attempt < MAX_ATTEMPTS - 1
        ) {
          continue;
        }
        throw err;
      }
    }
    throw new Error(
      `Could not generate a unique reference code after ${MAX_ATTEMPTS} attempts`,
    );
  }
}

/** The constraint a Postgres unique-violation (23505) names, else undefined. */
function violatedUniqueConstraint(err: unknown): string | undefined {
  const e = err as {
    code?: string;
    constraint?: string;
    driverError?: { code?: string; constraint?: string };
  };
  const code = e?.driverError?.code ?? e?.code;
  return code === "23505"
    ? (e?.driverError?.constraint ?? e?.constraint)
    : undefined;
}
