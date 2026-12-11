import { Inject, Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { ConfigType } from "@nestjs/config";
import { ExpressionsService } from "@/expressions/expressions.service";
import { ProcessorFactory } from "./processors/processor-factory.service";
import { SqsProducerService } from "./sqs/sqs-producer.service";
import { FormSubmissionRepository } from "./form-submission.repository";
import { readBackV2 } from "./read-back-v2";
import { FormDefinitionsService } from "@/forms/form-definitions/form-definitions.service";
import { SlackNotifierService } from "@/notifications/slack-notifier.service";
import sqsConfig from "@/config/sqs.config";
import {
  ALERTED_PROCESSOR_TYPES,
  emailRecipientKind,
  sendTerminalFailureAlert,
} from "./terminal-failure-alert";
import { type Processor, v2 } from "@govtech-bb/form-types";
import {
  formSchemaVersionOf,
  type SubmissionCreatedEvent,
} from "./submissions.types";

@Injectable()
export class SubmissionProcessorListener {
  private readonly logger = new Logger(SubmissionProcessorListener.name);

  constructor(
    private readonly processorFactory: ProcessorFactory,
    private readonly sqsProducer: SqsProducerService,
    @Inject(sqsConfig.KEY)
    private readonly sqsConf: ConfigType<typeof sqsConfig>,
    private readonly expressions: ExpressionsService,
    private readonly submissions: FormSubmissionRepository,
    private readonly definitions: FormDefinitionsService,
    private readonly slack: SlackNotifierService,
  ) {}

  @OnEvent("submission.created", { async: true })
  async handleSubmissionCreated(
    payload: SubmissionCreatedEvent,
  ): Promise<void> {
    let resolvedPayload: SubmissionCreatedEvent;
    // v2 entries that failed evaluation or the schema check (#218).
    const unresolved = new Set<number>();
    try {
      resolvedPayload = {
        ...payload,
        // A v2 snapshot rides the same field and queue message. The webhook
        // and email handlers read it as v2 by `formSchemaVersionOf(meta)` and
        // parse their own entry again. Payment resolves its own at submit
        // (#21).
        processors:
          formSchemaVersionOf(payload.meta) === 2
            ? await this.resolveV2(payload, unresolved)
            : this.expressions.resolveProcessors(payload.processors, {
                values: payload.values,
                meta: payload.meta as unknown as Record<string, unknown>,
                submission: {
                  id: payload.submissionId,
                  formId: payload.formId,
                  idempotencyKey: payload.idempotencyKey,
                },
              }),
      };
    } catch (err) {
      this.logger.error(
        `Failed to resolve processors for submission ${payload.submissionId} — non-gating dispatch skipped`,
        err,
      );
      // v2 (#218): no definition, or its logic threw, so no entry can run.
      // Record each non-gating one, and alert it as the loop below does:
      // one with no handler (#224), else as unresolved (#252). v1 records
      // none.
      if (formSchemaVersionOf(payload.meta) === 2) {
        const failed: number[] = [];
        for (const [index, { type }] of payload.processors.entries()) {
          const handler = this.processorFactory.resolveByType(type);
          if (handler?.gatesPipeline) continue;
          if (!handler) await this.alertUnhandled(payload, index);
          else await this.alertUnresolved(payload, index, "definition");
          failed.push(index);
        }
        if (failed.length > 0)
          await this.submissions.markProcessorsFailed(
            payload.submissionId,
            failed,
          );
      }
      return;
    }

    /* Per-entry dispatch — one message (or one direct invocation) per entry in
     * the frozen processors[] snapshot, addressed by its positional index. This
     * isolates retry/DLQ to the single entry that failed (issue #95). Indices
     * are the snapshot positions, so unregistered/gating entries are skipped
     * without compacting — keeping `${submissionId}:${index}` keys stable.
     * Gating processors (payment) run synchronously in submissions.service.ts
     * and are never enqueued here. */
    /* Failed snapshot indices — persisted after the loop so a dispatch failure
     * leaves a durable, queryable signal on the submission, not just a log line
     * (#1747). */
    const failures: number[] = [];

    for (let index = 0; index < resolvedPayload.processors.length; index++) {
      const entry = resolvedPayload.processors[index];
      const handler = this.processorFactory.resolveByType(entry.type);

      // A missing handler (left out of SUBMISSION_PROCESSORS) is recorded and
      // alerted, not dropped silently (#224). It is never queued, so the
      // consumer doesn't alert it a second time.
      if (!handler) {
        this.logger.error(
          `No processor registered for type "${entry.type}" — recording it failed (submissionId="${payload.submissionId}", index=${index})`,
        );
        await this.alertUnhandled(resolvedPayload, index);
        failures.push(index);
        continue;
      }

      if (handler.gatesPipeline) continue;

      if (unresolved.has(index)) {
        await this.alertUnresolved(payload, index);
        failures.push(index);
        continue;
      }

      if (this.sqsConf.enabled) {
        /* SQS path — enqueue for durable async processing with automatic retry and DLQ. */
        try {
          await this.sqsProducer.enqueue(resolvedPayload, entry.type, index);
        } catch (err) {
          this.logger.error(
            `Failed to enqueue processor="${entry.type}" index=${index} for submissionId="${payload.submissionId}"`,
            err,
          );
          failures.push(index);
        }
      } else {
        /* Direct path (fallback) — in-process execution of the indexed entry. */
        try {
          await handler.process({ ...resolvedPayload, processorIndex: index });
        } catch (err) {
          this.logger.error(
            `Processor "${entry.type}" index=${index} failed for submission ${payload.submissionId}`,
            err,
          );
          failures.push(index);
        }
      }
    }

    if (failures.length > 0) {
      await this.submissions.markProcessorsFailed(
        payload.submissionId,
        failures,
      );
    }
  }

  /**
   * Operator alert for an entry whose type has no handler (#224): every entry
   * of that type fails until it is registered. Same message as the consumer's
   * terminal-failure alert, so non-PII only. Never for a smoke submission
   * (ADR 0087, #3795).
   */
  private async alertUnhandled(
    event: SubmissionCreatedEvent,
    index: number,
  ): Promise<void> {
    if (event.isSmokeSubmission) return;
    const { type } = event.processors[index];
    await sendTerminalFailureAlert(this.slack, this.logger, {
      queueUrl: this.sqsConf.queueUrl,
      formId: event.formId,
      reference: event.referenceCode,
      processorType: type,
      index,
      recipientKind: type === "email" ? emailRecipientKind(event, index) : null,
      reason: "no handler is registered for this processor type — not sent",
      errName: "NoHandlerError",
      action:
        "Nothing was queued — nothing to redrive. Register the handler, then re-submit.",
    });
  }

  /**
   * Operator alert for a v2 entry that couldn't be resolved (#252), such as an
   * MDA email whose recipient is Missing or Invalid, or whose subject is
   * Invalid or isn't text: a blank subject expression sends with the default
   * (#239). Scoped as the consumer's terminal-failure alert is: alerted types
   * only, never the citizen's receipt, never a smoke submission. The
   * recipient kind is read from the snapshot entry, as an unresolved one has
   * no resolved config: a bare `{ answer }` is the receipt. The message never
   * holds a value.
   * `definition`: the whole list failed, as the definition couldn't be
   * loaded (missing, or a database error) or its logic threw.
   */
  private async alertUnresolved(
    event: SubmissionCreatedEvent,
    index: number,
    cause: "entry" | "definition" = "entry",
  ): Promise<void> {
    if (event.isSmokeSubmission) return;
    const { type } = event.processors[index];
    if (!(ALERTED_PROCESSOR_TYPES as readonly string[]).includes(type)) return;
    const recipientKind =
      type === "email" ? emailRecipientKind(event, index) : null;
    if (recipientKind === "submitted") return;
    await sendTerminalFailureAlert(this.slack, this.logger, {
      queueUrl: this.sqsConf.queueUrl,
      formId: event.formId,
      reference: event.referenceCode,
      processorType: type,
      index,
      recipientKind,
      errName: "UnresolvedProcessorError",
      ...(cause === "entry"
        ? {
            reason: "a value couldn't be resolved — not sent",
            action: "Nothing was queued. Fix the definition, then re-submit.",
          }
        : {
            reason:
              "the form's v2 definition couldn't be loaded or its logic threw — not sent",
            action:
              "Nothing was queued. Check the form's v2 definition and the API logs for the cause, then re-submit.",
          }),
    });
  }

  /**
   * A v2 snapshot (#218): each entry's expressions evaluated over the stored
   * answers, with `today` and `submittedAt` the submission's (`readBackV2`).
   * An entry that fails keeps its index, as given, and is added to
   * `unresolved`, so only it is skipped. The log names the entry, never a
   * value: they can hold answers. An email whose recipient reads an answer
   * fails too, though the definition check refuses one when it loads (#240):
   * it would send every answer and file to an address the applicant chose.
   */
  private async resolveV2(
    payload: SubmissionCreatedEvent,
    unresolved: Set<number>,
  ): Promise<Processor[]> {
    const form = await this.definitions.findV2ByFormId({
      formId: payload.formId,
      bypassVisibility: true,
    });
    if (!form) throw new Error(`No v2 definition for form ${payload.formId}`);
    const { context } = readBackV2(form.definition, payload);
    return this.expressions
      .resolveProcessorsV2(payload.processors, context)
      .map((resolved, index) => {
        const p = payload.processors[index] as unknown as v2.Processor;
        const entry =
          p.type === "email" &&
          v2.recipientCarriesAnswer(p.config.recipient, form.definition)
            ? new Error(`Processor[${index}] (email) recipient reads an answer`)
            : resolved;
        if (!(entry instanceof Error)) return entry as unknown as Processor;
        this.logger.error(
          `Processor "${payload.processors[index].type}" index=${index} could not be resolved for submission ${payload.submissionId}`,
          entry,
        );
        unresolved.add(index);
        return payload.processors[index];
      });
  }
}
