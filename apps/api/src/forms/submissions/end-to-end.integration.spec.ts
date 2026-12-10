/**
 * One form, end to end on the API (#91): loaded from a file or through
 * api_v2, served by `GET /form-definitions/:formId`, submitted to
 * `POST /submissions`, and run through the real listener and processors.
 *
 * Every service between the HTTP request and the outside world is real.
 * Stubbed are the database (in-memory rows), the outside world (SES, EZPay,
 * the HTTP endpoints CAMS and the webhook post to, DNS, S3, Slack, api_v2's
 * HTTP answer) and `form_config`, which holds each environment's MDA inbox
 * and ministry key. SQS is off, so the listener runs each processor in
 * process, as it does when no queue is set. The queue hop itself is covered
 * by `sqs-round-trip.spec.ts` and `sqs-consumer.service.spec.ts`.
 *
 * The form is #5's worked example (#88): a receipt email and a CAMS
 * connector routed by a hidden coordinate the address lookup writes. This
 * spec adds an MDA email, an email to the operator's parish office (a fixed
 * lookup keyed by an answer, like the textbook grant's `schoolEmail`, #247),
 * a payment whose fee only a business pays and a generic webhook. Its v1 twin, `recipes/apply-for-offensive-matter-licence.json`,
 * runs through the same steps unchanged, with the same four added the way
 * v1 adds them: as `form_config` processors.
 */

import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { Mock } from "vitest";
import { Logger, ValidationPipe, type INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Test } from "@nestjs/testing";
import { of } from "rxjs";
import request from "supertest";

vi.mock("node:dns/promises", () => ({ lookup: vi.fn() }));
import { lookup } from "node:dns/promises";

import type { SendEmailCommand } from "@aws-sdk/client-sesv2";
import { v2, type Processor } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import { CatchmentGeometryService } from "@/catchment/catchment-geometry.service";
import { CatchmentRoutingService } from "@/catchment/catchment-routing.service";
import { GlobalExceptionFilter } from "@/common/exception.filter";
import { ResponseInterceptor } from "@/common/response.interceptor";
import { ContentService } from "@/content/content.service";
import { FormSubmissionStatus } from "@/database/entities/form-submission.entity";
import { ServiceStatus } from "@/database/entities/service-status.entity";
import { EmailBodyBuilder } from "@/email/email-body.builder";
import { EmailTemplateService } from "@/email/email-template.service";
import { ExpressionsService } from "@/expressions/expressions.service";
import { ApiV2RecipesService } from "@/forms/form-definitions/api-v2-recipes.service";
import { FormDefinitionsController } from "@/forms/form-definitions/form-definitions.controller";
import { FormDefinitionsService } from "@/forms/form-definitions/form-definitions.service";
import { RecipeFileLoaderService } from "@/forms/form-definitions/recipe-file-loader.service";
import {
  V2_ID,
  v2Definition,
} from "@/forms/form-definitions/__fixtures__/v2-definition";
import { WORKED_EXAMPLE_ANSWERS } from "@/forms/form-definitions/__fixtures__/v2-submission";
import { FormDisabledOverridesService } from "@/forms/form-disabled-overrides/form-disabled-overrides.service";
import { WebhookDestinationsService } from "@/forms/webhook-destinations/webhook-destinations.service";
import { PaymentWebhookService } from "@/payments/payment-webhook.service";
import { RegistryService } from "@/registry/registry.service";
import type { MetricsService } from "@/telemetry/metrics.service";
import { SubmissionPipelineService } from "./submission-pipeline.service";
import { SubmissionProcessorListener } from "./submission-processor.listener";
import { SubmissionsController } from "./submissions.controller";
import { SubmissionsService } from "./submissions.service";
import { SubmissionPayloadSizePipe } from "./submission-payload-size.pipe";
import { CamsProcessor } from "./processors/cams.processor";
import { EmailProcessor } from "./processors/email.processor";
import { PaymentProcessor } from "./processors/payment/payment.processor";
import { DepartmentKeyResolver } from "./processors/payment/ezpay/department-keys";
import { ProcessorFactory } from "./processors/processor-factory.service";
import { WebhookProcessor } from "./processors/webhook.processor";
import type { SubmissionCreatedEvent } from "./submissions.types";

const RECIPES_ROOT = path.resolve(__dirname, "../form-definitions/recipes");

const CAMS_URL = "https://cams.example.gov.bb/cases";
const CAMS_KEY = "not-a-real-key";
const WEBHOOK_BASE = "https://intake.example.gov.bb/forms";
const WEBHOOK_KEY = "test-secret";
const MDA_INBOX = "environmental-health@example.gov.bb";
// The operator's parish office: FREE's operator is in Christ Church.
const PARISH_INBOX = "christ-church@health.example.gov.bb";
const OTHER_PARISH_INBOX = "eh-office@health.example.gov.bb";
const SUMMARY_SUBJECT =
  "A new submission has been received for Apply to Environmental Health for an offensive matter licence to move sewage and other harmful waste";
const PAYMENT_URL = "https://ezpay.example/pay/1";
const FEE = 75;

// Inside Sir Winston Scott's catchment (catchment-routing.service.spec.ts).
const POINT = "13.0901,-59.5861";
const POLYCLINIC = "Sir Winston Scott Polyclinic";
const ROUTED_CODE = "OFFENSIVE_MATTER_LICENCE_WINSTON_SCOTT";
const BASE_CODE = "OFFENSIVE_MATTER_LICENCE";

/** Applying for another person: routed by POINT, and no fee. */
const FREE = {
  ...WORKED_EXAMPLE_ANSWERS,
  "operator-address": {
    ...WORKED_EXAMPLE_ANSWERS["operator-address"],
    "operator-address-coordinates": POINT,
  },
};
/** Applying for a business, which pays FEE. */
const PAID = {
  ...FREE,
  "applying-for": { "applying-for": "business", "has-permission": "yes" },
  "business-details": {
    "business-name": "Bay Haulage Ltd",
    "business-relationship": "Owner",
  },
};
/** No email address, which the form requires. */
const INVALID = {
  ...FREE,
  "personal-and-contact-details": {
    ...FREE["personal-and-contact-details"],
    "applicant-email": "",
  },
};

// The added processors, in each format. Same endpoint, inbox and fee.
const WEBHOOK_ENV = {
  FORM_WEBHOOK_E2E_URL: WEBHOOK_BASE,
  FORM_WEBHOOK_E2E_KEY: WEBHOOK_KEY,
};
const WEBHOOK_HEADER = { "X-Form-Source": "gov-bb-e2e" };
const v2Added: v2.Processor[] = [
  { type: "email", config: { recipient: { context: "departmentEmail" } } },
  {
    type: "email",
    config: {
      recipient: {
        op: "lookup",
        args: [{ answer: "operator-parish" }],
        entries: [{ key: "christ-church", value: PARISH_INBOX }],
        fallback: OTHER_PARISH_INBOX,
      },
    },
  } as v2.Processor,
  {
    type: "payment",
    config: {
      provider: "ezpay",
      department: "environmental-health",
      paymentCode: "OMT-FEE",
      amount: {
        op: "lookup",
        args: [{ answer: "applying-for-who" }],
        entries: [{ key: "business", value: FEE }],
        fallback: 0,
      },
      description: "Offensive matter licence fee",
      customerEmail: { answer: "applicant-email" },
      customerName: { answer: "applicant-first-name" },
    },
  } as v2.Processor,
  {
    type: "webhook",
    config: {
      endpoint: { env: "FORM_WEBHOOK_E2E_URL", path: "intake" },
      headers: WEBHOOK_HEADER,
      auth: {
        scheme: "apiKey",
        header: "X-Api-Key",
        secretEnv: "FORM_WEBHOOK_E2E_KEY",
      },
    },
  },
];
const v1Added = [
  { type: "email", config: { recipientField: "config.mdaEmail" } },
  {
    type: "email",
    config: {
      recipientField: {
        if: [
          {
            "==": [
              { var: "values.operator-address.operator-parish" },
              "christ-church",
            ],
          },
          PARISH_INBOX,
          OTHER_PARISH_INBOX,
        ],
      },
    },
  },
  {
    type: "payment",
    config: {
      provider: "ezpay",
      department: "environmental-health",
      paymentCode: "OMT-FEE",
      amount: {
        if: [
          { "==": [{ var: "values.applying-for.applying-for" }, "business"] },
          FEE,
          0,
        ],
      },
      description: "Offensive matter licence fee",
      customerEmailPath: "personal-and-contact-details.applicant-email",
      customerNamePath: "personal-and-contact-details.applicant-first-name",
    },
  },
  {
    type: "webhook",
    config: {
      endpoint: { env: "FORM_WEBHOOK_E2E_URL", path: "intake" },
      headers: WEBHOOK_HEADER,
      auth: {
        scheme: "apiKey",
        header: "X-Api-Key",
        secretEnv: "FORM_WEBHOOK_E2E_KEY",
      },
    },
  },
] as unknown as Processor[];

/** The worked example with the added processors. */
async function v2Form() {
  const definition = await v2Definition();
  definition.processors.push(...v2Added);
  return definition;
}

type Source = "v2 from a file" | "v2 through api_v2" | "v1 from its file";

/** Where `source` reads its forms from: a folder, and api_v2's answer. */
async function recipesFor(source: Source, tempRoots: string[]) {
  if (source === "v1 from its file") return { root: RECIPES_ROOT };
  const definition = await v2Form();
  if (source === "v2 through api_v2") {
    // api_v2 holds the v2 definition; the folder still has the v1 file,
    // which api_v2's set replaces. api_v2 mode doesn't read the hash.
    // Its answer is stubbed until #96: a real api_v2's import refuses a
    // file without `formId` (apps/api_v2/src/form-recipes.ts), so it can't
    // hold a v2 definition yet.
    return {
      root: RECIPES_ROOT,
      apiV2: { form_id: V2_ID, sha256: "unused", recipe: definition },
    };
  }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "e2e-91-"));
  tempRoots.push(root);
  await fs.writeFile(
    path.join(root, `${V2_ID}.json`),
    JSON.stringify(definition, null, 2),
  );
  return { root };
}

interface Post {
  url: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

/** The API over `source`, with every outside call recorded. */
async function boot(source: Source, tempRoots: string[]) {
  const { root, apiV2 } = await recipesFor(source, tempRoots);

  // The outside world.
  const emails: SendEmailCommand["input"][] = [];
  const posts: Post[] = [];
  const http = {
    request: vi.fn(
      (req: { url: string; data: string; headers: Record<string, string> }) => {
        posts.push({
          url: req.url,
          body: JSON.parse(req.data),
          headers: req.headers,
        });
        return of({ status: 200, data: {} });
      },
    ),
  };
  const ezpay = {
    createPayment: vi
      .fn()
      .mockResolvedValue({ token: "tok", url: PAYMENT_URL }),
    verifyPayment: vi.fn().mockResolvedValue({
      status: "Success",
      transactionNumber: "TX-1",
      amount: FEE,
      processor: "card",
      dateSettled: null,
      account: "acct",
    }),
  };
  const slack = { notify: vi.fn() };

  // The database.
  const rows: Record<string, unknown>[] = [];
  const matches = (where: Record<string, unknown>) => (row: object) =>
    Object.entries(where).every(
      ([k, v]) => (row as Record<string, unknown>)[k] === v,
    );
  const submissions = {
    findOne: async ({ where }: { where: Record<string, unknown> }) =>
      rows.find(matches(where)) ?? null,
    create: (data: object) => ({ ...data }),
    save: async (row: Record<string, unknown>) => {
      if (!row.id) rows.push(Object.assign(row, { id: `sub-${rows.length}` }));
      return row;
    },
    markProcessorsFailed: vi.fn(),
    markCamsDelivered: vi.fn(),
  };
  const payments: Record<string, unknown>[] = [];
  const paymentRepo = {
    create: (draft: object) => ({ ...draft }),
    findOrCreate: async (draft: Record<string, unknown>) => {
      payments.push(Object.assign(draft, { id: `pay-${payments.length}` }));
      return draft;
    },
    save: async (row: object) => row,
    findByReference: async (referenceNumber: string) =>
      payments.find((p) => p.referenceNumber === referenceNumber) ?? null,
  };
  const dataSource = {
    getRepository: () => ({
      findOne: async () => null,
      create: (row: object) => row,
      save: async (row: object) => row,
    }),
    transaction: <T>(work: (manager: object) => Promise<T>) =>
      work({ getRepository: () => submissions }),
  };

  // Each environment's form_config.
  const formConfig = {
    resolveMdaEmail: async () => MDA_INBOX,
    resolveDepartmentName: async () => "Environmental Health",
    resolveMinistryKey: async () => "MOH",
    resolveProcessors: async () =>
      source === "v1 from its file" ? v1Added : [],
  };
  // Public, as an enabled service_status row makes a preview form.
  const serviceStatus = {
    list: async () => [],
    getStatus: async () => ServiceStatus.ENABLED,
  };
  const config = {
    get: (key: string, fallback?: unknown) =>
      (
        ({
          RECIPE_SOURCE: apiV2 ? "api_v2" : "files",
          FORM_RECIPES_URL: "https://api-v2.example.invalid",
        }) as Record<string, unknown>
      )[key] ?? fallback,
  } as unknown as ConfigService;

  // The API.
  const loader = new RecipeFileLoaderService(root);
  await loader.loadAll();
  const registry = new RegistryService({ find: async () => [] } as never);
  const events = new EventEmitter2();
  const formDefs = new FormDefinitionsService(
    registry,
    loader,
    formConfig as never,
    serviceStatus as never,
  );
  const apiV2Recipes = new ApiV2RecipesService(
    loader,
    registry,
    config,
    events,
  );
  if (apiV2) {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ forms: [apiV2] }), { status: 200 }),
      ),
    );
    apiV2Recipes.onApplicationBootstrap();
    await vi.waitFor(() =>
      expect(apiV2Recipes.status().installed).toBeTruthy(),
    );
  }
  const expressions = new ExpressionsService();
  const routing = new CatchmentRoutingService(new CatchmentGeometryService());
  routing.onModuleInit();
  const files = { verifySubmissionFiles: async () => ({}) };
  const destinations = new WebhookDestinationsService(formConfig as never);
  const deptKeys = new DepartmentKeyResolver({
    "environmental-health": "not-a-real-key",
  });
  const factory = new ProcessorFactory([
    new EmailProcessor(
      config,
      {
        client: {
          send: async ({ input }: SendEmailCommand) => {
            emails.push(input);
            return { MessageId: `ses-${emails.length}` };
          },
        },
        from: "noreply@gov.bb",
      } as never,
      new EmailTemplateService(),
      new EmailBodyBuilder(formDefs, config),
      files as never,
      formConfig as never,
      { resolveMdaEmail: async () => null } as never,
      { record: vi.fn() } as never,
    ),
    new CamsProcessor(
      http as never,
      destinations,
      formDefs,
      submissions as never,
    ),
    new WebhookProcessor(
      http as never,
      destinations,
      formDefs,
      submissions as never,
    ),
    new PaymentProcessor(
      ezpay as never,
      deptKeys,
      paymentRepo as never,
      events,
    ),
  ]);
  const sqs = { enabled: false, queueUrl: "" };
  const listener = new SubmissionProcessorListener(
    factory,
    {} as never,
    sqs as never,
    expressions,
    submissions as never,
    formDefs,
    slack as never,
  );
  // What `@OnEvent` does, with each run kept to wait for.
  const runs: Promise<void>[] = [];
  events.on("submission.created", (event: SubmissionCreatedEvent) => {
    runs.push(listener.handleSubmissionCreated(event));
  });
  const service = new SubmissionsService(
    submissions as never,
    new SubmissionPipelineService(
      { findById: () => null } as never,
      formDefs,
      files as never,
    ),
    events,
    factory,
    expressions,
    routing,
    formDefs,
  );
  const paymentWebhook = new PaymentWebhookService(
    ezpay as never,
    paymentRepo as never,
    deptKeys,
    dataSource as never,
    events,
    formDefs,
    slack as never,
    sqs as never,
  );

  const module = await Test.createTestingModule({
    controllers: [FormDefinitionsController, SubmissionsController],
    providers: [
      { provide: FormDefinitionsService, useValue: formDefs },
      { provide: SubmissionsService, useValue: service },
      { provide: FormDisabledOverridesService, useValue: { find: () => null } },
      {
        provide: ContentService,
        useValue: { categoryForForm: () => undefined },
      },
      { provide: ConfigService, useValue: config },
      SubmissionPayloadSizePipe,
    ],
  }).compile();
  const app: INestApplication = module.createNestApplication();
  // As main.ts sets them up.
  app.useGlobalFilters(
    new GlobalExceptionFilter({
      recordValidationFailure: vi.fn(),
      recordHttpError: vi.fn(),
    } as unknown as MetricsService),
  );
  app.useGlobalInterceptors(new ResponseInterceptor());
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }),
  );
  await app.init();

  return {
    /** `POST /submissions`, then every processor it set off. */
    submit: async (values: object, key: string) => {
      const res = await request(app.getHttpServer())
        .post("/submissions")
        .set("idempotency-key", key)
        .send({ formId: V2_ID, values });
      await Promise.all(runs.splice(0));
      return res;
    },
    getForm: () =>
      request(app.getHttpServer()).get(`/form-definitions/${V2_ID}`),
    /** EZPay's webhook for the one payment, then every processor it set off. */
    pay: async () => {
      const [payment] = payments;
      await paymentWebhook.handleEzpayCallback({
        _reference: payment.referenceNumber as string,
        _status: "Success",
        _transaction_number: "TX-1",
        _amount: String(FEE),
      });
      await Promise.all(runs.splice(0));
    },
    emails,
    posts,
    ezpay,
    slack,
    rows,
    submissions,
    close: async () => {
      apiV2Recipes.onModuleDestroy();
      await app.close();
    },
  };
}

type Api = Awaited<ReturnType<typeof boot>>;

const html = (email: SendEmailCommand["input"]) =>
  email.Content?.Simple?.Body?.Html?.Data ?? "";

/** What reached SES, CAMS and the webhook for one submission. */
function expectDelivered(
  api: Api,
  {
    reference,
    programmeCode,
    routed,
    paid,
  }: {
    reference: string;
    programmeCode: string;
    /** Whether the receipt names the polyclinic the coordinate routed to. */
    routed: boolean;
    /** Whether the MDA's summary shows the confirmed payment. */
    paid: boolean;
  },
) {
  const [row] = api.rows;
  // Three emails: the applicant's receipt, and the MDA's summary to its
  // inbox and to the parish office its lookup picked.
  const to = (address: string) =>
    api.emails.find((e) => e.Destination?.ToAddresses?.[0] === address);
  const receipt = to("jane@example.com");
  const summary = to(MDA_INBOX);
  const parish = to(PARISH_INBOX);
  expect(api.emails).toHaveLength(3);
  expect(receipt?.Content?.Simple?.Subject?.Data).toBe(
    "Your application for an offensive matter licence to move sewage and other harmful waste has been received",
  );
  expect(summary?.Content?.Simple?.Subject?.Data).toBe(SUMMARY_SUBJECT);
  expect(parish?.Content?.Simple?.Subject?.Data).toBe(SUMMARY_SUBJECT);
  // The receipt names the reference and holds none of the answers; the
  // MDA's summaries list them.
  expect(html(receipt!)).toContain(reference);
  expect(html(receipt!)).not.toContain("M 1234");
  expect(html(summary!)).toContain("M 1234");
  expect(html(parish!)).toContain("M 1234");
  // A routed receipt names its polyclinic's contact line only; otherwise it
  // lists every polyclinic.
  if (routed) {
    expect(html(receipt!)).toContain(POLYCLINIC);
    expect(html(receipt!)).not.toContain("St. Philip Polyclinic");
  } else {
    expect(html(receipt!)).toContain("St. Philip Polyclinic");
  }
  for (const text of [`$${FEE}.00`, "TX-1"]) {
    if (paid) expect(html(summary!)).toContain(text);
    else expect(html(summary!)).not.toContain(text);
  }

  // CAMS: the case, to the MDA's destination, coded for the polyclinic.
  const cams = api.posts.filter((p) => p.url === CAMS_URL);
  expect(cams).toHaveLength(1);
  expect(cams[0].headers).toMatchObject({ "X-API-Key": CAMS_KEY });
  expect(cams[0].body).toMatchObject({
    code: reference,
    programme_code: programmeCode,
    applicant: {
      name: "Jane Doe",
      email: "jane@example.com",
      phone: "+1 246 418 1234, +1 246 418 5678",
    },
    form_data: {
      "operator-address": expect.objectContaining({
        "operator-address-coordinates": POINT,
      }),
    },
  });

  // Recorded as delivered, for the status lookup.
  expect(api.submissions.markCamsDelivered).toHaveBeenCalledTimes(1);
  expect(api.submissions.markCamsDelivered).toHaveBeenCalledWith(row.id);

  // The webhook: the submission's envelope, with its key and header.
  const hooks = api.posts.filter((p) => p.url === `${WEBHOOK_BASE}/intake`);
  expect(hooks).toHaveLength(1);
  expect(hooks[0].headers).toMatchObject({
    "X-Api-Key": WEBHOOK_KEY,
    ...WEBHOOK_HEADER,
  });
  expect(hooks[0].body).toMatchObject({
    event: "submission.created",
    data: {
      submissionId: row.id,
      formId: V2_ID,
      values: expect.objectContaining({
        "personal-and-contact-details": expect.objectContaining({
          "applicant-email": "jane@example.com",
        }),
      }),
    },
  });

  // Nothing failed quietly.
  expect(api.submissions.markProcessorsFailed).not.toHaveBeenCalled();
  expect(api.slack.notify).not.toHaveBeenCalled();
}

describe("a form end to end on the API (#91)", () => {
  const tempRoots: string[] = [];

  beforeAll(() => {
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    vi.spyOn(Logger.prototype, "debug").mockImplementation(() => {});
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
  });

  beforeEach(() => {
    (lookup as unknown as Mock).mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
    ]);
    for (const [name, value] of Object.entries(WEBHOOK_ENV))
      vi.stubEnv(name, value);
    vi.stubEnv(
      "MDA_WEBHOOK_DESTINATIONS",
      JSON.stringify({ MOH: { url: CAMS_URL, secret: CAMS_KEY } }),
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    for (const root of tempRoots)
      await fs.rm(root, { recursive: true, force: true });
  });

  it("uses a v2 definition the definition validator accepts", async () => {
    expect(
      v2.validateDefinition(await v2Form(), REGISTRY_COMPONENTS_V2),
    ).toEqual([]);
  });

  describe.each<Source>([
    "v2 from a file",
    "v2 through api_v2",
    "v1 from its file",
  ])("%s", (source) => {
    const isV2 = source !== "v1 from its file";
    let api: Api;

    beforeEach(async () => {
      api = await boot(source, tempRoots);
    });
    afterEach(() => api.close());

    it("serves its contract, without its processors", async () => {
      const res = await api.getForm();

      expect(res.status).toBe(200);
      const form = res.body.data;
      expect(form).not.toHaveProperty("processors");
      if (isV2) {
        expect(form).toMatchObject({ schemaVersion: 2, id: V2_ID });
        // The added webhook is in the definition, not in what is served.
        expect(JSON.stringify(form)).not.toContain("FORM_WEBHOOK_E2E_URL");
      } else {
        expect(form).toMatchObject({ formId: V2_ID, requiresPayment: true });
      }
    });

    it("refuses invalid answers with a 422 naming the question, storing and sending nothing", async () => {
      const res = await api.submit(INVALID, "invalid");

      expect(res.status).toBe(422);
      expect(res.body.meta.errors).toEqual({
        "personal-and-contact-details": {
          "applicant-email": [
            "Enter an email address in the correct format, such as name@example.com.",
          ],
        },
      });
      expect(api.rows).toEqual([]);
      expect(api.emails).toEqual([]);
      expect(api.posts).toEqual([]);
      expect(api.ezpay.createPayment).not.toHaveBeenCalled();
    });

    it("takes valid answers with a 201, and sends the emails, the CAMS case and the webhook", async () => {
      const res = await api.submit(FREE, "free");

      expect(res.status).toBe(201);
      const reference = res.body.data.referenceCode as string;
      expect(reference).toMatch(/^MOH-OMT-/);
      expect(res.body.meta).toMatchObject({
        resolvedPolyclinic: POLYCLINIC,
        trackable: true,
      });
      expect(api.rows).toEqual([
        expect.objectContaining({
          status: FormSubmissionStatus.SUBMITTED,
          meta: expect.objectContaining(isV2 ? { formSchemaVersion: 2 } : {}),
        }),
      ]);
      // The fee is waived, so no payment opens.
      expect(api.ezpay.createPayment).not.toHaveBeenCalled();
      expectDelivered(api, {
        reference,
        programmeCode: ROUTED_CODE,
        routed: true,
        paid: false,
      });
    });

    it("holds a paid submission for its payment, then sends it on once EZPay confirms it", async () => {
      const res = await api.submit(PAID, "paid");

      expect(res.status).toBe(200);
      expect(res.body.meta?.deferred).toMatchObject({
        paymentUrl: PAYMENT_URL,
        amount: FEE,
      });
      expect(api.ezpay.createPayment).toHaveBeenCalledTimes(1);
      expect(api.ezpay.createPayment).toHaveBeenCalledWith(
        expect.objectContaining({
          paymentCode: "OMT-FEE",
          amount: FEE,
          customerEmail: "jane@example.com",
          customerName: "Jane",
          description: "Offensive matter licence fee",
        }),
        "not-a-real-key",
      );
      expect(api.rows).toEqual([
        expect.objectContaining({
          status: FormSubmissionStatus.PENDING_PAYMENT,
        }),
      ]);
      // Nothing is sent until it's paid.
      expect(api.emails).toEqual([]);
      expect(api.posts).toEqual([]);

      await api.pay();

      expect(api.rows[0]).toMatchObject({
        status: FormSubmissionStatus.SUBMITTED,
      });
      expectDelivered(api, {
        reference: res.body.data.referenceCode,
        // #249: the event sent on after payment carries no resolved
        // catchment, so CAMS gets the base programme code, not the
        // polyclinic's. Change this to ROUTED_CODE when #249 is fixed.
        programmeCode: BASE_CODE,
        // #249 too: with no resolved catchment, the receipt lists every
        // polyclinic. Change this to true when #249 is fixed.
        routed: false,
        paid: true,
      });
      // EZPay was asked to open one session only.
      expect(api.ezpay.createPayment).toHaveBeenCalledTimes(1);
    });
  });
});
