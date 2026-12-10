import { v2 } from "../index";
import offensiveMatterLicence from "./fixtures/apply-for-offensive-matter-licence.json";

const parse = (value: unknown) => v2.formDefinitionSchema.safeParse(value);
const messages = (value: unknown) =>
  parse(value).error?.issues.map(({ message }) => message);

const question = (id: string, key?: string) => ({
  type: "question" as const,
  id,
  key,
  kind: "text" as const,
  label: "A question",
});

// The smallest application: a questions page, the review page and the
// confirmation page (#86).
const form: v2.FormDefinition = {
  schemaVersion: 2,
  id: "exit-survey",
  title: "Exit survey",
  mode: "application",
  locale: "en-GB",
  timeZone: "America/Barbados",
  settings: { visibility: "public", hiddenAnswers: "retain" },
  steps: [
    {
      id: "feedback",
      role: "questions",
      title: "Your feedback",
      elements: [question("satisfaction")],
    },
    {
      id: "check-your-answers",
      role: "review",
      title: "Check your answers",
      elements: [],
    },
    {
      id: "submission-confirmation",
      role: "confirmation",
      title: "Thank you for your feedback",
      hideReferenceNumber: true,
      elements: [],
    },
  ],
};

describe("v2 formDefinitionSchema", () => {
  it.each<[string, v2.FormDefinition]>([
    ["the smallest application", form],
    [
      "every setting",
      {
        ...form,
        description: [
          "Tell us how we did. It takes ",
          { text: "2 minutes", marks: ["bold"] },
          ".",
        ],
        settings: {
          visibility: "maintenance",
          hiddenAnswers: "clear",
          // The tropical trails science camp's meta.closingDateTime and
          // contactDetails.
          closingDateTime: "2026-11-06T23:59:00-04:00",
          contact: {
            title: "Division of Youth & Culture, Prime Minister's Office",
            email: "doyaresearchunit@gmail.com",
            telephoneNumber: "+1 (246) 535-3846",
            address: {
              line1: "Warrens Office Complex",
              city: "St. Michael",
              country: "Barbados",
            },
          },
        },
      },
    ],
    [
      "a UTC closing time",
      {
        ...form,
        settings: { ...form.settings, closingDateTime: "2026-07-10T03:59:00Z" },
      },
    ],
    // The canvas's default locale formats dates as en-GB does.
    ["the canvas's locale", { ...form, locale: "en-BB" }],
    [
      "a calculator",
      {
        ...form,
        id: "severance-estimate",
        title: "Estimate your severance pay",
        mode: "calculator",
        steps: [
          {
            id: "your-job",
            role: "questions",
            title: "Your job",
            elements: [
              { ...question("weekly-pay"), kind: "number" },
              { ...question("years-worked"), kind: "number" },
            ],
          },
          {
            id: "estimate",
            role: "result",
            title: "Your estimate",
            elements: [
              {
                id: "estimate-amount",
                type: "content",
                kind: "paragraph",
                content: [
                  "You could get ",
                  {
                    value: "severance",
                    format: { type: "currency", currency: "BBD" },
                  },
                  ".",
                ],
              },
            ],
          },
        ],
        calculated: [
          {
            id: "severance",
            valueType: "number",
            expression: {
              op: "multiply",
              args: [{ answer: "weekly-pay" }, { answer: "years-worked" }, 2.5],
            },
          },
        ],
        logic: [
          {
            id: "long-service",
            when: {
              op: "gte",
              left: { answer: "years-worked" },
              right: 10,
            },
            actions: [
              {
                type: "setValue",
                target: "severance",
                value: {
                  op: "multiply",
                  args: [
                    { answer: "weekly-pay" },
                    { answer: "years-worked" },
                    3,
                  ],
                },
              },
            ],
          },
        ],
      },
    ],
    [
      "a repeating page with a scoped rule and value, and a flat CAMS mapping",
      {
        ...form,
        steps: [
          {
            id: "applicant",
            role: "questions",
            title: "Your details",
            elements: [
              question("first-name"),
              question("last-name"),
              question("email"),
              question("telephone"),
            ],
          },
          {
            id: "floor-details",
            role: "questions",
            title: "Floor details",
            repeat: { min: 1, max: 10, addLabel: "Add another floor?" },
            elements: [
              { ...question("floor-area"), kind: "number" },
              {
                ...question("floor-use"),
                required: {
                  value: false,
                  message: "Enter what the floor is used for",
                },
              },
            ],
          },
          ...form.steps.slice(1),
        ],
        logic: [
          {
            id: "large-floor-use",
            scope: "floor-details",
            when: { op: "gt", left: { answer: "floor-area" }, right: 500 },
            actions: [
              { type: "setRequired", target: "floor-use", value: true },
            ],
          },
        ],
        calculated: [
          {
            id: "floor-area-text",
            key: "area",
            scope: "floor-details",
            valueType: "string",
            expression: { op: "toText", args: [{ answer: "floor-area" }] },
            submit: true,
          },
        ],
        processors: [
          {
            type: "cams",
            config: {
              programmeCode: "HOTEL_LICENCE",
              applicant: {
                name: ["first-name", "last-name"],
                email: "email",
                phone: "telephone",
              },
              excludeSteps: ["check-your-answers", "submission-confirmation"],
            },
          },
          { type: "email", config: { recipient: { answer: "email" } } },
        ],
      },
    ],
  ])("accepts %s", (_, value) => {
    expect(parse(value).error).toBeUndefined();
  });

  const payment: v2.Processor = {
    type: "payment",
    config: {
      provider: "ezpay",
      department: "oag-registration",
      paymentCode: "awR2Da5z7K",
      amount: 5,
      description: "Birth certificate copy",
      customerEmail: { answer: "email" },
      customerName: { answer: "first-name" },
    },
  };

  it.each<[string, unknown]>([
    // v1's top level.
    ["a v1 recipe", { ...form, id: undefined, formId: form.id }],
    [
      "timestamps (I3)",
      {
        ...form,
        createdAt: "2026-08-24T19:13:52.779Z",
        updatedAt: "2026-12-01T17:40:40.000Z",
      },
    ],
    ["a version", { ...form, version: "1.0.0" }],
    ["v1's meta", { ...form, meta: { visibility: "public" } }],
    [
      "form-level catchment routing: the CAMS connector's now (#9)",
      {
        ...form,
        catchmentRouting: {
          coordinatesField: "event-address.event-address-coordinates",
          parishField: "event-address.event-parish",
        },
      },
    ],
    ["v1's contactDetails", { ...form, contactDetails: { title: "MOH" } }],
    // The served contract's additions (#10).
    ["requiresPayment", { ...form, requiresPayment: false }],
    // The canvas's flat blocks.
    ["blocks", { ...form, blocks: [] }],
    ["pages", { ...form, pages: form.steps }],
    ["no schemaVersion", { ...form, schemaVersion: undefined }],
    ["schemaVersion 1", { ...form, schemaVersion: 1 }],
    ["schemaVersion 3", { ...form, schemaVersion: 3 }],
    ['schemaVersion "2"', { ...form, schemaVersion: "2" }],
    ["an id that isn't kebab-case", { ...form, id: "Exit Survey" }],
    ["an empty title", { ...form, title: "" }],
    ["rich text in the title", { ...form, title: ["Exit survey"] }],
    ["no mode", { ...form, mode: undefined }],
    ["another mode", { ...form, mode: "survey" }],
    ["no locale", { ...form, locale: undefined }],
    ["an empty locale", { ...form, locale: "" }],
    ["a locale with an underscore", { ...form, locale: "en_GB" }],
    ["no time zone", { ...form, timeZone: undefined }],
    ["an unknown time zone", { ...form, timeZone: "Barbados" }],
    ["no settings", { ...form, settings: undefined }],
    ...(["visibility", "hiddenAnswers"] as const).map(
      (setting): [string, unknown] => [
        `no ${setting}`,
        { ...form, settings: { ...form.settings, [setting]: undefined } },
      ],
    ),
    [
      "another visibility",
      { ...form, settings: { ...form.settings, visibility: "private" } },
    ],
    [
      "another hidden-answer policy",
      { ...form, settings: { ...form.settings, hiddenAnswers: "submit" } },
    ],
    [
      // C5: they are email processors.
      "the canvas's notifications",
      {
        ...form,
        settings: {
          ...form.settings,
          notifications: {
            applicant: { enabled: true, recipient: { answer: "email" } },
          },
        },
      },
    ],
    ...["2026-07-09T23:59:00", "2026-07-09", "9 July 2026", ""].map(
      (closingDateTime): [string, unknown] => [
        `a closing time of "${closingDateTime}"`,
        { ...form, settings: { ...form.settings, closingDateTime } },
      ],
    ),
    [
      "a contact email that isn't one",
      { ...form, settings: { ...form.settings, contact: { email: "MOH" } } },
    ],
    [
      "an empty contact title",
      { ...form, settings: { ...form.settings, contact: { title: "" } } },
    ],
    [
      "a contact address with no city",
      {
        ...form,
        settings: {
          ...form.settings,
          contact: { address: { line1: "Jemmotts Lane" } },
        },
      },
    ],
    [
      "an unknown contact property",
      { ...form, settings: { ...form.settings, contact: { fax: "535-0601" } } },
    ],
    ["no steps", { ...form, steps: [] }],
    ["steps out of order", { ...form, steps: [...form.steps].reverse() }],
    [
      "two rules with one id",
      {
        ...form,
        logic: [
          {
            id: "a",
            when: true,
            actions: [
              { type: "setVisible", targets: ["satisfaction"], value: true },
            ],
          },
          {
            id: "a",
            when: true,
            actions: [
              { type: "setVisible", targets: ["satisfaction"], value: false },
            ],
          },
        ],
      },
    ],
    ["two payments", { ...form, processors: [payment, payment] }],
  ])("rejects %s", (_, value) => {
    expect(parse(value).success).toBe(false);
  });

  // D3: the schema holds both modes; pages.ts's roles say which a form is.
  describe("mode", () => {
    const resultPage: v2.Page = {
      id: "estimate",
      role: "result",
      title: "Your estimate",
      elements: [],
    };
    const mismatch =
      "A calculator's pages end with a result page, and only a calculator's do";

    it("rejects a calculator whose pages are an application's", () => {
      expect(messages({ ...form, mode: "calculator" })).toEqual([mismatch]);
    });

    it("rejects an application whose pages are a calculator's", () => {
      expect(messages({ ...form, steps: [form.steps[0], resultPage] })).toEqual(
        [mismatch],
      );
    });
  });

  // #64's checks, over the whole form.
  describe("ids and keys", () => {
    const [feedback, ...rest] = form.steps;
    const withElements = (...elements: v2.Element[]) => ({
      ...form,
      steps: [{ ...feedback, elements }, ...rest],
    });

    it("rejects an id used twice", () => {
      expect(
        messages(withElements(question("satisfaction"), question("feedback"))),
      ).toEqual(['duplicate id "feedback"']);
    });

    it("rejects a calculated value that takes a question's id", () => {
      expect(
        messages({
          ...form,
          calculated: [
            { id: "satisfaction", valueType: "string", expression: "high" },
          ],
        }),
      ).toEqual(['duplicate id "satisfaction"']);
    });

    it("rejects a key used twice on a page", () => {
      expect(
        messages(
          withElements(
            question("satisfaction"),
            question("rating", "satisfaction"),
          ),
        ),
      ).toEqual(['duplicate key "satisfaction" on page "feedback"']);
    });

    it("reads a component ref's id from its component", () => {
      const ref: v2.ComponentRef = {
        type: "question",
        ref: "components/email",
      };
      expect(messages(withElements(ref, ref))).toEqual([
        'duplicate id "email"',
        'duplicate key "email" on page "feedback"',
      ]);
    });
  });

  // #9's check, over the whole form.
  it("rejects a flat CAMS mapping that would send a key twice", () => {
    const [feedback, ...rest] = form.steps;
    expect(
      messages({
        ...form,
        steps: [
          feedback,
          {
            id: "more-feedback",
            role: "questions",
            title: "More feedback",
            elements: [question("more-satisfaction", "satisfaction")],
          },
          ...rest,
        ],
        processors: [
          {
            type: "cams",
            config: {
              programmeCode: "EXIT_SURVEY",
              applicant: {
                name: ["first-name"],
                email: "email",
                phone: "telephone",
              },
            },
          },
        ],
      }),
    ).toEqual([
      'CAMS form_data would hold "satisfaction" twice; group it by step or give one question another key',
    ]);
  });
});

// #5's worked example: a real recipe, converted by hand by the tables in each
// module. It has catchment routing, a repeating page, a repeated question,
// a hidden input, pages and questions shown by logic, component refs and
// confirmation tokens.
describe("v2 apply-for-offensive-matter-licence", () => {
  // Compared as text, so the fixture's key order stays schema order (#92).
  it("parses and reads back unchanged", () => {
    expect(
      JSON.stringify(v2.formDefinitionSchema.parse(offensiveMatterLicence)),
    ).toBe(JSON.stringify(offensiveMatterLicence));
  });
});
