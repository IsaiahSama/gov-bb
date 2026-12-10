import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import {
  SQSClient,
  ReceiveMessageCommand,
  DeleteMessageCommand,
  Message,
  MessageSystemAttributeName,
} from "@aws-sdk/client-sqs";
import sqsConfig from "@/config/sqs.config";
import { sanitizeForLog } from "@/common/log-sanitize";
import {
  SlackNotifierService,
  mrkdwnEscape,
} from "@/notifications/slack-notifier.service";
import { classifyRecipientField } from "@govtech-bb/form-types";
import type { Processor, RecipientKind, v2 } from "@govtech-bb/form-types";
import { ProcessorFactory } from "../processors/processor-factory.service";
import { NonRetryableError } from "../processors/non-retryable-error";
import { recipientKindV2 } from "../processors/email.processor";
import {
  formSchemaVersionOf,
  type SubmissionCreatedEvent,
} from "../submissions.types";
import type { SubmissionSqsMessage } from "./submission-sqs-message.interface";

/** Operator Slack alerts cover the dispatches whose failure means staff never
 *  hear about an application: the CaMS webhook (#2168), a v2 form's CAMS
 *  connector (#77) and email (#2302). Emails are further narrowed in
 *  alertTerminalFailure to skip the citizen's own confirmation. Typed as the
 *  processor unions' types so a rename breaks the build here rather than
 *  silently disabling an alert. */
const ALERTED_PROCESSOR_TYPES: readonly (
  | Processor["type"]
  | v2.Processor["type"]
)[] = ["webhook", "cams", "email"];

@Injectable()
export class SqsConsumerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(SqsConsumerService.name);
  private readonly client: SQSClient;
  private running = false;
  /** Handle to the in-flight poll loop, kept so shutdown can await (drain) it. */
  private loop?: Promise<void>;

  /** Max time to wait for the in-flight iteration to drain on shutdown. Sits
   *  above the 20 s long-poll window with headroom; bounds the drain so a stuck
   *  process() can't block shutdown forever. */
  private static readonly DRAIN_TIMEOUT_MS = 30_000;

  constructor(
    @Inject(sqsConfig.KEY)
    private readonly config: ConfigType<typeof sqsConfig>,
    private readonly processorFactory: ProcessorFactory,
    private readonly slack: SlackNotifierService,
  ) {
    this.client = new SQSClient({
      region: config.region,
      ...(config.endpoint ? { endpoint: config.endpoint } : {}),
    });
  }

  onApplicationBootstrap(): void {
    if (!this.config.enabled) return;

    this.running = true;

    // Single shared queue — all processor types share one queue.
    // The processorType field inside each message body routes to the correct handler.
    // Keep the promise so onApplicationShutdown() can drain the in-flight iteration.
    this.loop = this.pollQueue(this.config.queueUrl);

    this.logger.log("SQS consumer started");
  }

  async onApplicationShutdown(): Promise<void> {
    // Stop the loop starting a new iteration, then wait for the current
    // receive/process/delete cycle to finish (drain), bounded by a timeout so a
    // stuck process() can't block shutdown forever.
    this.running = false;

    if (this.loop) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<false>((resolve) => {
        timer = setTimeout(
          () => resolve(false),
          SqsConsumerService.DRAIN_TIMEOUT_MS,
        );
      });

      const drained = await Promise.race([this.loop.then(() => true), timeout]);
      // Clear the losing timer so it can't keep the process alive.
      clearTimeout(timer);

      if (!drained) {
        this.logger.warn(
          `SQS consumer drain timed out after ${SqsConsumerService.DRAIN_TIMEOUT_MS} ms — ` +
            `in-flight messages left for SQS redelivery`,
        );
      }
    }

    // Close the SQS client socket.
    this.client.destroy();
    this.logger.log("SQS consumer stopped");
  }

  /* Internal polling loop */

  private async pollQueue(queueUrl: string): Promise<void> {
    while (this.running) {
      try {
        const response = await this.client.send(
          new ReceiveMessageCommand({
            QueueUrl: queueUrl,
            MaxNumberOfMessages: 10,
            WaitTimeSeconds: 20, // long polling — reduces empty receives by ~95 %
            // Request ApproximateReceiveCount so the consumer can detect retries
            MessageSystemAttributeNames: [
              MessageSystemAttributeName.ApproximateReceiveCount,
            ],
            MessageAttributeNames: ["All"],
          }),
        );

        if (!response?.Messages?.length) continue;

        // Shutdown may have been requested while the long-poll receive was
        // waiting. Don't start work we can't finish — leave the batch untouched
        // so its visibility timeout expires and SQS redelivers it.
        if (!this.running) break;

        await Promise.all(
          response.Messages.map((msg) => this.processMessage(queueUrl, msg)),
        );
      } catch (err) {
        this.logger.error(`Poll error on shared submissions queue`, err);
        // Brief back-off before retrying the poll so we don't hammer a broken endpoint.
        await this.sleep(5_000);
      }
    }
  }

  /* Single-message handler */

  async processMessage(queueUrl: string, message: Message): Promise<void> {
    const receiveCount = parseInt(
      // System attributes are returned in Message.Attributes keyed by MessageSystemAttributeName
      message.Attributes?.[
        MessageSystemAttributeName.ApproximateReceiveCount
      ] ?? "1",
      10,
    );

    // --- 1. Deserialise ---
    let payload: SubmissionSqsMessage;
    try {
      payload = JSON.parse(message.Body!) as SubmissionSqsMessage;
    } catch {
      this.logger.error(
        `Malformed SQS message messageId="${message.MessageId}" — deleting immediately`,
      );
      await this.deleteMessage(queueUrl, message.ReceiptHandle!);
      return;
    }

    // Defensive shape guard against corrupted or pre-v2 messages. We do
    // not re-validate against the contract here — that ran synchronously
    // before enqueue.
    if (
      typeof payload.values !== "object" ||
      payload.values === null ||
      Array.isArray(payload.values)
    ) {
      this.logger.error(
        `Malformed values shape in SQS message messageId="${message.MessageId}" — deleting`,
      );
      await this.deleteMessage(queueUrl, message.ReceiptHandle!);
      return;
    }

    // processorType + processorIndex are carried inside the message body — all
    // types share one queue, and the index positions the single entry this
    // message addresses within processors[].
    const { submissionId, processorType, processorIndex } = payload;

    // Per-entry dispatch guard. Every message enqueued under per-entry dispatch
    // carries an integer processorIndex addressing exactly one entry in
    // processors[]. A missing/non-array processors[], or a missing or
    // out-of-range index, means a pre-drain (legacy) message or a corrupted
    // body — delete it rather than let it loop to the DLQ, since no handler can
    // act on an entry that isn't there. The `!Array.isArray` check is first so
    // the `.length` reads below can't throw on a corrupted body (which, being
    // outside the execute try/catch, would otherwise crash-loop the poller).
    if (
      !Array.isArray(payload.processors) ||
      typeof processorIndex !== "number" ||
      !Number.isInteger(processorIndex) ||
      processorIndex < 0 ||
      processorIndex >= payload.processors.length
    ) {
      const processorCount = Array.isArray(payload.processors)
        ? payload.processors.length
        : "none";
      this.logger.error(
        `Missing or out-of-range processorIndex=${String(processorIndex)} ` +
          `(processors=${processorCount}) processor="${processorType}" ` +
          `submissionId="${submissionId}" messageId="${message.MessageId}" — deleting`,
      );
      await this.deleteMessage(queueUrl, message.ReceiptHandle!);
      return;
    }

    if (receiveCount > 1) {
      this.logger.warn(
        `Retry attempt #${receiveCount} processor="${processorType}" index=${processorIndex} submissionId="${submissionId}"`,
      );
    }

    this.logger.log(
      `Processing processor="${processorType}" index=${processorIndex} submissionId="${submissionId}" messageId="${message.MessageId}"`,
    );

    // --- 2. Resolve handler ---
    const processor = this.processorFactory.resolveByType(processorType);

    // --- 3. Execute ---
    try {
      // No handler (left out of SUBMISSION_PROCESSORS, or an instance on
      // another deploy) fails like a delivery: SQS retries it, then it
      // dead-letters with the terminal-failure alert, whatever its type, so
      // it can be redriven once the handler is back (#224).
      if (!processor)
        throw Object.assign(
          new Error(`No handler registered for processor="${processorType}"`),
          { name: "NoHandlerError" },
        );
      await processor.process(this.toEvent(payload));

      // Success — remove from queue.
      await this.deleteMessage(queueUrl, message.ReceiptHandle!);
      this.logger.log(
        `Completed processor="${processorType}" index=${processorIndex} submissionId="${submissionId}"`,
      );
    } catch (err) {
      // A NonRetryableError is a permanent config error: retrying it
      // would only churn into the DLQ. Surface it loudly, then delete the
      // message so it doesn't retry. Every other error is treated as transient.
      if (err instanceof NonRetryableError) {
        this.logger.error(
          `Processor="${processorType}" non-retryable config error for ` +
            `submissionId="${submissionId}" index=${processorIndex} — ` +
            `dropping message (no retry)`,
          err,
        );
        // Permanent config failure: the submission never reaches its
        // destination and isn't retried — alert an operator (#2168).
        await this.alertTerminalFailure(payload, receiveCount, "config", err);
        await this.deleteMessage(queueUrl, message.ReceiptHandle!);
        return;
      }
      this.logger.error(
        `Processor="${processorType}" failed for submissionId="${submissionId}" ` +
          `(attempt ${receiveCount}) — message will be retried by SQS`,
        err,
      );
      // Do NOT delete — visibility timeout expires and SQS automatically
      // requeues up to maxReceiveCount times, then routes to the DLQ. When this
      // is the terminal attempt, the un-deleted message is about to dead-letter
      // — alert an operator (#2168).
      if (receiveCount >= this.config.maxReceiveCount) {
        await this.alertTerminalFailure(
          payload,
          receiveCount,
          "delivery",
          err,
          !processor,
        );
      }
    }
  }

  /**
   * Best-effort operator Slack alert for a submission dispatch that has
   * permanently failed — either heading to the DLQ (`delivery`, retries
   * exhausted) or dropped as a permanent config error (`config`). Non-PII only:
   * formId, reference, processor, attempt — never the submission `values`. The
   * notifier never throws, so this cannot affect the delete/redrive decision.
   *
   * Scoped to the dispatches staff depend on: the CaMS webhook (a failed case
   * hand-off) and every email except the citizen's own confirmation (an MDA,
   * catchment, contact or fixed staff address, #2302 — a failed MDA email went
   * unnoticed for a month). Other processors (spreadsheet/opencrvs/payment)
   * and the citizen confirmation still retry / dead-letter / drop exactly as
   * before — just without a Slack alert. An `unhandled` type (no handler
   * registered, #224) is alerted whatever it is: every entry of it fails.
   */
  private async alertTerminalFailure(
    payload: SubmissionSqsMessage,
    receiveCount: number,
    kind: "config" | "delivery",
    err: unknown,
    unhandled = false,
  ): Promise<void> {
    // A smoke/E2E submission must produce zero operator-facing side-effects
    // (ADR 0087, #3795). A kept test-programme webhook failing is a real E2E
    // signal — already surfaced in the retry/failure logs above and by the
    // failing E2E job — but it must never page an operator, so skip the alert.
    if (payload.isSmokeSubmission) return;
    if (
      !unhandled &&
      !(ALERTED_PROCESSOR_TYPES as readonly string[]).includes(
        payload.processorType,
      )
    )
      return;
    const recipientKind =
      payload.processorType === "email"
        ? this.emailRecipientKind(payload)
        : null;
    if (recipientKind === "submitted" && !unhandled) return;

    const reason =
      kind === "config"
        ? "permanent config error — not retried (dropped)"
        : `delivery failed after ${receiveCount} attempts — routed to the DLQ`;
    // Remediation differs by kind: a config failure DELETES the message, so
    // there is nothing in the DLQ to redrive — telling the operator to redrive
    // would send them to an empty queue and teach them to distrust the alert.
    const action =
      kind === "config"
        ? "The message was dropped — nothing to redrive. Fix the config, then re-submit."
        : "Fix the cause, then redrive the DLQ.";
    const errName = err instanceof Error ? err.name : "UnknownError";
    // Sanitize the user-influenced fields individually (control-char / length
    // bound, CWE-117) rather than the whole message — the fixed scaffolding and
    // the remediation action must survive intact, not be truncated away.
    const form = sanitizeForLog(payload.formId);
    const reference = sanitizeForLog(
      payload.referenceCode ?? payload.submissionId,
    );
    const processor = sanitizeForLog(payload.processorType);
    // env + index disambiguate: sandbox/staging/prod share one channel, and on a
    // multi-processor form the index says which destination failed.
    const summary =
      `:rotating_light: Submission dispatch failed to deliver — ${reason}. ` +
      `env=${this.environmentLabel()} form=${form} reference=${reference} ` +
      `processor=${processor} index=${payload.processorIndex} ` +
      (recipientKind ? `recipient=${recipientKind} ` : "") +
      `error=${errName}. ${action}`;
    // Guarded so a misbehaving notifier can never surface into the catch block
    // and change the delete/redrive decision (SlackNotifierService already
    // swallows, but this makes the guarantee independent of that contract).
    try {
      await this.slack.notify(mrkdwnEscape(summary));
    } catch (alertErr) {
      this.logger.warn(
        `[slack] terminal-failure alert failed: ${
          alertErr instanceof Error ? alertErr.message : String(alertErr)
        }`,
      );
    }
  }

  /* Helpers */

  /** Who the addressed email entry sends to, classified the same way
   *  EmailProcessor resolves it (`submitted` is the citizen). Only the kind
   *  name reaches the alert — never the address. `unknown` when the entry has
   *  no recipientField, which EmailProcessor itself treats as a config error.
   *  A v2 entry's kind is its `recipient`'s (#22). */
  private emailRecipientKind(
    payload: SubmissionSqsMessage,
  ): RecipientKind | "unknown" {
    const cfg = (payload.processors[payload.processorIndex]?.config ??
      {}) as Record<string, unknown>;
    if (formSchemaVersionOf(payload.meta) === 2)
      return recipientKindV2(cfg["recipient"]);
    const field = cfg["recipientField"];
    return typeof field === "string"
      ? classifyRecipientField(field)
      : "unknown";
  }

  /** Best-effort environment label for alerts, derived from the configured queue
   *  URL (…/modular-forms-submissions-<env>) so sandbox/staging/prod alerts that
   *  share one Slack channel are distinguishable — without introducing another
   *  env var that must be provisioned per environment. Falls back to NODE_ENV. */
  private environmentLabel(): string {
    const queueName = this.config.queueUrl.split("/").pop() ?? "";
    const env = queueName.replace(/^modular-forms-submissions-/, "");
    return env || process.env.NODE_ENV || "unknown";
  }

  private async deleteMessage(
    queueUrl: string,
    receiptHandle: string,
  ): Promise<void> {
    await this.client.send(
      new DeleteMessageCommand({
        QueueUrl: queueUrl,
        ReceiptHandle: receiptHandle,
      }),
    );
  }

  /** Reconstruct a SubmissionCreatedEvent from the queue message payload.
   *
   * `referenceCode` is optional on the wire (messages enqueued before this
   * field was added omit it). Fall back to `submissionId` so older in-flight
   * messages still produce a usable reference string downstream.
   */
  private toEvent(msg: SubmissionSqsMessage): SubmissionCreatedEvent {
    return {
      submissionId: msg.submissionId,
      referenceCode: msg.referenceCode ?? msg.submissionId,
      formId: msg.formId,
      formVersion: msg.formVersion,
      idempotencyKey: msg.idempotencyKey,
      values: msg.values,
      meta: msg.meta,
      processors: msg.processors,
      processorIndex: msg.processorIndex,
      resolvedCatchment: msg.resolvedCatchment,
      ...(msg.isSmokeSubmission ? { isSmokeSubmission: true } : {}),
      ...(msg.payment ? { payment: msg.payment } : {}),
    };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
