import { Injectable, Logger } from "@nestjs/common";
import { HttpService } from "@nestjs/axios";
import { v2 } from "@govtech-bb/form-types";
import type {
  ISubmissionProcessor,
  ProcessorOutput,
} from "./submission-processor.interface";
import type { SubmissionCreatedEvent } from "../submissions.types";
import { assertSafeUrl, UnsafeUrlError } from "./url-safety";
import { sanitizeForLog } from "@/common/log-sanitize";
import { buildMappedCasePayload, camsMapping } from "./webhook-mapping";
import { HttpPostError, idempotencyKey, timedPost } from "./http-post";
import { NonRetryableError } from "./non-retryable-error";
import { WebhookConfigError } from "./webhook-errors";
import { errorCode } from "./webhook.processor";
import { WebhookDestinationsService } from "@/forms/webhook-destinations/webhook-destinations.service";
import { FormDefinitionsService } from "../../form-definitions/form-definitions.service";
import { deriveHigherRiskSelectionV2 } from "../derive-higher-risk";
import { FormSubmissionRepository } from "../form-submission.repository";
import { readBackV2 } from "../read-back-v2";

/**
 * A v2 form's CAMS connector (#77). It sends the case a v1 mapped webhook
 * sends, the same way:
 *
 * - The URL and `X-API-Key` come from `MDA_WEBHOOK_DESTINATIONS` by the
 *   form's `form_config` ministry key. A miss throws `WebhookConfigError`, so
 *   the delivery retries, then dead-letters with an alert.
 * - The URL gets the https and public-host check.
 * - The body is v1's case, from `buildMappedCasePayload` with the connector's
 *   ids read as page and question keys (`camsMapping`). The programme code is
 *   the catchment's when one resolved.
 * - It POSTs with v1's defaults: a 10-second timeout and no redirects.
 *   `X-Idempotency-Key` is `<submissionId>:<index>`, so CAMS takes a retry as
 *   the same case.
 * - After a 2xx it stamps `cams_delivered_at`.
 *
 * The entry is parsed again with v2's resolved schema; one that fails is
 * dropped, not retried, since its snapshot can't change. Unlike v1, logs and
 * errors name neither the URL nor the endpoint's reply, which may echo
 * answers.
 */
@Injectable()
export class CamsProcessor implements ISubmissionProcessor {
  readonly type = "cams" as const;
  private readonly logger = new Logger(CamsProcessor.name);

  constructor(
    private readonly http: HttpService,
    private readonly destinations: WebhookDestinationsService,
    private readonly formDefinitions: FormDefinitionsService,
    private readonly submissions: FormSubmissionRepository,
  ) {}

  async process(payload: SubmissionCreatedEvent): Promise<ProcessorOutput> {
    const index = payload.processorIndex ?? 0;
    const id = payload.submissionId;
    const form = sanitizeForLog(payload.formId);
    const parsed = v2.resolvedProcessorSchema.safeParse(
      payload.processors[index],
    );
    if (!parsed.success || parsed.data.type !== "cams")
      throw new NonRetryableError(
        `[cams] processor ${index} of submission ${id} is not a v2 CAMS connector`,
      );
    const { config } = parsed.data;

    const dest = await this.destinations.resolveWebhookDestination(
      payload.formId,
    );
    if (!dest)
      throw new WebhookConfigError(
        `[cams] no MDA destination for form "${form}" — check its form_config ministry key and MDA_WEBHOOK_DESTINATIONS`,
      );
    try {
      await assertSafeUrl(dest.url);
    } catch (err) {
      // Retryable: a DNS lookup that failed may pass next time. The reason
      // never names the URL.
      const reason =
        err instanceof UnsafeUrlError ? err.reason : "failed the URL check";
      throw new UnsafeUrlError(
        `[cams] the MDA destination for form "${form}" ${reason} — submission ${id} not delivered`,
        reason,
      );
    }

    // Bypasses visibility, as v1 does (#2125): the submission already exists.
    const v2Form = await this.formDefinitions.findV2ByFormId({
      formId: payload.formId,
      bypassVisibility: true,
    });
    if (!v2Form)
      throw new Error(
        `[cams] no v2 definition for form "${form}" — submission ${id} not delivered`,
      );
    const { definition } = v2Form;
    const programmeCode =
      payload.resolvedCatchment?.programmeCode ?? config.programmeCode;
    const body = JSON.stringify(
      buildMappedCasePayload({
        mapping: camsMapping(config, definition),
        values: payload.values,
        referenceCode: payload.referenceCode,
        submittedAt: payload.meta.submittedAt,
        higherRisk: deriveHigherRiskSelectionV2(definition, payload.values),
        programmeCodeOverride: payload.resolvedCatchment?.programmeCode,
        readBack: readBackV2(definition, payload),
      }),
    );

    try {
      await timedPost(this.http, dest.url, body, {
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": idempotencyKey(id, index),
          "X-API-Key": dest.secret,
        },
        timeoutMs: 10_000,
      });
    } catch (err) {
      const why =
        err instanceof HttpPostError
          ? `answered HTTP ${err.status}`
          : `failed (${errorCode(err)})`;
      // oxlint-disable-next-line preserve-caught-error -- the cause holds the URL, the key and the endpoint's reply, which may echo answers; none may reach a log.
      throw new Error(
        `[cams] the MDA destination for form "${form}" ${why} — submission ${id} not delivered`,
      );
    }

    // CAMS has the case: the status lookup reads this (#3714). A failed write
    // throws, so the hand-off retries, which CAMS takes as the same case.
    await this.submissions.markCamsDelivered(id);
    this.logger.log(
      `[cams] Delivered submission ${id} programme=${sanitizeForLog(programmeCode)} bytes=${body.length}`,
    );
    return { kind: "completed" };
  }
}
