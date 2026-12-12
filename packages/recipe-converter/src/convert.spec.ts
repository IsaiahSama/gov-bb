import {
  serializeRecipe,
  v2,
  type ServiceContractRecipe,
} from "@govtech-bb/form-types";
import { REGISTRY_BLOCKS, REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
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

  // Owner decision on #262 (11 Dec 2026), applied by #294.
  describe("a list in a one-option checkbox's label", () => {
    const LABEL =
      "I confirm that:\n\n* I am **the parent**\n* I read the rules";
    // The checkbox last on the declaration page, or on page `on`.
    const withTick = (overrides: object, on = 1) =>
      recipe({
        steps: recipe().steps.map((step, i) =>
          i === on
            ? {
                ...step,
                elements: [
                  ...step.elements,
                  {
                    ref: "components/generic-checkbox",
                    overrides: {
                      fieldId: "statements",
                      label: "Statements",
                      options: [{ label: LABEL, value: "agreed" }],
                      validations: {
                        required: { value: true, error: "Agree to continue" },
                      },
                      ...overrides,
                    },
                  },
                ],
              }
            : step,
        ) as ServiceContractRecipe["steps"],
      });

    it("moves to content blocks just above the question, which reads the agreed label", () => {
      const { definition } = convertRecipe(withTick({}));
      expect(definition.steps.at(-2)!.elements.slice(1)).toEqual([
        {
          id: "statements-statements",
          type: "content",
          kind: "paragraph",
          content: "I confirm that:",
        },
        {
          id: "statements-statements-2",
          type: "content",
          kind: "list",
          content: "",
          config: {
            items: [
              {
                id: "item-1",
                content: ["I am ", { text: "the parent", marks: ["bold"] }],
              },
              { id: "item-2", content: "I read the rules" },
            ],
          },
        },
        {
          type: "question",
          id: "statements",
          kind: "choice",
          label: "Statements",
          options: [
            {
              id: "agreed",
              label: "I agree to the statements above",
              value: "agreed",
            },
          ],
          config: { selection: "single", presentation: "checkboxes" },
          required: { value: true, message: "Agree to continue" },
        },
      ]);
    });

    // The blocks don't hide with the question.
    it.each([
      [
        "shown by a condition",
        {
          behaviours: [
            {
              type: "fieldConditionalOn",
              targetFieldId: "bedrooms",
              operator: "equal",
              value: "other",
            },
          ],
        },
      ],
      ["hidden", { isHidden: true }],
    ])("is refused on a question %s", (_, overrides) => {
      expect(() =>
        convertRecipe(
          withTick(
            { ...overrides, validations: { required: { value: false } } },
            0,
          ),
        ),
      ).toThrow(
        new UnsupportedConstructError(
          "a moved label on a question that can hide",
          ["steps", 0, "elements", 2, "overrides"],
        ),
      );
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
        "a block the registry doesn't have",
        withElement({ ref: "blocks/nope" }),
        "blocks/nope",
        ["steps", 0, "elements", 0, "ref"],
      ],
      [
        "a block key nothing converts",
        withElement({ ref: "blocks/physical-address", foo: 1 }),
        "foo",
        ["steps", 0, "elements", 0, "foo"],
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
        "a field's behaviour on a step",
        withStep({
          ...questions!,
          behaviours: [{ type: "fieldArray", min: 1, max: 2 }],
        }),
        "behaviour fieldArray",
        ["steps", 0, "behaviours", 0],
      ],
      [
        "a second repeatable",
        withStep({
          ...questions!,
          behaviours: [
            { type: "repeatable", min: 1, max: 2 },
            { type: "repeatable", min: 1, max: 3 },
          ],
        }),
        "a second repeatable",
        ["steps", 0, "behaviours", 1],
      ],
      [
        "a repeatable min below 1, which v1 reads as 1",
        withStep({
          ...questions!,
          behaviours: [{ type: "repeatable", min: 0, max: 2 }],
        }),
        "repeatable min 0 max 2",
        ["steps", 0, "behaviours", 0],
      ],
      [
        "a repeatable with no max, which v1 caps at 10",
        withStep({
          ...questions!,
          behaviours: [{ type: "repeatable", min: 1 }],
        }),
        "repeatable min 1 max undefined",
        ["steps", 0, "behaviours", 0],
      ],
      [
        "a repeatable key nothing converts",
        withStep({
          ...questions!,
          behaviours: [{ type: "repeatable", min: 1, max: 2, foo: 1 }],
        }),
        "foo",
        ["steps", 0, "behaviours", 0, "foo"],
      ],
      [
        "a conditionalTitle on the declaration page",
        recipe({
          steps: [
            questions!,
            {
              ...declaration!,
              conditionalTitle: [
                {
                  targetFieldId: "notes",
                  operator: "exists",
                  value: "x",
                  title: "T",
                },
              ],
            } as never,
            confirmation!,
          ],
        }),
        "conditionalTitle on declaration",
        ["steps", 1, "conditionalTitle"],
      ],
      [
        "a conditionalTitle that isn't a list",
        withStep({ ...questions!, conditionalTitle: {} }),
        "conditionalTitle",
        ["steps", 0, "conditionalTitle"],
      ],
      [
        "a conditionalTitle entry with no title",
        withStep({
          ...questions!,
          conditionalTitle: [
            { targetFieldId: "notes", operator: "exists", value: "x" },
          ],
        }),
        "conditionalTitle with no title",
        ["steps", 0, "conditionalTitle", 0],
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
        "a rule bounded by a question that doesn't exist",
        withElement({
          ref: "components/generic-number",
          overrides: {
            fieldId: "x",
            validations: { min: { referenceFieldId: "y", error: "e" } },
          },
        }),
        "a reference to no question on its page",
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

// Blocks (#306): as v1's hydrate-form, a block is its children, each with
// the overrides the block's ref holds under its field id.
describe("convertRecipe: blocks", () => {
  const [, declaration, confirmation] = recipe().steps;
  const onAddress = (elements: object[]) =>
    recipe({
      steps: [
        { stepId: "address", title: "Address", elements },
        declaration!,
        confirmation!,
      ] as ServiceContractRecipe["steps"],
    });
  const overrides: Record<string, object> = {
    // Merged as v1 merges: the label replaced, `required` added beside the
    // component's minLength.
    town: {
      label: "Town or village",
      validations: { required: { value: true, error: "Enter your town" } },
    },
    postcode: { isHidden: true },
  };
  const children = ["address", "country", "parish", "town", "postcode"];

  it("writes a ref per child, in order, each with its own overrides", () => {
    const { definition, ids, renames } = convertRecipe(
      onAddress([{ ref: "blocks/physical-address", overrides }]),
    );
    expect(definition.steps[0]!.elements).toEqual([
      // Its id is its page's, so it is renamed (#31, owner decision 2).
      {
        type: "question",
        ref: "components/address",
        id: "address-question",
        key: "address",
      },
      { type: "question", ref: "components/country" },
      { type: "question", ref: "components/parish" },
      {
        type: "question",
        ref: "components/town",
        overrides: {
          label: "Town or village",
          required: { value: true, message: "Enter your town" },
        },
      },
      { type: "question", ref: "components/postcode", visible: false },
    ]);
    expect(renames).toEqual([
      {
        what: "question",
        stepId: "address",
        fieldId: "address",
        id: "address-question",
      },
    ]);
    expect(ids.map(({ id }) => id)).toContain("address-question");
  });

  it("converts as the children written as refs do, as v1 hydrates both alike", () => {
    expect(
      convertRecipe(onAddress([{ ref: "blocks/physical-address", overrides }])),
    ).toEqual(
      convertRecipe(
        onAddress(
          children.map((id) => ({
            ref: `components/${id}`,
            ...(overrides[id] && { overrides: overrides[id] }),
          })),
        ),
      ),
    );
  });

  it("ignores an override for no child, as v1 does", () => {
    expect(
      convertRecipe(
        onAddress([
          {
            ref: "blocks/physical-address",
            overrides: { nope: { label: "x" } },
          },
        ]),
      ),
    ).toEqual(convertRecipe(onAddress([{ ref: "blocks/physical-address" }])));
  });

  it("refuses a child that isn't its registry component", () => {
    const block = REGISTRY_BLOCKS["blocks/physical-address"]!;
    const { elements } = block;
    block.elements = [{ ...elements[0]!, label: "Changed" }];
    try {
      expect(() =>
        convertRecipe(onAddress([{ ref: "blocks/physical-address" }])),
      ).toThrow(
        expect.objectContaining({
          construct: "blocks/physical-address child address",
          path: ["steps", 0, "elements", 0, "ref"],
        }),
      );
    } finally {
      block.elements = elements;
    }
  });
});

// A field id on two steps (#307): keys stay field ids, grouped by page (#7),
// so a later step's question takes a new id and keeps its key.
describe("convertRecipe: a field id on two steps", () => {
  type Step = ServiceContractRecipe["steps"][number];
  const [, declaration, confirmation] = recipe().steps;
  const text = (fieldId: string, overrides: object = {}) => ({
    ref: "components/generic-text",
    overrides: {
      fieldId,
      label: fieldId,
      validations: { required: { value: true, error: "Enter it" } },
      ...overrides,
    },
  });
  const step = (stepId: string, elements: object[], rest: object = {}) =>
    ({ stepId, title: stepId, elements, ...rest }) as Step;
  const form = (steps: Step[], rest: Partial<ServiceContractRecipe> = {}) =>
    recipe({ steps: [...steps, declaration!, confirmation!], ...rest });
  const on = (targetFieldId: string, rest: object = {}) => ({
    type: "fieldConditionalOn",
    targetFieldId,
    operator: "equal",
    value: "x",
    ...rest,
  });
  const date = (fieldId: string, validations: object = {}) => ({
    ref: "components/generic-date",
    overrides: {
      fieldId,
      label: fieldId,
      validations: {
        required: { value: true, error: "Enter" },
        ...validations,
      },
    },
  });
  const ids = (definition: v2.FormDefinition) =>
    definition.steps.map(({ id, elements }) => [
      id,
      elements.map((e) => [v2.effectiveId(e), v2.effectiveKey(e)].join(" ")),
    ]);

  it("gives each later step's question `${stepId}-${fieldId}`, keeping the field id as its key, and reports it", () => {
    const {
      definition,
      ids: map,
      renames,
    } = convertRecipe(
      form([
        step("you", [text("name"), text("email")]),
        step("contact", [text("name")]),
        step("other", [text("name"), text("email")]),
      ]),
    );
    expect(ids(definition).slice(0, 3)).toEqual([
      ["you", ["name name", "email email"]],
      ["contact", ["contact-name name"]],
      ["other", ["other-name name", "other-email email"]],
    ]);
    expect(renames).toEqual([
      {
        what: "question",
        stepId: "contact",
        fieldId: "name",
        id: "contact-name",
      },
      { what: "question", stepId: "other", fieldId: "name", id: "other-name" },
      {
        what: "question",
        stepId: "other",
        fieldId: "email",
        id: "other-email",
      },
    ]);
    expect(map).toContainEqual({
      stepId: "other",
      fieldId: "email",
      id: "other-email",
      key: "email",
    });
  });

  it("renames a block's child as the child written as a ref (#306)", () => {
    const { definition } = convertRecipe(
      form([
        step("home", [{ ref: "components/town" }]),
        step("work", [{ ref: "blocks/physical-address" }]),
      ]),
    );
    expect(definition.steps[1]!.elements).toContainEqual({
      type: "question",
      ref: "components/town",
      id: "work-town",
      key: "town",
    });
  });

  it("reads each processor path's question on the step it names", () => {
    const email = (recipientField: string) => ({
      type: "email" as const,
      config: { recipientField },
    });
    const { definition } = convertRecipe(
      form([step("you", [text("email")]), step("other", [text("email")])], {
        processors: [email("you.email"), email("other.email")],
      }),
    );
    expect(
      definition.processors!.map(
        (p) => p.type === "email" && p.config.recipient,
      ),
    ).toEqual([{ answer: "email" }, { answer: "other-email" }]);
  });

  it("reads a condition with a targetStepId on that step, and places a question under the one on its page", () => {
    const radio = {
      ref: "components/generic-radio",
      overrides: {
        fieldId: "has",
        label: "Has",
        options: [
          { label: "Yes", value: "yes" },
          { label: "No", value: "no" },
        ],
        validations: { required: { value: true, error: "Choose" } },
      },
    };
    const { definition } = convertRecipe(
      form([
        step("you", [radio, text("name")]),
        step("other", [
          radio,
          text("why", {
            behaviours: [on("has", { targetStepId: "other", value: "yes" })],
          }),
          text("when", {
            behaviours: [on("has", { targetStepId: "you", value: "no" })],
          }),
        ]),
      ]),
    );
    expect(definition.logic).toEqual([
      {
        id: "show-why",
        when: { op: "selected", question: "other-has", option: "yes" },
        actions: [{ type: "setVisible", targets: ["why"], value: true }],
      },
      {
        id: "show-when",
        when: { op: "selected", question: "has", option: "no" },
        actions: [{ type: "setVisible", targets: ["when"], value: true }],
      },
    ]);
    const why = definition.steps[1]!.elements.find(({ id }) => id === "why");
    expect(why).toMatchObject({
      layout: { under: { question: "other-has", option: "yes" } },
    });
  });

  it("reads a reference on its page by the id the question took", () => {
    const { definition } = convertRecipe(
      form([
        step("first", [date("start")]),
        step("second", [
          date("start"),
          date("end", {
            onOrAfter: {
              referenceFieldId: "start",
              targetStepId: "second",
              error: "Too soon",
            },
          }),
        ]),
      ]),
    );
    expect(definition.steps[1]!.elements[1]).toMatchObject({
      validation: [{ id: "onOrAfter", value: { answer: "second-start" } }],
    });
  });

  // v1 reads a field id with no targetStepId from every step's answers
  // (flattenStepValues, resolve-reference.ts): the step it reads isn't the
  // recipe's to say.
  it.each<[string, Step[], string, (string | number)[]]>([
    [
      "a condition with no targetStepId",
      [
        step("you", [text("name")]),
        step("other", [
          text("name"),
          text("why", { behaviours: [on("name")] }),
        ]),
      ],
      "a condition on a field id on two steps",
      [
        "steps",
        1,
        "elements",
        1,
        "overrides",
        "behaviours",
        0,
        "targetFieldId",
      ],
    ],
    [
      "a page's condition on a later step's field id",
      [
        step("you", [text("name")]),
        step("then", [text("x")], {
          behaviours: [{ ...on("name"), type: "stepConditionalOn" }],
        }),
        step("other", [text("name")]),
      ],
      "a condition on a field id on two steps",
      ["steps", 1, "behaviours", 0, "targetFieldId"],
    ],
    [
      "a reference with no targetStepId",
      [
        step("you", [date("start")]),
        step("other", [
          date("start"),
          date("end", {
            onOrAfter: { referenceFieldId: "start", error: "Too soon" },
          }),
        ]),
      ],
      "a reference to a field id on two steps",
      [
        "steps",
        1,
        "elements",
        1,
        "overrides",
        "validations",
        "onOrAfter",
        "referenceFieldId",
      ],
    ],
  ])("refuses %s to it, at its path", (_, steps, construct, path) => {
    expect(() => convertRecipe(form(steps))).toThrow(
      expect.objectContaining({
        name: "UnsupportedConstructError",
        construct,
        path,
      }),
    );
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

// Repeats and conditional text (#265): pages.ts's and questions.ts's
// repeat, and v2/logic.ts's scope, setTitle, setLabel and setHint.
describe("convertRecipe: repeats and conditional text", () => {
  type Step = ServiceContractRecipe["steps"][number];
  const field =
    (ref: string) =>
    (fieldId: string, rest: object = {}) => ({
      ref: `components/generic-${ref}`,
      overrides: {
        fieldId,
        label: fieldId,
        ...(ref === "radio" && {
          options: [
            { label: "Yes", value: "yes" },
            { label: "No", value: "no" },
          ],
        }),
        validations: { required: { value: true, error: "Answer it" } },
        ...rest,
      },
    });
  const radio = field("radio");
  const text = field("text");
  const is = (targetFieldId: string, value: string, rest: object = {}) => ({
    targetFieldId,
    operator: "equal",
    value,
    ...rest,
  });
  const repeatable = { type: "repeatable", min: 1, max: 3 };
  const who = {
    stepId: "who",
    title: "About them",
    conditionalTitle: [{ ...is("self", "yes"), title: "About you" }],
    elements: [
      radio("self"),
      text("name", {
        conditionalLabel: [
          { ...is("self", "yes"), label: "Your name" },
          { ...is("self", "no"), label: "Their name" },
        ],
        conditionalHint: [{ ...is("self", "no"), hint: "As on their ID" }],
      }),
      text("phones", {
        behaviours: [
          { type: "fieldArray", min: 1, max: 4, addAnotherLabel: "Add one" },
        ],
      }),
    ],
  } as Step;
  const places = {
    stepId: "places",
    title: "Places",
    behaviours: [
      { type: "stepConditionalOn", targetStepId: "who", ...is("self", "no") },
      {
        ...repeatable,
        addAnotherLabel: "Add another place?",
        instanceLabel: "Place",
      },
    ],
    elements: [
      radio("kind"),
      text("detail", {
        behaviours: [{ type: "fieldConditionalOn", ...is("kind", "yes") }],
      }),
      text("why", {
        behaviours: [
          { type: "optionalIf", targetStepId: "who", ...is("self", "yes") },
        ],
      }),
    ],
  } as Step;
  // The repeat on its own: no condition, label or reading outside it.
  const alone = {
    ...places,
    behaviours: [repeatable],
    elements: places.elements.slice(0, 2),
  } as Step;
  const [, declaration, confirmation] = recipe().steps;
  const form = (...steps: Step[]) =>
    recipe({ steps: [...steps, declaration!, confirmation!] });
  const { definition } = convertRecipe(form(who, places));
  const [first, second] = definition.steps as (v2.Page & {
    repeat?: v2.PageRepeat;
  })[];
  const rules = (pattern: RegExp) =>
    definition.logic!.filter(({ id }) => pattern.test(id));
  const selected = (question: string, option: string, rest: object = {}) => ({
    op: "selected",
    question,
    option,
    ...rest,
  });

  it("writes repeatable as the page's repeat, and fieldArray as the question's", () => {
    expect(second!.repeat).toEqual({
      min: 1,
      max: 3,
      addLabel: "Add another place?",
      itemLabel: "Place",
    });
    expect(first!.repeat).toBeUndefined();
    expect(first!.elements[2]).toEqual({
      type: "question",
      id: "phones",
      kind: "text",
      label: "phones",
      required: { value: true, message: "Answer it" },
      repeat: { min: 1, max: 4, addLabel: "Add one" },
    });
  });

  it("gives a repeat with no addAnotherLabel the label v1 shows", () => {
    expect(convertRecipe(form(alone)).definition.steps[0]).toMatchObject({
      repeat: { min: 1, max: 3, addLabel: "Add another?" },
    });
  });

  it("scopes a repeat's rules to it, reading outside it with scope form; the page's own condition stays unscoped", () => {
    expect(rules(/^(show|optional)-/)).toEqual([
      {
        id: "show-places",
        when: selected("self", "no"),
        actions: [{ type: "setVisible", targets: ["places"], value: true }],
      },
      {
        id: "show-detail",
        scope: "places",
        when: selected("kind", "yes"),
        actions: [{ type: "setVisible", targets: ["detail"], value: true }],
      },
      {
        id: "optional-why",
        scope: "places",
        when: selected("self", "yes", { scope: "form" }),
        actions: [{ type: "setRequired", target: "why", value: false }],
      },
    ]);
  });

  it("writes conditional text in reverse, so v2's last match is v1's first, over the static text", () => {
    expect([first!.title, first!.elements[1]]).toMatchObject([
      "About them",
      { label: "name" },
    ]);
    expect(rules(/^(title|label|hint)-/)).toEqual([
      {
        id: "label-name-2",
        when: selected("self", "no"),
        actions: [{ type: "setLabel", target: "name", value: "Their name" }],
      },
      {
        id: "label-name-1",
        when: selected("self", "yes"),
        actions: [{ type: "setLabel", target: "name", value: "Your name" }],
      },
      {
        id: "hint-name-1",
        when: selected("self", "no"),
        actions: [{ type: "setHint", target: "name", value: "As on their ID" }],
      },
      {
        id: "title-who-1",
        when: selected("self", "yes"),
        actions: [{ type: "setTitle", target: "who", value: "About you" }],
      },
    ]);
  });

  const behaviour = ["elements", 0, "overrides", "behaviours", 0];
  it.each<[string, Step[], string, (string | number)[]]>([
    [
      "a condition naming a repeating step, which v1 reads in its first entry",
      [
        alone,
        {
          stepId: "after",
          title: "After",
          elements: [
            text("x", {
              behaviours: [
                {
                  type: "fieldConditionalOn",
                  ...is("kind", "yes", { targetStepId: "places" }),
                },
              ],
            }),
          ],
        },
      ],
      "targetStepId of a repeating step",
      ["steps", 1, ...behaviour, "targetStepId"],
    ],
    [
      "a condition reading a repeat's question from outside it, where v1 reads nothing",
      [
        alone,
        {
          stepId: "after",
          title: "After",
          elements: [
            text("x", {
              behaviours: [
                { type: "fieldConditionalOn", ...is("kind", "yes") },
              ],
            }),
          ],
        },
      ],
      "a condition on a repeat's question from outside it",
      ["steps", 1, ...behaviour, "targetFieldId"],
    ],
    [
      "conditional text reading a later question, which v1 reads once the form is judged",
      [
        {
          stepId: "who",
          title: "Who",
          elements: [
            text("x", {
              conditionalLabel: [{ ...is("self", "yes"), label: "L" }],
            }),
            radio("self"),
          ],
        },
      ],
      "conditional text on a question after it",
      [
        ...["steps", 0, "elements", 0, "overrides", "conditionalLabel", 0],
        "targetFieldId",
      ],
    ],
    [
      "a conditionalLabel in a repeat, which v1 judges on no entry's answers",
      [
        {
          ...places,
          elements: [
            radio("kind"),
            text("x", {
              conditionalLabel: [{ ...is("kind", "yes"), label: "L" }],
            }),
          ],
        } as Step,
      ],
      "conditionalLabel in a repeat",
      ["steps", 0, "elements", 1, "overrides", "conditionalLabel"],
    ],
    [
      "a conditionalTitle on a repeating page",
      [
        {
          ...places,
          conditionalTitle: [{ ...is("kind", "yes"), title: "T" }],
        } as Step,
      ],
      "conditionalTitle in a repeat",
      ["steps", 0, "conditionalTitle"],
    ],
    [
      "a conditionalTitle reading a later page's question, which v1 reads even when that page is hidden",
      [
        {
          stepId: "a",
          title: "Static",
          conditionalTitle: [{ ...is("later", "yes"), title: "Switched" }],
          elements: [radio("gate")],
        },
        {
          stepId: "b",
          title: "B",
          behaviours: [
            {
              type: "stepConditionalOn",
              targetStepId: "a",
              ...is("gate", "yes"),
            },
          ],
          elements: [radio("later")],
        },
      ] as Step[],
      "conditional text on a question after it",
      ["steps", 0, "conditionalTitle", 0, "targetFieldId"],
    ],
    [
      "a repeatable max below its min",
      [{ ...alone, behaviours: [{ type: "repeatable", min: 2, max: 1 }] }],
      "repeatable min 2 max 1",
      ["steps", 0, "behaviours", 0],
    ],
  ])("refuses %s", (_, steps, construct, path) => {
    expect(() => convertRecipe(form(...steps))).toThrow(
      expect.objectContaining({
        name: "UnsupportedConstructError",
        construct,
        path,
      }),
    );
  });
});

// Rules bounded by another answer (#266): one this page always shows and
// requires, of the same kind, so v1 never compares a blank or hidden one.
describe("convertRecipe: rules bounded by another answer", () => {
  type Step = ServiceContractRecipe["steps"][number];
  const required = { value: true, error: "Answer it" };
  const date = (fieldId: string, rest: object = {}) => ({
    ref: "components/generic-date",
    overrides: {
      fieldId,
      label: fieldId,
      validations: { required },
      ...rest,
    },
  });
  const until = (rule: object = {}) =>
    date("end", {
      validations: {
        required,
        onOrAfter: { referenceFieldId: "start", error: "Too soon", ...rule },
      },
    });
  const page = (elements: object[], rest: object = {}) =>
    ({ stepId: "dates", title: "Dates", elements, ...rest }) as Step;
  const [, declaration, confirmation] = recipe().steps;
  const form = (...steps: Step[]) =>
    recipe({ steps: [...steps, declaration!, confirmation!] });
  const rule = (r: ServiceContractRecipe, stepId: string) =>
    convertRecipe(r)
      .definition.steps.find((s) => s.id === stepId)!
      .elements.flatMap((e) =>
        e.type === "question" && e.id === "end" && "validation" in e
          ? e.validation!
          : [],
      )
      .find(({ id }) => id === "onOrAfter");

  it("reads the question on its page, by the id it became", () => {
    expect(rule(form(page([date("start"), until()])), "dates")).toEqual({
      id: "onOrAfter",
      type: "dateAfter",
      message: "Too soon",
      value: { answer: "start" },
    });
    // A field id that clashes with its page's id is renamed.
    const start = page([date("start"), until()], { stepId: "start" });
    expect(rule(form(start), "start")).toMatchObject({
      value: { answer: "start-question" },
    });
  });

  const gate = {
    ref: "components/generic-radio",
    overrides: {
      fieldId: "gate",
      label: "Gate",
      options: [
        { label: "Yes", value: "yes" },
        { label: "No", value: "no" },
      ],
      validations: { required },
    },
  };
  const when = (type: string) => ({
    behaviours: [
      { type, targetFieldId: "gate", operator: "equal", value: "yes" },
    ],
  });
  const both = (type: string) => {
    const end = until();
    return page([
      gate,
      date("start", when(type)),
      { ...end, overrides: { ...end.overrides, ...when(type) } },
    ]);
  };

  it("reads one shown under the same condition (term-leave-application)", () => {
    expect(rule(form(both("fieldConditionalOn")), "dates")).toMatchObject({
      value: { answer: "start" },
    });
  });

  const path = (i: number) => [
    "steps",
    0,
    "elements",
    i,
    "overrides",
    "validations",
    "onOrAfter",
    "referenceFieldId",
  ];
  const blank = "a reference to an answer that can be blank or hidden";
  const repeats = { behaviours: [{ type: "repeatable", min: 1, max: 3 }] };
  it.each<[string, Step[], string, (string | number)[]]>([
    [
      "a reference to another page, which v1 reads even when it's hidden",
      [page([date("other"), until()]), page([date("start")], { stepId: "b" })],
      "a reference to no question on its page",
      path(1),
    ],
    [
      "a targetStepId naming another page",
      [page([date("start"), until({ targetStepId: "b" })])],
      "a reference to no question on its page",
      path(1),
    ],
    [
      "an optional reference",
      [
        page([
          date("start", { validations: { required: { value: false } } }),
          until(),
        ]),
      ],
      blank,
      path(1),
    ],
    [
      "a reference with no required rule (components/date)",
      [
        page([
          { ref: "components/date", overrides: { fieldId: "start" } },
          until(),
        ]),
      ],
      blank,
      path(1),
    ],
    [
      "a hidden reference",
      [page([date("start", { isHidden: true }), until()])],
      blank,
      path(1),
    ],
    [
      "a reference a condition shows when the rule's question shows",
      [page([gate, date("start", when("fieldConditionalOn")), until()])],
      blank,
      path(2),
    ],
    [
      "a reference optional when the rule's question is",
      [both("optionalIf")],
      blank,
      path(2),
    ],
    [
      "a reference of another kind",
      [
        page([
          {
            ref: "components/generic-text",
            overrides: {
              fieldId: "start",
              label: "start",
              validations: { required },
            },
          },
          until(),
        ]),
      ],
      blank,
      path(1),
    ],
    [
      "a date reference in a repeat, which no differential judges",
      [page([date("start"), until()], repeats)],
      "a date reference in a repeat",
      path(1),
    ],
    [
      "a reference out of a repeat",
      [page([until()], repeats), page([date("start")], { stepId: "b" })],
      "a reference to no question on its page",
      path(0),
    ],
  ])("refuses %s", (_, steps, construct, where) => {
    expect(() => convertRecipe(form(...steps))).toThrow(
      expect.objectContaining({
        name: "UnsupportedConstructError",
        construct,
        path: where,
      }),
    );
  });

  // A year (#287) reads a year: v1 shows a number bound with no error as
  // typed, which only a year shows as v2 does.
  const year = { value: "^\\d{4}$", error: "A year" };
  const later = (
    start: object,
    end: object,
    type = "gt",
    rest: object = {},
    rule: object = {},
  ) =>
    form(
      page(
        [start, end].map((validations, i) => ({
          ref: "components/generic-number",
          overrides: {
            fieldId: i ? "end" : "start",
            label: "Year",
            validations: {
              required,
              ...validations,
              ...(i && {
                [type]: { referenceFieldId: "start", error: "L", ...rule },
              }),
            },
          },
        })),
        rest,
      ),
    );
  it("reads a year from a year (temp-teacher-application-barbados)", () => {
    expect(() =>
      convertRecipe(later({ pattern: year }, { pattern: year })),
    ).not.toThrow();
  });
  // In a repeat, v1's API and v2 read the entry's own answer (#298).
  it("reads the entry's own year in a repeat (#298)", () => {
    const end = convertRecipe(
      later({ pattern: year }, { pattern: year }, "gt", repeats),
    )
      .definition.steps.find((s) => s.id === "dates")!
      .elements.find((e) => e.type === "question" && e.id === "end");
    expect(end).toMatchObject({
      validation: expect.arrayContaining([
        expect.objectContaining({ id: "gt", value: { answer: "start" } }),
      ]),
    });
  });
  it("refuses a repeat's first entry, which v1 reads with a targetStepId", () => {
    expect(() =>
      convertRecipe(
        later({ pattern: year }, { pattern: year }, "gt", repeats, {
          targetStepId: "dates",
        }),
      ),
    ).toThrow(
      expect.objectContaining({
        construct: "a reference to a repeat's first entry",
        path: [...path(1).slice(0, -2), "gt", "referenceFieldId"],
      }),
    );
  });
  // v1 counts a blank year as 0, which a lower bound passes, and v2 skips
  // the rule (jobstart-plus-programme's post-sec-start-year-1, #298).
  const optional = { pattern: year, required: { value: false } };
  it.each(["gt", "min"])("reads an optional year under %s", (type) => {
    expect(() =>
      convertRecipe(later(optional, { pattern: year }, type)),
    ).not.toThrow();
  });
  it.each([
    ["a year bounded by a number", {}, { pattern: year }, "gt"],
    ["a number bounded by a year", { pattern: year }, {}, "gt"],
    ["an optional year under lt", optional, { pattern: year }, "lt"],
    ["an optional year under max", optional, { pattern: year }, "max"],
    ["an optional number under gt", { required: { value: false } }, {}, "gt"],
  ])("refuses %s", (_, start, end, type) => {
    expect(() => convertRecipe(later(start, end, type))).toThrow(
      expect.objectContaining({
        construct: blank,
        path: [...path(1).slice(0, -2), type, "referenceFieldId"],
      }),
    );
  });
});

// A bound on another page's answer (#310): v1 reads it through a
// targetStepId, from every entry of a repeat
// (apply-for-lodging-barracks-licence's rooms-of-this-size). The api spec
// judges it as v1 does.
describe("convertRecipe: a bound on another page's answer", () => {
  type Step = ServiceContractRecipe["steps"][number];
  const required = { value: true, error: "Answer it" };
  const number = (fieldId: string, rest: object = {}) => ({
    ref: "components/generic-number",
    overrides: { fieldId, label: fieldId, validations: { required }, ...rest },
  });
  const rooms = (rest: object = {}) => number("rooms", rest);
  const some = number("some", {
    validations: {
      required,
      max: {
        referenceFieldId: "rooms",
        targetStepId: "property",
        error: "Too many",
      },
    },
  });
  const repeats = { behaviours: [{ type: "repeatable", min: 1, max: 3 }] };
  const page = (stepId: string, elements: object[], rest: object = {}) =>
    ({ stepId, title: stepId, elements, ...rest }) as Step;
  const [, declaration, confirmation] = recipe().steps;
  const form = (...steps: Step[]) =>
    recipe({ steps: [...steps, declaration!, confirmation!] });
  const max = (r: ServiceContractRecipe) =>
    convertRecipe(r)
      .definition.steps.flatMap(({ elements }) => elements)
      .flatMap((e) =>
        e.type === "question" && e.id === "some" && "validation" in e
          ? e.validation!
          : [],
      )
      .find(({ id }) => id === "max");

  it('reads it from a repeat with scope "form", by the id it became', () => {
    expect(
      max(form(page("property", [rooms()]), page("sizes", [some], repeats))),
    ).toEqual({
      id: "max",
      type: "maximum",
      message: "Too many",
      value: { answer: "rooms", scope: "form" },
    });
    // A field id on an earlier page too (#307): the page named.
    expect(
      max(
        form(
          page("before", [rooms()]),
          page("property", [rooms()]),
          page("sizes", [some], repeats),
        ),
      ),
    ).toMatchObject({ value: { answer: "property-rooms", scope: "form" } });
  });

  it("reads it from a page that doesn't repeat, with no scope", () => {
    expect(
      max(form(page("property", [rooms()]), page("sizes", [some]))),
    ).toEqual(expect.objectContaining({ value: { answer: "rooms" } }));
  });

  const path = [
    "steps",
    1,
    "elements",
    0,
    "overrides",
    "validations",
    "max",
    "referenceFieldId",
  ];
  const blank = "a reference to an answer that can be blank or hidden";
  const GATE = {
    behaviours: [
      { type: "fieldConditionalOn", targetFieldId: "x", operator: "exists" },
    ],
  };
  it.each<[string, Step, string]>([
    [
      "a repeat, which v1 reads in its first entry",
      page("property", [rooms()], repeats),
      "a reference to a repeat's first entry",
    ],
    [
      "a page a condition can hide",
      page("property", [rooms()], {
        behaviours: [
          {
            type: "stepConditionalOn",
            targetStepId: "property",
            targetFieldId: "rooms",
            operator: "exists",
          },
        ],
      }),
      blank,
    ],
    [
      "a question a condition can hide",
      page("property", [number("x"), rooms(GATE)]),
      blank,
    ],
    [
      "a hidden question",
      page("property", [
        rooms({ isHidden: true, validations: { required: { value: false } } }),
      ]),
      blank,
    ],
    [
      "an optional question",
      page("property", [
        rooms({ validations: { required: { value: false } } }),
      ]),
      blank,
    ],
    [
      "a question of another kind",
      page("property", [
        {
          ref: "components/generic-text",
          overrides: {
            fieldId: "rooms",
            label: "rooms",
            validations: { required },
          },
        },
      ]),
      blank,
    ],
  ])("refuses %s", (_, property, construct) => {
    expect(() =>
      convertRecipe(form(property, page("sizes", [some], repeats))),
    ).toThrow(
      expect.objectContaining({
        name: "UnsupportedConstructError",
        construct,
        path,
      }),
    );
  });

  // On its own page, a reference may share the rule's condition; on another,
  // that doesn't keep it shown with the rule's question.
  it("refuses one shown under the rule's condition", () => {
    const shown = { ...some, overrides: { ...some.overrides, ...GATE } };
    expect(() =>
      convertRecipe(
        form(
          page("property", [number("x"), rooms(GATE)]),
          page("sizes", [shown], repeats),
        ),
      ),
    ).toThrow(expect.objectContaining({ construct: blank, path }));
  });

  // On its own page, a year's lower bound may read an optional year (#298).
  // On another, v1 reads this page's answer when that one is blank.
  it("refuses an optional year", () => {
    const year = { value: "^\\d{4}$", error: "A year" };
    const end = number("end", {
      validations: {
        required,
        pattern: year,
        gt: { referenceFieldId: "rooms", targetStepId: "property" },
      },
    });
    expect(() =>
      convertRecipe(
        form(
          page("property", [
            rooms({
              validations: { required: { value: false }, pattern: year },
            }),
          ]),
          page("sizes", [end], repeats),
        ),
      ),
    ).toThrow(
      expect.objectContaining({
        construct: blank,
        path: [...path.slice(0, -2), "gt", "referenceFieldId"],
      }),
    );
  });

  // Judged in document order: a later page isn't read yet.
  it("refuses a later page", () => {
    expect(() =>
      convertRecipe(
        form(page("sizes", [some], repeats), page("property", [rooms()])),
      ),
    ).toThrow(
      expect.objectContaining({
        construct: "a reference to no question on its page",
        path: ["steps", 0, ...path.slice(2)],
      }),
    );
  });
});

// A max scaled by a radio's answer (#311, validation.ts note 4):
// nhc-rental-application's two amounts. The api spec judges it as v1 does.
describe("convertRecipe: a scaled max", () => {
  type Step = ServiceContractRecipe["steps"][number];
  const required = { value: true, error: "Answer it" };
  const SHOWN = {
    behaviours: [
      {
        type: "fieldConditionalOn",
        targetFieldId: "gate",
        operator: "equal",
        value: "yes",
      },
    ],
  };
  const often = (rest: object = {}, ref = "components/generic-radio") => ({
    ref,
    overrides: {
      fieldId: "often",
      label: "How often?",
      options: [
        { label: "Weekly", value: "weekly" },
        { label: "Monthly", value: "monthly" },
      ],
      validations: { required },
      ...rest,
    },
  });
  const amount = (rest: object = {}) => ({
    ref: "components/generic-number",
    overrides: {
      fieldId: "amount",
      label: "Amount",
      validations: {
        required,
        max: {
          value: 3000,
          scaleBy: {
            referenceFieldId: "often",
            factors: { weekly: 4.333333, monthly: 1 },
          },
          error: "Too much",
        },
      },
      ...rest,
    },
  });
  const gate = {
    ref: "components/generic-radio",
    overrides: {
      fieldId: "gate",
      label: "Gate",
      options: [
        { label: "Yes", value: "yes" },
        { label: "No", value: "no" },
      ],
      validations: { required },
    },
  };
  const page = (elements: object[], rest: object = {}) =>
    ({ stepId: "income", title: "Income", elements, ...rest }) as Step;
  const [, declaration, confirmation] = recipe().steps;
  const form = (...steps: Step[]) =>
    recipe({ steps: [...steps, declaration!, confirmation!] });
  const max = (r: ServiceContractRecipe) =>
    convertRecipe(r)
      .definition.steps.flatMap(({ elements }) => elements)
      .flatMap((e) =>
        e.type === "question" && e.id === "amount" && "validation" in e
          ? e.validation!
          : [],
      )
      .find(({ id }) => id === "max");

  it("reads the radio on its page, by the id it became, and writes amount <= v ÷ factor", () => {
    const lookup = (answer: string) => ({
      op: "lookup",
      args: [{ answer }],
      entries: [
        { key: "weekly", value: 4.333333 },
        { key: "monthly", value: 1 },
      ],
      fallback: 0,
    });
    expect(max(form(page([amount(), often()])))).toEqual({
      id: "max",
      type: "maximum",
      message: "Too much",
      value: { op: "divide", args: [3000, lookup("often")] },
    });
    // A field id that clashes with its page's id is renamed.
    expect(
      max(form(page([amount(), often()], { stepId: "often" }))),
    ).toMatchObject({ value: { args: [3000, lookup("often-question")] } });
    // Shown under the same condition (co-applicant-income-amount).
    expect(max(form(page([gate, amount(SHOWN), often(SHOWN)])))).toMatchObject({
      value: { args: [3000, lookup("often")] },
    });
  });

  const path = (i: number) => [
    "steps",
    0,
    "elements",
    i,
    "overrides",
    "validations",
    "max",
    "scaleBy",
    "referenceFieldId",
  ];
  const apart = "a scale read from no radio shown with it";
  it.each<[string, Step[], string, (string | number)[]]>([
    [
      "a radio on another page",
      [page([amount()]), page([often()], { stepId: "b" })],
      "a reference to no question on its page",
      path(0),
    ],
    [
      "a scale in a repeat, which no differential judges",
      [
        page([amount(), often()], {
          behaviours: [{ type: "repeatable", min: 1, max: 3 }],
        }),
      ],
      apart,
      path(0),
    ],
    [
      "a select, whose answer v1 may hold as a list",
      [page([amount(), often({}, "components/generic-select")])],
      apart,
      path(0),
    ],
    [
      "a hidden radio",
      [page([amount(), often({ isHidden: true })])],
      apart,
      path(0),
    ],
    [
      "a radio whose field id is on another page too",
      [page([often()], { stepId: "b" }), page([amount(), often()])],
      "a reference to a field id on two steps",
      ["steps", 1, ...path(0).slice(2)],
    ],
    [
      "a radio a condition shows when the amount shows",
      [page([gate, amount(), often(SHOWN)])],
      apart,
      path(1),
    ],
  ])("refuses %s", (_, steps, construct, where) => {
    expect(() => convertRecipe(form(...steps))).toThrow(
      expect.objectContaining({
        name: "UnsupportedConstructError",
        construct,
        path: where,
      }),
    );
  });
});

// Confirmation passages (#284): rich-text.ts's and logic.ts's
// conditionalMarkdown rows. The api spec compares the text each answer set
// shows with v1's.
describe("convertRecipe: confirmation passages", () => {
  type Step = ServiceContractRecipe["steps"][number];
  const [bedrooms, declaration] = recipe().steps;
  const is = (value: string, rest: object = {}) => ({
    targetFieldId: "bedrooms",
    operator: "equal",
    value,
    ...rest,
  });
  const segment = (token: string, fallback: string, ...variants: object[]) => ({
    token,
    default: fallback,
    variants,
  });
  const size = segment(
    "size",
    "We **may** call.",
    { ...is("2-bedroom"), content: "Two bedrooms." },
    { ...is("other"), content: "Other homes." },
  );
  const extra = segment("extra", "", {
    targetFieldId: "notes",
    operator: "exists",
    content: "We read your notes.\n\nThanks for them.",
  });
  const form = (
    markdownContent: string | undefined,
    conditionalMarkdown: unknown,
    steps: Step[] = [bedrooms!],
  ) =>
    recipe({
      steps: [
        ...steps,
        declaration!,
        {
          stepId: "submission-confirmation",
          title: "Sent",
          elements: [],
          markdownContent,
          conditionalMarkdown,
        } as Step,
      ],
    });
  const confirmation = (r: ServiceContractRecipe) =>
    convertRecipe(r).definition.steps.at(-1)!.elements;
  const paragraph = (n: number, content: v2.RichText, hidden = false) => ({
    id: `submission-confirmation-content${n > 1 ? `-${n}` : ""}`,
    type: "content",
    kind: "paragraph",
    content,
    ...(hidden && { visible: false }),
  });
  const block = (n: number) => `submission-confirmation-content-${n}`;
  const on = (option: string) => ({
    op: "selected",
    question: "bedrooms-question",
    option,
  });

  it("writes a passage of whole paragraphs as blocks, each variant's hidden and shown by a rule, last variant first", () => {
    const { definition } = convertRecipe(
      form("Thanks.\n\n{size}\n\n{extra}\n\nBye.", [size, extra]),
    );
    expect(definition.steps.at(-1)!.elements).toEqual([
      paragraph(1, "Thanks."),
      paragraph(2, ["We ", { text: "may", marks: ["bold"] }, " call."]),
      paragraph(3, "Two bedrooms.", true),
      paragraph(4, "Other homes.", true),
      paragraph(5, "We read your notes.", true),
      paragraph(6, "Thanks for them.", true),
      paragraph(7, "Bye."),
    ]);
    const show = (targets: string[], value = true) => ({
      type: "setVisible",
      targets,
      value,
    });
    expect(definition.logic).toEqual([
      {
        id: "passage-size-2",
        when: on("other"),
        actions: [show([block(4)]), show([block(2), block(3)], false)],
      },
      {
        id: "passage-size-1",
        when: on("bedroom-2"),
        actions: [show([block(3)]), show([block(2), block(4)], false)],
      },
      {
        id: "passage-extra-1",
        when: {
          op: "not",
          condition: { op: "empty", value: { answer: "notes" } },
        },
        actions: [show([block(5), block(6)])],
      },
    ]);
    expect(definition.calculated).toBeUndefined();
  });

  it("writes a passage in a sentence as a lookup of the choice's answer, its default the fallback", () => {
    const { definition } = convertRecipe(
      form("Your {size} home is booked.", [{ ...size, default: "chosen" }]),
    );
    expect(definition.steps.at(-1)!.elements).toEqual([
      paragraph(1, ["Your ", { value: "passage-size" }, " home is booked."]),
    ]);
    expect(definition.calculated).toEqual([
      {
        id: "passage-size",
        valueType: "string",
        expression: {
          op: "lookup",
          args: [
            { op: "coalesce", args: [{ answer: "bedrooms-question" }, ""] },
          ],
          entries: [
            { key: "2-bedroom", value: "Two bedrooms." },
            { key: "other", value: "Other homes." },
          ],
          fallback: "chosen",
        },
      },
    ]);
    expect(definition.logic).toBeUndefined();
  });

  it("writes a passage in a sentence at the end of its line as a lookup", () => {
    expect(
      confirmation(
        form("Your home is {size}", [{ ...size, default: "chosen" }]),
      ),
    ).toEqual([paragraph(1, ["Your home is ", { value: "passage-size" }])]);
  });

  it("writes no rule for a passage whose default and variant are both empty", () => {
    const { definition } = convertRecipe(
      form("Thanks.\n\n{extra}", [
        { ...extra, variants: [{ ...extra.variants[0], content: "" }] },
      ]),
    );
    expect(definition.steps.at(-1)!.elements).toEqual([
      paragraph(1, "Thanks."),
    ]);
    expect(definition.logic).toBeUndefined();
  });

  const at = (...rest: (string | number)[]) => [
    "steps",
    2,
    "conditionalMarkdown",
    ...rest,
  ];
  const sentence = "Your {size} home.";
  it.each<[string, ServiceContractRecipe, string, (string | number)[]]>([
    [
      "conditionalMarkdown on another page, where v1 fills nothing",
      recipe({
        steps: [
          { ...bedrooms!, conditionalMarkdown: [size] } as Step,
          declaration!,
          recipe().steps[2]!,
        ],
      }),
      "conditionalMarkdown",
      ["steps", 0, "conditionalMarkdown"],
    ],
    [
      "conditionalMarkdown that isn't a list",
      form(sentence, {}),
      "conditionalMarkdown",
      at(),
    ],
    [
      "a segment key v1 doesn't read",
      form(sentence, [{ ...size, title: "Size" } as never]),
      "title",
      at(0, "title"),
    ],
    [
      "a token v1 fills after the passages",
      form("{polyclinic}", [{ ...size, token: "polyclinic" }]),
      "conditionalMarkdown token polyclinic",
      at(0, "token"),
    ],
    [
      "a token named twice, of which v1 fills only the first",
      form(sentence, [size, size]),
      "conditionalMarkdown token size",
      at(1, "token"),
    ],
    [
      "a token that isn't camelCase",
      form("{a.b}", [{ ...size, token: "a.b" }]),
      "conditionalMarkdown token a.b",
      at(0, "token"),
    ],
    [
      "a token not in the body",
      form("Thanks.", [size]),
      "{size} not once in the body",
      at(0, "token"),
    ],
    [
      "a token with no body",
      form(undefined, [size]),
      "{size} not once in the body",
      at(0, "token"),
    ],
    [
      "a token twice in the body",
      form("{size} and {size}", [size]),
      "{size} not once in the body",
      at(0, "token"),
    ],
    [
      "passages of both kinds",
      form("{extra}\n\nYour {size} home.", [size, extra]),
      "passages both whole and in a sentence",
      at(),
    ],
    [
      "a whole passage that runs into the text after it",
      form("{size}\nMore.", [size]),
      "a passage that runs into the text around it",
      at(),
    ],
    [
      "a whole passage that the list item before it runs on into",
      form("- a\n{size}", [size]),
      "a passage that runs into the text around it",
      at(),
    ],
    [
      "a passage in a sentence that is markdown",
      form(sentence, [
        segment("size", "x", { ...is("other"), content: "**big**" }),
      ]),
      "a passage that isn't plain text in its sentence",
      at(0, "variants", 0, "content"),
    ],
    [
      "a default in a sentence whose spaces markdown collapses",
      form(sentence, [
        segment("size", "two  rooms", { ...is("other"), content: "x" }),
      ]),
      "a passage that isn't plain text in its sentence",
      at(0, "default"),
    ],
    [
      "a passage in a sentence on a text answer",
      form(sentence, [
        segment("size", "x", {
          targetFieldId: "notes",
          operator: "equal",
          value: "a",
          content: "y",
        }),
      ]),
      "a passage in a sentence on more than one choice's answer",
      at(0, "variants", 0),
    ],
    [
      "a passage in a sentence on two questions",
      form(
        sentence,
        [
          segment(
            "size",
            "x",
            { ...is("other"), content: "y" },
            {
              targetFieldId: "rooms",
              operator: "equal",
              value: "other",
              content: "z",
            },
          ),
        ],
        [
          {
            ...bedrooms!,
            elements: [
              ...bedrooms!.elements,
              {
                ...bedrooms!.elements[0]!,
                overrides: {
                  ...(bedrooms!.elements[0]!.overrides as object),
                  fieldId: "rooms",
                },
              },
            ],
          } as Step,
        ],
      ),
      "a passage in a sentence on more than one choice's answer",
      at(0, "variants", 1),
    ],
    [
      "a passage in a sentence on one answer twice",
      form(sentence, [
        segment(
          "size",
          "x",
          { ...is("other"), content: "y" },
          { ...is("other"), content: "z" },
        ),
      ]),
      "a passage in a sentence on one answer twice",
      at(0, "variants"),
    ],
    [
      "a whole passage indented under a list item, which v1 runs on into it",
      form("- a\n\n  {size}", [size]),
      "a list item with more than one paragraph",
      ["steps", 2, "markdownContent"],
    ],
    [
      "a whole passage whose variant runs into the text after it",
      form("{extra}\nMore.", [extra]),
      "a passage that runs into the text around it",
      at(),
    ],
  ])("refuses %s", (_, r, construct, path) => {
    expect(() => confirmation(r)).toThrow(
      expect.objectContaining({
        name: "UnsupportedConstructError",
        construct,
        path,
      }),
    );
  });
});
