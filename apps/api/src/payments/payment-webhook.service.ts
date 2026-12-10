import { Inject, Injectable, Logger } from "@nestjs/common";
import type { ConfigType } from "@nestjs/config";
import { DataSource, Repository } from "typeorm";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { PaymentRepository } from "./payment.repository";
import { EzpayClient } from "../forms/submissions/processors/payment/ezpay/ezpay.client";
import { DepartmentKeyResolver } from "../forms/submissions/processors/payment/ezpay/department-keys";
import {
  PaymentTransactionEntity,
  PaymentTransactionStatus,
} from "../database/entities/payment-transaction.entity";
import {
  PaymentEntity,
  PaymentStatus,
} from "../database/entities/payment.entity";
import {
  FormSubmissionEntity,
  FormSubmissionStatus,
} from "../database/entities/form-submission.entity";
import { FormDefinitionsService } from "../forms/form-definitions/form-definitions.service";
import type { Processor } from "@govtech-bb/form-types";
import {
  formSchemaVersionOf,
  type SubmissionCreatedEvent,
} from "../forms/submissions/submissions.types";
import {
  catchmentRoutingOf,
  programmeCodeFromProcessors,
  readPath,
} from "../forms/submissions/processors/webhook-mapping";
import { CatchmentRoutingService } from "../catchment/catchment-routing.service";
import type { VerifyPaymentResult } from "../forms/submissions/processors/payment/ezpay/ezpay.types";
import { environmentLabel } from "../forms/submissions/terminal-failure-alert";
import sqsConfig from "../config/sqs.config";
import { sanitizeForLog } from "../common/log-sanitize";
import {
  SlackNotifierService,
  mrkdwnEscape,
} from "../notifications/slack-notifier.service";

export interface EzpayCallbackBody {
  _reference: string;
  _status: "Success" | "Failed" | "Initiated";
  _transaction_number: string;
  _amount: string;
  _processor?: string;
  _datesettled?: string;
  _ezpay_account?: string;
  _pcode?: string;
}

/**
 * Result of verifying a payment, shared by the server-to-server webhook and the
 * browser return redirect.
 * - `success`   — verified Success with a matching amount; submission finalised.
 * - `failed`    — verified Failed, or a Success whose amount didn't match.
 * - `pending`   — not yet terminal (e.g. Initiated, or no transaction found).
 * - `not_found` — no local payment matched the reference.
 */
export type PaymentConfirmationOutcome =
  | "success"
  | "failed"
  | "pending"
  | "not_found";

export interface PaymentReturnResult {
  outcome: PaymentConfirmationOutcome;
  /** The form the payment belongs to, for building the confirmation redirect. */
  formId?: string;
  /** A v2 form's confirmation page id, found by role (#21). */
  confirmationStep?: string;
}

const PAID_NOT_SENT_LIST_CAP = 50;

/**
 * Operator alert for paid submissions not sent on (#229): the payment is
 * SUCCESS but the submission is still PENDING_PAYMENT. Non-PII only: form,
 * payment reference, payment id and status, never answers, amounts, emails
 * or URLs. One Slack message for the whole list, its first
 * {@link PAID_NOT_SENT_LIST_CAP} rows then a count, as Slack cuts text over
 * 40k characters.
 */
export async function alertPaidNotSent(
  slack: SlackNotifierService,
  queueUrl: string,
  payments: Pick<
    PaymentEntity,
    "id" | "formId" | "referenceNumber" | "status"
  >[],
  { reason }: { reason: string },
): Promise<void> {
  const lines = payments
    .slice(0, PAID_NOT_SENT_LIST_CAP)
    .map(
      (p) =>
        `form=${sanitizeForLog(p.formId)} reference=${sanitizeForLog(p.referenceNumber)} ` +
        `payment=${p.id} status=${p.status}`,
    );
  const more = payments.length - lines.length;
  if (more > 0) lines.push(`…and ${more} more`);
  // SlackNotifierService never throws, so the caller's own error survives.
  await slack.notify(
    mrkdwnEscape(
      `:rotating_light: Paid submission not sent on — ${reason}. The payment is SUCCESS and the ` +
        `submission is still PENDING_PAYMENT. env=${environmentLabel(queueUrl)}\n${lines.join("\n")}`,
    ),
  );
}

@Injectable()
export class PaymentWebhookService {
  private readonly logger = new Logger(PaymentWebhookService.name);

  constructor(
    private readonly ezpay: EzpayClient,
    private readonly paymentRepo: PaymentRepository,
    private readonly deptKeys: DepartmentKeyResolver,
    private readonly dataSource: DataSource,
    private readonly events: EventEmitter2,
    private readonly formDefs: FormDefinitionsService,
    private readonly slack: SlackNotifierService,
    @Inject(sqsConfig.KEY)
    private readonly sqsConf: ConfigType<typeof sqsConfig>,
    private readonly catchmentRouting: CatchmentRoutingService,
  ) {}

  /**
   * Server-to-server EzPay webhook (push). Returns `{ acknowledged }` whatever
   * the payment's outcome, but an error confirming it propagates: the route
   * answers 404 when a v1 form's definition is gone, and 5xx for other errors
   * (a missing v2 definition, EzPay unreachable, a database error). EzPay may
   * retry; its retry policy, including for a 404, isn't documented here.
   */
  async handleEzpayCallback(
    body: EzpayCallbackBody,
  ): Promise<{ acknowledged: boolean }> {
    await this.confirmPayment(body._reference, body._transaction_number);
    return { acknowledged: true };
  }

  /**
   * Confirm a payment from EzPay's post-payment **return redirect** (the
   * citizen's browser, carrying `rid`/`tx`). Shares the same verify-and-finalise
   * core as the webhook, so a return redirect alone is enough to confirm a
   * payment, fire downstream processors and send emails — even when the webhook
   * URL isn't configured on the merchant. Idempotent: if the webhook already
   * finalised the submission, `fireDownstream` is a no-op. Returns the outcome
   * and the `formId` so the caller can build the confirmation redirect.
   */
  async confirmReturn(args: {
    reference: string;
    transactionNumber?: string;
  }): Promise<PaymentReturnResult> {
    const { payment, outcome } = await this.confirmPayment(
      args.reference,
      args.transactionNumber,
    );
    // The page the forms app shows is the form's as it is now, so a v1
    // form's stays `submission-confirmation`.
    const form =
      payment &&
      (await this.formDefs.findV2ByFormId({
        formId: payment.formId,
        bypassVisibility: true,
      }));
    const confirmationStep = form?.definition.steps.find(
      ({ role }) => role === "confirmation",
    )?.id;
    return {
      outcome,
      formId: payment?.formId,
      ...(confirmationStep && { confirmationStep }),
    };
  }

  /**
   * Verify a payment with EzPay and apply the resulting status transition +
   * downstream emit. The single source of truth for "did this payment succeed",
   * reused by both the webhook and the return redirect. Authoritative data comes
   * from `verifyPayment` (EzPay `check_api`), not the caller-supplied status, so
   * the two entry points can't disagree.
   */
  private async confirmPayment(
    reference: string,
    transactionNumber: string | undefined,
  ): Promise<{
    payment: PaymentEntity | null;
    outcome: PaymentConfirmationOutcome;
  }> {
    const payment = await this.paymentRepo.findByReference(reference);
    if (!payment) {
      this.logger.warn(`Payment not found for reference ${reference}`);
      return { payment: null, outcome: "not_found" };
    }

    const apiKey = this.deptKeys.get(payment.department);
    const verified = await this.ezpay.verifyPayment(
      { transactionNumber, reference },
      apiKey,
    );

    await this.upsertTransaction(payment.id, verified);

    if (verified.status !== "Success") {
      if (verified.status === "Failed") {
        payment.status = PaymentStatus.FAILED;
        await this.paymentRepo.save(payment);
        return { payment, outcome: "failed" };
      }
      return { payment, outcome: "pending" };
    }

    if (!this.amountsMatch(verified.amount, payment.expectedAmount)) {
      this.logger.error(
        `Amount mismatch on payment ${payment.id}: expected=${payment.expectedAmount} got=${verified.amount}`,
      );
      payment.status = PaymentStatus.MISMATCHED;
      await this.paymentRepo.save(payment);
      return { payment, outcome: "failed" };
    }

    payment.status = PaymentStatus.SUCCESS;
    await this.paymentRepo.save(payment);

    try {
      await this.fireDownstream(payment, verified);
    } catch (err) {
      // Paid, but the submission stays PENDING_PAYMENT (#229). Not retried
      // here: an EzPay webhook retry or the citizen's return redirect runs
      // this again, and the daily cleanup sweep reports it while it waits.
      // A smoke submission never opens a payment, so there is no smoke skip.
      await alertPaidNotSent(this.slack, this.sqsConf.queueUrl, [payment], {
        reason: `this attempt failed, error=${err instanceof Error ? err.name : "unknown"}`,
      });
      throw err;
    }
    return { payment, outcome: "success" };
  }

  // expectedAmount is decimal(10,2) stored as string ("50.00"); verifiedAmount
  // is parsed as a number. The 0.005 epsilon (half a cent) avoids spurious
  // mismatches from float imprecision on cent-precision currency.
  private amountsMatch(
    verifiedAmount: number,
    expectedAmount: string,
  ): boolean {
    return Math.abs(verifiedAmount - Number(expectedAmount)) < 0.005;
  }

  private async upsertTransaction(
    paymentId: string,
    v: VerifyPaymentResult,
  ): Promise<void> {
    // No transaction number means EzPay has no transaction linked to this
    // reference yet — typically a still-unpaid payment surfaced by the
    // reconciliation cron, which replays every PENDING payment by reference.
    // There is nothing to record, and persisting it would be actively harmful:
    // findOne({ where: { transactionNumber: undefined } }) drops the condition
    // and matches an arbitrary row (which we'd then overwrite), while an empty
    // string collides on the transaction_number unique index across every
    // unpaid payment. Skip — the payment stays non-terminal and gets re-checked
    // next cycle.
    if (!v.transactionNumber) {
      this.logger.debug(
        `[payment] No transaction number on verified result for payment ${paymentId} (status=${v.status ?? "unknown"}) — skipping transaction upsert`,
      );
      return;
    }
    const repo: Repository<PaymentTransactionEntity> =
      this.dataSource.getRepository(PaymentTransactionEntity);
    const existing = await repo.findOne({
      where: { transactionNumber: v.transactionNumber },
    });
    const fields = {
      paymentId,
      transactionNumber: v.transactionNumber,
      processor: v.processor,
      status: this.mapTxStatus(v.status),
      amount: String(v.amount),
      dateSettled: v.dateSettled ? new Date(v.dateSettled) : null,
      rawResponse: { ...v },
    };
    if (existing) {
      Object.assign(existing, fields);
      await repo.save(existing);
    } else {
      await repo.save(repo.create(fields));
    }
  }

  private mapTxStatus(
    s: VerifyPaymentResult["status"],
  ): PaymentTransactionStatus {
    if (s === "Success") return PaymentTransactionStatus.SUCCESS;
    if (s === "Failed") return PaymentTransactionStatus.FAILED;
    return PaymentTransactionStatus.INITIATED;
  }

  private async fireDownstream(
    payment: PaymentEntity,
    verified: VerifyPaymentResult,
  ): Promise<void> {
    // Emit AFTER the transaction commits, never inside it. EventEmitter2
    // fires listeners synchronously and the SubmissionProcessorListener enqueues
    // to SQS; a different API instance could dequeue and read the submission row
    // before this transaction committed, seeing PENDING_PAYMENT instead of
    // SUBMITTED. The transaction builds and returns the event (or null on an
    // early-exit), and we emit only once it has resolved (i.e. committed) —
    // mirroring the normal submission flow (submissions.service.ts).
    const event = await this.dataSource.transaction(
      async (manager): Promise<SubmissionCreatedEvent | null> => {
        const submissionRepo = manager.getRepository(FormSubmissionEntity);
        const submission = await submissionRepo.findOne({
          where: { id: payment.submissionId },
          lock: { mode: "pessimistic_write" },
        });
        if (!submission) {
          this.logger.warn(`Submission not found for payment ${payment.id}`);
          return null;
        }
        if (submission.status !== FormSubmissionStatus.PENDING_PAYMENT) {
          this.logger.log(
            `Submission ${submission.id} already transitioned (${submission.status}) — skipping emit`,
          );
          return null;
        }

        // Bypass visibility (#2125): an inbound payment webhook finalizes an
        // existing submission, so the published contract (with processors)
        // must resolve regardless of the form's current visibility.
        // A v2 submission's processors come from its form's v2 definition
        // (#21): `findByFormId` 404s a v2 form.
        const contract =
          formSchemaVersionOf(
            submission.meta as unknown as SubmissionCreatedEvent["meta"],
          ) === 2
            ? await this.v2Definition(payment.formId)
            : await this.formDefs.findByFormId({
                formId: payment.formId,
                includeProcessors: true,
                bypassVisibility: true,
              });
        // A v2 snapshot rides as `Processor[]`, as at submit.
        const processors = (contract.processors ?? []) as Processor[];
        const downstreamProcessors = processors.filter(
          (p) => p.type !== "payment",
        );
        // The catchment it routed to at submit (#249), re-derived from the
        // stored answers as a replay does: they hold the coordinate submit
        // filled from the parish, so this resolves the same polyclinic.
        const routing = catchmentRoutingOf(contract);
        const values = submission.values as SubmissionCreatedEvent["values"];
        const resolvedCatchment = routing
          ? (this.catchmentRouting.resolve({
              formId: submission.formId,
              programmeCode: programmeCodeFromProcessors(processors),
              coordinates:
                readPath(values, routing.coordinatesField) ?? undefined,
              parish: readPath(values, routing.parishField) ?? undefined,
            }) ?? undefined)
          : undefined;

        submission.status = FormSubmissionStatus.SUBMITTED;
        submission.submittedAt = new Date();
        await submissionRepo.save(submission);

        return {
          submissionId: submission.id,
          referenceCode: submission.referenceCode,
          formId: submission.formId,
          formVersion: submission.formVersion ?? undefined,
          idempotencyKey: submission.idempotencyKey,
          processors: downstreamProcessors,
          values,
          meta: submission.meta as unknown as SubmissionCreatedEvent["meta"],
          resolvedCatchment,
          // Confirmed-payment details for the MDA/reviewer email. expectedAmount
          // is the authoritative charged amount (amountsMatch confirmed it equals
          // what EzPay reported). A transaction number is always present on a
          // verified Success; guard defensively so a missing one omits the block
          // rather than rendering "undefined".
          ...(verified.transactionNumber && {
            payment: {
              amountReceived: `$${Number(payment.expectedAmount).toFixed(2)}`,
              transactionId: verified.transactionNumber,
            },
          }),
        };
      },
    );

    if (event) this.events.emit("submission.created", event);
  }

  /** A v2 form's definition. With no v2 definition the submission stays
   *  PENDING_PAYMENT, as a v1 submission whose recipe is gone does. */
  private async v2Definition(formId: string) {
    const form = await this.formDefs.findV2ByFormId({
      formId,
      bypassVisibility: true,
    });
    if (!form) {
      // Named, so the #229 alert says why rather than `error=Error`.
      const err = new Error(`No v2 definition for form ${formId}`);
      err.name = "V2DefinitionMissing";
      throw err;
    }
    return form.definition;
  }
}
