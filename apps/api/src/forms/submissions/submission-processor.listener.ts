import { Inject, Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { ConfigType } from "@nestjs/config";
import { ExpressionsService } from "@/expressions/expressions.service";
import { ProcessorFactory } from "./processors/processor-factory.service";
import { SqsProducerService } from "./sqs/sqs-producer.service";
import { FormSubmissionRepository } from "./form-submission.repository";
import { readBackV2 } from "./read-back-v2";
import { FormDefinitionsService } from "@/forms/form-definitions/form-definitions.service";
import sqsConfig from "@/config/sqs.config";
import type { Processor } from "@govtech-bb/form-types";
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
      // Record each non-gating one, with or without a handler, as the loop
      // below does (#224). v1 records none.
      if (formSchemaVersionOf(payload.meta) === 2) {
        const failed = payload.processors.flatMap(({ type }, index) =>
          this.processorFactory.resolveByType(type)?.gatesPipeline
            ? []
            : [index],
        );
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

      // A missing handler (left out of SUBMISSION_PROCESSORS) is recorded,
      // not dropped silently (#224).
      if (!handler) {
        this.logger.error(
          `No processor registered for type "${entry.type}" — recording it failed (submissionId="${payload.submissionId}", index=${index})`,
        );
        failures.push(index);
        continue;
      }

      if (handler.gatesPipeline) continue;

      if (unresolved.has(index)) {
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
   * A v2 snapshot (#218): each entry's expressions evaluated over the stored
   * answers, with `today` and `submittedAt` the submission's (`readBackV2`).
   * An entry that fails keeps its index, as given, and is added to
   * `unresolved`, so only it is skipped. The log names the entry, never a
   * value: they can hold answers.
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
      .map((entry, index) => {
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
