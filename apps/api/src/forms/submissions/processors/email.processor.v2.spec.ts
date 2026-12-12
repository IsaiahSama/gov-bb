import * as fs from "node:fs";
import * as path from "node:path";
import type { ConfigService } from "@nestjs/config";
import type { SendEmailCommand } from "@aws-sdk/client-sesv2";
import {
  v2,
  type Processor,
  type ServiceContractRecipe,
} from "@govtech-bb/form-types";
import { convertProcessors } from "@govtech-bb/recipe-converter";
import {
  REGISTRY_COMPONENTS_V2,
  SCHOOL_EMAILS,
  SCHOOL_EMAIL_FALLBACK,
} from "@govtech-bb/registry";
import { ExpressionsService } from "@/expressions/expressions.service";
import { hydrateDefinition } from "@/registry/hydrate-definition";
import { hydrateForm } from "@/registry/hydrate-form";
import { NotificationOutcome } from "@/database/entities/notification-log.entity";
import {
  V2_ID,
  v2Definition,
} from "@/forms/form-definitions/__fixtures__/v2-definition";
import {
  WORKED_EXAMPLE_ANSWERS,
  submitV2,
  v1Recipe,
} from "@/forms/form-definitions/__fixtures__/v2-submission";
import { readBackV2 } from "../read-back-v2";
import type {
  SubmissionCreatedEvent,
  SubmissionValues,
} from "../submissions.types";
import { EmailProcessor } from "./email.processor";
import { NonRetryableError } from "./non-retryable-error";

// A raw (attachment) send carries what MailComposer was given, so two runs
// compare without MIME boundaries, dates or message ids.
vi.mock("nodemailer/lib/mail-composer", () => ({
  default: vi.fn(function (this: object, options: unknown) {
    Object.assign(this, {
      compile: () => ({
        build: async () => Buffer.from(JSON.stringify(options)),
      }),
    });
  }),
}));

const SUBMITTED_AT = "2026-12-10T15:00:00.000Z";
const prefix = `uploads/${V2_ID}`;
const file = (path: string, name: string, size: number) => [
  { key: `${prefix}/${path}/${name}`, name, size, type: "application/pdf" },
];

/** The worked example's answers with uploads on a page, on a repeat's entry,
 *  and one forged outside the form's prefix, which neither format sends. */
const answers = (): SubmissionValues => {
  const values = structuredClone(WORKED_EXAMPLE_ANSWERS) as SubmissionValues;
  Object.assign(values["personal-and-contact-details"], {
    "supporting-document": [
      ...file("personal-and-contact-details/supporting-document", "a.pdf", 10),
      { key: "uploads/other-form/x/y/z.pdf", name: "z.pdf", size: 1 },
    ],
  });
  Object.assign((values["vehicle-details"] as object[])[1], {
    "vehicle-photo": file("vehicle-details/vehicle-photo", "car.pdf", 0),
  });
  return values;
};

const CONTACT = "enquiries@health.gov.bb";

/** The worked example in both formats, each with two file questions and the
 *  same public contact address. */
async function forms() {
  const { recipe, contract } = v1Recipe();
  const step = (id: string) => contract.steps.find((s) => s.stepId === id)!;
  step("personal-and-contact-details").elements.push({
    fieldId: "supporting-document",
    htmlType: "file",
  } as never);
  step("vehicle-details").elements.push({
    fieldId: "vehicle-photo",
    htmlType: "file",
  } as never);
  contract.contactDetails = { email: CONTACT } as never;

  const definition = hydrateDefinition(
    (await v2Definition()) as v2.FormDefinition,
  );
  const page = (id: string) => definition.steps.find((p) => p.id === id)!;
  page("personal-and-contact-details").elements.push({
    type: "question",
    id: "supporting-document",
    kind: "file",
  } as never);
  page("vehicle-details").elements.push({
    type: "question",
    id: "vehicle-photo",
    kind: "file",
  } as never);
  definition.settings.contact = { email: CONTACT };

  const cams = {
    // The recipe's one webhook is its mapped (CAMS) one.
    v1: recipe.processors.find((p) => p.type === "webhook")!,
    v2: definition.processors!.find((p) => p.type === "cams")!,
  };
  return { contract, definition, cams };
}

type Options = { mdaEmail?: string | null; require?: boolean };

/** Runs one email entry and returns everything it sent and recorded. */
async function run(
  { contract, definition }: Awaited<ReturnType<typeof forms>>,
  event: SubmissionCreatedEvent,
  { mdaEmail = null, require = false }: Options = {},
) {
  const sends: unknown[] = [];
  const record = vi.fn().mockResolvedValue(undefined);
  const render = vi.fn(
    (templateId: string, ctx: unknown) =>
      `${templateId} ${JSON.stringify(ctx)}`,
  );
  const config = {
    get: (key: string) =>
      ({
        "email.defaultRecipient": "default-inbox@govtech.bb",
        "email.requireResolvedRecipient": require,
      })[key],
  } as unknown as ConfigService;
  const processor = new EmailProcessor(
    config,
    {
      client: {
        send: vi.fn(async ({ input }: SendEmailCommand) => {
          const raw = input.Content?.Raw?.Data;
          sends.push(
            raw
              ? {
                  ...input,
                  Content: { Raw: JSON.parse(Buffer.from(raw).toString()) },
                }
              : input,
          );
          return { MessageId: "ses-1" };
        }),
      },
      from: "noreply@gov.bb",
      coatOfArmsUrl: "https://alpha.gov.bb/arms.png",
    } as never,
    { render } as never,
    {
      build: async () => ({ formTitle: "body", sections: [] }),
      resolveContract: async () => contract,
      resolveContactDetails: async () => contract.contactDetails,
      resolveDefinition: async () => definition,
    } as never,
    {
      getObjectBytes: async (key: string) => Buffer.from(key),
      getSignedReadUrl: async (key: string) => `https://s3/${key}`,
    } as never,
    {
      resolveMdaEmail: async () => mdaEmail,
      resolveDepartmentName: async () => "Environmental Health",
    } as never,
    {} as never,
    { record } as never,
  );
  let error: unknown;
  try {
    await processor.process(event);
  } catch (err) {
    error = err;
  }
  return {
    sends,
    templates: render.mock.calls.map(([templateId]) => templateId),
    log: record.mock.calls.map(([row]) => row),
    failed:
      error === undefined
        ? "no"
        : error instanceof NonRetryableError
          ? "non-retryable"
          : "retryable",
  };
}

const event = (
  formSchemaVersion: 1 | 2,
  processors: unknown[],
  values = answers(),
  processorIndex = 0,
): SubmissionCreatedEvent => ({
  submissionId: "sub-1",
  referenceCode: "MOH-OMT-1",
  formId: V2_ID,
  idempotencyKey: "k",
  processors: processors as SubmissionCreatedEvent["processors"],
  processorIndex,
  values,
  meta: {
    schemaVersion: 2,
    pinnedFormVersion: null,
    draftId: null,
    activeStepIds: [],
    hiddenStepIds: [],
    activeFieldIds: {},
    hiddenFieldIds: {},
    visitedPages: [],
    submittedAt: SUBMITTED_AT,
    ...(formSchemaVersion === 2 && { formSchemaVersion: 2 as const }),
  },
});

const RECEIPT = "submission-received";
const SUMMARY = "submission-confirmation";
const SUBJECT =
  "Your application for an offensive matter licence to move sewage and other harmful waste has been received";

/* ── parity: each recipient kind converted forms use ─────────────────────── */

describe("a v2 email sends what its v1 recipe sends", () => {
  it.each<
    [
      string,
      string,
      unknown,
      string | undefined,
      Options & { blank?: boolean },
      { template?: string; outcome: string; attachments: boolean },
    ]
  >([
    [
      "the applicant's receipt, with its subject",
      "personal-and-contact-details.applicant-email",
      { answer: "applicant-email" },
      SUBJECT,
      {},
      {
        template: RECEIPT,
        outcome: NotificationOutcome.SENT,
        attachments: false,
      },
    ],
    [
      "the applicant's receipt, with the default subject",
      "personal-and-contact-details.applicant-email",
      { answer: "applicant-email" },
      undefined,
      {},
      {
        template: RECEIPT,
        outcome: NotificationOutcome.SENT,
        attachments: false,
      },
    ],
    [
      "a blank answer: no recipient, nothing sent",
      "personal-and-contact-details.applicant-email",
      { answer: "applicant-email" },
      undefined,
      { blank: true },
      { outcome: NotificationOutcome.NO_RECIPIENT, attachments: false },
    ],
    [
      "the MDA inbox from form_config, a list of two",
      "config.mdaEmail",
      { context: "departmentEmail" },
      undefined,
      { mdaEmail: "a@health.gov.bb, b@health.gov.bb" },
      {
        template: SUMMARY,
        outcome: NotificationOutcome.SENT,
        attachments: true,
      },
    ],
    [
      "the MDA inbox with no form_config row: the test inbox",
      "config.mdaEmail",
      { context: "departmentEmail" },
      undefined,
      {},
      {
        template: SUMMARY,
        outcome: NotificationOutcome.DEFAULTED,
        attachments: true,
      },
    ],
    [
      "the MDA inbox with no row under MDA_REQUIRE_RECIPIENT: retried, not sent",
      "config.mdaEmail",
      { context: "departmentEmail" },
      undefined,
      { require: true },
      { outcome: NotificationOutcome.FAILED, attachments: false },
    ],
    [
      "the form's public contact",
      "contactDetails.email",
      { contact: "email" },
      undefined,
      {},
      {
        template: SUMMARY,
        outcome: NotificationOutcome.SENT,
        attachments: true,
      },
    ],
    [
      "a fixed address, with a subject",
      "licensing@health.gov.bb",
      "licensing@health.gov.bb",
      "New licence application",
      {},
      {
        template: SUMMARY,
        outcome: NotificationOutcome.SENT,
        attachments: true,
      },
    ],
  ])("%s", async (_, recipientField, recipient, subject, options, expected) => {
    const both = await forms();
    const values = answers();
    if (options.blank)
      delete (
        values["personal-and-contact-details"] as Record<string, unknown>
      )["applicant-email"];
    const withSubject = subject ? { subject } : {};
    // The recipe converter writes the v2 entry for the v1 one (#263).
    const [converted] = convertProcessors(
      {
        processors: [
          { type: "email", config: { recipientField, ...withSubject } },
        ],
      } as never,
      [
        {
          stepId: "personal-and-contact-details",
          fieldId: "applicant-email",
          id: "applicant-email",
          key: "applicant-email",
        },
      ],
    );
    expect(converted).toEqual({
      type: "email",
      config: { recipient, ...withSubject },
    });

    const v1 = await run(
      both,
      event(
        1,
        [
          { type: "email", config: { recipientField, ...withSubject } },
          both.cams.v1,
        ],
        values,
      ),
      options,
    );
    const v2 = await run(
      both,
      event(2, [converted, both.cams.v2], values),
      options,
    );

    // An error names a v1 path, or a v2 question id: compare the rest.
    const named = (result: typeof v1) => ({
      ...result,
      log: result.log.map((row) => ({ ...row, error: Boolean(row.error) })),
    });
    expect(named(v2)).toEqual(named(v1));
    // Not equal by both doing nothing.
    expect(v2.log).toEqual([
      expect.objectContaining({ outcome: expected.outcome }),
    ]);
    expect(v2.templates).toEqual(expected.template ? [expected.template] : []);
    const raw = JSON.stringify(v2.sends);
    expect(raw.includes("a.pdf")).toBe(expected.attachments);
    expect(raw.includes("car.pdf")).toBe(expected.attachments);
    expect(raw).not.toContain("z.pdf");
  });
});

/* ── v2 only ─────────────────────────────────────────────────────────────── */

describe("v2 email entries", () => {
  it("sends each of any number of emails to its own recipient, and never sends a label", async () => {
    const both = await forms();
    const processors = [
      {
        type: "email",
        config: { recipient: { answer: "applicant-email" }, label: "Receipt" },
      },
      {
        type: "email",
        config: { recipient: "one@health.gov.bb", label: "Unit one" },
      },
      {
        type: "email",
        config: { recipient: "two@health.gov.bb", subject: "Two" },
      },
    ];
    const runs = await Promise.all(
      processors.map((_, i) => run(both, event(2, processors, answers(), i))),
    );

    expect(
      runs.map(({ sends }) =>
        (sends as { Destination: { ToAddresses: string[] } }[]).map(
          (s) => s.Destination.ToAddresses,
        ),
      ),
    ).toEqual([
      [["jane@example.com"]],
      [["one@health.gov.bb"]],
      [["two@health.gov.bb"]],
    ]);
    const sent = JSON.stringify(runs.map(({ sends }) => sends));
    expect(sent).not.toContain("Receipt");
    expect(sent).not.toContain("Unit one");
  });

  // The listener evaluates expressions (#218), a recipient's too (#247): an
  // entry that reaches the handler still holding one is refused.
  it.each([
    [
      "an answer-dependent subject",
      {
        recipient: "one@health.gov.bb",
        subject: { op: "toText", args: [{ answer: "applicant-first-name" }] },
      },
    ],
    [
      "an expression recipient",
      { recipient: { op: "toText", args: [{ answer: "applicant-email" }] } },
    ],
    ["no recipient", {}],
  ])(
    "fails %s non-retryably, sending nothing, until expressions are evaluated",
    async (_, config) => {
      const result = await run(
        await forms(),
        event(2, [{ type: "email", config }]),
      );

      expect(result).toMatchObject({ failed: "non-retryable", sends: [] });
    },
  );

  it("reads no recipient from a repeating page's question, which the definition check refuses", async () => {
    const result = await run(
      await forms(),
      event(2, [
        {
          type: "email",
          config: { recipient: { answer: "vehicle-registration-number" } },
        },
      ]),
    );

    expect(result).toMatchObject({
      failed: "non-retryable",
      sends: [],
      log: [
        expect.objectContaining({ outcome: NotificationOutcome.NO_RECIPIENT }),
      ],
    });
  });

  it("names a fixed recipient by its kind in errors, never its address", async () => {
    const result = await run(
      await forms(),
      event(2, [{ type: "email", config: { recipient: " , " } }]),
    );
    expect(result.log).toEqual([
      expect.objectContaining({
        recipientKind: "literal",
        error: 'Could not resolve recipient at "literal"',
      }),
    ]);
  });
});

/* ── the textbook grant's school email (#247) ────────────────────────────── */

describe("the textbook grant's emails go where v1 sends them", () => {
  const FORM_ID = "get-a-primary-school-textbook-grant";
  const recipe = JSON.parse(
    fs.readFileSync(
      path.resolve(__dirname, `../../form-definitions/recipes/${FORM_ID}.json`),
      "utf8",
    ),
  ) as ServiceContractRecipe;
  const v1Processors = recipe.processors as Processor[];
  // Its three emails as the recipe converter writes them (#263), reading
  // the two questions below.
  const processors = convertProcessors(
    recipe,
    [
      ["applicant-details", "applicant-email"],
      ["school-details", "child-school"],
    ].map(([stepId, fieldId]) => ({
      stepId: stepId!,
      fieldId,
      id: fieldId!,
      key: fieldId!,
    })),
  );
  // The pages those emails read, as the recipe asks them.
  const source = {
    schemaVersion: 2,
    id: FORM_ID,
    title: recipe.title,
    mode: "application",
    locale: "en-GB",
    timeZone: "America/Barbados",
    settings: { visibility: "preview", hiddenAnswers: "retain" },
    steps: [
      {
        id: "applicant-details",
        role: "questions",
        title: "Your details",
        elements: [
          { type: "question", ref: "components/email", id: "applicant-email" },
        ],
      },
      {
        id: "school-details",
        role: "questions",
        title: "Tell us about the school",
        elements: [
          {
            type: "question",
            ref: "components/primary-school",
            id: "child-school",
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
        title: "Submitted",
        elements: [],
      },
    ],
    processors,
  } as unknown as v2.FormDefinition;
  const definition = hydrateDefinition(source);
  // The options are SCHOOL_EMAILS' keys, so only a school the map lacks
  // reaches the fallback: v1 sends it there.
  const question = definition.steps[1].elements[0] as v2.Question & {
    options: unknown[];
  };
  question.options.push({
    id: "not-listed",
    label: "Not listed",
    value: "not-listed",
  });
  const both = { contract: hydrateForm(recipe), definition } as Awaited<
    ReturnType<typeof forms>
  >;
  const expressions = new ExpressionsService();

  it("is a definition the API loads", () => {
    expect(v2.validateDefinition(source, REGISTRY_COMPONENTS_V2)).toEqual([]);
  });

  /** Sends the three emails under v1 and v2 for these school answers, and
   *  expects the school's to go to `address` under both. */
  async function sendsSchoolEmail(
    school: Record<string, string>,
    address: string,
    form = definition,
  ) {
    const values: SubmissionValues = {
      "applicant-details": { "applicant-email": "jane@example.com" },
      "school-details": school,
    };
    // v1: the listener resolves the recipe's json-logic, then each entry
    // sends.
    const v1 = expressions.resolveProcessors(v1Processors, { values });
    // v2: the listener evaluates the stored submission's expressions.
    const stored = await submitV2(form, values, {
      processors: processors as never,
    });
    const v2Resolved = expressions.resolveProcessorsV2(
      stored.processors,
      readBackV2(form, stored).context,
    );
    expect(v2Resolved.filter((p) => p instanceof Error)).toEqual([]);

    const sent = async (version: 1 | 2, resolved: unknown[], i: number) => {
      const result = await run(both, {
        ...event(version, resolved, values, i),
        formId: FORM_ID,
      });
      return {
        ...result,
        to: (result.sends as { Destination: { ToAddresses: string[] } }[]).map(
          (s) => s.Destination.ToAddresses,
        ),
      };
    };
    for (const i of [0, 1, 2])
      expect(await sent(2, v2Resolved, i)).toEqual(await sent(1, v1, i));
    // Not equal by both doing nothing.
    const runs = await Promise.all(
      [0, 1, 2].map((i) => sent(2, v2Resolved, i)),
    );
    expect(runs.map(({ to, templates }) => ({ to, templates }))).toEqual([
      { to: [["jane@example.com"]], templates: [RECEIPT] },
      { to: [[address]], templates: [SUMMARY] },
      { to: [["default-inbox@govtech.bb"]], templates: [SUMMARY] },
    ]);
  }

  it.each([
    ...Object.entries(SCHOOL_EMAILS),
    ["not-listed", SCHOOL_EMAIL_FALLBACK],
  ])("for %s, sends the school's email to %s", (key, address) =>
    sendsSchoolEmail({ "child-school": key }, address),
  );

  // v1 looks up "undefined", v2 the coalesce's "": neither is a school.
  // The school is optional here, so v2's pipeline takes the blank answer.
  it("with no school answered, sends the school's email to the fallback", () => {
    const optional = structuredClone(definition);
    Object.assign(optional.steps[1].elements[0], {
      required: { value: false },
    });
    return sendsSchoolEmail({}, SCHOOL_EMAIL_FALLBACK, optional);
  });
});
