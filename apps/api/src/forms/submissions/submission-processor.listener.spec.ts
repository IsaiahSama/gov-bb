import type { Mock, Mocked } from "vitest";
import { Logger } from "@nestjs/common";
import { SubmissionProcessorListener } from "./submission-processor.listener";
import { ProcessorFactory } from "./processors/processor-factory.service";
import { CamsProcessor } from "./processors/cams.processor";
import type { ISubmissionProcessor } from "./processors/submission-processor.interface";
import type { SqsProducerService } from "./sqs/sqs-producer.service";
import type { SubmissionCreatedEvent } from "./submissions.types";
import { type Processor, v2 } from "@govtech-bb/form-types";
import type { PlacedForm } from "@govtech-bb/form-runtime";
import { ExpressionsService } from "@/expressions/expressions.service";
import type { FormDefinitionsService } from "@/forms/form-definitions/form-definitions.service";
import { submitV2 } from "@/forms/form-definitions/__fixtures__/v2-submission";

/* Default expressions stub — resolveProcessors is a pass-through */
const expressions = {
  resolveConfig: vi.fn((cfg: Record<string, unknown>) => cfg),
  resolveProcessors: vi.fn(
    (processors: Array<{ type: string; config: Record<string, unknown> }>) =>
      processors,
  ),
} as unknown as ExpressionsService;

/* Fixtures */

const EVENT: SubmissionCreatedEvent = {
  submissionId: "sub-1",
  referenceCode: "TST-20260604-130732-000001",
  formId: "form-1",
  formVersion: "1.0.0",
  idempotencyKey: "key-1",
  processors: [],
  values: {},
  meta: {
    schemaVersion: 1,
    pinnedFormVersion: "1.0.0",
    draftId: "draft-1",
    activeStepIds: [],
    hiddenStepIds: [],
    activeFieldIds: {},
    hiddenFieldIds: {},
    visitedPages: [],
    submittedAt: "2026-04-01T00:00:00.000Z",
  },
};

/** Build an event whose frozen processors[] snapshot drives per-entry dispatch. */
function eventWith(processors: Processor[]): SubmissionCreatedEvent {
  return { ...EVENT, processors };
}

/** A minimal processors[] entry of the given type — config shape is irrelevant
 *  to dispatch (handlers read it, the listener only routes by type). */
function entry(type: string): Processor {
  return { type, config: {} } as unknown as Processor;
}

function makeProcessor(
  type: string,
  gates = false,
  process: Mock = vi.fn().mockResolvedValue({ kind: "completed" }),
): ISubmissionProcessor {
  return {
    type,
    gatesPipeline: gates,
    process,
  } as unknown as ISubmissionProcessor;
}

/** Factory that resolves handlers positionally by type (the new dispatch grain). */
function makeFactory(handlers: ISubmissionProcessor[]): ProcessorFactory {
  const registry = new Map<string, ISubmissionProcessor>(
    handlers.map((h) => [h.type, h]),
  );
  return {
    resolveByType: vi.fn((type: string) => registry.get(type)),
  } as unknown as ProcessorFactory;
}

function makeProducer(): Mocked<SqsProducerService> {
  return { enqueue: vi.fn().mockResolvedValue(undefined) } as any;
}

function makeSqsConfig(enabled: boolean) {
  return {
    enabled,
    queueUrl: "https://sqs.example/123/modular-forms-submissions-sandbox",
  };
}

function makeSlack(): { notify: Mock } {
  return { notify: vi.fn().mockResolvedValue(undefined) };
}

function makeRepo(): { markProcessorsFailed: Mock } {
  return { markProcessorsFailed: vi.fn().mockResolvedValue(undefined) };
}

function makeListener(
  factory: ProcessorFactory,
  producer: Mocked<SqsProducerService>,
  sqsEnabled: boolean,
  exprs: ExpressionsService = expressions,
  repo: { markProcessorsFailed: Mock } = makeRepo(),
  slack: { notify: Mock } = makeSlack(),
): SubmissionProcessorListener {
  return new SubmissionProcessorListener(
    factory,
    producer,
    makeSqsConfig(sqsEnabled) as any,
    exprs,
    repo as any,
    definitions,
    slack as any,
  );
}

/** A v2 form whose processors read an answer, a hidden answer and a fee. */
const feeForm = {
  schemaVersion: 2,
  id: "fees",
  title: "Fees",
  mode: "application",
  locale: "en-GB",
  timeZone: "America/Barbados",
  settings: { visibility: "public", hiddenAnswers: "retain" },
  steps: [
    {
      id: "about",
      role: "questions",
      title: "About",
      elements: [
        { type: "question", id: "name", label: "Name", kind: "text" },
        {
          type: "question",
          id: "band",
          label: "Band",
          kind: "choice",
          options: ["a", "b"].map((value) => ({
            id: value,
            label: value,
            value,
          })),
          config: { selection: "single", presentation: "radio" },
        },
        {
          type: "question",
          id: "hidden",
          label: "Hidden",
          kind: "text",
          visible: false,
        },
      ],
    },
    { id: "check-your-answers", role: "review", title: "Check", elements: [] },
  ],
  logic: [
    {
      id: "band-b-inbox",
      when: { op: "selected", question: "band", option: "b" },
      actions: [{ type: "setValue", target: "inbox", value: "b@mes.gov.bb" }],
    },
    {
      id: "band-a-own-inbox",
      when: { op: "selected", question: "band", option: "a" },
      actions: [
        {
          type: "setValue",
          target: "set-inbox",
          value: { op: "concat", args: [{ answer: "name" }, "@mes.gov.bb"] },
        },
      ],
    },
  ],
  calculated: [
    {
      id: "fee",
      valueType: "number",
      expression: {
        op: "lookup",
        args: [{ answer: "band" }],
        entries: [{ key: "a", value: 10 }],
        fallback: 25,
      },
    },
    // A unit's inbox, picked by band, which the rule above sets for "b".
    {
      id: "inbox",
      valueType: "string",
      expression: {
        op: "lookup",
        args: [{ answer: "band" }],
        entries: [{ key: "a", value: "a@mes.gov.bb" }],
        fallback: "other@mes.gov.bb",
      },
    },
    // Addresses an applicant chooses, which the definition check refuses
    // (#240): one by its expression, one by the rule above.
    {
      id: "own-inbox",
      valueType: "string",
      expression: { op: "concat", args: [{ answer: "name" }, "@mes.gov.bb"] },
    },
    { id: "set-inbox", valueType: "string", expression: "unit@mes.gov.bb" },
  ],
} as unknown as PlacedForm;

const definitions = {
  findV2ByFormId: async () => ({ definition: feeForm }),
} as unknown as FormDefinitionsService;

/* Tests — SQS disabled (direct execution path) */

describe("SubmissionProcessorListener — SQS disabled", () => {
  it("runs each non-gating entry directly, tagged with its processorIndex", async () => {
    const email = makeProcessor("email");
    const listener = makeListener(makeFactory([email]), makeProducer(), false);

    await listener.handleSubmissionCreated(eventWith([entry("email")]));

    expect(email.process).toHaveBeenCalledTimes(1);
    expect(email.process).toHaveBeenCalledWith(
      expect.objectContaining({ submissionId: "sub-1", processorIndex: 0 }),
    );
  });

  it("dispatches each same-type entry with its own positional index", async () => {
    const email = makeProcessor("email");
    const listener = makeListener(makeFactory([email]), makeProducer(), false);

    await listener.handleSubmissionCreated(
      eventWith([entry("email"), entry("email")]),
    );

    expect(email.process).toHaveBeenCalledTimes(2);
    const indices = (email.process as Mock).mock.calls.map(
      ([e]) => e.processorIndex,
    );
    expect(indices).toEqual([0, 1]);
  });

  it("skips gating entries on the direct path", async () => {
    const payment = makeProcessor("payment", true);
    const listener = makeListener(
      makeFactory([payment]),
      makeProducer(),
      false,
    );

    await listener.handleSubmissionCreated(eventWith([entry("payment")]));

    expect(payment.process).not.toHaveBeenCalled();
  });

  it("records an entry whose type has no registered handler failed, preserving sibling indices (#224)", async () => {
    const email = makeProcessor("email");
    const repo = makeRepo();
    const listener = makeListener(
      makeFactory([email]),
      makeProducer(),
      false,
      expressions,
      repo,
    );

    await listener.handleSubmissionCreated(
      eventWith([entry("ghost"), entry("email")]),
    );

    // "ghost" has no handler; "email" is at snapshot index 1 and must keep it.
    expect(email.process).toHaveBeenCalledTimes(1);
    expect(email.process).toHaveBeenCalledWith(
      expect.objectContaining({ processorIndex: 1 }),
    );
    expect(repo.markProcessorsFailed).toHaveBeenCalledWith("sub-1", [0]);
  });

  it("continues running subsequent entries when one fails", async () => {
    const failing = makeProcessor(
      "email",
      false,
      vi.fn().mockRejectedValue(new Error("smtp down")),
    );
    const succeeding = makeProcessor("spreadsheet");
    const listener = makeListener(
      makeFactory([failing, succeeding]),
      makeProducer(),
      false,
    );

    await listener.handleSubmissionCreated(
      eventWith([entry("email"), entry("spreadsheet")]),
    );

    expect(failing.process).toHaveBeenCalledTimes(1);
    expect(succeeding.process).toHaveBeenCalledTimes(1);
  });

  it("does not call the SQS producer when SQS is disabled", async () => {
    const producer = makeProducer();
    const listener = makeListener(
      makeFactory([makeProcessor("email")]),
      producer,
      false,
    );

    await listener.handleSubmissionCreated(eventWith([entry("email")]));

    expect(producer.enqueue).not.toHaveBeenCalled();
  });
});

/* Tests — SQS enabled (enqueue path) */

describe("SubmissionProcessorListener — SQS enabled", () => {
  it("enqueues each non-gating entry with its type and positional index", async () => {
    const email = makeProcessor("email");
    const spreadsheet = makeProcessor("spreadsheet");
    const producer = makeProducer();
    const listener = makeListener(
      makeFactory([email, spreadsheet]),
      producer,
      true,
    );

    await listener.handleSubmissionCreated(
      eventWith([entry("email"), entry("spreadsheet")]),
    );

    expect(producer.enqueue).toHaveBeenCalledTimes(2);
    expect(producer.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ submissionId: "sub-1" }),
      "email",
      0,
    );
    expect(producer.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ submissionId: "sub-1" }),
      "spreadsheet",
      1,
    );
  });

  it("enqueues N messages with distinct indices for N same-type entries", async () => {
    const email = makeProcessor("email");
    const producer = makeProducer();
    const listener = makeListener(makeFactory([email]), producer, true);

    await listener.handleSubmissionCreated(
      eventWith([entry("email"), entry("email"), entry("email")]),
    );

    expect(producer.enqueue).toHaveBeenCalledTimes(3);
    const indices = producer.enqueue.mock.calls.map(([, , i]) => i);
    expect(indices).toEqual([0, 1, 2]);
  });

  it("does not call processor.process directly when SQS is enabled", async () => {
    const email = makeProcessor("email");
    const listener = makeListener(makeFactory([email]), makeProducer(), true);

    await listener.handleSubmissionCreated(eventWith([entry("email")]));

    expect(email.process).not.toHaveBeenCalled();
  });

  it("does not enqueue gating entries", async () => {
    const payment = makeProcessor("payment", true);
    const producer = makeProducer();
    const listener = makeListener(makeFactory([payment]), producer, true);

    await listener.handleSubmissionCreated(eventWith([entry("payment")]));

    expect(producer.enqueue).not.toHaveBeenCalled();
    expect(payment.process).not.toHaveBeenCalled();
  });

  it("records an entry with no registered handler failed instead of enqueuing it, preserving sibling indices (#224)", async () => {
    const email = makeProcessor("email");
    const producer = makeProducer();
    const repo = makeRepo();
    const listener = makeListener(
      makeFactory([email]),
      producer,
      true,
      expressions,
      repo,
    );

    await listener.handleSubmissionCreated(
      eventWith([entry("ghost"), entry("email")]),
    );

    expect(producer.enqueue).toHaveBeenCalledTimes(1);
    expect(producer.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ submissionId: "sub-1" }),
      "email",
      1,
    );
    expect(repo.markProcessorsFailed).toHaveBeenCalledWith("sub-1", [0]);
  });

  it("continues enqueuing subsequent entries when one enqueue fails", async () => {
    const email = makeProcessor("email");
    const spreadsheet = makeProcessor("spreadsheet");
    const producer = makeProducer();
    producer.enqueue
      .mockRejectedValueOnce(new Error("SQS unavailable"))
      .mockResolvedValueOnce(undefined);

    const listener = makeListener(
      makeFactory([email, spreadsheet]),
      producer,
      true,
    );

    await listener.handleSubmissionCreated(
      eventWith([entry("email"), entry("spreadsheet")]),
    );

    expect(producer.enqueue).toHaveBeenCalledTimes(2);
  });

  it("handles a submission with no processors without error", async () => {
    const producer = makeProducer();
    const listener = makeListener(makeFactory([]), producer, true);

    await expect(
      listener.handleSubmissionCreated(eventWith([])),
    ).resolves.toBeUndefined();
    expect(producer.enqueue).not.toHaveBeenCalled();
  });
});

/* Tests — Expressions resolution */

describe("SubmissionProcessorListener — expressions resolution", () => {
  it("resolves processor configs and dispatches the resolved, indexed payload", async () => {
    const transformingExpressions = {
      resolveProcessors: vi.fn((processors: Array<{ type: string }>) =>
        processors.map((p) => ({ ...p, config: { resolved: true } })),
      ),
    } as unknown as ExpressionsService;

    const emailStub = makeProcessor("email", false);
    const factory = makeFactory([emailStub]);
    const l = new SubmissionProcessorListener(
      factory,
      makeProducer(),
      makeSqsConfig(false) as any,
      transformingExpressions,
      makeRepo() as any,
      definitions,
      makeSlack() as any,
    );

    await l.handleSubmissionCreated({
      ...EVENT,
      processors: [
        { type: "email", config: { recipientField: "personal.email" } },
      ] as unknown as Processor[],
    });

    expect(
      transformingExpressions.resolveProcessors as Mock,
    ).toHaveBeenCalledWith(
      [{ type: "email", config: { recipientField: "personal.email" } }],
      expect.objectContaining({
        submission: expect.objectContaining({ id: "sub-1" }),
      }),
    );

    expect(emailStub.process).toHaveBeenCalledWith(
      expect.objectContaining({
        processors: [{ type: "email", config: { resolved: true } }],
        processorIndex: 0,
      }),
    );
  });

  it("short-circuits dispatch when resolveProcessors throws", async () => {
    const failingExpressions = {
      resolveProcessors: vi.fn().mockImplementation(() => {
        throw new Error("bad expression");
      }),
    } as unknown as ExpressionsService;

    const email = makeProcessor("email");
    const producer = makeProducer();
    const repo = makeRepo();
    const l = new SubmissionProcessorListener(
      makeFactory([email]),
      producer,
      makeSqsConfig(false) as any,
      failingExpressions,
      repo as any,
      definitions,
      makeSlack() as any,
    );

    await expect(
      l.handleSubmissionCreated(eventWith([entry("email")])),
    ).resolves.toBeUndefined();

    expect(email.process).not.toHaveBeenCalled();
    expect(producer.enqueue).not.toHaveBeenCalled();
    expect(repo.markProcessorsFailed).not.toHaveBeenCalled();
  });
});

/* Tests — dispatch failure signal (#1747) */

describe("SubmissionProcessorListener — dispatch failure signal", () => {
  it("records the failed index when an enqueue throws (SQS path)", async () => {
    const email = makeProcessor("email");
    const spreadsheet = makeProcessor("spreadsheet");
    const producer = makeProducer();
    producer.enqueue
      .mockRejectedValueOnce(new Error("SQS unavailable"))
      .mockResolvedValueOnce(undefined);

    const repo = makeRepo();
    const listener = makeListener(
      makeFactory([email, spreadsheet]),
      producer,
      true,
      expressions,
      repo,
    );

    await listener.handleSubmissionCreated(
      eventWith([entry("email"), entry("spreadsheet")]),
    );

    expect(repo.markProcessorsFailed).toHaveBeenCalledTimes(1);
    expect(repo.markProcessorsFailed).toHaveBeenCalledWith("sub-1", [0]);
  });

  it("records the failed index when a processor throws (direct path)", async () => {
    const email = makeProcessor(
      "email",
      false,
      vi.fn().mockRejectedValue(new Error("send failed")),
    );
    const repo = makeRepo();
    const listener = makeListener(
      makeFactory([email]),
      makeProducer(),
      false,
      expressions,
      repo,
    );

    await listener.handleSubmissionCreated(eventWith([entry("email")]));

    expect(repo.markProcessorsFailed).toHaveBeenCalledTimes(1);
    expect(repo.markProcessorsFailed).toHaveBeenCalledWith("sub-1", [0]);
  });

  it("does not mark when every entry dispatches successfully", async () => {
    const email = makeProcessor("email");
    const spreadsheet = makeProcessor("spreadsheet");
    const repo = makeRepo();
    const listener = makeListener(
      makeFactory([email, spreadsheet]),
      makeProducer(),
      true,
      expressions,
      repo,
    );

    await listener.handleSubmissionCreated(
      eventWith([entry("email"), entry("spreadsheet")]),
    );

    expect(repo.markProcessorsFailed).not.toHaveBeenCalled();
  });
});

/* Tests — a v2 form's processors (#19) */

describe("SubmissionProcessorListener — no registered handler (#224)", () => {
  const citizen = {
    ...eventWith([entry("ghost"), entry("email")]),
    values: { applicant: { email: "citizen@example.com" } },
  };

  it.each([false, true])(
    "Slack-alerts an entry with no handler once, non-PII, and doesn't send it (SQS %s)",
    async (sqs) => {
      const email = makeProcessor("email");
      const producer = makeProducer();
      const repo = makeRepo();
      const slack = makeSlack();

      await makeListener(
        makeFactory([email]),
        producer,
        sqs,
        expressions,
        repo,
        slack,
      ).handleSubmissionCreated(citizen);

      expect(slack.notify).toHaveBeenCalledTimes(1);
      const msg = slack.notify.mock.calls[0][0] as string;
      expect(msg).toContain("processor=ghost");
      expect(msg).toContain("index=0");
      expect(msg).toContain("reference=TST-20260604-130732-000001");
      expect(msg).toContain("form=form-1");
      expect(msg).toContain("env=sandbox");
      expect(msg).toContain("error=NoHandlerError");
      expect(msg).not.toContain("citizen@example.com");
      expect(repo.markProcessorsFailed).toHaveBeenCalledWith("sub-1", [0]);
      // Only the email entry is sent, so the consumer never sees the ghost.
      if (sqs) {
        expect(producer.enqueue).toHaveBeenCalledTimes(1);
        expect(producer.enqueue.mock.calls[0][1]).toBe("email");
      } else {
        expect(email.process).toHaveBeenCalledTimes(1);
      }
    },
  );

  it("doesn't alert a smoke submission's entry with no handler, but still records it", async () => {
    const repo = makeRepo();
    const slack = makeSlack();

    await makeListener(
      makeFactory([makeProcessor("email")]),
      makeProducer(),
      true,
      expressions,
      repo,
      slack,
    ).handleSubmissionCreated({ ...citizen, isSmokeSubmission: true });

    expect(slack.notify).not.toHaveBeenCalled();
    expect(repo.markProcessorsFailed).toHaveBeenCalledWith("sub-1", [0]);
  });

  it.each([false, true])(
    "neither alerts nor records a gating entry (SQS %s)",
    async (sqs) => {
      const repo = makeRepo();
      const slack = makeSlack();

      await makeListener(
        makeFactory([makeProcessor("payment", true)]),
        makeProducer(),
        sqs,
        expressions,
        repo,
        slack,
      ).handleSubmissionCreated(eventWith([entry("payment")]));

      expect(slack.notify).not.toHaveBeenCalled();
      expect(repo.markProcessorsFailed).not.toHaveBeenCalled();
    },
  );
});

describe("SubmissionProcessorListener — v2 form", () => {
  // v1's resolved schema refuses this webhook: its hmac secret is an env var.
  const webhook = {
    type: "webhook",
    config: {
      endpoint: { env: "FORM_WEBHOOK_MDA_URL" },
      auth: { scheme: "hmac", secretEnv: "FORM_WEBHOOK_SIGNING" },
    },
  } as unknown as Processor;
  const unpaired = {
    type: "webhook",
    config: {
      endpoint: { env: "FORM_WEBHOOK_MDA_URL" },
      auth: {
        scheme: "apiKey",
        header: "X-API-Key",
        secretEnv: "FORM_WEBHOOK_OTHER_KEY",
      },
    },
  } as unknown as Processor;
  const store = (processors: unknown[]) =>
    submitV2(
      feeForm,
      {
        about: { name: "Jane", band: "a", hidden: "Never shown" },
      },
      { processors: processors as Processor[] },
    );
  const dispatch = async (
    event: SubmissionCreatedEvent,
    slack = makeSlack(),
  ) => {
    const producer = makeProducer();
    const repo = makeRepo();
    await makeListener(
      makeFactory([
        makeProcessor("webhook"),
        makeProcessor("cams"),
        makeProcessor("email"),
        makeProcessor("payment", true),
        makeProcessor("spreadsheet"),
      ]),
      producer,
      true,
      new ExpressionsService(),
      repo,
      slack,
    ).handleSubmissionCreated(event);
    return { enqueue: producer.enqueue, repo, slack };
  };

  afterEach(() => vi.useRealTimers());

  it("queues each entry checked with v2's schema, not v1's", async () => {
    const { enqueue } = await dispatch(await store([webhook]));
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ processors: [webhook] }),
      "webhook",
      0,
    );
  });

  // #218: every expression field in processors.ts, over the stored answers.
  it("queues every entry with its expressions evaluated, on the day it was submitted", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 2 January, 01:00 UTC: still 1 January in Barbados.
    vi.setSystemTime(new Date("2026-01-02T01:00:00.000Z"));
    const event = await store([
      {
        type: "email",
        config: {
          recipient: "mda@example.gov.bb",
          subject: { op: "concat", args: ["From ", { answer: "name" }] },
        },
      },
      {
        type: "payment",
        config: {
          provider: "ezpay",
          department: "test-department",
          paymentCode: {
            op: "lookup",
            args: [{ answer: "band" }],
            entries: [{ key: "a", value: "CODE-A" }],
            fallback: "CODE-B",
          },
          amount: { value: "fee" },
          description: {
            op: "concat",
            args: ["Submitted ", { context: "submittedAt" }],
          },
          customerEmail: "jane@example.com",
          customerName: { answer: "name" },
        },
      },
      {
        type: "webhook",
        config: {
          endpoint: { env: "FORM_WEBHOOK_MDA_URL" },
          headers: { "X-Day": { context: "today" }, "X-Fixed": "1" },
        },
      },
    ]);
    vi.setSystemTime(new Date("2026-03-15T12:00:00.000Z"));

    const { enqueue, repo } = await dispatch(event);

    const processors = [
      {
        type: "email",
        config: { recipient: "mda@example.gov.bb", subject: "From Jane" },
      },
      {
        type: "payment",
        config: {
          provider: "ezpay",
          department: "test-department",
          paymentCode: "CODE-A",
          amount: 10,
          description: "Submitted 2026-01-01",
          customerEmail: "jane@example.com",
          customerName: "Jane",
        },
      },
      {
        type: "webhook",
        config: {
          endpoint: { env: "FORM_WEBHOOK_MDA_URL" },
          headers: { "X-Day": "2026-01-01", "X-Fixed": "1" },
        },
      },
    ];
    expect(enqueue.mock.calls).toEqual([
      [expect.objectContaining({ processors }), "email", 0],
      [expect.objectContaining({ processors }), "webhook", 2],
    ]);
    processors.forEach((p) =>
      expect(v2.resolvedProcessorSchema.parse(p)).toEqual(p),
    );
    expect(repo.markProcessorsFailed).not.toHaveBeenCalled();
  });

  it("fails only an entry that can't be resolved, recording its index and keeping every index", async () => {
    const missing = {
      type: "webhook",
      config: {
        endpoint: { env: "FORM_WEBHOOK_MDA_URL" },
        // Hidden on submit, so Missing.
        headers: { "X-Hidden": { answer: "hidden" } },
      },
    };
    // "Jane" is no email address (#247).
    const expressionRecipient = {
      type: "email",
      config: { recipient: { op: "toText", args: [{ answer: "name" }] } },
    };
    const receipt = {
      type: "email",
      config: { recipient: { answer: "name" } },
    };
    const event = await store([
      missing,
      expressionRecipient,
      receipt,
      unpaired,
    ]);

    const logged = vi
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);
    const { enqueue, repo } = await dispatch(event);

    // Each failure names its type and index, never a value.
    const lines = logged.mock.calls.map(([message]) => String(message));
    logged.mockRestore();
    expect(lines).toEqual([
      'Processor "webhook" index=0 could not be resolved for submission sub-1',
      'Processor "email" index=1 could not be resolved for submission sub-1',
      'Processor "webhook" index=3 could not be resolved for submission sub-1',
    ]);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        processors: [missing, expressionRecipient, receipt, unpaired],
      }),
      "email",
      2,
    );
    expect(repo.markProcessorsFailed).toHaveBeenCalledWith("sub-1", [0, 1, 3]);
  });

  // #247: a calculated value reads as form-runtime reads it, setValue rules
  // included.
  it.each([
    ["its expression", "a", "a@mes.gov.bb"],
    ["a setValue rule that targets it", "b", "b@mes.gov.bb"],
  ])(
    "queues an email to a calculated value, set by %s",
    async (_, band, address) => {
      const event = await submitV2(
        feeForm,
        { about: { name: "Jane", band } },
        {
          processors: [
            { type: "email", config: { recipient: { value: "inbox" } } },
          ] as unknown as Processor[],
        },
      );

      const { enqueue, repo } = await dispatch(event);

      expect(enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          processors: [{ type: "email", config: { recipient: address } }],
        }),
        "email",
        0,
      );
      expect(repo.markProcessorsFailed).not.toHaveBeenCalled();
    },
  );

  // The definition check refuses this when it loads (#240). Here the
  // address is valid, so only the listener's own check stops it.
  it.each([
    ["directly", { op: "concat", args: [{ answer: "name" }, "@mes.gov.bb"] }],
    ["through a calculated value's expression", { value: "own-inbox" }],
    ["through a setValue rule on a calculated value", { value: "set-inbox" }],
  ])(
    "fails an email whose recipient reads an answer %s, though it resolves to an address",
    async (_, recipient) => {
      const event = await store([{ type: "email", config: { recipient } }]);
      const logged = vi
        .spyOn(Logger.prototype, "error")
        .mockImplementation(() => undefined);

      const { enqueue, repo } = await dispatch(event);

      const [[, error]] = logged.mock.calls;
      logged.mockRestore();
      expect(error).toEqual(
        new Error("Processor[0] (email) recipient reads an answer"),
      );
      expect(enqueue).not.toHaveBeenCalled();
      expect(repo.markProcessorsFailed).toHaveBeenCalledWith("sub-1", [0]);
    },
  );

  it("records every non-gating entry failed, with or without a handler, when the form's v2 definition is gone (#224)", async () => {
    const producer = makeProducer();
    const repo = makeRepo();
    const slack = makeSlack();
    const payment = {
      type: "payment",
      config: {},
    } as unknown as Processor;
    await new SubmissionProcessorListener(
      makeFactory([makeProcessor("webhook"), makeProcessor("payment", true)]),
      producer,
      makeSqsConfig(true) as any,
      new ExpressionsService(),
      repo as any,
      { findV2ByFormId: async () => null } as never,
      slack as any,
    ).handleSubmissionCreated(
      await store([payment, webhook, { type: "ghost", config: {} }, webhook]),
    );

    expect(producer.enqueue).not.toHaveBeenCalled();
    // Each non-gating entry is alerted (#224, #252); payment is neither.
    const alerts = slack.notify.mock.calls.map(([msg]) => String(msg));
    expect(alerts).toHaveLength(3);
    expect(alerts[0]).toContain("processor=webhook index=1");
    expect(alerts[0]).toContain("error=UnresolvedProcessorError");
    expect(alerts[1]).toContain("processor=ghost index=2");
    expect(alerts[1]).toContain("error=NoHandlerError");
    expect(alerts[2]).toContain("processor=webhook index=3");
    expect(repo.markProcessorsFailed).toHaveBeenCalledWith("sub-1", [1, 2, 3]);
  });

  // #252: the whole list fails, so each alerted entry is told, with this
  // path's own reason. The receipt is still never alerted.
  it.each([
    ["is gone", async () => null],
    [
      "can't be loaded",
      async () => {
        throw new Error("connection refused");
      },
    ],
  ])(
    "alerts an MDA email and a CAMS entry, not the receipt, when the form's v2 definition %s",
    async (_, findV2ByFormId) => {
      const repo = makeRepo();
      const slack = makeSlack();
      await new SubmissionProcessorListener(
        makeFactory([makeProcessor("email"), makeProcessor("cams")]),
        makeProducer(),
        makeSqsConfig(true) as any,
        new ExpressionsService(),
        repo as any,
        { findV2ByFormId } as never,
        slack as any,
      ).handleSubmissionCreated(
        await store([
          { type: "email", config: { recipient: "mda@example.gov.bb" } },
          { type: "cams", config: {} },
          { type: "email", config: { recipient: { answer: "name" } } },
        ]),
      );

      const alerts = slack.notify.mock.calls.map(([msg]) => String(msg));
      expect(alerts).toHaveLength(2);
      expect(alerts[0]).toContain("processor=email index=0 recipient=literal");
      expect(alerts[1]).toContain("processor=cams index=1");
      for (const msg of alerts) {
        expect(msg).toContain(
          "the form's v2 definition couldn't be loaded or its logic threw",
        );
        expect(msg).toContain("error=UnresolvedProcessorError");
        expect(msg).toContain(
          "Check the form's v2 definition and the API logs",
        );
        expect(msg).not.toContain("mda@example.gov.bb");
        expect(msg).not.toContain("Jane");
      }
      expect(repo.markProcessorsFailed).toHaveBeenCalledWith(
        "sub-1",
        [0, 1, 2],
      );
    },
  );

  it("records no failure for a gating entry, which payment resolves at submit", async () => {
    const event = await store([
      {
        type: "payment",
        config: {
          provider: "ezpay",
          department: "test-department",
          paymentCode: "CODE",
          amount: { answer: "hidden" },
          description: "Fee",
          customerEmail: "jane@example.com",
          customerName: "Jane",
        },
      },
    ]);

    const { enqueue, repo } = await dispatch(event);

    expect(enqueue).not.toHaveBeenCalled();
    expect(repo.markProcessorsFailed).not.toHaveBeenCalled();
  });

  // v1's schema has no `cams` type, so this entry only passes v2's check.
  const cams = {
    type: "cams",
    config: {
      programmeCode: "FEES",
      applicant: { name: ["first-name"], email: "email", phone: "phone" },
    },
  } as unknown as Processor;

  it("queues a CAMS connector under its own type (#77)", async () => {
    const { enqueue } = await dispatch(await store([cams]));
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ processors: [cams] }),
      "cams",
      0,
    );
  });

  it("runs a CAMS connector through CamsProcessor (#77)", async () => {
    const handler = new CamsProcessor(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const process = vi
      .spyOn(handler, "process")
      .mockResolvedValue({ kind: "completed" } as any);
    await makeListener(
      new ProcessorFactory([makeProcessor("webhook"), handler]),
      makeProducer(),
      false,
      new ExpressionsService(),
    ).handleSubmissionCreated(await store([cams]));
    expect(process).toHaveBeenCalledWith(
      expect.objectContaining({ processors: [cams], processorIndex: 0 }),
    );
  });

  // #239: hidden on submit, so Missing. The handler sends its default.
  it("queues an MDA email whose subject is Missing without one, unalerted", async () => {
    const { enqueue, repo, slack } = await dispatch(
      await store([
        {
          type: "email",
          config: {
            recipient: "mda@example.gov.bb",
            subject: { answer: "hidden" },
          },
        },
      ]),
    );

    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        processors: [
          { type: "email", config: { recipient: "mda@example.gov.bb" } },
        ],
      }),
      "email",
      0,
    );
    expect(repo.markProcessorsFailed).not.toHaveBeenCalled();
    expect(slack.notify).not.toHaveBeenCalled();
  });

  describe("alerts an entry that can't be resolved (#252)", () => {
    // The fee, a number: a subject must be text.
    const mdaEmail = {
      type: "email",
      config: {
        recipient: "mda@example.gov.bb",
        subject: { value: "fee" },
      },
    };
    // A school lookup that picks "Jane", no email address (#247).
    const schoolEmail = {
      type: "email",
      config: { recipient: { op: "toText", args: [{ answer: "name" }] } },
    };
    const receipt = {
      type: "email",
      config: { recipient: { answer: "name" }, subject: { value: "fee" } },
    };
    const unresolvedCams = {
      type: "cams",
      config: { applicant: { name: ["name"], email: "email" } },
    };

    const expectAlert = (slack: { notify: Mock }, ...parts: string[]): void => {
      expect(slack.notify).toHaveBeenCalledTimes(1);
      const msg = slack.notify.mock.calls[0][0] as string;
      for (const part of [
        "couldn't be resolved",
        "form=fees",
        "reference=REF-1",
        "error=UnresolvedProcessorError",
        "Fix the definition, then re-submit.",
        ...parts,
      ])
        expect(msg).toContain(part);
      // Never an answer or an address.
      for (const value of ["Jane", "Never shown", "mda@example.gov.bb"])
        expect(msg).not.toContain(value);
    };

    it.each([
      [
        "a fixed MDA address with a subject that isn't text",
        mdaEmail,
        "literal",
      ],
      ["a school address that isn't one", schoolEmail, "unknown"],
    ])("alerts an email to %s", async (_, email, kind) => {
      const { enqueue, repo, slack } = await dispatch(await store([email]));

      expectAlert(slack, "processor=email", "index=0", `recipient=${kind}`);
      expect(enqueue).not.toHaveBeenCalled();
      expect(repo.markProcessorsFailed).toHaveBeenCalledWith("sub-1", [0]);
    });

    it("alerts a CAMS entry", async () => {
      const { slack, repo } = await dispatch(await store([unresolvedCams]));

      expectAlert(slack, "processor=cams", "index=0");
      expect(slack.notify.mock.calls[0][0]).not.toContain("recipient=");
      expect(repo.markProcessorsFailed).toHaveBeenCalledWith("sub-1", [0]);
    });

    it("doesn't alert the citizen's receipt, but records it", async () => {
      const { slack, repo } = await dispatch(await store([receipt, mdaEmail]));

      expectAlert(slack, "index=1");
      expect(repo.markProcessorsFailed).toHaveBeenCalledWith("sub-1", [0, 1]);
    });

    it("doesn't alert a type outside the alerted ones, but records it", async () => {
      // Defensive only: v2's schema has no spreadsheet, so a real v2
      // snapshot never holds one. Here it can't be resolved.
      const spreadsheet = { type: "spreadsheet", config: {} };
      const { slack, repo } = await dispatch(
        await store([spreadsheet, unresolvedCams]),
      );

      expectAlert(slack, "processor=cams", "index=1");
      expect(repo.markProcessorsFailed).toHaveBeenCalledWith("sub-1", [0, 1]);
    });

    it("doesn't alert a smoke submission, but records it", async () => {
      const event = await store([mdaEmail, unresolvedCams]);
      const { slack, repo } = await dispatch({
        ...event,
        isSmokeSubmission: true,
      });

      expect(slack.notify).not.toHaveBeenCalled();
      expect(repo.markProcessorsFailed).toHaveBeenCalledWith("sub-1", [0, 1]);
    });

    it("still queues the other entries when Slack fails", async () => {
      const slack = makeSlack();
      slack.notify.mockRejectedValue(new Error("Slack is down"));
      const { enqueue, repo } = await dispatch(
        await store([mdaEmail, webhook]),
        slack,
      );

      expect(slack.notify).toHaveBeenCalledTimes(1);
      expect(enqueue).toHaveBeenCalledWith(expect.anything(), "webhook", 1);
      expect(repo.markProcessorsFailed).toHaveBeenCalledWith("sub-1", [0]);
    });
  });
});
