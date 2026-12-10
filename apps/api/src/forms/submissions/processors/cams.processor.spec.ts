import type { Mock, MockInstance } from "vitest";
import { Logger } from "@nestjs/common";
import type { HttpService } from "@nestjs/axios";
import { of, throwError } from "rxjs";

vi.mock("node:dns/promises", () => ({ lookup: vi.fn() }));
import { lookup } from "node:dns/promises";

import type { PlacedForm } from "@govtech-bb/form-runtime";
import type { ServiceContract, v2 } from "@govtech-bb/form-types";
import { v2Definition } from "@/forms/form-definitions/__fixtures__/v2-definition";
import {
  WORKED_EXAMPLE_ANSWERS,
  submitV1,
  submitV2,
  v1Recipe,
} from "@/forms/form-definitions/__fixtures__/v2-submission";
import { hydrateDefinition } from "@/registry/hydrate-definition";
import type { WebhookDestinationsService } from "@/forms/webhook-destinations/webhook-destinations.service";
import type { FormDefinitionsService } from "../../form-definitions/form-definitions.service";
import type { FormSubmissionRepository } from "../form-submission.repository";
import type { SubmissionCreatedEvent } from "../submissions.types";
import { CamsProcessor } from "./cams.processor";
import { WebhookProcessor } from "./webhook.processor";
import { WebhookConfigError } from "./webhook-errors";
import { NonRetryableError } from "./non-retryable-error";
import { camsMapping } from "./webhook-mapping";

// A v2 form's CAMS connector (#77), against its v1 twin's mapped webhook.
// Everything a log or error could leak:
const DEST = {
  url: "https://cms.example.gov.bb/api/cases",
  secret: "not-a-real-key",
};
const ANSWER = "Ada";

const request = vi.fn();
const http = { request } as unknown as HttpService;
const resolveWebhookDestination = vi.fn();
const destinations = {
  resolveWebhookDestination,
} as unknown as WebhookDestinationsService;
const findByFormId = vi.fn();
const findV2ByFormId = vi.fn();
const formDefinitions = {
  findByFormId,
  findV2ByFormId,
} as unknown as FormDefinitionsService;
const markCamsDelivered = vi.fn();
const submissions = {
  markCamsDelivered,
} as unknown as FormSubmissionRepository;

const cams = new CamsProcessor(
  http,
  destinations,
  formDefinitions,
  submissions,
);
const webhook = new WebhookProcessor(
  http,
  destinations,
  formDefinitions,
  submissions,
);

type Sent = {
  method: string;
  url: string;
  data: string;
  headers: Record<string, string>;
  timeout: number;
  maxRedirects: number;
};
const sent = (i = 0): Sent => request.mock.calls[i][0];
/** A request as CAMS reads it, with the body parsed. */
const received = (i = 0) => {
  const { method, url, headers, timeout, maxRedirects, data } = sent(i);
  return {
    method,
    url,
    headers,
    timeout,
    maxRedirects,
    data: JSON.parse(data),
  };
};

let logSpies: MockInstance[] = [];
const logs = () => logSpies.flatMap((spy) => spy.mock.calls.flat().map(String));

beforeEach(() => {
  vi.restoreAllMocks();
  request.mockReset().mockReturnValue(of({ status: 201, data: {} }));
  (lookup as unknown as Mock).mockResolvedValue([
    { address: "93.184.216.34", family: 4 },
  ]);
  resolveWebhookDestination.mockReset().mockResolvedValue(DEST);
  findByFormId.mockReset();
  findV2ByFormId.mockReset();
  markCamsDelivered.mockReset().mockResolvedValue(undefined);
  logSpies = (["log", "warn", "error"] as const).map((level) =>
    vi.spyOn(Logger.prototype, level).mockImplementation(() => {}),
  );
});

/* ── a small form and its v1 twin: numbers, a date, an accordion ─────────── */

const question = (id: string, fields: object = {}) => ({
  type: "question",
  id,
  label: `Label ${id}`,
  kind: "text",
  ...fields,
});
const FOOD = [
  { id: "chicken", label: "Chicken", value: "chicken" },
  { id: "popcorn", label: "Popcorn", value: "popcorn" },
];

// Ids differ from keys where #64 allows it: the connector names ids, CAMS
// gets keys, which are the v1 twin's step and field ids.
const DEFINITION = {
  schemaVersion: 2,
  id: "fee-form",
  title: "Fee form",
  mode: "application",
  locale: "en-GB",
  timeZone: "America/Barbados",
  settings: { visibility: "public", hiddenAnswers: "retain" },
  steps: [
    {
      id: "about-you",
      key: "applicant",
      role: "questions",
      title: "About you",
      elements: [
        question("first-name"),
        question("applicant-email", { key: "email", kind: "email" }),
        question("phone", { kind: "phone" }),
        question("fee", { kind: "number", config: { step: 0.01 } }),
        question("count", { kind: "number" }),
        question("dob", { kind: "date" }),
        // Repeated questions: a list of answers, each converted (#7, #202).
        question("fees", {
          kind: "number",
          config: { step: 0.01 },
          repeat: { min: 1, max: 3 },
        }),
        question("dates", { kind: "date", repeat: { min: 1, max: 3 } }),
        question("food-served", {
          kind: "choice",
          options: FOOD,
          config: {
            selection: "multiple",
            presentation: "accordion",
            groups: [
              {
                id: "meat",
                label: "Meat",
                higherRisk: true,
                optionIds: ["chicken"],
              },
              { id: "snacks", label: "Snacks", optionIds: ["popcorn"] },
            ],
          },
        }),
      ],
    },
    {
      id: "declaration",
      role: "questions",
      title: "Declaration",
      elements: [question("agree")],
    },
  ],
  processors: [
    {
      type: "cams",
      config: {
        programmeCode: "FEES",
        applicant: {
          name: ["first-name"],
          email: "applicant-email",
          phone: "phone",
        },
        excludeSteps: ["declaration"],
      },
    },
  ],
} as unknown as PlacedForm;

const v1Field = (fieldId: string, htmlType: string, more: object = {}) => ({
  fieldId,
  label: `Label ${fieldId === "email" ? "applicant-email" : fieldId}`,
  htmlType,
  ...more,
});
const CONTRACT = {
  formId: "fee-form",
  steps: [
    {
      stepId: "applicant",
      title: "About you",
      elements: [
        v1Field("first-name", "text"),
        v1Field("email", "email"),
        v1Field("phone", "tel"),
        v1Field("fee", "number"),
        v1Field("count", "number"),
        v1Field("dob", "date"),
        v1Field("fees", "number"),
        v1Field("dates", "date"),
        v1Field("food-served", "checkbox-accordion", {
          groups: [
            {
              label: "Meat",
              higherRisk: true,
              options: [FOOD[0]],
            },
            { label: "Snacks", options: [FOOD[1]] },
          ],
        }),
      ],
    },
    {
      stepId: "declaration",
      title: "Declaration",
      elements: [v1Field("agree", "text")],
    },
  ],
} as unknown as ServiceContract;

const answers = (dob: unknown) => ({
  applicant: {
    "first-name": ANSWER,
    email: "ada@example.bb",
    phone: "421-1234",
    fee: "1250.50",
    count: "3",
    dob,
    fees: ["1250.50"],
    dates: [dob],
    "food-served": ["chicken"],
  },
  declaration: { agree: "yes" },
});

/** The small form's v2 submission, its connector at `processorIndex`. */
async function feeFormV2(
  event: Partial<SubmissionCreatedEvent> = {},
): Promise<SubmissionCreatedEvent> {
  findV2ByFormId.mockResolvedValue({ definition: DEFINITION });
  return submitV2(DEFINITION, answers("2015-06-05"), {
    submissionId: "sub-7",
    referenceCode: "MOH-FEE-2612-ABCDEF",
    processors: [
      { type: "email", config: { recipient: { answer: "applicant-email" } } },
      ...(DEFINITION as unknown as v2.FormDefinition).processors!,
    ] as never,
    processorIndex: 1,
    ...event,
  });
}

/* ── #88's worked example and its v1 recipe ─────────────────────────────── */

/** Both twins submitted with the same answers, each with its CAMS hand-off
 * at index 1, and their stored meta and values. */
async function workedExample(groupByStep: boolean) {
  const { recipe, contract } = v1Recipe();
  const definition = hydrateDefinition(
    (await v2Definition()) as v2.FormDefinition,
  );
  for (const p of recipe.processors)
    if (p.config.mapping) p.config.mapping.groupByStep = groupByStep;
  for (const p of definition.processors ?? [])
    if (p.type === "cams") p.config.groupByStep = groupByStep;
  findByFormId.mockResolvedValue(contract);
  findV2ByFormId.mockResolvedValue({ definition });

  const event = { processorIndex: 1 };
  const v2Event = await submitV2(definition, WORKED_EXAMPLE_ANSWERS, {
    ...event,
    processors: definition.processors as never,
  });
  const v1Event = submitV1(contract, WORKED_EXAMPLE_ANSWERS, {
    ...event,
    processors: recipe.processors as never,
    meta: v2Event.meta,
  });
  return { v1Event, v2Event };
}

describe("CamsProcessor: the same request as the v1 twin's mapped webhook", () => {
  it.each([
    ["grouped by step", true],
    ["hoisted", false],
  ])(
    "#88's worked example, %s, with a repeating page",
    async (_, groupByStep) => {
      const { v1Event, v2Event } = await workedExample(groupByStep);

      await webhook.process(v1Event);
      await cams.process(v2Event);

      const [v1, v2] = [received(0), received(1)];
      expect(v2).toEqual(v1);
      expect(v2.url).toBe(DEST.url);
      expect(v2.method).toBe("POST");
      expect(v2.headers).toEqual({
        "Content-Type": "application/json",
        "X-Idempotency-Key": "sub-1:1",
        "X-API-Key": DEST.secret,
      });
      // The case itself, so an empty one can't pass.
      expect(v2.data.applicant).toEqual({
        name: "Jane Doe",
        email: "jane@example.com",
        phone: "+1 246 418 1234, +1 246 418 5678",
      });
      expect(v2.data.programme_code).toBe("OFFENSIVE_MATTER_LICENCE");
      const formData = v2.data.form_data;
      // The repeating page's entries, with option labels.
      expect(formData["vehicle-details"]).toHaveLength(2);
      expect(JSON.stringify(formData)).toContain(
        '"application-type":"Apply for a new licence"',
      );
      if (groupByStep)
        expect(formData["applying-for"]).toEqual({
          "applying-for": "Another person",
          "has-permission": "Yes",
        });
      else expect(formData["applying-for"]).toBe("Another person");
      expect(formData).not.toHaveProperty("declaration");
      expect(v2.data.sections.length).toBeGreaterThan(0);
    },
  );

  it("sends numbers and dates as v1 did, the higher-risk flag, and keys for ids (#7, #202, #2065)", async () => {
    const v2Event = await feeFormV2();
    findByFormId.mockResolvedValue(CONTRACT);
    const v1Event = {
      ...v2Event,
      values: answers({ day: "05", month: "06", year: "2015" }),
      meta: {
        submittedAt: v2Event.meta.submittedAt,
        activeStepIds: ["applicant", "declaration"],
        hiddenStepIds: [],
        activeFieldIds: {},
        hiddenFieldIds: {},
      },
      processors: [
        v2Event.processors[0],
        {
          type: "webhook",
          config: {
            mapping: {
              programmeCode: "FEES",
              applicant: {
                name: ["applicant.first-name"],
                email: "applicant.email",
                phone: "applicant.phone",
              },
              excludeSteps: ["declaration"],
            },
          },
        },
      ],
    } as unknown as SubmissionCreatedEvent;

    await webhook.process(v1Event);
    await cams.process(v2Event);

    // No v1 recipe repeats a date. v1's summary leaves one out of `sections`;
    // v2's shows it. Everything else matches.
    const v2 = received(1);
    const rows = v2.data.sections.flatMap(
      (s: { fields: object[] }) => s.fields,
    );
    expect(rows).toContainEqual({
      fieldId: "dates",
      label: "Label dates",
      value: "5 June 2015",
    });
    for (const s of v2.data.sections)
      s.fields = s.fields.filter(
        (f: { fieldId: string }) => f.fieldId !== "dates",
      );
    expect(v2).toEqual(received(0));
    expect(v2.data).toMatchObject({
      higher_risk: true,
      applicant: { name: ANSWER, email: "ada@example.bb", phone: "421-1234" },
      form_data: {
        fee: "1250.50",
        count: "3",
        dob: { day: "05", month: "06", year: "2015" },
        fees: ["1250.50"],
        dates: [{ day: "05", month: "06", year: "2015" }],
        "food-served": ["Chicken"],
      },
    });
  });
});

describe("CamsProcessor: destination, retries and the delivery stamp", () => {
  it("posts to the form's MDA destination with its API key (per MDA, as today)", async () => {
    await cams.process(await feeFormV2());

    expect(resolveWebhookDestination).toHaveBeenCalledExactlyOnceWith(
      "fee-form",
    );
    expect(sent().url).toBe(DEST.url);
    expect(sent().headers["X-API-Key"]).toBe(DEST.secret);
    expect(sent().timeout).toBe(10_000);
    expect(sent().maxRedirects).toBe(0);
    expect(findV2ByFormId).toHaveBeenCalledWith({
      formId: "fee-form",
      bypassVisibility: true,
    });
  });

  it("fails loud, with no request, when the form has no MDA destination", async () => {
    resolveWebhookDestination.mockResolvedValue(null);

    await expect(cams.process(await feeFormV2())).rejects.toBeInstanceOf(
      WebhookConfigError,
    );
    expect(request).not.toHaveBeenCalled();
    expect(markCamsDelivered).not.toHaveBeenCalled();
  });

  it("refuses a destination on a private address, with no request, and retries", async () => {
    (lookup as unknown as Mock).mockResolvedValue([
      { address: "10.0.0.5", family: 4 },
    ]);

    const err = await cams.process(await feeFormV2()).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("resolves to a private address");
    // Retryable: a DNS answer that fails may pass next time.
    expect(err).not.toBeInstanceOf(NonRetryableError);
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps X-Idempotency-Key stable across retries, and apart per entry", async () => {
    const p = await feeFormV2();
    await cams.process(p);
    await cams.process(p);
    const moved = await feeFormV2({
      processors: p.processors.slice(1),
      processorIndex: 0,
    });
    await cams.process(moved);

    const keys = [0, 1, 2].map((i) => sent(i).headers["X-Idempotency-Key"]);
    expect(keys).toEqual(["sub-7:1", "sub-7:1", "sub-7:0"]);
  });

  it("stamps cams_delivered_at once CAMS answers 2xx", async () => {
    await cams.process(await feeFormV2());

    expect(markCamsDelivered).toHaveBeenCalledExactlyOnceWith("sub-7");
    expect(markCamsDelivered.mock.invocationCallOrder[0]).toBeGreaterThan(
      request.mock.invocationCallOrder[0],
    );
  });

  it("stamps nothing when CAMS refuses the case", async () => {
    request.mockReturnValue(of({ status: 422, data: { echo: ANSWER } }));

    await expect(cams.process(await feeFormV2())).rejects.toThrow(
      "answered HTTP 422",
    );
    expect(markCamsDelivered).not.toHaveBeenCalled();
  });

  it("fails the hand-off when the stamp can't be written, so it retries", async () => {
    markCamsDelivered.mockRejectedValue(new Error("database down"));

    await expect(cams.process(await feeFormV2())).rejects.toThrow(
      "database down",
    );
  });

  it("sends the catchment's programme code when one resolved (#82 resolves it)", async () => {
    await cams.process(
      await feeFormV2({
        resolvedCatchment: {
          programmeCode: "FEES_BRANFORD_TAITT",
        } as SubmissionCreatedEvent["resolvedCatchment"],
      }),
    );

    expect(received().data.programme_code).toBe("FEES_BRANFORD_TAITT");
  });

  it("drops, without retrying, an entry that isn't a v2 CAMS connector", async () => {
    const p = await feeFormV2({ processorIndex: 0 });

    await expect(cams.process(p)).rejects.toBeInstanceOf(NonRetryableError);
    expect(resolveWebhookDestination).not.toHaveBeenCalled();
  });
});

describe("CamsProcessor: logs and errors", () => {
  it.each([
    ["is refused", () => of({ status: 422, data: { echo: ANSWER } })],
    [
      "can't be reached",
      () =>
        throwError(() =>
          Object.assign(new Error(`connect ${DEST.url} ${DEST.secret}`), {
            code: "ECONNREFUSED",
          }),
        ),
    ],
  ])("name no URL, key or answer when the request %s", async (_, reply) => {
    request.mockImplementation(reply);
    const err = await cams.process(await feeFormV2()).then(
      () => expect.fail("expected the delivery to fail"),
      (e: Error) => e,
    );

    expect(err.cause).toBeUndefined();
    for (const text of [err.message, ...logs()])
      for (const secret of ["cms.example", DEST.secret, ANSWER])
        expect(text).not.toContain(secret);
  });

  it("name no URL when the destination fails the URL check, nor on delivery", async () => {
    await cams.process(await feeFormV2());
    (lookup as unknown as Mock).mockResolvedValue([
      { address: "10.0.0.5", family: 4 },
    ]);
    const err = await cams.process(await feeFormV2()).catch((e: Error) => e);

    for (const text of [(err as Error).message, ...logs()])
      for (const secret of ["cms.example", DEST.secret, ANSWER])
        expect(text).not.toContain(secret);
    expect(logs().join("\n")).toContain("[cams] Delivered submission sub-7");
  });
});

describe("camsMapping", () => {
  it("reads the connector's question and page ids as keys", () => {
    const [connector] = (DEFINITION as unknown as v2.FormDefinition)
      .processors as Extract<v2.ResolvedProcessor, { type: "cams" }>[];

    expect(
      camsMapping(
        {
          ...connector.config,
          excludeSteps: ["about-you"],
          groupByStep: true,
        },
        DEFINITION,
      ),
    ).toEqual({
      programmeCode: "FEES",
      applicant: {
        name: ["applicant.first-name"],
        email: "applicant.email",
        phone: "applicant.phone",
      },
      excludeSteps: ["applicant"],
      groupByStep: true,
    });
  });
});
