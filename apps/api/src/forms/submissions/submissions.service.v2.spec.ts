import {
  BadRequestException,
  HttpStatus,
  Logger,
  NotImplementedException,
} from "@nestjs/common";
import type { PlacedForm } from "@govtech-bb/form-runtime";
import type { v2 } from "@govtech-bb/form-types";
import { FormSubmissionStatus } from "@/database/entities/form-submission.entity";
import { ExpressionsService } from "@/expressions/expressions.service";
import { SubmissionsService } from "./submissions.service";
import { SubmissionPipelineService } from "./submission-pipeline.service";
import { SubmissionProcessorListener } from "./submission-processor.listener";
import { ProcessorFactory } from "./processors/processor-factory.service";
import { PaymentProcessor } from "./processors/payment/payment.processor";
import { DepartmentKeyResolver } from "./processors/payment/ezpay/department-keys";
import type { SubmissionCreatedEvent, SubmitDto } from "./submissions.types";

// POST /submissions for a v2 form (#219), through the real pipeline,
// expressions, processor factory and payment processor. Only storage, EZPay,
// the queue and the non-gating handlers are stubbed.

const CLOSES = "2026-07-09T23:59:00-04:00";

const email: v2.Processor = {
  type: "email",
  config: { recipient: "mda@example.gov.bb" },
};
const webhook: v2.Processor = {
  type: "webhook",
  config: { endpoint: { env: "FORM_WEBHOOK_TEST_URL" } },
};
const cams: v2.Processor = {
  type: "cams",
  config: {
    programmeCode: "TEST_PROGRAMME",
    applicant: { name: ["name"], email: "email", phone: "email" },
  },
};
// Band a pays 10, band b is waived, and band c has no payment code.
// Cast: a lookup with no fallback, which the type requires, is unworkable.
const payment = {
  type: "payment",
  config: {
    provider: "ezpay",
    department: "education",
    paymentCode: {
      op: "lookup",
      args: [{ answer: "band" }],
      entries: [
        { key: "a", value: "CODE-A" },
        { key: "b", value: "CODE-B" },
      ],
    },
    amount: {
      op: "lookup",
      args: [{ answer: "band" }],
      entries: [
        { key: "a", value: 10 },
        { key: "b", value: 0 },
      ],
      fallback: 25,
    },
    description: "School fees",
    customerEmail: { answer: "email" },
    customerName: { answer: "name" },
  },
} as unknown as v2.Processor;

const makeForm = (
  processors: v2.Processor[],
  closingDateTime?: string,
): PlacedForm =>
  ({
    schemaVersion: 2,
    id: "school-fees",
    title: "School fees",
    mode: "application",
    locale: "en-GB",
    timeZone: "America/Barbados",
    settings: {
      visibility: "public",
      hiddenAnswers: "retain",
      closingDateTime,
    },
    steps: [
      {
        id: "about",
        role: "questions",
        title: "About",
        elements: [
          { type: "question", id: "name", label: "Name", kind: "text" },
          { type: "question", id: "email", label: "Email", kind: "text" },
          {
            type: "question",
            id: "band",
            label: "Band",
            kind: "choice",
            options: ["a", "b", "c"].map((value) => ({
              id: value,
              label: value,
              value,
            })),
            config: { selection: "single", presentation: "radio" },
          },
        ],
      },
      {
        id: "check-your-answers",
        role: "review",
        title: "Check",
        elements: [],
      },
      {
        id: "submission-confirmation",
        role: "confirmation",
        title: "Sent",
        elements: [],
      },
    ],
    logic: [],
    processors,
  }) as unknown as PlacedForm;

const ANSWERS = {
  about: { name: "Zebedee Quist", email: "zebedee@example.com", band: "a" },
};

function setUp(definition: PlacedForm) {
  const saved: Record<string, unknown>[] = [];
  const repo = {
    findOne: vi.fn().mockResolvedValue(null),
    create: (data: object) => ({ ...data }),
    save: vi.fn(async (row: Record<string, unknown>) => {
      saved.push(row);
      return { ...row, id: "sub-1" };
    }),
  };
  const formDefs = {
    findV2ByFormId: async () => ({ definition }),
  };
  const pipeline = new SubmissionPipelineService(
    { findById: () => null } as never,
    formDefs as never,
    { verifySubmissionFiles: async () => ({}) } as never,
  );
  const ezpay = {
    createPayment: vi
      .fn()
      .mockResolvedValue({ token: "tok", url: "https://ezpay.example/pay" }),
  };
  const nonGating = (type: "email" | "webhook" | "cams") => ({
    type,
    process: vi.fn().mockResolvedValue({ kind: "done" }),
  });
  const factory = new ProcessorFactory([
    nonGating("email"),
    nonGating("webhook"),
    nonGating("cams"),
    new PaymentProcessor(
      ezpay as never,
      new DepartmentKeyResolver({ education: "not-a-real-key" }),
      {
        create: (draft: object) => draft,
        findOrCreate: async (draft: object) => ({ ...draft, id: "pay-1" }),
        save: async (row: object) => row,
      } as never,
      { emit: vi.fn() } as never,
    ),
  ]);
  const events = { emit: vi.fn() };
  const catchment = { resolve: vi.fn() };
  const expressions = new ExpressionsService();
  const service = new SubmissionsService(
    repo as never,
    pipeline,
    events as never,
    factory,
    expressions,
    catchment as never,
    formDefs as never,
  );
  const enqueue = vi.fn().mockResolvedValue(undefined);
  const listener = new SubmissionProcessorListener(
    factory,
    { enqueue } as never,
    { enabled: true, queueUrl: "https://sqs.example/q" } as never,
    expressions,
    { markProcessorsFailed: vi.fn() } as never,
    formDefs as never,
    { notify: vi.fn() } as never,
  );
  const emitted = () =>
    events.emit.mock.calls
      .filter(([name]) => name === "submission.created")
      .map(([, event]) => event as SubmissionCreatedEvent);
  return { service, repo, saved, ezpay, enqueue, listener, emitted, catchment };
}

const submit = (service: SubmissionsService, dto: Partial<SubmitDto> = {}) =>
  service.submit({
    idempotencyKey: "k",
    formId: "school-fees",
    values: ANSWERS,
    ...dto,
  });

afterEach(() => vi.useRealTimers());

describe("SubmissionsService.submit, v2 (#219)", () => {
  it.each([email, webhook, cams])(
    "takes a v2 form with a $type processor: a 201, stored, and the processor queued",
    async (processor) => {
      const { service, saved, emitted, listener, enqueue, ezpay } = setUp(
        makeForm([processor]),
      );

      const result = await submit(service);

      expect(result).toMatchObject({
        outcome: "created",
        statusCode: HttpStatus.CREATED,
      });
      expect(saved).toEqual([
        expect.objectContaining({
          formId: "school-fees",
          values: ANSWERS,
          status: FormSubmissionStatus.SUBMITTED,
          meta: expect.objectContaining({ formSchemaVersion: 2 }),
        }),
      ]);
      const [event] = emitted();
      expect(event.processors).toEqual([processor]);

      await listener.handleSubmissionCreated(event);
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(enqueue).toHaveBeenCalledWith(
        expect.objectContaining({ submissionId: "sub-1" }),
        processor.type,
        0,
      );
      expect(ezpay.createPayment).not.toHaveBeenCalled();
    },
  );

  // Until #82 routes v2 catchments. `cams` above has no routing, so it's taken.
  it("refuses a v2 form whose CAMS connector routes by catchment with a 501, storing and emitting nothing", async () => {
    const routed = {
      ...cams,
      config: {
        ...cams.config,
        catchmentRouting: { coordinates: "email", parish: "name" },
      },
    } as v2.Processor;
    const { service, repo, emitted, ezpay } = setUp(
      makeForm([email, routed, payment]),
    );

    const err = await submit(service).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(NotImplementedException);
    expect((err as NotImplementedException).getStatus()).toBe(501);
    expect(repo.save).not.toHaveBeenCalled();
    expect(emitted()).toEqual([]);
    expect(ezpay.createPayment).not.toHaveBeenCalled();
  });

  it("gates a v2 payment: PENDING_PAYMENT, EZPay opened with the evaluated payment, and the deferred result returned", async () => {
    const { service, saved, emitted, ezpay } = setUp(
      makeForm([email, payment]),
    );

    const result = await submit(service);

    expect(saved).toEqual([
      expect.objectContaining({ status: FormSubmissionStatus.PENDING_PAYMENT }),
    ]);
    expect(saved[0]).not.toHaveProperty("submittedAt");
    expect(ezpay.createPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentCode: "CODE-A",
        amount: 10,
        customerEmail: "zebedee@example.com",
        customerName: "Zebedee Quist",
      }),
      "not-a-real-key",
    );
    expect(result).toMatchObject({
      outcome: "created",
      message: "Payment required",
      statusCode: HttpStatus.OK,
      deferred: {
        paymentUrl: "https://ezpay.example/pay",
        paymentId: "pay-1",
        amount: 10,
        description: "School fees",
      },
    });
    // The rest run after payment (fireDownstream).
    expect(emitted()).toEqual([]);
  });

  it("doesn't gate a waived v2 fee, and leaves its payment out of the snapshot", async () => {
    const { service, saved, emitted, ezpay } = setUp(
      makeForm([email, payment]),
    );

    const result = await submit(service, {
      values: { about: { ...ANSWERS.about, band: "b" } },
    });

    expect(result.statusCode).toBe(HttpStatus.CREATED);
    expect(saved).toEqual([
      expect.objectContaining({ status: FormSubmissionStatus.SUBMITTED }),
    ]);
    expect(ezpay.createPayment).not.toHaveBeenCalled();
    expect(emitted().map((e) => e.processors)).toEqual([[email]]);
  });

  it("stores nothing and opens no EZPay session when the payment can't be worked out", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const { service, repo, emitted, ezpay } = setUp(makeForm([email, payment]));

    await expect(
      submit(service, { values: { about: { ...ANSWERS.about, band: "c" } } }),
    ).rejects.toThrow(BadRequestException);
    expect(repo.save).not.toHaveBeenCalled();
    expect(ezpay.createPayment).not.toHaveBeenCalled();
    expect(emitted()).toEqual([]);
  });

  it("opens no payment for a v2 smoke submission, as v1 drops it", async () => {
    const { service, saved, emitted, ezpay } = setUp(
      makeForm([email, payment]),
    );

    const result = await submit(service, { isSmokeSubmission: true });

    expect(result.statusCode).toBe(HttpStatus.CREATED);
    expect(saved).toEqual([
      expect.objectContaining({ status: FormSubmissionStatus.SUBMITTED }),
    ]);
    expect(ezpay.createPayment).not.toHaveBeenCalled();
    expect(emitted().map((e) => e.processors)).toEqual([[]]);
  });

  describe("settings.closingDateTime, refused as v1 refuses its closing date", () => {
    // The same check on a v1 recipe whose closingDateTime is CLOSES.
    async function v1Refusal(): Promise<unknown> {
      const service = new SubmissionsService(
        { findOne: vi.fn().mockResolvedValue(null) } as never,
        {
          run: async () => ({
            draft: null,
            contract: { closingDateTime: CLOSES, processors: [] },
            auditTrail: {},
            normalizedValues: {},
          }),
        } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );
      return submit(service).catch((err: unknown) => err);
    }

    const at = (offsetMs: number) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(CLOSES).getTime() + offsetMs);
    };

    it("takes a submission a moment before it", async () => {
      at(-1);
      const { service, saved } = setUp(makeForm([email], CLOSES));

      await expect(submit(service)).resolves.toMatchObject({
        statusCode: HttpStatus.CREATED,
      });
      expect(saved).toHaveLength(1);
    });

    it.each([0, 1])(
      "refuses one %ims after it, with v1's error, storing nothing",
      async (offset) => {
        at(offset);
        const { service, repo, emitted } = setUp(makeForm([email], CLOSES));

        const err = await submit(service).catch((e: unknown) => e);
        const v1 = await v1Refusal();

        expect(err).toBeInstanceOf(BadRequestException);
        expect(v1).toBeInstanceOf(BadRequestException);
        expect((err as BadRequestException).getStatus()).toBe(
          (v1 as BadRequestException).getStatus(),
        );
        expect((err as BadRequestException).getResponse()).toEqual(
          (v1 as BadRequestException).getResponse(),
        );
        expect(repo.save).not.toHaveBeenCalled();
        expect(emitted()).toEqual([]);
      },
    );

    it("lets a smoke submission through, as v1 does", async () => {
      at(1);
      const { service, saved } = setUp(makeForm([email], CLOSES));

      await submit(service, { isSmokeSubmission: true });

      expect(saved).toHaveLength(1);
    });
  });
});
