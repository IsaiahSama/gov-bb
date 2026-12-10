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

    // Each issue sits where the form uses the id or key again (#65, #90).
    it("locates each issue", () => {
      const paths = (value: unknown) =>
        parse(value).error?.issues.map(({ path }) => path);
      expect(
        paths(withElements(question("satisfaction"), question("feedback"))),
      ).toEqual([["steps", 0, "elements", 1]]);
      expect(paths({ ...form, mode: "calculator" })).toEqual([["mode"]]);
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

// #10: what the API serves the browser.
describe("v2 served form", () => {
  const licence = v2.formDefinitionSchema.parse(offensiveMatterLicence);
  const {
    processors: _processors,
    settings: { visibility: _visibility, ...licenceSettings },
    ...licenceServed
  } = licence;

  // One of each type, with every server-only value they hold.
  const processors: v2.Processor[] = [
    {
      type: "webhook",
      config: {
        endpoint: { env: "FORM_WEBHOOK_CASE_API_URL", path: "/cases" },
        auth: { scheme: "hmac", secretEnv: "FORM_WEBHOOK_CASE_KEY" },
      },
    },
    {
      type: "cams",
      config: {
        programmeCode: "EXIT_SURVEY",
        mdaCode: "MOH",
        applicant: {
          name: ["satisfaction"],
          email: "satisfaction",
          phone: "satisfaction",
        },
        groupByStep: true,
        catchmentRouting: {
          coordinates: "satisfaction",
          parish: "satisfaction",
        },
      },
    },
    {
      type: "payment",
      config: {
        provider: "ezpay",
        department: "oag-registration",
        paymentCode: "awR2Da5z7K",
        amount: 5,
        description: "Birth certificate copy",
        customerEmail: "applicant@example.com",
        customerName: { answer: "satisfaction" },
      },
    },
    {
      type: "email",
      config: { recipient: { context: "departmentEmail" }, subject: "New" },
    },
  ];
  const paid = { ...form, processors };

  it("serves #5's worked example without its processors or visibility", () => {
    const served = v2.toServed(licence);
    expect(served).toEqual({
      ...licenceServed,
      settings: licenceSettings,
      requiresPayment: false,
    });
    expect(v2.servedFormSchema.parse(served)).toEqual(served);
  });

  // A new key fails here until it is put on one list.
  it("serves every key but the server-only ones", () => {
    const shape = (schema: unknown) =>
      (schema as { shape: Record<string, unknown> }).shape;
    const keys = (schema: unknown) => Object.keys(shape(schema)).sort();
    const served = [
      "calculated",
      "description",
      "id",
      "locale",
      "logic",
      "mode",
      "schemaVersion",
      "settings",
      "steps",
      "timeZone",
      "title",
    ];
    const serverOnly = ["processors"];
    const servedSettings = ["closingDateTime", "contact", "hiddenAnswers"];
    const serverOnlySettings = ["visibility"];

    expect(keys(v2.formDefinitionSchema)).toEqual(
      [...served, ...serverOnly].sort(),
    );
    expect(keys(shape(v2.formDefinitionSchema).settings)).toEqual(
      [...servedSettings, ...serverOnlySettings].sort(),
    );
    expect(keys(v2.servedFormSchema)).toEqual(
      [...served, "category", "requiresPayment"].sort(),
    );
    expect(keys(shape(v2.servedFormSchema).settings)).toEqual(servedSettings);
  });

  it("never serves a processor or what one holds, at any depth", () => {
    const served = JSON.stringify(v2.toServed(paid));
    for (const secret of [
      '"processors"',
      "FORM_WEBHOOK_",
      "EXIT_SURVEY",
      "oag-registration",
      "awR2Da5z7K",
      "departmentEmail",
    ])
      expect(served).not.toContain(secret);
  });

  it("says whether the form takes a payment", () => {
    expect(v2.toServed(paid).requiresPayment).toBe(true);
    expect(v2.toServed(form).requiresPayment).toBe(false);
  });

  it("keeps schemaVersion, so a reader tells it from a v1 contract", () => {
    expect(v2.formSchemaVersion(v2.toServed(form))).toBe(2);
  });

  const served = (value: unknown) => v2.servedFormSchema.safeParse(value);
  const ok = v2.toServed(form);

  it("accepts a category, which the API adds", () => {
    expect(served({ ...ok, category: "health" }).error).toBeUndefined();
  });

  it.each<[string, unknown]>([
    ["processors", { ...ok, processors }],
    [
      "processors on a page",
      {
        ...ok,
        steps: [{ ...ok.steps[0], processors }, ...ok.steps.slice(1)],
      },
    ],
    [
      "processors in the settings",
      { ...ok, settings: { ...ok.settings, processors } },
    ],
    [
      "the stored visibility",
      { ...ok, settings: { ...ok.settings, visibility: "public" } },
    ],
    ["no requiresPayment", form],
    [
      "a duplicate id",
      {
        ...ok,
        calculated: [{ id: "feedback", valueType: "string", expression: "x" }],
      },
    ],
    ["a calculator with an application's pages", { ...ok, mode: "calculator" }],
  ])("rejects %s", (_, value) => {
    expect(served(value).success).toBe(false);
  });
});

// Decided on #10: the API serves applications whose rules use the five
// actions conversion needs.
describe("v2 checkServable", () => {
  const rule = (...actions: v2.LogicAction[]): v2.LogicRule => ({
    id: "a-rule",
    when: true,
    actions,
  });

  it("passes #5's worked example", () => {
    expect(
      v2.checkServable(v2.formDefinitionSchema.parse(offensiveMatterLicence)),
    ).toEqual([]);
  });

  it("passes the five served actions", () => {
    expect(
      v2.checkServable({
        ...form,
        logic: [
          rule(
            { type: "setVisible", targets: ["satisfaction"], value: false },
            { type: "setRequired", target: "satisfaction", value: true },
            { type: "setLabel", target: "satisfaction", value: "Rating" },
            { type: "setHint", target: "satisfaction", value: "1 to 5" },
            { type: "setTitle", target: "feedback", value: "Feedback" },
          ),
        ],
      }),
    ).toEqual([]);
  });

  it("reports a calculator", () => {
    expect(v2.checkServable({ ...form, mode: "calculator" })).toEqual([
      "The API doesn't serve calculators or result pages yet",
    ]);
  });

  it("reports each action it doesn't serve", () => {
    expect(
      v2.checkServable({
        ...form,
        logic: [
          rule(
            { type: "setValue", target: "total", value: 1 },
            { type: "error", target: "satisfaction", message: "No" },
            { type: "goTo", from: "feedback", target: "check-your-answers" },
            { type: "setCompletionEnabled", target: "feedback", value: false },
            { type: "setVisible", targets: ["satisfaction"], value: false },
          ),
        ],
      }),
    ).toEqual(
      ["setValue", "error", "goTo", "setCompletionEnabled"].map(
        (type) => `Rule "a-rule" uses ${type}, which the API doesn't serve yet`,
      ),
    );
  });

  // The served form carries both as written.
  it("reports an unserved action in a scoped rule and in a disabled one", () => {
    expect(
      v2.checkServable({
        ...form,
        logic: [
          {
            ...rule({ type: "error", target: "satisfaction", message: "No" }),
            scope: "feedback",
          },
          {
            ...rule({ type: "setValue", target: "total", value: 1 }),
            id: "off",
            enabled: false,
          },
        ],
      }),
    ).toEqual([
      `Rule "a-rule" uses error, which the API doesn't serve yet`,
      `Rule "off" uses setValue, which the API doesn't serve yet`,
    ]);
  });
});

// I1: the API reads a stored definition as v1 or v2 by its schemaVersion.
describe("v2 formSchemaVersion", () => {
  it.each<[string, unknown, 1 | 2]>([
    ["a v2 definition as v2", form, 2],
    ["a v1 recipe as v1", { formId: "exit-survey", title: "Exit survey" }, 1],
    // v2's parse then reports the number.
    ["another schemaVersion as v2", { schemaVersion: 3 }, 2],
    ["null as v1", null, 1],
    ["text as v1", "exit-survey", 1],
  ])("reads %s", (_, value, version) => {
    expect(v2.formSchemaVersion(value)).toBe(version);
  });
});

// I2: the form list keeps v1's PublicFormSummary.
describe("v2 toFormSummary", () => {
  it("maps id to formId, and the contact title to the category", () => {
    expect(
      v2.toFormSummary({
        ...form,
        settings: {
          visibility: "maintenance",
          hiddenAnswers: "retain",
          closingDateTime: "2026-11-06T23:59:00-04:00",
          contact: { title: "Ministry of Health and Wellness" },
        },
      }),
    ).toEqual({
      formId: "exit-survey",
      title: "Exit survey",
      version: "",
      category: "Ministry of Health and Wellness",
      visibility: "maintenance",
      closingDateTime: "2026-11-06T23:59:00-04:00",
    });
  });

  it("leaves out a category and closing time it doesn't have", () => {
    expect(v2.toFormSummary(form)).toEqual({
      formId: "exit-survey",
      title: "Exit survey",
      version: "",
      visibility: "public",
    });
  });
});
