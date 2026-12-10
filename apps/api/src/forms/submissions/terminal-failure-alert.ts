import type { Logger } from "@nestjs/common";
import { classifyRecipientField } from "@govtech-bb/form-types";
import type { Processor, RecipientKind, v2 } from "@govtech-bb/form-types";
import { sanitizeForLog } from "@/common/log-sanitize";
import {
  type SlackNotifierService,
  mrkdwnEscape,
} from "@/notifications/slack-notifier.service";
import { recipientKindV2 } from "./processors/email.processor";
import {
  formSchemaVersionOf,
  type SubmissionCreatedEvent,
} from "./submissions.types";

/** Operator Slack alerts cover the dispatches whose failure means staff never
 *  hear about an application: the CaMS webhook (#2168), a v2 form's CAMS
 *  connector (#77) and email (#2302). The consumer and the listener's
 *  unresolved entries (#252) further narrow emails to skip the citizen's own
 *  confirmation. Typed as the processor unions' types so a rename breaks the
 *  build here rather than silently disabling an alert. */
export const ALERTED_PROCESSOR_TYPES: readonly (
  | Processor["type"]
  | v2.Processor["type"]
)[] = ["webhook", "cams", "email"];

/** Who the indexed email entry sends to, classified the same way
 *  EmailProcessor resolves it (`submitted` is the citizen). Only the kind
 *  name reaches the alert — never the address. `unknown` when the entry has
 *  no recipientField, which EmailProcessor itself treats as a config error.
 *  A v2 entry's kind is its `recipient`'s (#22). */
export function emailRecipientKind(
  event: Pick<SubmissionCreatedEvent, "processors" | "meta">,
  index: number,
): RecipientKind | "unknown" {
  const cfg = (event.processors[index]?.config ?? {}) as Record<
    string,
    unknown
  >;
  if (formSchemaVersionOf(event.meta) === 2)
    return recipientKindV2(cfg["recipient"]);
  const field = cfg["recipientField"];
  return typeof field === "string" ? classifyRecipientField(field) : "unknown";
}

/**
 * Best-effort operator Slack alert for a submission dispatch that has
 * permanently failed (#2168). Non-PII only: form, reference, processor,
 * index, recipient kind and error name — never the submission `values` or a
 * URL. Guarded so a misbehaving notifier never throws into the caller's
 * delete/redrive or record-failure decision.
 */
export async function sendTerminalFailureAlert(
  slack: SlackNotifierService,
  logger: Logger,
  alert: {
    queueUrl: string;
    formId: string;
    reference: string;
    processorType: string;
    index: number;
    recipientKind: RecipientKind | "unknown" | null;
    reason: string;
    errName: string;
    action: string;
  },
): Promise<void> {
  // Sanitize the user-influenced fields individually (control-char / length
  // bound, CWE-117) rather than the whole message — the fixed scaffolding and
  // the remediation action must survive intact, not be truncated away.
  const form = sanitizeForLog(alert.formId);
  const reference = sanitizeForLog(alert.reference);
  const processor = sanitizeForLog(alert.processorType);
  // env + index disambiguate: sandbox/staging/prod share one channel, and on a
  // multi-processor form the index says which destination failed.
  const summary =
    `:rotating_light: Submission dispatch failed to deliver — ${alert.reason}. ` +
    `env=${environmentLabel(alert.queueUrl)} form=${form} reference=${reference} ` +
    `processor=${processor} index=${alert.index} ` +
    (alert.recipientKind ? `recipient=${alert.recipientKind} ` : "") +
    `error=${alert.errName}. ${alert.action}`;
  // SlackNotifierService already swallows, but this makes the guarantee
  // independent of that contract.
  try {
    await slack.notify(mrkdwnEscape(summary));
  } catch (alertErr) {
    logger.warn(
      `[slack] terminal-failure alert failed: ${
        alertErr instanceof Error ? alertErr.message : String(alertErr)
      }`,
    );
  }
}

/** Best-effort environment label for alerts, derived from the configured queue
 *  URL (…/modular-forms-submissions-<env>) so sandbox/staging/prod alerts that
 *  share one Slack channel are distinguishable — without introducing another
 *  env var that must be provisioned per environment. Falls back to NODE_ENV. */
export function environmentLabel(queueUrl: string): string {
  const queueName = queueUrl.split("/").pop() ?? "";
  const env = queueName.replace(/^modular-forms-submissions-/, "");
  return env || process.env.NODE_ENV || "unknown";
}
