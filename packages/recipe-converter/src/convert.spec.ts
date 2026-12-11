import {
  serializeRecipe,
  v2,
  type ServiceContractRecipe,
} from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import {
  convertRecipe,
  InvalidConversionError,
  UnsupportedConstructError,
} from "./index";

// A minimal fixture stands in for the recipes: few use only S1's and S2's
// constructs (the api spec covers those).
const recipe = (rest: Partial<ServiceContractRecipe> = {}) =>
  ({
    formId: "apply-for-a-thing",
    title: "Apply for a thing",
    description: "Use this form to\n apply.",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    steps: [
      {
        stepId: "bedrooms",
        title: "Bedrooms",
        description: "Tell us about the house.",
        elements: [
          {
            ref: "components/generic-radio",
            overrides: {
              fieldId: "bedrooms",
              label: "How many bedrooms?",
              options: [
                { label: "2 bedroom", value: "2-bedroom" },
                { label: "Other", value: "other" },
              ],
              validations: {
                required: { value: true, error: "Select how many bedrooms" },
              },
            },
          },
          {
            ref: "components/generic-text",
            overrides: {
              fieldId: "notes",
              label: "Notes",
              validations: { required: { value: false } },
            },
          },
        ],
      },
      {
        stepId: "declaration",
        title: "Declaration",
        elements: [
          {
            ref: "components/generic-checkbox",
            overrides: {
              fieldId: "confirm",
              label: "Declaration",
              options: [{ label: "I confirm", value: "confirmed" }],
              validations: {
                required: { value: true, error: "Confirm the declaration" },
              },
            },
          },
        ],
      },
      { stepId: "submission-confirmation", title: "Sent", elements: [] },
    ],
    ...rest,
  }) as ServiceContractRecipe;

const expected: v2.FormDefinition = {
  schemaVersion: 2,
  id: "apply-for-a-thing",
  title: "Apply for a thing",
  description: "Use this form to apply.",
  mode: "application",
  locale: "en-GB",
  timeZone: "America/Barbados",
  settings: { visibility: "preview", hiddenAnswers: "retain" },
  steps: [
    {
      id: "bedrooms",
      title: "Bedrooms",
      description: "Tell us about the house.",
      role: "questions",
      elements: [
        {
          type: "question",
          id: "bedrooms-question",
          key: "bedrooms",
          kind: "choice",
          label: "How many bedrooms?",
          required: { value: true, message: "Select how many bedrooms" },
          options: [
            { id: "bedroom-2", label: "2 bedroom", value: "2-bedroom" },
            { id: "other", label: "Other", value: "other" },
          ],
          config: { selection: "single", presentation: "radio" },
        },
        { type: "question", id: "notes", kind: "text", label: "Notes" },
      ],
    },
    {
      id: "check-your-answers",
      title: "Check your answers",
      description:
        "Review all the information you have provided before submitting your application.",
      role: "review",
      elements: [],
    },
    {
      id: "declaration",
      title: "Declaration",
      role: "declaration",
      elements: [
        {
          type: "question",
          id: "confirm",
          kind: "choice",
          label: "Declaration",
          required: { value: true, message: "Confirm the declaration" },
          options: [
            { id: "confirmed", label: "I confirm", value: "confirmed" },
          ],
          config: { selection: "single", presentation: "checkboxes" },
        },
      ],
    },
    {
      id: "submission-confirmation",
      title: "Sent",
      role: "confirmation",
      elements: [],
    },
  ],
};

const stepIds = (r: ServiceContractRecipe) =>
  convertRecipe(r).definition.steps.map(({ id }) => id);

describe("convertRecipe", () => {
  it("converts the form, its pages and inline questions", () => {
    expect(convertRecipe(recipe()).definition).toEqual(expected);
  });

  it("passes the gate: the schema and the definition validator", () => {
    const { definition } = convertRecipe(recipe());
    expect(v2.formDefinitionSchema.safeParse(definition).success).toBe(true);
    expect(v2.validateDefinition(definition, REGISTRY_COMPONENTS_V2)).toEqual(
      [],
    );
  });

  it("gives the same bytes twice, already in canonical form", () => {
    const bytes = serializeRecipe(convertRecipe(recipe()).definition);
    expect(serializeRecipe(convertRecipe(recipe()).definition)).toBe(bytes);
    expect(
      JSON.stringify(convertRecipe(recipe()).definition, null, 2) + "\n",
    ).toBe(bytes);
  });

  it("reports the id map and the renames", () => {
    const { ids, renames } = convertRecipe(recipe());
    expect(ids).toEqual([
      { stepId: "bedrooms", id: "bedrooms", key: "bedrooms" },
      {
        stepId: "bedrooms",
        fieldId: "bedrooms",
        id: "bedrooms-question",
        key: "bedrooms",
      },
      { stepId: "bedrooms", fieldId: "notes", id: "notes", key: "notes" },
      { stepId: "declaration", id: "declaration", key: "declaration" },
      {
        stepId: "declaration",
        fieldId: "confirm",
        id: "confirm",
        key: "confirm",
      },
      {
        stepId: "submission-confirmation",
        id: "submission-confirmation",
        key: "submission-confirmation",
      },
    ]);
    expect(renames).toEqual([
      {
        what: "question",
        stepId: "bedrooms",
        fieldId: "bedrooms",
        id: "bedrooms-question",
      },
      {
        what: "option",
        stepId: "bedrooms",
        fieldId: "bedrooms",
        value: "2-bedroom",
        id: "bedroom-2",
      },
    ]);
  });

  describe("settings", () => {
    it.each([
      ["no meta", undefined, "preview"],
      ["meta with no visibility", {}, "preview"],
      ["meta.visibility", { visibility: "maintenance" }, "maintenance"],
    ] as const)("%s → %s", (_, meta, visibility) => {
      const r = recipe(meta && { meta: meta as ServiceContractRecipe["meta"] });
      expect(convertRecipe(r).definition.settings.visibility).toBe(visibility);
    });

    it("carries the closing date and the contact", () => {
      const contactDetails = { title: "Ministry", email: "help@gov.bb" };
      const { settings } = convertRecipe(
        recipe({
          meta: {
            visibility: "public",
            closingDateTime: "2027-01-01T00:00:00-04:00",
          },
          contactDetails,
        }),
      ).definition;
      expect(settings).toEqual({
        visibility: "public",
        hiddenAnswers: "retain",
        closingDateTime: "2027-01-01T00:00:00-04:00",
        contact: contactDetails,
      });
    });
  });

  describe("the review page", () => {
    const [questions, declaration, confirmation] = recipe().steps;

    it("is added before the confirmation page when there is no declaration", () => {
      expect(stepIds(recipe({ steps: [questions!, confirmation!] }))).toEqual([
        "bedrooms",
        "check-your-answers",
        "submission-confirmation",
      ]);
    });

    it("keeps an authored check-your-answers, and adds none", () => {
      const review = {
        stepId: "check-your-answers",
        title: "Check it",
        elements: [],
      };
      const { steps } = convertRecipe(
        recipe({ steps: [questions!, review, declaration!, confirmation!] }),
      ).definition;
      expect(steps.map(({ id, role }) => [id, role])).toEqual([
        ["bedrooms", "questions"],
        ["check-your-answers", "review"],
        ["declaration", "declaration"],
        ["submission-confirmation", "confirmation"],
      ]);
      expect(steps[1]!.title).toBe("Check it");
    });

    it("carries an authored check-your-answers body", () => {
      const review = {
        stepId: "check-your-answers",
        title: "Check it",
        markdownContent: "Check **every** answer.",
        elements: [],
      };
      const { steps } = convertRecipe(
        recipe({ steps: [questions!, review, confirmation!] }),
      ).definition;
      expect(steps[1]!.elements).toEqual([
        {
          id: "check-your-answers-content",
          type: "content",
          kind: "paragraph",
          content: ["Check ", { text: "every", marks: ["bold"] }, " answer."],
        },
      ]);
    });

    it("writes a page's title and description as plain text", () => {
      const steps = [
        { ...questions!, title: "Bed\n  rooms", description: "The\thouse " },
        confirmation!,
      ];
      const [page] = convertRecipe(recipe({ steps })).definition.steps;
      expect([page!.title, page!.description]).toEqual([
        "Bed rooms",
        "The house",
      ]);
    });

    it("carries the confirmation page's hideReferenceNumber", () => {
      const steps = [
        questions!,
        { ...confirmation!, hideReferenceNumber: true },
      ];
      expect(convertRecipe(recipe({ steps })).definition.steps[2]).toEqual({
        id: "submission-confirmation",
        title: "Sent",
        role: "confirmation",
        hideReferenceNumber: true,
        elements: [],
      });
    });
  });

  // S2 (#262): a body, content refs, a named ref and a show-hide of notices.
  it("converts content and named component refs", () => {
    const [, declaration, confirmation] = recipe().steps;
    const contact = {
      stepId: "contact",
      title: "Contact",
      markdownContent:
        "## Before you start\n\nSee [the guide](https://example.gov.bb).",
      elements: [
        {
          ref: "components/content",
          overrides: {
            fieldId: "note",
            variant: "warning",
            content: "Read this.\n\nAnd this.",
          },
        },
        {
          ref: "components/email",
          overrides: { fieldId: "contact-email", label: "Your email" },
        },
        {
          ref: "components/show-hide",
          overrides: {
            fieldId: "more",
            label: "Why we ask",
            content: "- One\n- Two",
          },
        },
      ],
    };
    const steps = [
      contact,
      declaration!,
      {
        ...confirmation!,
        markdownContent: "We will email you.\n\nOr call **{polyclinic}**.",
      },
    ] as ServiceContractRecipe["steps"];
    const { definition, ids } = convertRecipe(recipe({ steps }));
    expect(definition.steps[0]!.elements).toEqual([
      {
        id: "contact-content",
        type: "content",
        kind: "heading",
        content: "Before you start",
        config: { level: 2 },
      },
      {
        id: "contact-content-2",
        type: "content",
        kind: "paragraph",
        content: [
          "See ",
          { link: "https://example.gov.bb", content: "the guide" },
          ".",
        ],
      },
      {
        id: "note",
        type: "content",
        kind: "callout",
        content: "Read this.",
        config: {
          tone: "warning",
          blocks: [
            {
              id: "note-2",
              type: "content",
              kind: "paragraph",
              content: "And this.",
            },
          ],
        },
      },
      {
        type: "question",
        ref: "components/email",
        id: "contact-email",
        overrides: { label: "Your email" },
      },
      {
        id: "more",
        type: "content",
        kind: "expandable",
        content: "Why we ask",
        config: {
          blocks: [
            {
              id: "more-2",
              type: "content",
              kind: "list",
              content: "",
              config: {
                items: [
                  { id: "item-1", content: "One" },
                  { id: "item-2", content: "Two" },
                ],
              },
            },
          ],
        },
      },
    ]);
    expect(definition.steps.at(-1)!.elements).toEqual([
      {
        id: "submission-confirmation-content",
        type: "content",
        kind: "paragraph",
        content: "We will email you.",
      },
      // v1 fills its tokens only on this page.
      {
        id: "submission-confirmation-content-2",
        type: "content",
        kind: "paragraph",
        content: [
          "Or call ",
          {
            context: "polyclinic",
            marks: ["bold"],
            fallback: "your local polyclinic",
          },
          ".",
        ],
      },
    ]);
    // Content has no answer, so no key.
    expect(ids.map((entry) => entry.id)).not.toContain("note");
  });

  it("gives money its step and two decimals (owner decision on #31)", () => {
    const [, declaration, confirmation] = recipe().steps;
    const pay = {
      stepId: "pay",
      title: "Pay",
      elements: [
        {
          ref: "components/generic-number",
          overrides: { fieldId: "current-salary", label: "Salary" },
        },
      ],
    };
    const { definition } = convertRecipe(
      recipe({
        formId: "application-for-job-letter-ministry-of-education",
        steps: [
          pay,
          declaration!,
          confirmation!,
        ] as ServiceContractRecipe["steps"],
      }),
    );
    expect(definition.steps[0]!.elements[0]).toMatchObject({
      config: { step: 0.01 },
    });
  });

  it("reads empty behaviours as none, as empty processors", () => {
    const [questions, ...rest] = recipe().steps;
    const steps = [{ ...questions!, behaviours: [] }, ...rest];
    expect(convertRecipe(recipe({ steps })).definition).toEqual(
      convertRecipe(recipe()).definition,
    );
  });

  describe("refuses a later slice's construct at its path", () => {
    const [questions, declaration, confirmation] = recipe().steps;
    const withStep = (step: object) =>
      recipe({
        steps: [
          step as ServiceContractRecipe["steps"][number],
          declaration!,
          confirmation!,
        ],
      });
    const withElement = (element: object) =>
      withStep({ ...questions!, elements: [element] });

    it.each<[string, ServiceContractRecipe, string, (string | number)[]]>([
      [
        "a meta key nothing converts",
        recipe({ meta: { visibility: "public", foo: 1 } as never }),
        "meta.foo",
        ["meta", "foo"],
      ],
      [
        "an element on the confirmation page (no recipe has one)",
        recipe({
          steps: [
            questions!,
            { ...confirmation!, elements: questions!.elements },
          ],
        }),
        "elements on submission-confirmation",
        ["steps", 1, "elements"],
      ],
      [
        "an element on check-your-answers (no recipe has one)",
        recipe({
          steps: [
            questions!,
            {
              stepId: "check-your-answers",
              title: "Check",
              elements: questions!.elements,
            },
            confirmation!,
          ],
        }),
        "elements on check-your-answers",
        ["steps", 1, "elements"],
      ],
      [
        "a ref the registry doesn't have",
        withElement({ ref: "components/nope" }),
        "components/nope",
        ["steps", 0, "elements", 0, "ref"],
      ],
      [
        "a block ref (#267)",
        withElement({ ref: "blocks/personal-information" }),
        "blocks/personal-information",
        ["steps", 0, "elements", 0, "ref"],
      ],
      [
        "markdown outside the subset (#262)",
        withStep({ ...questions!, markdownContent: "> Hi" }),
        "markdown outside the v1 subset",
        ["steps", 0, "markdownContent"],
      ],
      [
        "a token off the confirmation page, which v1 leaves as is",
        withStep({ ...questions!, markdownContent: "Call {polyclinic}." }),
        "{polyclinic}",
        ["steps", 0, "markdownContent"],
      ],
      [
        "a step behaviour other than stepConditionalOn (#265)",
        withStep({
          ...questions!,
          behaviours: [{ type: "repeatable", min: 1, max: 2 }],
        }),
        "behaviour repeatable",
        ["steps", 0, "behaviours", 0],
      ],
      [
        "step behaviours that aren't a list",
        withStep({ ...questions!, behaviours: null }),
        "behaviours",
        ["steps", 0, "behaviours"],
      ],
      [
        "a condition on a question the form doesn't have",
        withElement({
          ref: "components/generic-text",
          overrides: {
            fieldId: "x",
            behaviours: [
              {
                type: "optionalIf",
                targetFieldId: "a",
                operator: "equal",
                value: "x",
              },
            ],
          },
        }),
        "a condition on no question",
        [
          ...["steps", 0, "elements", 0, "overrides", "behaviours", 0],
          "targetFieldId",
        ],
      ],
      [
        "a condition naming a step its question isn't on",
        withElement({
          ref: "components/generic-text",
          overrides: {
            fieldId: "x",
            behaviours: [
              {
                type: "fieldConditionalOn",
                targetStepId: "declaration",
                targetFieldId: "x",
                operator: "exists",
                value: "x",
              },
            ],
          },
        }),
        "a condition on no question",
        [
          ...["steps", 0, "elements", 0, "overrides", "behaviours", 0],
          "targetFieldId",
        ],
      ],
      [
        "a behaviour content can't take",
        withElement({
          ref: "components/content",
          overrides: {
            fieldId: "note",
            content: "Hi",
            behaviours: [
              {
                type: "optionalIf",
                targetFieldId: "notes",
                operator: "exists",
                value: "x",
              },
            ],
          },
        }),
        "behaviour optionalIf on content",
        ["steps", 0, "elements", 0, "overrides", "behaviours", 0],
      ],
      [
        "questions that show each other",
        withStep({
          ...questions!,
          elements: ["a", "b"].map((fieldId, i) => ({
            ref: "components/generic-radio",
            overrides: {
              fieldId,
              label: fieldId,
              options: [
                { label: "Yes", value: "yes" },
                { label: "No", value: "no" },
              ],
              behaviours: [
                {
                  type: "fieldConditionalOn",
                  targetFieldId: i ? "a" : "b",
                  operator: "equal",
                  value: "yes",
                },
              ],
            },
          })),
        }),
        "conditions that show each other",
        ["steps", 0, "elements", 0, "overrides", "behaviours"],
      ],
      [
        "behaviours on the declaration page",
        recipe({
          steps: [
            questions!,
            {
              ...declaration!,
              behaviours: [
                {
                  type: "stepConditionalOn",
                  targetStepId: "bedrooms",
                  targetFieldId: "notes",
                  operator: "exists",
                  value: "x",
                },
              ],
            },
            confirmation!,
          ],
        }),
        "behaviours on declaration",
        ["steps", 1, "behaviours"],
      ],
      [
        "a cross-field rule (#266)",
        withElement({
          ref: "components/generic-number",
          overrides: {
            fieldId: "x",
            validations: { min: { referenceFieldId: "y" } },
          },
        }),
        "min.referenceFieldId",
        [
          "steps",
          0,
          "elements",
          0,
          "overrides",
          "validations",
          "min",
          "referenceFieldId",
        ],
      ],
      [
        "a field id on two steps (#267)",
        recipe({
          steps: [
            questions!,
            {
              stepId: "more",
              title: "More",
              elements: [
                {
                  ref: "components/generic-text",
                  overrides: { fieldId: "notes" },
                },
              ],
            },
            declaration!,
            confirmation!,
          ],
        }),
        "field id on two steps",
        ["steps", 1, "elements", 0, "overrides", "fieldId"],
      ],
    ])("%s", (_, r, construct, path) => {
      expect(() => convertRecipe(r)).toThrow(
        expect.objectContaining({
          name: "UnsupportedConstructError",
          construct,
          path,
        }),
      );
    });

    it("throws an UnsupportedConstructError", () => {
      expect(() =>
        convertRecipe(recipe({ processors: [{} as never] })),
      ).toThrow(UnsupportedConstructError);
    });
  });

  it("refuses a definition the validator rejects", () => {
    const bad = recipe({
      steps: [
        {
          stepId: "a",
          title: "A",
          elements: [{ ref: "components/generic-radio" }],
        },
        recipe().steps[2]!,
      ],
    });
    expect(() => convertRecipe(bad)).toThrow(InvalidConversionError);
  });
});

// Behaviours to logic and layout (#264): form-types' v2/logic.ts table.
describe("convertRecipe: behaviours", () => {
  const radio = (fieldId: string, behaviours: object[] = []) => ({
    ref: "components/generic-radio",
    overrides: {
      fieldId,
      label: fieldId,
      options: [
        { label: "Yes", value: "yes" },
        { label: "No", value: "no" },
      ],
      validations: { required: { value: true, error: "Choose one" } },
      behaviours,
    },
  });
  const text = (fieldId: string, behaviours: object[]) => ({
    ref: "components/generic-text",
    overrides: {
      fieldId,
      label: fieldId,
      validations: { required: { value: true, error: "Enter it" } },
      behaviours,
    },
  });
  const on = (
    type: string,
    targetFieldId: string,
    value: unknown,
    rest: object = {},
  ) => ({ type, targetFieldId, operator: "equal", value, ...rest });
  const [, declaration, confirmation] = recipe().steps;
  const { definition } = convertRecipe(
    recipe({
      steps: [
        {
          stepId: "first",
          title: "First",
          elements: [
            radio("has"),
            radio("inner", [on("fieldConditionalOn", "has", "yes")]),
            text("a", [
              on("fieldConditionalOn", "has", "yes"),
              on("fieldConditionalOn", "inner", "no"),
            ]),
            text("b", [on("fieldConditionalOn", "has", "yes")]),
            {
              ref: "components/content",
              overrides: {
                fieldId: "note",
                content: "One.\n\nTwo.",
                behaviours: [on("fieldConditionalOn", "has", "no")],
              },
            },
            { ref: "components/show-hide", overrides: { fieldId: "toggle" } },
            text("passport", [on("fieldConditionalOn", "toggle", true)]),
            text("nid", [on("optionalIf", "toggle", true)]),
          ],
        },
        {
          stepId: "second",
          title: "Second",
          behaviours: [
            on("stepConditionalOn", "has", "no", { targetStepId: "first" }),
            on("stepConditionalOn", "b", "x", {
              targetStepId: "first",
              operator: "notEqual",
            }),
          ],
          elements: [text("c", [])],
        },
        declaration!,
        confirmation!,
      ],
    } as Partial<ServiceContractRecipe>),
  );
  const [first, second] = definition.steps;
  const byId = (id: string) =>
    first!.elements.find((e) => v2.effectiveId(e) === id) as Record<
      string,
      unknown
    >;
  const selected = (question: string, option: string) => ({
    op: "selected",
    question,
    option,
  });
  const toggled = { op: "eq", left: { answer: "toggle" }, right: true };

  it("starts what a condition shows hidden, and places it as the forms app nests it", () => {
    expect(second!.role === "questions" && second!.visible).toBe(false);
    expect(
      ["inner", "a", "b", "note", "note-2", "passport", "nid"].map((id) => [
        id,
        byId(id).visible,
        byId(id).layout,
      ]),
    ).toEqual([
      ["inner", false, { under: { question: "has", option: "yes" } }],
      ["a", false, { under: { question: "inner", option: "no" } }],
      ["b", false, { under: { question: "has", option: "yes" } }],
      ["note", false, { under: { question: "has", option: "no" } }],
      ["note-2", false, { under: { question: "has", option: "no" } }],
      ["passport", false, { under: { block: "toggle" } }],
      ["nid", undefined, undefined],
    ]);
  });

  it("writes one rule per target, sharing it on a page where the condition is the same, and ANDs several conditions", () => {
    expect(definition.logic).toEqual([
      {
        id: "show-inner",
        when: selected("has", "yes"),
        actions: [{ type: "setVisible", targets: ["inner", "b"], value: true }],
      },
      {
        id: "show-a",
        when: {
          op: "all",
          conditions: [selected("has", "yes"), selected("inner", "no")],
        },
        actions: [{ type: "setVisible", targets: ["a"], value: true }],
      },
      {
        id: "show-note",
        when: selected("has", "no"),
        actions: [
          { type: "setVisible", targets: ["note", "note-2"], value: true },
        ],
      },
      {
        id: "show-passport",
        when: toggled,
        actions: [{ type: "setVisible", targets: ["passport"], value: true }],
      },
      {
        id: "optional-nid",
        when: toggled,
        actions: [{ type: "setRequired", target: "nid", value: false }],
      },
      {
        id: "show-second",
        when: {
          op: "all",
          conditions: [
            selected("has", "no"),
            {
              op: "any",
              conditions: [
                { op: "empty", value: { answer: "b" } },
                { op: "ne", left: { answer: "b" }, right: "x" },
              ],
            },
          ],
        },
        actions: [{ type: "setVisible", targets: ["second"], value: true }],
      },
    ]);
  });
});
