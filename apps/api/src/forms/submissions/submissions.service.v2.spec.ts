import {
  BadRequestException,
  HttpStatus,
  Logger,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { PlacedForm } from "@govtech-bb/form-runtime";
import type { v2 } from "@govtech-bb/form-types";
import { FormSubmissionStatus } from "@/database/entities/form-submission.entity";
import { ExpressionsService } from "@/expressions/expressions.service";
import { CatchmentGeometryService } from "@/catchment/catchment-geometry.service";
import { CatchmentRoutingService } from "@/catchment/catchment-routing.service";
import { PARISH_ROUTING_POINTS } from "@/catchment/parish-routing-point";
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

function setUp(
  definition: PlacedForm,
  catchment: Pick<CatchmentRoutingService, "resolve"> = { resolve: vi.fn() },
) {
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

  describe("catchment routing through the CAMS connector (#82)", () => {
    const routing = new CatchmentRoutingService(new CatchmentGeometryService());
    routing.onModuleInit();
    // Inside Sir Winston Scott's catchment (catchment-routing.service.spec.ts).
    const POINT = "13.0901,-59.5861";

    // The coordinate and parish sit on the "about" page under keys other
    // than their ids, so the routing must read them by key.
    const routedForm = (programmeCode = "TEST_PROGRAMME") => {
      const routed = {
        type: "cams",
        config: {
          ...cams.config,
          programmeCode,
          catchmentRouting: { coordinates: "location", parish: "parish" },
        },
      } as v2.Processor;
      const form = makeForm([email, routed]);
      (form.steps[0].elements as unknown[]).push(
        { type: "question", id: "location", key: "lat-lon", kind: "hidden" },
        {
          type: "question",
          id: "parish",
          key: "premises-parish",
          label: "Parish",
          kind: "choice",
          options: Object.keys(PARISH_ROUTING_POINTS).map((value) => ({
            id: value,
            label: value,
            value,
          })),
          config: { selection: "single", presentation: "dropdown" },
        },
      );
      return form;
    };
    const answers = (more: Record<string, string>) => ({
      values: { about: { ...ANSWERS.about, ...more } },
    });
    // What v1's submit resolves for the same coordinate and base code.
    const v1 = (coordinates: string, programmeCode = "TEST_PROGRAMME") =>
      routing.resolve({ formId: "school-fees", programmeCode, coordinates });

    it("routes by the coordinate: the polyclinic and composed code in the event and the response", async () => {
      const { service, emitted } = setUp(routedForm(), routing);

      const result = await submit(
        service,
        answers({ "lat-lon": POINT, "premises-parish": "christ-church" }),
      );

      const expected = v1(POINT);
      expect(expected).toMatchObject({
        polyclinic: "Sir Winston Scott Polyclinic",
        programmeCode: "TEST_PROGRAMME_WINSTON_SCOTT",
      });
      expect(emitted()[0].resolvedCatchment).toEqual(expected);
      expect(result).toMatchObject({
        statusCode: HttpStatus.CREATED,
        resolvedPolyclinic: expected?.polyclinic,
        resolvedPolyclinicContact: expected?.polyclinicContact,
      });
    });

    it("fills an empty coordinate from the parish, and stores it", async () => {
      const { service, saved, emitted } = setUp(routedForm(), routing);

      await submit(service, answers({ "premises-parish": "st-michael" }));

      const point = PARISH_ROUTING_POINTS["st-michael"];
      expect(saved[0].values).toEqual({
        about: expect.objectContaining({
          "lat-lon": point,
          "premises-parish": "st-michael",
        }),
      });
      expect(emitted()[0].resolvedCatchment).toEqual(v1(point));
    });

    it("fills an empty parish from the coordinate before it is judged", async () => {
      const { service, saved } = setUp(routedForm(), routing);

      await submit(service, answers({ "lat-lon": POINT }));

      expect(saved[0].values).toEqual({
        about: expect.objectContaining({
          "lat-lon": POINT,
          "premises-parish": "st-michael",
        }),
      });
    });

    it("refuses a submission with neither with v1's 422 on the parish question, storing nothing", async () => {
      const { service, repo, emitted } = setUp(routedForm(), routing);

      const err = await submit(service).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(UnprocessableEntityException);
      expect((err as UnprocessableEntityException).getResponse()).toEqual({
        errors: {
          about: {
            "premises-parish": [
              "Select the parish so we can send your application to the right Environmental Health office",
            ],
          },
        },
      });
      expect(repo.save).not.toHaveBeenCalled();
      expect(emitted()).toEqual([]);
    });

    it("sends a smoke submission to a test programme's composed code", async () => {
      const { service, emitted } = setUp(routedForm("E2E_TEST"), routing);

      await submit(service, {
        ...answers({ "lat-lon": POINT }),
        isSmokeSubmission: true,
      });

      const [event] = emitted();
      expect(event.processors.map((p) => p.type)).toEqual(["cams"]);
      expect(event.resolvedCatchment?.programmeCode).toBe(
        "E2E_TEST_WINSTON_SCOTT",
      );
    });

    it("names the same polyclinic on a replay, from the stored answers", async () => {
      const { service, repo, saved } = setUp(routedForm(), routing);
      const first = await submit(service, answers({ "lat-lon": POINT }));
      repo.findOne.mockResolvedValue({ ...saved[0], id: "sub-1" });
      const warn = vi.spyOn(Logger.prototype, "warn");

      const replay = await submit(service, answers({ "lat-lon": POINT }));

      expect(first.resolvedPolyclinic).toBe("Sir Winston Scott Polyclinic");
      expect(replay).toMatchObject({
        outcome: "duplicate",
        trackable: true,
        resolvedPolyclinic: first.resolvedPolyclinic,
        resolvedPolyclinicContact: first.resolvedPolyclinicContact,
      });
      expect(warn).not.toHaveBeenCalled();
    });
  });

  // A replay finds the definition by the stored format (#82).
  describe("a replay's definition lookup", () => {
    const replay = (meta: object, formDefs: object) =>
      submit(
        new SubmissionsService(
          {
            findOne: vi.fn().mockResolvedValue({
              id: "sub-1",
              formId: "school-fees",
              status: FormSubmissionStatus.SUBMITTED,
              values: {},
              meta,
            }),
          } as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          { resolve: vi.fn() } as never,
          formDefs as never,
        ),
      );

    it("reads a v1 submission's recipe only", async () => {
      const formDefs = {
        findByFormId: vi.fn().mockResolvedValue({ processors: [] }),
        findV2ByFormId: vi.fn(),
      };

      const result = await replay({ schemaVersion: 2 }, formDefs);

      expect(result).toMatchObject({ outcome: "duplicate", trackable: false });
      expect(formDefs.findByFormId).toHaveBeenCalledTimes(1);
      expect(formDefs.findV2ByFormId).not.toHaveBeenCalled();
    });

    it("degrades a v2 replay whose definition is gone, and warns", async () => {
      const warn = vi
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => undefined);
      const formDefs = {
        findByFormId: vi.fn(),
        findV2ByFormId: vi.fn().mockResolvedValue(null),
      };

      const result = await replay(
        { schemaVersion: 2, formSchemaVersion: 2 },
        formDefs,
      );

      expect(result.outcome).toBe("duplicate");
      expect(result).not.toHaveProperty("trackable");
      expect(result).not.toHaveProperty("resolvedPolyclinic");
      expect(formDefs.findByFormId).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("[replay] could not re-derive"),
      );
    });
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
