import type { Mock, Mocked, MockedClass } from "vitest";
import { SqsConsumerService } from "./sqs-consumer.service";
import {
  SQSClient,
  ReceiveMessageCommand,
  DeleteMessageCommand,
} from "@aws-sdk/client-sqs";
import type { Message } from "@aws-sdk/client-sqs";

const MockedDeleteMessageCommand = DeleteMessageCommand as unknown as Mock;
import type { ProcessorFactory } from "../processors/processor-factory.service";
import type { ISubmissionProcessor } from "../processors/submission-processor.interface";
import { NonRetryableError } from "../processors/non-retryable-error";
import type { SubmissionSqsMessage } from "./submission-sqs-message.interface";

vi.mock("@aws-sdk/client-sqs");

const MockedSQSClient = SQSClient as MockedClass<typeof SQSClient>;

/* Fixtures */

const QUEUE_URL =
  "https://sqs.ca-central-1.amazonaws.com/123/modular-forms-submissions-sandbox";

const BASE_MSG: SubmissionSqsMessage = {
  submissionId: "sub-001",
  processorType: "email",
  processorIndex: 0,
  formId: "form-1",
  formVersion: "1.0.0",
  idempotencyKey: "idem-001",
  values: {},
  processors: [{ type: "email", config: { recipientField: "test@gov.bb" } }],
  meta: {
    schemaVersion: 1,
    pinnedFormVersion: "1.0.0",
    draftId: null,
    activeStepIds: [],
    hiddenStepIds: [],
    activeFieldIds: {},
    hiddenFieldIds: {},
    visitedPages: [],
    submittedAt: "2026-01-01T00:00:00.000Z",
  },
  enqueuedAt: "2026-01-01T00:00:00.000Z",
};

function sqsMessage(
  override: Partial<SubmissionSqsMessage> = {},
  receiveCount = "1",
): Message {
  return {
    MessageId: "msg-001",
    ReceiptHandle: "receipt-001",
    Body: JSON.stringify({ ...BASE_MSG, ...override }),
    Attributes: { ApproximateReceiveCount: receiveCount } as Record<
      string,
      string
    >,
  };
}

function makeConfig(enabled = true) {
  return {
    enabled,
    region: "ca-central-1",
    endpoint: undefined,
    queueUrl: QUEUE_URL,
    maxReceiveCount: 3,
  };
}

/** A SlackNotifierService stub whose notify() is asserted on / can be made to reject. */
function makeSlack(notify: Mock = vi.fn().mockResolvedValue(undefined)) {
  return { notify } as any;
}

function makeProcessor(
  type = "email",
  processFn: Mock = vi.fn().mockResolvedValue({ kind: "completed" }),
): ISubmissionProcessor {
  return {
    type,
    gatesPipeline: false,
    process: processFn,
  } as unknown as ISubmissionProcessor;
}

/* Tests */

describe("SqsConsumerService", () => {
  let sendMock: Mock;
  let service: SqsConsumerService;
  let factory: Mocked<Pick<ProcessorFactory, "resolveByType">>;
  let slackNotify: Mock;

  beforeEach(() => {
    vi.clearAllMocks();
    sendMock = vi.fn();
    MockedSQSClient.prototype.send = sendMock;

    factory = {
      resolveByType: vi.fn(),
    } as any;

    slackNotify = vi.fn().mockResolvedValue(undefined);
    service = new SqsConsumerService(
      makeConfig() as any,
      factory as any,
      makeSlack(slackNotify),
    );
  });

  /* processMessage */

  describe("processMessage", () => {
    it("calls the resolved processor with the reconstructed event", async () => {
      const processor = makeProcessor();
      factory.resolveByType.mockReturnValue(processor);
      sendMock.mockResolvedValue({}); // delete succeeds

      await service.processMessage(QUEUE_URL, sqsMessage());

      expect(processor.process).toHaveBeenCalledTimes(1);
      const event = (processor.process as Mock).mock.calls[0][0];
      expect(event.submissionId).toBe("sub-001");
      expect(event.formId).toBe("form-1");
    });

    it("resolves the processor using the processorType from the message body", async () => {
      const processor = makeProcessor("spreadsheet");
      factory.resolveByType.mockReturnValue(processor);
      sendMock.mockResolvedValue({});

      await service.processMessage(
        QUEUE_URL,
        sqsMessage({ processorType: "spreadsheet" }),
      );

      expect(factory.resolveByType).toHaveBeenCalledWith("spreadsheet");
    });

    it("deletes the message after successful processing", async () => {
      factory.resolveByType.mockReturnValue(makeProcessor());
      sendMock.mockResolvedValue({});

      await service.processMessage(QUEUE_URL, sqsMessage());

      // vi.mock auto-mocks the constructor — read args from mock.calls, not .input
      const deleteCallArgs = MockedDeleteMessageCommand.mock.calls.find(
        ([args]: { ReceiptHandle?: string }[]) =>
          args.ReceiptHandle === "receipt-001",
      );
      expect(deleteCallArgs).toBeDefined();
    });

    it("does NOT delete the message when the processor throws (retry path)", async () => {
      const failing = makeProcessor(
        "email",
        vi.fn().mockRejectedValue(new Error("SES down")),
      );
      factory.resolveByType.mockReturnValue(failing);

      await service.processMessage(QUEUE_URL, sqsMessage());

      const deleteCalls = sendMock.mock.calls.filter(
        ([cmd]) => cmd instanceof DeleteMessageCommand,
      );
      expect(deleteCalls).toHaveLength(0);
    });

    it("DELETES the message when the processor throws a NonRetryableError (no retry)", async () => {
      const failing = makeProcessor(
        "email",
        vi
          .fn()
          .mockRejectedValue(new NonRetryableError("bad recipient config")),
      );
      factory.resolveByType.mockReturnValue(failing);
      sendMock.mockResolvedValue({});

      await service.processMessage(QUEUE_URL, sqsMessage());

      const deleteCalls = sendMock.mock.calls.filter(
        ([cmd]) => cmd instanceof DeleteMessageCommand,
      );
      expect(deleteCalls).toHaveLength(1);
    });

    it("Slack-alerts on a NonRetryableError (permanent config failure), non-PII", async () => {
      factory.resolveByType.mockReturnValue(
        makeProcessor(
          "webhook",
          vi.fn().mockRejectedValue(new NonRetryableError("missing dest")),
        ),
      );
      sendMock.mockResolvedValue({});

      await service.processMessage(
        QUEUE_URL,
        sqsMessage({
          processorType: "webhook",
          referenceCode: "JPP-20260604-9JZRZC",
          values: { applicant: { email: "citizen@example.com" } },
        }),
      );

      expect(slackNotify).toHaveBeenCalledTimes(1);
      const msg = slackNotify.mock.calls[0][0] as string;
      expect(msg).toContain("form=form-1");
      expect(msg).toContain("reference=JPP-20260604-9JZRZC");
      expect(msg).toContain("processor=webhook");
      expect(msg).toContain("not retried");
      // config failures delete the message — the remediation must NOT tell the
      // operator to redrive (there is nothing in the DLQ).
      expect(msg).toContain("nothing to redrive");
      expect(msg).not.toContain("redrive the DLQ");
      // env (from the queue URL) + processor index disambiguate the alert
      expect(msg).toContain("env=sandbox");
      expect(msg).toContain("index=0");
      // no applicant PII leaks into the alert
      expect(msg).not.toContain("citizen@example.com");
    });

    it("Slack-alerts when a retryable failure hits the terminal attempt (about to DLQ)", async () => {
      factory.resolveByType.mockReturnValue(
        makeProcessor(
          "webhook",
          vi.fn().mockRejectedValue(new Error("CaMS 500")),
        ),
      );

      await service.processMessage(
        QUEUE_URL,
        sqsMessage({ processorType: "webhook" }, "3"), // receiveCount = maxReceiveCount
      );

      expect(slackNotify).toHaveBeenCalledTimes(1);
      expect(slackNotify.mock.calls[0][0]).toContain("routed to the DLQ");
      // still not deleted — SQS redrive moves it to the DLQ
      expect(
        sendMock.mock.calls.filter(
          ([cmd]) => cmd instanceof DeleteMessageCommand,
        ),
      ).toHaveLength(0);
    });

    // A missing MDA destination retries, then dead-letters: staff hear of it.
    it("Slack-alerts when a v2 form's CAMS connector hits the terminal attempt (#77)", async () => {
      factory.resolveByType.mockReturnValue(
        makeProcessor(
          "cams",
          vi.fn().mockRejectedValue(new Error("no MDA destination")),
        ),
      );

      await service.processMessage(
        QUEUE_URL,
        sqsMessage({ processorType: "cams" }, "3"),
      );

      expect(slackNotify).toHaveBeenCalledTimes(1);
      expect(slackNotify.mock.calls[0][0]).toContain("processor=cams");
    });

    it("does NOT alert on a non-final retryable attempt", async () => {
      factory.resolveByType.mockReturnValue(
        makeProcessor(
          "webhook",
          vi.fn().mockRejectedValue(new Error("CaMS 500")),
        ),
      );

      await service.processMessage(
        QUEUE_URL,
        sqsMessage({ processorType: "webhook" }, "1"), // 1 < maxReceiveCount
      );

      expect(slackNotify).not.toHaveBeenCalled();
    });

    it("does NOT alert a terminally-failing SMOKE submission's webhook (#3795)", async () => {
      factory.resolveByType.mockReturnValue(
        makeProcessor(
          "webhook",
          vi.fn().mockRejectedValue(new Error("CaMS 500")),
        ),
      );

      await service.processMessage(
        QUEUE_URL,
        // terminal attempt, but a smoke/E2E submission — ADR 0087 says it pages
        // no operator (the failure is still logged + reddens the E2E job).
        sqsMessage({ processorType: "webhook", isSmokeSubmission: true }, "3"),
      );

      expect(slackNotify).not.toHaveBeenCalled();
      // Still dead-letters exactly as a real terminal failure would — not deleted.
      expect(
        sendMock.mock.calls.filter(
          ([cmd]) => cmd instanceof DeleteMessageCommand,
        ),
      ).toHaveLength(0);
    });

    /** An email message whose single processor sends to `recipientField`. */
    function emailMessage(recipientField: string, receiveCount = "3") {
      return sqsMessage(
        {
          processorType: "email",
          processors: [{ type: "email", config: { recipientField } }],
        },
        receiveCount,
      );
    }

    it("Slack-alerts when an MDA (config.*) email hits the terminal attempt (#2302)", async () => {
      factory.resolveByType.mockReturnValue(
        makeProcessor(
          "email",
          vi.fn().mockRejectedValue(new Error("Illegal address")),
        ),
      );

      await service.processMessage(QUEUE_URL, emailMessage("config.mdaEmail"));

      expect(slackNotify).toHaveBeenCalledTimes(1);
      const msg = slackNotify.mock.calls[0][0] as string;
      expect(msg).toContain("processor=email");
      expect(msg).toContain("recipient=config");
      expect(msg).toContain("routed to the DLQ");
      // unchanged: not deleted, so SQS redrive still moves it to the DLQ
      expect(
        sendMock.mock.calls.filter(
          ([cmd]) => cmd instanceof DeleteMessageCommand,
        ),
      ).toHaveLength(0);
    });

    it("Slack-alerts when a catchment email fails permanently (config error)", async () => {
      factory.resolveByType.mockReturnValue(
        makeProcessor(
          "email",
          vi
            .fn()
            .mockRejectedValue(
              new NonRetryableError("Could not resolve recipient"),
            ),
        ),
      );
      sendMock.mockResolvedValue({});

      await service.processMessage(
        QUEUE_URL,
        emailMessage("catchment.environmentalHealth", "1"),
      );

      expect(slackNotify).toHaveBeenCalledTimes(1);
      const msg = slackNotify.mock.calls[0][0] as string;
      expect(msg).toContain("recipient=catchment");
      expect(msg).toContain("not retried");
    });

    it("Slack-alerts when an email to a fixed staff address fails at the terminal attempt", async () => {
      factory.resolveByType.mockReturnValue(
        makeProcessor(
          "email",
          vi.fn().mockRejectedValue(new Error("SES down")),
        ),
      );

      await service.processMessage(QUEUE_URL, emailMessage("staff@gov.bb"));

      expect(slackNotify).toHaveBeenCalledTimes(1);
      expect(slackNotify.mock.calls[0][0]).toContain("recipient=literal");
    });

    it("does NOT alert when the citizen's own confirmation email fails", async () => {
      factory.resolveByType.mockReturnValue(
        makeProcessor(
          "email",
          vi.fn().mockRejectedValue(new Error("SES down")),
        ),
      );

      await service.processMessage(
        QUEUE_URL,
        emailMessage("applicant.applicant-email"),
      );

      expect(slackNotify).not.toHaveBeenCalled();
    });

    // A v2 entry (#22) names its kind by its `recipient`, not a recipientField.
    it.each([
      [{ answer: "applicant-email" }, null],
      [{ context: "departmentEmail" }, "recipient=config"],
      [{ contact: "email" }, "recipient=contact"],
      ["staff@gov.bb", "recipient=literal"],
    ])(
      "alerts a failed v2 email to %j as v1 does its kind",
      async (recipient, alert) => {
        factory.resolveByType.mockReturnValue(
          makeProcessor(
            "email",
            vi.fn().mockRejectedValue(new Error("SES down")),
          ),
        );

        await service.processMessage(
          QUEUE_URL,
          sqsMessage(
            {
              processorType: "email",
              processors: [
                { type: "email", config: { recipient } },
              ] as unknown as SubmissionSqsMessage["processors"],
              meta: {
                ...BASE_MSG.meta,
                schemaVersion: 2,
                pinnedFormVersion: null,
                formSchemaVersion: 2,
              },
            },
            "3",
          ),
        );

        if (alert === null) expect(slackNotify).not.toHaveBeenCalled();
        else expect(slackNotify.mock.calls[0][0]).toContain(alert);
      },
    );

    it("does NOT alert on a non-final attempt of an MDA email", async () => {
      factory.resolveByType.mockReturnValue(
        makeProcessor(
          "email",
          vi.fn().mockRejectedValue(new Error("SES down")),
        ),
      );

      await service.processMessage(
        QUEUE_URL,
        emailMessage("config.mdaEmail", "1"),
      );

      expect(slackNotify).not.toHaveBeenCalled();
    });

    it("does NOT alert for a processor that is neither webhook nor email", async () => {
      factory.resolveByType.mockReturnValue(
        makeProcessor(
          "spreadsheet",
          vi.fn().mockRejectedValue(new Error("Sheets down")),
        ),
      );

      await service.processMessage(
        QUEUE_URL,
        sqsMessage({ processorType: "spreadsheet" }, "3"),
      );

      expect(slackNotify).not.toHaveBeenCalled();
    });

    it("still deletes a NonRetryable message even if the alert notifier throws", async () => {
      slackNotify.mockRejectedValue(new Error("slack exploded"));
      factory.resolveByType.mockReturnValue(
        makeProcessor(
          "webhook",
          vi.fn().mockRejectedValue(new NonRetryableError("bad config")),
        ),
      );
      sendMock.mockResolvedValue({});

      await service.processMessage(
        QUEUE_URL,
        sqsMessage({ processorType: "webhook" }),
      );

      expect(
        sendMock.mock.calls.filter(
          ([cmd]) => cmd instanceof DeleteMessageCommand,
        ),
      ).toHaveLength(1);
    });

    it("deletes malformed JSON messages immediately without calling the processor", async () => {
      factory.resolveByType.mockReturnValue(makeProcessor());
      sendMock.mockResolvedValue({});

      const malformed: Message = {
        MessageId: "bad",
        ReceiptHandle: "bad-receipt",
        Body: "not-json{{",
        Attributes: { ApproximateReceiveCount: "1" },
      };

      await service.processMessage(QUEUE_URL, malformed);

      expect(factory.resolveByType).not.toHaveBeenCalled();
      const deleteCallArgs = MockedDeleteMessageCommand.mock.calls.find(
        ([args]: { ReceiptHandle?: string }[]) =>
          args.ReceiptHandle === "bad-receipt",
      );
      expect(deleteCallArgs).toBeDefined();
    });

    it("deletes a message whose `values` is not a plain object (defensive shape guard)", async () => {
      factory.resolveByType.mockReturnValue(makeProcessor());
      sendMock.mockResolvedValue({});

      const malformed: Message = {
        MessageId: "bad-shape",
        ReceiptHandle: "bad-shape-receipt",
        Body: JSON.stringify({
          processorType: "email",
          submissionId: "s",
          formId: "f",
          formVersion: "1",
          idempotencyKey: "i",
          values: "not-an-object",
          meta: {},
          processors: [],
        }),
        Attributes: { ApproximateReceiveCount: "1" },
      };

      await service.processMessage(QUEUE_URL, malformed);

      expect(factory.resolveByType).not.toHaveBeenCalled();
      const deleteCallArgs = MockedDeleteMessageCommand.mock.calls.find(
        ([args]: { ReceiptHandle?: string }[]) =>
          args.ReceiptHandle === "bad-shape-receipt",
      );
      expect(deleteCallArgs).toBeDefined();
    });

    it("deletes a message whose `values` is null (null guard branch)", async () => {
      // Branch: `payload.values === null`
      factory.resolveByType.mockReturnValue(makeProcessor());
      sendMock.mockResolvedValue({});

      const malformed: Message = {
        MessageId: "null-values",
        ReceiptHandle: "null-values-receipt",
        Body: JSON.stringify({
          processorType: "email",
          submissionId: "s",
          formId: "f",
          formVersion: "1",
          idempotencyKey: "i",
          values: null,
          meta: {},
          processors: [],
        }),
        Attributes: { ApproximateReceiveCount: "1" },
      };

      await service.processMessage(QUEUE_URL, malformed);

      expect(factory.resolveByType).not.toHaveBeenCalled();
      const deleteCallArgs = MockedDeleteMessageCommand.mock.calls.find(
        ([args]: { ReceiptHandle?: string }[]) =>
          args.ReceiptHandle === "null-values-receipt",
      );
      expect(deleteCallArgs).toBeDefined();
    });

    it("deletes a message whose `values` is an array (array guard branch)", async () => {
      // Branch: `Array.isArray(payload.values)`
      factory.resolveByType.mockReturnValue(makeProcessor());
      sendMock.mockResolvedValue({});

      const malformed: Message = {
        MessageId: "array-values",
        ReceiptHandle: "array-values-receipt",
        Body: JSON.stringify({
          processorType: "email",
          submissionId: "s",
          formId: "f",
          formVersion: "1",
          idempotencyKey: "i",
          values: [{ field: "val" }],
          meta: {},
          processors: [],
        }),
        Attributes: { ApproximateReceiveCount: "1" },
      };

      await service.processMessage(QUEUE_URL, malformed);

      expect(factory.resolveByType).not.toHaveBeenCalled();
      const deleteCallArgs = MockedDeleteMessageCommand.mock.calls.find(
        ([args]: { ReceiptHandle?: string }[]) =>
          args.ReceiptHandle === "array-values-receipt",
      );
      expect(deleteCallArgs).toBeDefined();
    });

    // #224: a missing handler retries, then dead-letters, so it can be
    // redriven once the handler is back.
    it("leaves a message with no registered handler for SQS to retry, with no alert before the final attempt", async () => {
      factory.resolveByType.mockReturnValue(undefined);
      sendMock.mockResolvedValue({});

      await service.processMessage(
        QUEUE_URL,
        sqsMessage({ processorType: "unknown" }),
      );

      const deleteCalls = sendMock.mock.calls.filter(
        ([cmd]) => cmd instanceof DeleteMessageCommand,
      );
      expect(deleteCalls).toHaveLength(0);
      expect(slackNotify).not.toHaveBeenCalled();
    });

    it("Slack-alerts when a message with no registered handler hits the terminal attempt, whatever its type, non-PII (#224)", async () => {
      factory.resolveByType.mockReturnValue(undefined);
      sendMock.mockResolvedValue({});

      await service.processMessage(
        QUEUE_URL,
        sqsMessage(
          {
            processorType: "spreadsheet",
            referenceCode: "JPP-20260604-9JZRZC",
            values: { applicant: { email: "citizen@example.com" } },
          },
          "3",
        ),
      );

      expect(slackNotify).toHaveBeenCalledTimes(1);
      const msg = slackNotify.mock.calls[0][0] as string;
      expect(msg).toContain("processor=spreadsheet");
      expect(msg).toContain("reference=JPP-20260604-9JZRZC");
      expect(msg).toContain("error=NoHandlerError");
      expect(msg).toContain("routed to the DLQ");
      expect(msg).not.toContain("citizen@example.com");
      expect(
        sendMock.mock.calls.filter(
          ([cmd]) => cmd instanceof DeleteMessageCommand,
        ),
      ).toHaveLength(0);
    });

    it("does NOT alert a SMOKE submission's message with no registered handler, even at the terminal attempt (#224)", async () => {
      factory.resolveByType.mockReturnValue(undefined);

      await service.processMessage(
        QUEUE_URL,
        sqsMessage({ processorType: "webhook", isSmokeSubmission: true }, "3"),
      );

      expect(slackNotify).not.toHaveBeenCalled();
    });

    it("Slack-alerts the citizen's confirmation email when no handler is registered for email (#224)", async () => {
      factory.resolveByType.mockReturnValue(undefined);

      await service.processMessage(
        QUEUE_URL,
        emailMessage("applicant.applicant-email"),
      );

      expect(slackNotify).toHaveBeenCalledTimes(1);
      expect(slackNotify.mock.calls[0][0]).toContain("recipient=submitted");
    });

    it("defaults receiveCount to 1 when Attributes are absent", async () => {
      // Branch: `message.Attributes?.[...] ?? "1"` — the ?? "1" fallback
      const processor = makeProcessor();
      factory.resolveByType.mockReturnValue(processor);
      sendMock.mockResolvedValue({});

      const msgWithoutAttrs: Message = {
        MessageId: "no-attrs",
        ReceiptHandle: "no-attrs-receipt",
        Body: JSON.stringify(BASE_MSG),
        // No Attributes field at all
      };

      await service.processMessage(QUEUE_URL, msgWithoutAttrs);

      // Should have processed normally (receiveCount defaulted to 1, no warning)
      expect(processor.process).toHaveBeenCalledTimes(1);
    });

    it("logs a warning on retry attempts (receiveCount > 1)", async () => {
      const processor = makeProcessor();
      factory.resolveByType.mockReturnValue(processor);
      sendMock.mockResolvedValue({});

      const warnSpy = vi
        .spyOn((service as any).logger, "warn")
        .mockImplementation(() => {});

      await service.processMessage(QUEUE_URL, sqsMessage({}, "3"));

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("Retry attempt #3"),
      );
    });

    it("passes the processorIndex from the message onto the reconstructed event", async () => {
      const processor = makeProcessor();
      factory.resolveByType.mockReturnValue(processor);
      sendMock.mockResolvedValue({});

      await service.processMessage(
        QUEUE_URL,
        sqsMessage({
          processorIndex: 1,
          processors: [
            { type: "email", config: { recipientField: "test@gov.bb" } },
            { type: "email", config: { recipientField: "test@gov.bb" } },
          ],
        }),
      );

      const event = (processor.process as Mock).mock.calls[0][0];
      expect(event.processorIndex).toBe(1);
    });

    it("deletes a message missing processorIndex without invoking the processor (drained-queue guard)", async () => {
      factory.resolveByType.mockReturnValue(makeProcessor());
      sendMock.mockResolvedValue({});

      await service.processMessage(
        QUEUE_URL,
        sqsMessage({ processorIndex: undefined }),
      );

      expect(factory.resolveByType).not.toHaveBeenCalled();
      const deleteCallArgs = MockedDeleteMessageCommand.mock.calls.find(
        ([args]: { ReceiptHandle?: string }[]) =>
          args.ReceiptHandle === "receipt-001",
      );
      expect(deleteCallArgs).toBeDefined();
    });

    it("deletes a message missing the processors array without throwing (corrupted-body guard)", async () => {
      factory.resolveByType.mockReturnValue(makeProcessor());
      sendMock.mockResolvedValue({});

      const corrupted: Message = {
        MessageId: "no-processors",
        ReceiptHandle: "no-processors-receipt",
        Body: JSON.stringify({
          processorType: "email",
          processorIndex: 0,
          submissionId: "s",
          formId: "f",
          formVersion: "1",
          idempotencyKey: "i",
          values: {},
          meta: {},
          // processors omitted entirely
        }),
        Attributes: { ApproximateReceiveCount: "1" },
      };

      await expect(
        service.processMessage(QUEUE_URL, corrupted),
      ).resolves.toBeUndefined();

      expect(factory.resolveByType).not.toHaveBeenCalled();
      const deleteCallArgs = MockedDeleteMessageCommand.mock.calls.find(
        ([args]: { ReceiptHandle?: string }[]) =>
          args.ReceiptHandle === "no-processors-receipt",
      );
      expect(deleteCallArgs).toBeDefined();
    });

    it("deletes a message whose processorIndex is out of range without invoking the processor", async () => {
      factory.resolveByType.mockReturnValue(makeProcessor());
      sendMock.mockResolvedValue({});

      await service.processMessage(
        QUEUE_URL,
        sqsMessage({
          processorIndex: 5,
          processors: [
            { type: "email", config: { recipientField: "test@gov.bb" } },
          ],
        }),
      );

      expect(factory.resolveByType).not.toHaveBeenCalled();
      const deleteCallArgs = MockedDeleteMessageCommand.mock.calls.find(
        ([args]: { ReceiptHandle?: string }[]) =>
          args.ReceiptHandle === "receipt-001",
      );
      expect(deleteCallArgs).toBeDefined();
    });

    it("reconstructs the full SubmissionCreatedEvent from the message", async () => {
      const processor = makeProcessor();
      factory.resolveByType.mockReturnValue(processor);
      sendMock.mockResolvedValue({});

      const msg = sqsMessage({
        values: { "step-1": { field: "value" } },
        formVersion: "2.0.0",
      });

      await service.processMessage(QUEUE_URL, msg);

      const event = (processor.process as Mock).mock.calls[0][0];
      expect(event.values).toEqual({ "step-1": { field: "value" } });
      expect(event.formVersion).toBe("2.0.0");
      expect(event.idempotencyKey).toBe("idem-001");
    });

    it("passes referenceCode from the message onto the reconstructed event", async () => {
      const processor = makeProcessor();
      factory.resolveByType.mockReturnValue(processor);
      sendMock.mockResolvedValue({});

      await service.processMessage(
        QUEUE_URL,
        sqsMessage({ referenceCode: "JPP-20260604-130732-9JZRZC" }),
      );

      const event = (processor.process as Mock).mock.calls[0][0];
      expect(event.referenceCode).toBe("JPP-20260604-130732-9JZRZC");
    });

    it("falls back referenceCode to submissionId when absent (legacy message)", async () => {
      // Messages enqueued before the referenceCode field was added omit it.
      // The consumer must fall back to submissionId so downstream handlers
      // still have a usable reference string.
      const processor = makeProcessor();
      factory.resolveByType.mockReturnValue(processor);
      sendMock.mockResolvedValue({});

      const legacyBody: Omit<SubmissionSqsMessage, "referenceCode"> = {
        submissionId: "sub-legacy-001",
        processorType: "email",
        processorIndex: 0,
        formId: "form-1",
        formVersion: "1.0.0",
        idempotencyKey: "idem-legacy",
        values: {},
        processors: [
          { type: "email", config: { recipientField: "test@gov.bb" } },
        ],
        meta: {
          schemaVersion: 1,
          pinnedFormVersion: "1.0.0",
          draftId: null,
          activeStepIds: [],
          hiddenStepIds: [],
          activeFieldIds: {},
          hiddenFieldIds: {},
          visitedPages: [],
          submittedAt: "2026-01-01T00:00:00.000Z",
        },
        enqueuedAt: "2026-01-01T00:00:00.000Z",
      };

      const legacyMsg: Message = {
        MessageId: "msg-legacy",
        ReceiptHandle: "receipt-legacy",
        Body: JSON.stringify(legacyBody),
        Attributes: { ApproximateReceiveCount: "1" },
      };

      await service.processMessage(QUEUE_URL, legacyMsg);

      const event = (processor.process as Mock).mock.calls[0][0];
      expect(event.referenceCode).toBe("sub-legacy-001");
    });

    it("carries resolvedCatchment from the message onto the processed event", async () => {
      const processor = makeProcessor();
      factory.resolveByType.mockReturnValue(processor);
      sendMock.mockResolvedValue({});

      const resolvedCatchment = {
        polyclinic: "P",
        programmeCode: "C",
        mdaEmail: "e@x.bb",
      };

      await service.processMessage(
        QUEUE_URL,
        sqsMessage({ resolvedCatchment }),
      );

      const event = (processor.process as Mock).mock.calls[0][0];
      expect(event.resolvedCatchment).toEqual(resolvedCatchment);
    });
  });

  // ── lifecycle ───────────────────────────────────────────────────────────

  describe("onApplicationBootstrap", () => {
    it("does not start polling when SQS is disabled", () => {
      const disabledService = new SqsConsumerService(
        makeConfig(false) as any,
        factory as any,
        makeSlack(),
      );
      const pollSpy = vi.spyOn(disabledService as any, "pollQueue");

      disabledService.onApplicationBootstrap();

      expect(pollSpy).not.toHaveBeenCalled();
    });

    it("starts a single polling loop for the shared queue when enabled", () => {
      const pollSpy = vi
        .spyOn(service as any, "pollQueue")
        .mockResolvedValue(undefined);

      service.onApplicationBootstrap();

      expect(pollSpy).toHaveBeenCalledTimes(1);
      expect(pollSpy).toHaveBeenCalledWith(QUEUE_URL);
    });
  });

  describe("pollQueue (internal loop, line 60-83)", () => {
    it("exits immediately when running is false", async () => {
      (service as any).running = false;
      await (service as any).pollQueue(QUEUE_URL);
      expect(sendMock).not.toHaveBeenCalled();
    });

    it("continues polling loop on empty response (no messages branch)", async () => {
      let iterations = 0;
      sendMock.mockImplementation(async () => {
        iterations++;
        (service as any).running = false;
        return { Messages: [] };
      });

      (service as any).running = true;
      await (service as any).pollQueue(QUEUE_URL);

      expect(iterations).toBe(1);
    });

    it("processes messages when they arrive in the poll response", async () => {
      factory.resolveByType.mockReturnValue(makeProcessor());
      let receiveCount = 0;

      sendMock.mockImplementation(async (cmd: any) => {
        if (cmd instanceof ReceiveMessageCommand) {
          receiveCount++;
          // First receive delivers a message (running still true → it is
          // processed); second receive stops the loop.
          if (receiveCount === 1) return { Messages: [sqsMessage()] };
          (service as any).running = false;
          return { Messages: [] };
        }
        return {}; // DeleteMessageCommand response
      });

      (service as any).running = true;
      await (service as any).pollQueue(QUEUE_URL);

      expect(factory.resolveByType).toHaveBeenCalled();
    });

    it("backs off with sleep on poll error (catch branch + sleep)", async () => {
      const sleepSpy = vi
        .spyOn(service as any, "sleep")
        .mockResolvedValue(undefined);

      let callCount = 0;
      sendMock.mockImplementation(async () => {
        callCount++;
        if (callCount === 1) throw new Error("SQS connection refused");
        // Second call: stop the loop
        (service as any).running = false;
        return { Messages: [] };
      });

      (service as any).running = true;
      await (service as any).pollQueue(QUEUE_URL);

      expect(sleepSpy).toHaveBeenCalledWith(5_000);
    });
  });

  describe("onApplicationShutdown", () => {
    it("sets running to false to stop polling loops", async () => {
      // Mock pollQueue so onApplicationBootstrap does not start a real loop
      // (which would create a dangling sleep timer and leak the worker process).
      vi.spyOn(service as any, "pollQueue").mockResolvedValue(undefined);

      service.onApplicationBootstrap();
      await service.onApplicationShutdown();

      expect((service as any).running).toBe(false);
    });

    it("awaits the in-flight poll loop before resolving (drain)", async () => {
      // A deferred loop we control: shutdown must not resolve until it settles.
      let finishLoop!: () => void;
      const loopPromise = new Promise<void>((resolve) => {
        finishLoop = resolve;
      });
      vi.spyOn(service as any, "pollQueue").mockReturnValue(loopPromise);

      service.onApplicationBootstrap();

      let shutdownResolved = false;
      const shutdown = service.onApplicationShutdown().then(() => {
        shutdownResolved = true;
      });

      // Give microtasks a chance to run — shutdown should still be draining.
      await Promise.resolve();
      expect(shutdownResolved).toBe(false);

      // In-flight iteration completes → shutdown drains and resolves.
      finishLoop();
      await shutdown;
      expect(shutdownResolved).toBe(true);
    });

    it("destroys the SQS client on shutdown", async () => {
      vi.spyOn(service as any, "pollQueue").mockResolvedValue(undefined);
      const destroySpy = vi.spyOn((service as any).client, "destroy");

      service.onApplicationBootstrap();
      await service.onApplicationShutdown();

      expect(destroySpy).toHaveBeenCalledTimes(1);
    });

    it("resolves even if the poll loop never settles (drain bounded by timeout)", async () => {
      vi.useFakeTimers();
      try {
        // A loop that never resolves — the timeout must win so shutdown still returns.
        vi.spyOn(service as any, "pollQueue").mockReturnValue(
          new Promise<void>(() => {}),
        );
        const warnSpy = vi
          .spyOn((service as any).logger, "warn")
          .mockImplementation(() => {});

        service.onApplicationBootstrap();

        const shutdown = service.onApplicationShutdown();
        // Advance past the drain timeout so the bounding timer fires.
        await vi.advanceTimersByTimeAsync(30_000);
        await shutdown;

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining("drain timed out"),
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not process a batch received after shutdown was requested", async () => {
      // receive returns a message, but running is already false by the time the
      // batch arrives — the loop must break without processing (left for redelivery).
      factory.resolveByType.mockReturnValue(makeProcessor());
      sendMock.mockImplementation(async () => {
        (service as any).running = false;
        return { Messages: [sqsMessage()] };
      });

      (service as any).running = true;
      await (service as any).pollQueue(QUEUE_URL);

      expect(factory.resolveByType).not.toHaveBeenCalled();
      const deleteCalls = sendMock.mock.calls.filter(
        ([cmd]) => cmd instanceof DeleteMessageCommand,
      );
      expect(deleteCalls).toHaveLength(0);
    });
  });
});
