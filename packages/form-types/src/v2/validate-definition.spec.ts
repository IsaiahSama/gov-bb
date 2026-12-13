import { v2 } from "../index";
import offensiveMatterLicence from "./fixtures/apply-for-offensive-matter-licence.json";

type Issue = [code: v2.DefinitionIssue["code"], path: PropertyKey[]];

const option = (id: string) => ({ id, label: id, value: id });
const text = (id: string, rest: object = {}) => ({
  type: "question",
  id,
  kind: "text",
  label: "A question",
  ...rest,
});
const choice = (id: string, rest: object = {}) => ({
  type: "question",
  id,
  kind: "choice",
  label: "A choice",
  options: [option("yes"), option("no")],
  config: { selection: "single", presentation: "radio" },
  ...rest,
});
const hidden = (id: string) => ({
  type: "question",
  id,
  kind: "hidden",
  label: "Coordinates",
});
const lookup = (id: string, targets: object) => ({
  type: "question",
  id,
  kind: "address-lookup",
  label: "Address",
  config: { targets },
});
const paragraph = (id: string, rest: object = {}) => ({
  id,
  type: "content",
  kind: "paragraph",
  content: "Some text",
  ...rest,
});
const ref = (name: string, rest: object = {}) => ({
  type: "question",
  ref: `components/${name}`,
  ...rest,
});
const page = (id: string, elements: unknown[], rest: object = {}) => ({
  id,
  role: "questions",
  title: "A page",
  elements,
  ...rest,
});
const repeating = (id: string, elements: unknown[]) =>
  page(id, elements, { repeat: { min: 1, addLabel: "Add another?" } });
const rule = (id: string, actions: unknown[], rest: object = {}) => ({
  id,
  when: true,
  actions,
  ...rest,
});
const show = (...targets: unknown[]) => ({
  type: "setVisible",
  targets,
  value: true,
});

// The smallest application around `pages`: the review page and the
// confirmation page follow them (#86).
const form = (pages: unknown[], rest: object = {}) => ({
  schemaVersion: 2,
  id: "a-form",
  title: "A form",
  mode: "application",
  locale: "en-GB",
  timeZone: "America/Barbados",
  settings: { visibility: "public", hiddenAnswers: "retain" },
  steps: [
    ...pages,
    {
      id: "check-your-answers",
      role: "review",
      title: "Check your answers",
      elements: [],
    },
    {
      id: "submission-confirmation",
      role: "confirmation",
      title: "Submitted",
      elements: [],
    },
  ],
  ...rest,
});

const minLength: v2.ValidationRule = {
  id: "minLength",
  type: "minLength",
  value: 2,
  message: "Enter at least 2 letters",
};
const firstName: v2.Component = {
  kind: "text",
  label: "First name",
  validation: [minLength],
};
// The components #5's worked example places, as the registry (#61, #71)
// would write them, shortened.
const registry: v2.Registry = {
  "components/first-name": firstName,
  "components/middle-name": { kind: "text", label: "Middle name" },
  "components/last-name": { kind: "text", label: "Last name" },
  "components/telephone": { kind: "phone", label: "Telephone number" },
  "components/email": { kind: "email", label: "Email address" },
  "components/address": {
    kind: "text",
    label: "Address",
    required: { value: true, message: "Enter your address" },
  },
  "components/parish": {
    kind: "choice",
    label: "Parish",
    options: [option("st-michael"), option("christ-church")],
    config: { selection: "single", presentation: "dropdown" },
  },
  "components/address-lookup": { kind: "address-lookup", label: "Address" },
  "components/confirmation": {
    kind: "choice",
    label: "I confirm",
    options: [option("confirmed")],
    config: { selection: "single", presentation: "checkboxes" },
  },
};

const issues = (definition: unknown, components = registry): Issue[] =>
  v2
    .validateDefinition(definition, components)
    .map(({ code, path }) => [code, path]);

const at = (step: number, element: number, ...rest: PropertyKey[]) => [
  "steps",
  step,
  "elements",
  element,
  ...rest,
];

describe("v2 validateDefinition", () => {
  it("accepts #5's worked example", () =>
    expect(v2.validateDefinition(offensiveMatterLicence, registry)).toEqual(
      [],
    ));

  describe("the schema", () => {
    it("reports its issues, and only those: the other checks need its shape", () =>
      expect(
        v2.validateDefinition(
          form([page("about", [text("name", { label: [{ answer: "x" }] })])], {
            mode: "quiz",
          }),
          registry,
        ),
      ).toEqual([
        { code: "schema", path: ["mode"], message: expect.any(String) },
      ]));

    it.each<[string, unknown, PropertyKey[]]>([
      // ADR 0020, restored by checkIdsAndKeys (#64).
      ["an id used twice", form([page("about", [text("about")])]), at(0, 0)],
      // checkCamsFormData (#9).
      [
        "a key a flat CAMS mapping would send twice",
        form(
          [
            page("one", [text("applicant"), text("city")]),
            page("two", [text("other-city", { key: "city" })]),
          ],
          {
            processors: [
              {
                type: "cams",
                config: {
                  programmeCode: "A_PROGRAMME",
                  applicant: {
                    name: ["applicant"],
                    email: "applicant",
                    phone: "applicant",
                  },
                },
              },
            ],
          },
        ),
        at(1, 0),
      ],
      // A ref's override hint shares the namespace (#8).
      [
        "an override hint's block id used twice",
        form([
          page("about", [
            ref("email", { overrides: { hint: [paragraph("about")] } }),
          ]),
        ]),
        at(0, 0, "overrides", "hint", 0),
      ],
      [
        "a calculator's pages that are an application's",
        form([page("about", [text("name")])], { mode: "calculator" }),
        ["mode"],
      ],
    ])("reports %s where it is", (_, definition, path) =>
      expect(issues(definition)).toEqual([["schema", path]]),
    );

    it("checks on past the checks over the whole form", () =>
      expect(
        issues(
          form([
            page("about", [text("about", { label: [{ answer: "nobody" }] })]),
          ]),
        ),
      ).toEqual([
        ["schema", at(0, 0)],
        ["unknown-reference", at(0, 0, "label", 0)],
      ]));

    // The overrides schema is strict, as v1's `checkOverrideKeys` was.
    it.each([{ behaviours: [] }, { fieldId: "x" }, { validations: {} }])(
      "rejects the override %j",
      (overrides) =>
        expect(
          issues(form([page("about", [ref("email", { overrides })])])),
        ).toEqual([["schema", at(0, 0, "overrides")]]),
    );
  });

  describe("component refs", () => {
    it("reports a component the registry lacks, and still resolves its id", () =>
      expect(
        issues(
          form([
            page("about", [
              ref("nickname"),
              text("name", { label: [{ answer: "nickname" }] }),
            ]),
          ]),
        ),
      ).toEqual([["unknown-component", at(0, 0, "ref")]]));

    it("reports a patch for a rule or option the component lacks", () =>
      expect(
        issues(
          form([
            page("about", [
              ref("first-name", {
                overrides: {
                  validation: {
                    // `null` removes nothing.
                    pattern: null,
                    // A part of a rule adds a rule that can't merge.
                    maxLength: { value: 5 },
                  },
                },
              }),
              ref("parish", { overrides: { options: { "st-james": null } } }),
              ref("parish", {
                id: "home-parish",
                overrides: { options: { "st-james": { label: "St James" } } },
              }),
            ]),
          ]),
        ),
      ).toEqual([
        ["override-unknown-id", at(0, 0, "overrides", "validation", "pattern")],
        [
          "override-unknown-id",
          at(0, 0, "overrides", "validation", "maxLength"),
        ],
        ["override-unknown-id", at(0, 1, "overrides", "options", "st-james")],
        ["override-unknown-id", at(0, 2, "overrides", "options", "st-james")],
      ]));

    it("still merges a ref whose only unknown id is a null", () =>
      expect(
        issues(
          form([
            page("about", [
              ref("first-name", {
                overrides: {
                  validation: { pattern: null, minLength: { value: -1 } },
                },
              }),
            ]),
          ]),
        ),
      ).toEqual([
        ["override-unknown-id", at(0, 0, "overrides", "validation", "pattern")],
        [
          "invalid-override",
          at(0, 0, "overrides", "validation", "minLength", "value"),
        ],
      ]));

    it("accepts a whole rule or option the component lacks: it is added", () =>
      expect(
        issues(
          form([
            page("about", [
              ref("first-name", {
                overrides: {
                  validation: {
                    maxLength: {
                      type: "maxLength",
                      value: 50,
                      message: "Enter 50 letters or fewer",
                    },
                  },
                },
              }),
              ref("parish", {
                overrides: {
                  options: { other: { label: "Other", value: "other" } },
                },
              }),
            ]),
          ]),
        ),
      ).toEqual([]));

    // Definitions are stored per environment, so a registry edit is checked
    // by running this over the stored ones.
    it("catches a registry edit that breaks a stored patch", () => {
      const stored = form([
        page("about", [
          ref("first-name", {
            overrides: { validation: { minLength: { message: "Too short" } } },
          }),
        ]),
      ]);
      const renamed = {
        ...registry,
        "components/first-name": {
          ...firstName,
          validation: [{ ...minLength, id: "minLength-letters" }],
        },
      };
      expect(issues(stored)).toEqual([]);
      expect(issues(stored, renamed)).toEqual([
        [
          "override-unknown-id",
          at(0, 0, "overrides", "validation", "minLength"),
        ],
      ]);
    });

    // applyOverrides' ZodError paths point into the merged question.
    it.each<[string, object, PropertyKey[]]>([
      [
        "a value its rule doesn't take",
        ref("first-name", {
          overrides: { validation: { minLength: { value: -1 } } },
        }),
        ["validation", "minLength", "value"],
      ],
      [
        "a config key its kind doesn't take",
        ref("first-name", { overrides: { config: { prefix: "BDS $" } } }),
        ["config", "prefix"],
      ],
      [
        "options on a text component",
        ref("first-name", { overrides: { options: [option("a")] } }),
        ["options"],
      ],
      [
        "a required with no message",
        ref("first-name", { overrides: { required: { value: true } } }),
        ["required", "message"],
      ],
      [
        "a default of another type",
        ref("first-name", { overrides: { default: 5 } }),
        ["default"],
      ],
      [
        "a new rule with a value its type doesn't take",
        ref("first-name", {
          overrides: {
            validation: {
              maxLength: { type: "maxLength", value: -1, message: "Long" },
            },
          },
        }),
        ["validation", "maxLength", "value"],
      ],
      [
        "a new option with no label",
        ref("parish", {
          overrides: { options: { other: { value: "other" } } },
        }),
        ["options", "other", "label"],
      ],
      [
        "an option list that repeats a value",
        ref("parish", {
          overrides: {
            options: [option("a"), { id: "b", label: "B", value: "a" }],
          },
        }),
        [],
      ],
    ])("reports %s at its override", (_, element, path) =>
      expect(issues(form([page("about", [element])]))).toEqual([
        ["invalid-override", at(0, 0, "overrides", ...path)],
      ]),
    );

    const broken = {
      ...registry,
      // A component is strict, so one holding logic doesn't merge.
      "components/with-logic": { kind: "text", label: "A", behaviours: [] },
      "components/bad-rule": {
        kind: "text",
        label: "A",
        validation: [
          { id: "minLength", type: "minLength", value: -1, message: "Short" },
        ],
      },
      "components/bad-config": {
        kind: "text",
        label: "A",
        config: { prefix: "BDS $" },
      },
      "components/bad-options": {
        kind: "choice",
        label: "A",
        options: [option("a"), { id: "b", label: "B", value: "a" }],
        config: { selection: "single", presentation: "radio" },
      },
    } as v2.Registry;

    it.each<[string, object]>([
      ["holds logic", ref("with-logic")],
      [
        "has a bad rule the ref doesn't patch",
        ref("bad-rule", {
          overrides: {
            validation: {
              maxLength: { type: "maxLength", value: 5, message: "Long" },
            },
          },
        }),
      ],
      [
        "has a bad config key the ref doesn't set",
        ref("bad-config", { overrides: { config: { width: "short" } } }),
      ],
      ["repeats an option value", ref("bad-options")],
    ])("reports a component that %s at the ref", (_, element) =>
      expect(issues(form([page("about", [element])]), broken)).toEqual([
        ["invalid-component", at(0, 0, "ref")],
      ]),
    );

    // checkIdsAndKeys can't see a component's own hint, so the validator
    // reports its block ids whichever use comes first.
    it.each<[string, unknown[], object, PropertyKey[]]>([
      [
        "the same component again",
        [ref("help-text"), ref("help-text", { id: "help-text-again" })],
        {},
        at(0, 1),
      ],
      [
        "an earlier inline block",
        [paragraph("help"), ref("help-text")],
        {},
        at(0, 1),
      ],
      [
        "a later inline block",
        [ref("help-text"), paragraph("help")],
        {},
        at(0, 1),
      ],
      [
        "a later page",
        [ref("help-text")],
        { steps: [page("help", [])] },
        ["steps", 1],
      ],
      [
        "a calculated value",
        [ref("help-text")],
        { calculated: [{ id: "help", valueType: "string", expression: "x" }] },
        ["calculated", 0],
      ],
    ])(
      "reports a component's hint block id that %s uses too",
      (_, elements, more, path) => {
        const { steps = [], ...rest } = more as { steps?: unknown[] };
        expect(
          issues(form([page("about", elements), ...steps], rest), {
            "components/help-text": {
              kind: "text",
              label: "A",
              hint: [paragraph("help") as v2.ContentBlock],
            },
          }),
        ).toEqual([["duplicate-id", path]]);
      },
    );

    // A component that reads an answer in a field the ref's patch doesn't
    // set: the patch claims only the fields it sets (#90 review).
    const reading = (answer: string): Record<string, v2.Component> => ({
      "components/required": {
        kind: "text",
        label: "A",
        required: { value: true, message: ["Enter it for ", { answer }] },
      },
      "components/bounded": {
        kind: "number",
        label: "A",
        validation: [
          {
            id: "maximum",
            type: "maximum",
            value: { answer },
            message: "Too big",
          },
        ],
      },
      "components/labelled": {
        kind: "choice",
        label: "A",
        options: [{ id: "a", label: ["For ", { answer }], value: "a" }],
        config: { selection: "single", presentation: "radio" },
      },
    });

    it.each<[string, v2.Component, object?]>([
      [
        "reads an answer",
        { kind: "text", label: ["Hello ", { answer: "name" }] },
      ],
      [
        "reads a calculated value",
        { kind: "text", label: ["Total ", { value: "total" }] },
      ],
      [
        "sets an address lookup's targets, once for the ref",
        {
          kind: "address-lookup",
          label: "A",
          config: { targets: { line2: "name", parish: "name" } },
        },
      ],
      [
        "reads an answer in the required message a ref patches",
        reading("name")["components/required"]!,
        { required: { value: false } },
      ],
      [
        "reads an answer no question has, in the required message a ref patches",
        reading("nobody")["components/required"]!,
        { required: { value: false } },
      ],
      [
        "reads an answer in a rule bound a ref patches",
        reading("name")["components/bounded"]!,
        { validation: { maximum: { message: "Too much" } } },
      ],
      [
        "reads an answer in an option label a ref patches",
        reading("name")["components/labelled"]!,
        { options: { a: { visible: false } } },
      ],
    ])(
      "reports a component that %s: it carries no logic",
      (_, component, overrides) =>
        expect(
          issues(
            form([page("about", [text("name"), ref("odd", { overrides })])]),
            { "components/odd": component },
          ),
        ).toEqual([["component-logic", at(0, 1, "ref")]]),
    );

    // components/date-of-birth's v1 `past` rule (#154): the date names
    // nothing in the form.
    it("accepts a component that reads the date", () =>
      expect(
        issues(form([page("about", [ref("odd")])]), {
          "components/odd": {
            kind: "date",
            label: "Date of birth",
            validation: [
              {
                id: "past",
                type: "dateBefore",
                value: { context: "today" },
                message: "Enter a date in the past",
              },
            ],
          },
        }),
      ).toEqual([]));

    it("checks the format of a date a component shows", () =>
      expect(
        issues(form([page("about", [ref("odd")])]), {
          "components/odd": {
            kind: "text",
            label: ["Since ", { context: "today", format: { type: "number" } }],
          },
        }),
      ).toEqual([["bad-format", at(0, 0, "ref")]]));

    it.each<[string, object, PropertyKey[]]>([
      [
        "required",
        ref("required", {
          overrides: { required: { message: ["For ", { answer: "nobody" }] } },
        }),
        ["required", "message", 1],
      ],
      [
        "bounded",
        ref("bounded", {
          overrides: {
            validation: { maximum: { value: { answer: "nobody" } } },
          },
        }),
        ["validation", "maximum", "value"],
      ],
    ])(
      "reads the field a ref's patch on %s sets as the form's",
      (_, element, path) =>
        expect(
          issues(
            form([page("about", [text("name"), element])]),
            reading("name"),
          ),
        ).toEqual([["unknown-reference", at(0, 1, "overrides", ...path)]]),
    );

    it("resolves what an override reads", () =>
      expect(
        issues(
          form([
            page("about", [
              text("name"),
              ref("first-name", {
                overrides: { label: ["For ", { answer: "name" }] },
              }),
              ref("last-name", {
                overrides: { label: ["For ", { answer: "nobody" }] },
              }),
            ]),
          ]),
        ),
      ).toEqual([["unknown-reference", at(0, 2, "overrides", "label", 1)]]));
  });

  describe("references", () => {
    it("reports an answer or value that names no question or calculated value", () =>
      expect(
        issues(
          form(
            [
              page(
                "about",
                [
                  // Inline rich text in a hint holds no blocks.
                  text("name", {
                    hint: ["Your ", { text: "full", marks: ["bold"] }],
                  }),
                  paragraph("intro", {
                    content: [{ answer: "about" }, { value: "name" }],
                  }),
                ],
                { title: ["About ", { answer: "nobody" }] },
              ),
            ],
            { description: [{ answer: "missing" }] },
          ),
        ),
      ).toEqual([
        ["unknown-reference", ["description", 0]],
        ["unknown-reference", ["steps", 0, "title", 1]],
        ["unknown-reference", at(0, 1, "content", 0)],
        ["unknown-reference", at(0, 1, "content", 1)],
      ]));

    it("reports a selected option the question lacks", () =>
      expect(
        issues(
          form([page("about", [choice("colour"), text("name")])], {
            logic: [
              rule("a", [show("name")], {
                when: {
                  op: "all",
                  conditions: [
                    { op: "selected", question: "colour", option: "yes" },
                    { op: "selected", question: "colour", option: "green" },
                    { op: "selected", question: "name", option: "yes" },
                  ],
                },
              }),
            ],
          }),
        ),
      ).toEqual([
        ["unknown-option", ["logic", 0, "when", "conditions", 1]],
        ["unknown-option", ["logic", 0, "when", "conditions", 2]],
      ]));

    // A repeated question has no one answer: `not(selected)` on
    // [["yes"], ["no"]] is true.
    it("reports selected on a repeated choice", () =>
      expect(
        issues(
          form(
            [
              page("about", [
                choice("colour", { repeat: { min: 1 } }),
                text("name"),
              ]),
            ],
            {
              logic: [
                rule("a", [show("name")], {
                  when: { op: "selected", question: "colour", option: "yes" },
                }),
              ],
            },
          ),
        ),
      ).toEqual([["selected-repeat", ["logic", 0, "when"]]]));

    // `applicant` is a plain page, `vehicles` a repeating one.
    const repeat = (
      applicant: unknown[],
      vehicles: unknown[],
      rest: object = {},
    ) =>
      form(
        [
          page("applicant", [text("name"), ...applicant]),
          repeating("vehicles", [choice("kind"), ...vehicles]),
        ],
        rest,
      );
    const label = (reference: object) => ({ label: [reference] });

    it.each<[string, unknown, Issue[]]>([
      [
        "reads into a repeat from outside it",
        repeat([paragraph("intro", { content: [{ answer: "kind" }] })], []),
        [["repeat-scope", at(0, 1, "content", 0)]],
      ],
      [
        "reads outside the repeat with no scope",
        repeat([], [text("plate", label({ answer: "name" }))]),
        [["repeat-scope", at(1, 1, "label", 0)]],
      ],
      [
        'reads its own entry with scope "form"',
        repeat([], [text("plate", label({ answer: "kind", scope: "form" }))]),
        [["repeat-scope", at(1, 1, "label", 0)]],
      ],
      [
        'reads with scope "current" outside a repeat',
        repeat(
          [text("other", label({ answer: "name", scope: "current" }))],
          [],
        ),
        [["repeat-scope", at(0, 1, "label", 0)]],
      ],
      [
        "is a processor reading into a repeat",
        repeat([], [], {
          processors: [
            { type: "email", config: { recipient: { answer: "kind" } } },
          ],
        }),
        [["repeat-scope", ["processors", 0, "config", "recipient"]]],
      ],
      [
        "is an unscoped rule reading into a repeat",
        repeat([text("other")], [], {
          logic: [
            rule("a", [show("other")], {
              when: { op: "selected", question: "kind", option: "yes" },
            }),
          ],
        }),
        [["repeat-scope", ["logic", 0, "when"]]],
      ],
      [
        "is an unscoped value reading into a repeat",
        repeat([], [], {
          calculated: [
            {
              id: "kind-label",
              valueType: "string",
              expression: { answer: "kind" },
            },
          ],
        }),
        [["repeat-scope", ["calculated", 0, "expression"]]],
      ],
      [
        "reads a value of the repeat from outside it",
        repeat([text("other", label({ value: "kind-label" }))], [], {
          calculated: [
            {
              id: "kind-label",
              valueType: "string",
              expression: { answer: "kind" },
              scope: "vehicles",
            },
          ],
        }),
        [["repeat-scope", at(0, 1, "label", 0)]],
      ],
    ])("reports a reference that %s", (_, definition, expected) =>
      expect(issues(definition)).toEqual(expected),
    );

    it("accepts references that keep to their scope", () =>
      expect(
        issues(
          repeat(
            [text("other", label({ answer: "name", scope: "form" }))],
            [
              text("plate", {
                label: [
                  { answer: "name", scope: "form" },
                  { answer: "kind" },
                  { answer: "kind", scope: "current" },
                  { value: "kind-label" },
                  { value: "total", scope: "form" },
                ],
              }),
            ],
            {
              calculated: [
                {
                  id: "kind-label",
                  valueType: "string",
                  expression: { answer: "kind" },
                  scope: "vehicles",
                },
                { id: "total", valueType: "number", expression: 1 },
              ],
              logic: [
                rule("a", [show("plate")], {
                  scope: "vehicles",
                  when: { op: "selected", question: "kind", option: "yes" },
                }),
              ],
            },
          ),
        ),
      ).toEqual([]));

    // An answer is typed by its question's kind, a value by its valueType.
    const shown = (reference: object) =>
      issues(
        form(
          [
            page("about", [
              text("name"),
              text("age", { kind: "number" }),
              text("born", { kind: "date" }),
              text("agreed", { kind: "boolean" }),
              choice("colour"),
              paragraph("shown", { content: [reference] }),
            ]),
          ],
          {
            calculated: [
              { id: "total", valueType: "number", expression: 1 },
              { id: "summary", valueType: "string", expression: "x" },
              { id: "due", valueType: "date", expression: "2027-01-01" },
              { id: "paid", valueType: "boolean", expression: true },
            ],
          },
        ),
      );
    const as = (type: string, rest: object = {}) => ({
      format: { type, ...rest },
    });
    const bbd = { currency: "BBD" };

    it.each<[string, object, boolean]>([
      ["number on a number answer", { answer: "age", ...as("number") }, true],
      [
        "currency on a number value",
        { value: "total", ...as("currency", bbd) },
        true,
      ],
      ["date on a date answer", { answer: "born", ...as("date") }, true],
      ["date on a date value", { value: "due", ...as("date") }, true],
      ["date on today", { context: "today", ...as("date") }, true],
      ["date on submittedAt", { context: "submittedAt", ...as("date") }, true],
      [
        "choice-label on a choice",
        { answer: "colour", ...as("choice-label") },
        true,
      ],
      [
        "boolean-label on a boolean answer",
        { answer: "agreed", ...as("boolean-label") },
        true,
      ],
      [
        "boolean-label on a boolean value",
        { value: "paid", ...as("boolean-label") },
        true,
      ],
      [
        "currency on a text answer",
        { answer: "name", ...as("currency", bbd) },
        false,
      ],
      ["number on a choice", { answer: "colour", ...as("number") }, false],
      ["date on a number value", { value: "total", ...as("date") }, false],
      [
        "date on the submission reference",
        { context: "submissionReference", ...as("date") },
        false,
      ],
      [
        "number on the polyclinic",
        { context: "polyclinic", ...as("number") },
        false,
      ],
      [
        "choice-label on today",
        { context: "today", ...as("choice-label") },
        false,
      ],
      [
        "choice-label on a text value",
        { value: "summary", ...as("choice-label") },
        false,
      ],
      [
        "boolean-label on a text answer",
        { answer: "name", ...as("boolean-label") },
        false,
      ],
    ])("checks a %s format", (_, reference, fits) =>
      expect(shown(reference)).toEqual(
        fits ? [] : [["bad-format", at(0, 5, "content", 0)]],
      ),
    );

    it("reads a repeating page's own entry in its title", () =>
      expect(
        issues(
          form([
            page("vehicles", [text("plate")], {
              title: ["Vehicle ", { answer: "plate" }],
              repeat: { min: 1, addLabel: "Add another?" },
            }),
          ]),
        ),
      ).toEqual([]));

    it("words a target's scope issue apart from a read's", () => {
      // A rule's reads are checked before its targets.
      const [read, target] = v2.validateDefinition(
        repeat([text("other")], [], {
          logic: [
            rule("a", [show("kind")], {
              when: { op: "selected", question: "kind", option: "yes" },
            }),
          ],
        }),
        registry,
      );
      expect(read?.message).toMatch(/only what runs per entry of it reads it/);
      expect(target?.message).toMatch(
        /only what runs per entry of it names it/,
      );
    });
  });

  describe("logic", () => {
    // `about` is the first page, `more` a plain page after it, `vehicles` a
    // repeating page.
    const logic = (rules: unknown[], calculated?: unknown[]) =>
      form(
        [
          page("about", [
            choice("colour"),
            text("name", { required: { value: false, message: "Enter it" } }),
            lookup("address", { coordinates: "coordinates" }),
            hidden("coordinates"),
            paragraph("intro"),
            {
              id: "steps",
              type: "content",
              kind: "list",
              content: "",
              config: {
                items: [
                  {
                    id: "first",
                    content: "First",
                    items: [{ id: "first-a", content: "A" }],
                  },
                  { id: "second", content: "Second" },
                ],
              },
            },
            {
              id: "contacts",
              type: "content",
              kind: "list",
              content: "",
              config: { items: { context: "polyclinicContact" } },
            },
          ]),
          page("more", [text("other")]),
          repeating("vehicles", [text("plate")]),
        ],
        { logic: rules, calculated },
      );
    const target = (i: number, ...rest: PropertyKey[]) => [
      "logic",
      0,
      "actions",
      i,
      ...rest,
    ];

    it("accepts each action on a target that suits it", () =>
      expect(
        issues(
          logic(
            [
              rule("a", [
                show(
                  "more",
                  "name",
                  "intro",
                  { question: "colour", option: "no" },
                  { question: "name", part: "hint" },
                  { list: "steps", item: "first-a" },
                ),
                { type: "setRequired", target: "name", value: true },
                { type: "setLabel", target: "name", value: "Name" },
                { type: "setHint", target: "name", value: "A hint" },
                { type: "setTitle", target: "more", value: "More" },
                { type: "setValue", target: "total", value: 2 },
                { type: "error", target: "name", message: "Wrong" },
                { type: "error", target: "more", message: "Wrong" },
                { type: "setCompletionEnabled", target: "more", value: false },
                { type: "goTo", from: "about", target: "check-your-answers" },
              ]),
              rule(
                "b",
                [
                  show("plate"),
                  { type: "setValue", target: "plate-count", value: 1 },
                ],
                { scope: "vehicles" },
              ),
            ],
            [
              { id: "total", valueType: "number", expression: 1 },
              {
                id: "plate-count",
                valueType: "number",
                expression: 1,
                scope: "vehicles",
              },
            ],
          ),
        ),
      ).toEqual([]));

    it.each<[string, unknown, Issue["0"]]>([
      ["names nothing", "nothing", "unknown-reference"],
      ["is the first page", "about", "first-page-hidden"],
      ["is the review page", "check-your-answers", "fixed-page-hidden"],
      [
        "is the confirmation page",
        "submission-confirmation",
        "fixed-page-hidden",
      ],
      ["is a hidden question", "coordinates", "hidden-target"],
      [
        "is a hidden question's part",
        { question: "coordinates", part: "label" },
        "hidden-target",
      ],
      [
        "is an option the question lacks",
        { question: "colour", option: "green" },
        "unknown-option",
      ],
      [
        "is an option of a question with none",
        { question: "name", option: "yes" },
        "unknown-option",
      ],
      [
        "is a list item that isn't there",
        { list: "steps", item: "third" },
        "unknown-item",
      ],
      [
        "is an item of a list with none written",
        { list: "contacts", item: "first" },
        "unknown-item",
      ],
      [
        "is an item of a paragraph",
        { list: "intro", item: "first" },
        "unknown-item",
      ],
      [
        "is an item of nothing",
        { list: "nothing", item: "first" },
        "unknown-reference",
      ],
    ])("reports a setVisible target that %s", (_, t, code) =>
      expect(issues(logic([rule("a", [show(t)])]))).toEqual([
        [code, target(0, "targets", 0)],
      ]),
    );

    it.each<[string, object, Issue]>([
      [
        "setRequired on a question with no required",
        { type: "setRequired", target: "other", value: true },
        ["required-missing", target(0, "target")],
      ],
      [
        "setRequired on a page",
        { type: "setRequired", target: "more", value: true },
        ["unknown-reference", target(0, "target")],
      ],
      [
        "setLabel on a page",
        { type: "setLabel", target: "more", value: "More" },
        ["unknown-reference", target(0, "target")],
      ],
      [
        "setTitle on a question",
        { type: "setTitle", target: "name", value: "Name" },
        ["unknown-reference", target(0, "target")],
      ],
      [
        "setValue on a question",
        { type: "setValue", target: "name", value: 1 },
        ["unknown-reference", target(0, "target")],
      ],
      [
        "error on a content block",
        { type: "error", target: "intro", message: "Wrong" },
        ["unknown-reference", target(0, "target")],
      ],
      [
        "setCompletionEnabled on a repeating page",
        { type: "setCompletionEnabled", target: "vehicles", value: false },
        ["repeat-continue", target(0, "target")],
      ],
      [
        "goTo from a repeating page",
        { type: "goTo", from: "vehicles", target: "check-your-answers" },
        ["repeat-continue", target(0, "from")],
      ],
      [
        "goTo from no page",
        { type: "goTo", from: "nowhere", target: "check-your-answers" },
        ["unknown-reference", target(0, "from")],
      ],
      [
        "goTo an earlier page",
        { type: "goTo", from: "more", target: "about" },
        ["bad-goto", target(0, "target")],
      ],
      [
        "goTo the page it leaves",
        { type: "goTo", from: "more", target: "more" },
        ["bad-goto", target(0, "target")],
      ],
      [
        "goTo a repeating page",
        { type: "goTo", from: "about", target: "vehicles" },
        ["bad-goto", target(0, "target")],
      ],
      [
        "goTo the confirmation page",
        { type: "goTo", from: "about", target: "submission-confirmation" },
        ["bad-goto", target(0, "target")],
      ],
    ])("reports %s", (_, action, expected) =>
      expect(issues(logic([rule("a", [action])]))).toEqual([expected]),
    );

    // The pages a goTo skips count as hidden (logic.ts).
    it("reports a goTo that skips the review page", () => {
      const definition = form([page("about", [text("name")])], {
        logic: [
          rule("a", [{ type: "goTo", from: "about", target: "declaration" }]),
        ],
      });
      definition.steps.splice(
        -1,
        0,
        page("declaration", [], { role: "declaration" }),
      );
      expect(issues(definition)).toEqual([
        ["fixed-page-hidden", target(0, "target")],
      ]);
    });

    it.each<[string, unknown, Issue[]]>([
      [
        "a rule scoped to a page that doesn't repeat",
        logic([rule("a", [show("name")], { scope: "about" })]),
        [["bad-scope", ["logic", 0, "scope"]]],
      ],
      [
        "a value scoped to a page that doesn't repeat",
        logic(
          [],
          [{ id: "a", valueType: "number", expression: 1, scope: "about" }],
        ),
        [["bad-scope", ["calculated", 0, "scope"]]],
      ],
      [
        "a scoped rule that changes a page",
        logic([rule("a", [show("more")], { scope: "vehicles" })]),
        [["repeat-scope", target(0, "targets", 0)]],
      ],
      [
        "a scoped rule that changes outside its page",
        logic([rule("a", [show("name")], { scope: "vehicles" })]),
        [["repeat-scope", target(0, "targets", 0)]],
      ],
      [
        "an unscoped rule that changes inside a repeat",
        logic([rule("a", [show("plate")])]),
        [["repeat-scope", target(0, "targets", 0)]],
      ],
    ])("reports %s", (_, definition, expected) =>
      expect(issues(definition)).toEqual(expected),
    );
  });

  describe("layout", () => {
    const under = (layout: object, rest: unknown[] = []) =>
      issues(
        form([
          page("about", [
            choice("colour"),
            paragraph("intro"),
            text("name", { layout: { under: layout } }),
            ...rest,
          ]),
          page("more", [text("other")]),
        ]),
      );
    const where = at(0, 2, "layout", "under");

    it.each([
      { block: "colour" },
      { block: "intro" },
      { question: "colour", option: "no" },
    ])("accepts %j", (layout) => expect(under(layout)).toEqual([]));

    it.each<[string, object, Issue["0"]]>([
      ["nothing", { block: "nothing" }, "unknown-reference"],
      ["its page", { block: "about" }, "unknown-reference"],
      ["another page's question", { block: "other" }, "unknown-reference"],
      [
        "a content block's option",
        { question: "intro", option: "a" },
        "unknown-reference",
      ],
      [
        "an option its question lacks",
        { question: "colour", option: "green" },
        "unknown-option",
      ],
    ])("reports an element placed under %s", (_, layout, code) =>
      expect(under(layout)).toEqual([[code, where]]),
    );

    it("reports an element placed under itself", () =>
      expect(under({ block: "name" })).toEqual([["layout-cycle", where]]));

    it("reports each element of a cycle, but not one placed under it", () =>
      expect(
        issues(
          form([
            page("about", [
              choice("a", { layout: { under: { block: "b" } } }),
              text("b", {
                layout: { under: { question: "a", option: "yes" } },
              }),
              text("c", { layout: { under: { block: "a" } } }),
            ]),
          ]),
        ),
      ).toEqual([
        ["layout-cycle", at(0, 0, "layout", "under")],
        ["layout-cycle", at(0, 1, "layout", "under")],
      ]));

    it("checks content blocks nested in an element", () => {
      const misplaced = { layout: { under: { block: "nothing" } } };
      expect(
        issues(
          form([
            page("about", [
              text("name", { hint: [paragraph("help", misplaced)] }),
              {
                id: "more",
                type: "content",
                kind: "expandable",
                content: "More",
                config: {
                  blocks: [
                    {
                      id: "warning",
                      type: "content",
                      kind: "callout",
                      content: "Take care",
                      config: { blocks: [paragraph("detail", misplaced)] },
                    },
                  ],
                },
              },
            ]),
          ]),
        ),
      ).toEqual([
        ["unknown-reference", at(0, 0, "hint", 0, "layout", "under")],
        [
          "unknown-reference",
          at(
            0,
            1,
            "config",
            "blocks",
            0,
            "config",
            "blocks",
            0,
            "layout",
            "under",
          ),
        ],
      ]);
    });
  });

  describe("address lookups and hidden questions", () => {
    const targets = (
      slots: object,
      elements: unknown[],
      more: unknown[] = [],
    ) =>
      issues(
        form([page("about", [lookup("address", slots), ...elements]), ...more]),
      );

    it("accepts a text line 2, a dropdown parish and hidden coordinates", () =>
      expect(
        targets(
          { line2: "line-2", parish: "parish", coordinates: "coordinates" },
          [
            text("line-2"),
            ref("parish"),
            hidden("coordinates"),
            // A lookup may fill nothing.
            ref("address-lookup"),
          ],
        ),
      ).toEqual([]));

    it("reports a target of the wrong kind", () =>
      expect(
        targets({ line2: "radio", parish: "line-2", coordinates: "line-2" }, [
          text("line-2"),
          choice("radio"),
        ]),
      ).toEqual([
        ["address-target", at(0, 0, "config", "targets", "line2")],
        ["address-target", at(0, 0, "config", "targets", "parish")],
        ["address-target", at(0, 0, "config", "targets", "coordinates")],
      ]));

    // A copied lookup still names the original's questions (#191).
    it("reports a question that two lookups fill", () =>
      expect(
        targets(
          { line2: "line-2", parish: "parish", coordinates: "coordinates" },
          [
            text("line-2"),
            ref("parish"),
            hidden("coordinates"),
            lookup("copy", {
              line2: "line-2",
              parish: "parish",
              coordinates: "coordinates",
            }),
          ],
        ),
      ).toEqual([
        ["address-target", at(0, 4, "config", "targets", "line2")],
        ["address-target", at(0, 4, "config", "targets", "parish")],
        ["address-target", at(0, 4, "config", "targets", "coordinates")],
      ]));

    it("reports a target that is no question, or sits in another repeat", () =>
      expect(
        targets(
          { line2: "nothing", parish: "parish", coordinates: "coordinates" },
          [ref("nickname", { id: "parish" })],
          [repeating("vehicles", [hidden("coordinates")])],
        ),
      ).toEqual([
        ["unknown-component", at(0, 1, "ref")],
        ["unknown-reference", at(0, 0, "config", "targets", "line2")],
        ["repeat-scope", at(0, 0, "config", "targets", "coordinates")],
      ]));

    it("accepts a lookup on a repeating page that fills its own entry", () =>
      expect(
        issues(
          form([
            repeating("sites", [
              lookup("address", {
                line2: "line-2",
                coordinates: "coordinates",
              }),
              text("line-2"),
              hidden("coordinates"),
            ]),
          ]),
        ),
      ).toEqual([]));

    it("reports a hidden question with no source", () =>
      expect(issues(form([page("about", [hidden("coordinates")])]))).toEqual([
        ["hidden-without-source", at(0, 0)],
      ]));

    // A hidden question is always submitted (questions.ts); a page logic
    // hides takes its answers with it.
    const onSite = (rest: object, logic: unknown[] = []) =>
      issues(
        form(
          [
            page("about", [text("name")]),
            page(
              "site",
              [
                lookup("address", { coordinates: "coordinates" }),
                hidden("coordinates"),
              ],
              rest,
            ),
          ],
          { logic },
        ),
      );

    it.each<[string, object, unknown[]]>([
      ["starts hidden", { visible: false }, []],
      ["a rule hides", {}, [rule("a", [{ ...show("site"), value: false }])]],
      [
        "a goTo skips",
        {},
        [
          rule("a", [
            { type: "goTo", from: "about", target: "check-your-answers" },
          ]),
        ],
      ],
    ])("reports a hidden question on a page that %s", (_, rest, logic) =>
      expect(onSite(rest, logic)).toEqual([
        ["hidden-on-hideable-page", at(1, 1)],
      ]),
    );

    it("accepts a hidden question on a page a rule only shows", () =>
      expect(onSite({}, [rule("a", [show("site")])])).toEqual([]));

    // A rule with `enabled: false` never runs (form-runtime's evaluate-logic).
    it.each<[string, object]>([
      ["hides", { ...show("site"), value: false }],
      ["skips", { type: "goTo", from: "about", target: "check-your-answers" }],
    ])(
      "accepts a hidden question on a page only a disabled rule %s",
      (_, action) =>
        expect(onSite({}, [rule("a", [action], { enabled: false })])).toEqual(
          [],
        ),
    );

    // Only `coordinates` fills a hidden question.
    it.each(["line2", "parish"])(
      "reports a hidden question named only as %s",
      (slot) =>
        expect(
          targets({ [slot]: "coordinates" }, [hidden("coordinates")]),
        ).toEqual([
          ["address-target", at(0, 0, "config", "targets", slot)],
          ["hidden-without-source", at(0, 1)],
        ]),
    );

    // A ref that didn't merge can't be checked, so what it names isn't
    // reported again.
    it("takes a lookup that didn't merge as its hidden question's source", () =>
      expect(
        issues(
          form([
            page("about", [
              ref("no-lookup", {
                overrides: {
                  config: { targets: { coordinates: "coordinates" } },
                },
              }),
              hidden("coordinates"),
            ]),
          ]),
        ),
      ).toEqual([["unknown-component", at(0, 0, "ref")]]));
  });

  // Answers carry no type at runtime, so a comparison is checked by the
  // types of what it reads (#155's review).
  describe("comparisons", () => {
    const rooms = [1, 2].map((n) => ({ id: `r${n}`, label: `${n}`, value: n }));
    const when = (condition: unknown) =>
      issues(
        form(
          [
            page("about", [
              text("name"),
              text("count", { kind: "number" }),
              text("born", { kind: "date" }),
              text("opens", { kind: "time" }),
              text("agree", { kind: "boolean" }),
              choice("colour"),
              choice("rooms", { options: rooms }),
              choice("all-rooms", {
                options: rooms,
                config: { selection: "multiple", presentation: "checkboxes" },
              }),
            ]),
          ],
          {
            logic: [rule("a", [show("name")], { when: condition })],
            calculated: [{ id: "label", valueType: "string", expression: "A" }],
          },
        ),
      );
    const side = (...rest: PropertyKey[]) => ["logic", 0, "when", ...rest];

    it.each<[string, unknown, unknown]>([
      ["a number", { answer: "count" }, 1],
      ["a date", { answer: "born" }, { context: "today" }],
      ["a time", { answer: "opens" }, "09:00"],
      ["a single choice of numbers", { answer: "rooms" }, 1],
    ])("accepts an ordered op on %s", (_, left, right) =>
      expect(when({ op: "gte", left, right })).toEqual([]),
    );

    // The runtime orders only numbers, or two dates or two times.
    it.each(["colour", "all-rooms"])(
      "reports an ordered op on the choice %s",
      (id) =>
        expect(when({ op: "gt", left: { answer: id }, right: 1 })).toEqual([
          ["ordered-type", side("left")],
        ]),
    );

    it("reports an ordered op on text or a boolean", () =>
      expect(
        when({
          op: "not",
          condition: {
            op: "any",
            conditions: [
              {
                op: "lt",
                left: { answer: "name" },
                right: { context: "today" },
              },
              { op: "gt", left: 1, right: { answer: "agree" } },
              { op: "lte", left: { value: "label" }, right: "B" },
            ],
          },
        }),
      ).toEqual([
        ["ordered-type", side("condition", "conditions", 0, "left")],
        ["ordered-type", side("condition", "conditions", 1, "right")],
        ["ordered-type", side("condition", "conditions", 2, "left")],
      ]));

    // The runtime can't tell a date from text that looks like one.
    it.each<[string, unknown, unknown]>([
      ["a date", { answer: "name" }, { answer: "born" }],
      ["a time", { answer: "opens" }, { answer: "name" }],
      ["today", { context: "today" }, { answer: "name" }],
    ])("reports eq or ne between text and %s", (_, left, right) =>
      expect(
        when({
          op: "all",
          conditions: [
            { op: "eq", left, right },
            { op: "ne", left, right },
          ],
        }),
      ).toEqual([
        ["text-date-compare", side("conditions", 0)],
        ["text-date-compare", side("conditions", 1)],
      ]),
    );

    it.each<[string, unknown, unknown]>([
      ["text with text", { answer: "name" }, "09:00"],
      ["a date with a date", { answer: "born" }, { context: "today" }],
      ["a number with a date", { answer: "count" }, { answer: "born" }],
    ])("accepts eq on %s", (_, left, right) =>
      expect(when({ op: "eq", left, right })).toEqual([]),
    );

    // An answer is never "": it reads as missing (#106).
    it('reports eq or ne with ""', () =>
      expect(
        when({
          op: "any",
          conditions: [
            { op: "eq", left: { answer: "name" }, right: "" },
            { op: "ne", left: "", right: { answer: "name" } },
          ],
        }),
      ).toEqual([
        ["empty-literal", side("conditions", 0, "right")],
        ["empty-literal", side("conditions", 1, "left")],
      ]));

    // An op can give "": coalesce's fallback, or a lookup's.
    it('accepts "" against what isn\'t an answer', () =>
      expect(
        when({
          op: "eq",
          left: { op: "coalesce", args: [{ answer: "name" }, ""] },
          right: "",
        }),
      ).toEqual([]));
  });

  // ADR 0142's file-field check (#2494), as v1's checkFileFieldsDeclareTypes.
  describe("file questions", () => {
    const fileTypes = {
      fileTypes: {
        type: "fileTypes",
        value: [".pdf", ".jpg"],
        message: "Upload a PDF or JPG",
      },
    };
    const withUpload = {
      ...registry,
      "components/upload-document": { kind: "file", label: "Upload" },
    } as v2.Registry;

    it.each<[string, object, boolean]>([
      ["an inline question with none", text("upload", { kind: "file" }), false],
      [
        "an inline question with other rules only",
        text("upload", {
          kind: "file",
          validation: [
            {
              id: "maxFiles",
              type: "maxFiles",
              value: 2,
              message: "At most 2",
            },
          ],
        }),
        false,
      ],
      [
        "an inline question with a fileTypes rule",
        text("upload", {
          kind: "file",
          validation: [{ id: "fileTypes", ...fileTypes.fileTypes }],
        }),
        true,
      ],
      ["a ref that adds none", ref("upload-document"), false],
      [
        "a ref that adds one",
        ref("upload-document", { overrides: { validation: fileTypes } }),
        true,
      ],
    ])("checks %s", (_, element, fits) =>
      expect(issues(form([page("about", [element])]), withUpload)).toEqual(
        fits ? [] : [["file-types-missing", at(0, 0)]],
      ),
    );

    // Its answer would be a list of lists, which the API doesn't read (#57).
    it("refuses a repeated file question, inline, set on a ref or a component's own", () =>
      expect(
        issues(
          form([
            page("about", [
              text("upload", {
                kind: "file",
                validation: [{ id: "fileTypes", ...fileTypes.fileTypes }],
                repeat: { min: 1, max: 3 },
              }),
              ref("upload-document", {
                overrides: { validation: fileTypes, repeat: { min: 1 } },
              }),
              ref("repeated-upload"),
            ]),
          ]),
          {
            ...withUpload,
            "components/repeated-upload": {
              kind: "file",
              label: "Upload",
              validation: [{ id: "fileTypes", ...fileTypes.fileTypes }],
              repeat: { min: 1 },
            } as v2.Component,
          },
        ),
      ).toEqual([
        ["file-repeat", at(0, 0, "repeat")],
        ["file-repeat", at(0, 1, "overrides", "repeat")],
        ["file-repeat", at(0, 2, "ref")],
      ]));

    // form-runtime's isAllowedFileType reads "." and "image/" as no
    // extension, and a browser sends application/octet-stream for any file
    // it can't type (#160's review).
    it("reports a file type that would let other files through, at its entry", () =>
      expect(
        issues(
          form([
            page("about", [
              text("upload", {
                kind: "file",
                validation: [
                  {
                    id: "fileTypes",
                    ...fileTypes.fileTypes,
                    value: [
                      ".pdf",
                      "PDF",
                      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                      ".",
                      "image/",
                      "image/*",
                      "Application/Octet-Stream",
                    ],
                  },
                ],
              }),
              ref("upload-document", {
                overrides: {
                  validation: {
                    fileTypes: { ...fileTypes.fileTypes, value: [".pdf", "/"] },
                  },
                },
              }),
              ref("any-upload"),
            ]),
          ]),
          {
            ...withUpload,
            "components/any-upload": {
              kind: "file",
              label: "Upload",
              validation: [
                { id: "fileTypes", ...fileTypes.fileTypes, value: ["."] },
              ],
            } as v2.Component,
          },
        ),
      ).toEqual([
        ...[3, 4, 5, 6].map((e) => [
          "bad-file-type",
          at(0, 0, "validation", 0, "value", e),
        ]),
        [
          "bad-file-type",
          at(0, 1, "overrides", "validation", "fileTypes", "value", 1),
        ],
        // The component's own.
        ["bad-file-type", at(0, 2, "ref")],
      ]));
  });

  // Each rule type applies to the kinds validation.ts gives it.
  describe("validation rules", () => {
    const check = (type: string, rest: object = {}) => ({
      id: type,
      type,
      message: "Check it",
      ...rest,
    });

    // Every rule type: kinds it applies to, then kinds it doesn't.
    it.each<[string, object, string[], string[]]>([
      ["minLength", { value: 1 }, ["text", "address-lookup"], ["number"]],
      ["maxLength", { value: 9 }, ["long-text"], ["time"]],
      [
        "pattern",
        { pattern: "a", flags: "u" },
        ["text", "opening-hours"],
        ["date"],
      ],
      ["email", {}, ["email"], ["time", "number"]],
      ["phone", {}, ["phone"], ["choice"]],
      ["integer", {}, ["number"], ["text"]],
      ["maxDecimalPlaces", { value: 2 }, ["number"], ["text"]],
      ["minimum", { value: 1 }, ["number"], ["date"]],
      ["maximum", { value: 9 }, ["number"], ["time"]],
      ["dateBefore", { value: "2030-01-01" }, ["date"], ["text"]],
      ["dateAfter", { value: "2000-01-01" }, ["date"], ["time"]],
      ["dateIn", { value: ["2030-01-01"] }, ["date"], ["text"]],
      ["minAge", { value: 18 }, ["date"], ["number"]],
      ["maxAge", { value: 65 }, ["date"], ["number"]],
      ["minSelections", { value: 1 }, ["choice"], ["text"]],
      ["maxSelections", { value: 2 }, ["choice"], ["file"]],
      ["fileTypes", { value: [".pdf"] }, ["file"], ["text"]],
      ["minFiles", { value: 1 }, ["file"], ["text"]],
      ["maxFiles", { value: 2 }, ["file"], ["choice"]],
      ["maxFileSize", { value: 5, unit: "MB" }, ["file"], ["text"]],
      ["maxTotalFileSize", { value: 25, unit: "MB" }, ["file"], ["boolean"]],
      ["equals", { value: "yes" }, ["text", "boolean", "choice", "time"], []],
    ])("applies %s to its kinds only", (type, fields, fits, misfits) => {
      const ruleKind = (kind: string) => {
        const rest = { kind, validation: [check(type, fields)] };
        return issues(
          form([
            page("about", [
              kind === "choice" ? choice("q", rest) : text("q", rest),
            ]),
          ]),
        ).filter(([code]) => code === "rule-kind");
      };
      for (const kind of fits) expect(ruleKind(kind)).toEqual([]);
      for (const kind of misfits)
        expect(ruleKind(kind)).toEqual([
          ["rule-kind", at(0, 0, "validation", 0, "type")],
        ]);
    });

    it("reports a rule its question's kind doesn't take, at the rule", () =>
      expect(
        issues(
          form([
            page("about", [
              text("name", {
                validation: [check("minSelections", { value: 1 })],
              }),
              ref("first-name", {
                overrides: {
                  validation: {
                    integer: { type: "integer", message: "Whole" },
                  },
                },
              }),
              ref("odd"),
            ]),
          ]),
          {
            ...registry,
            "components/odd": {
              kind: "number",
              label: "A number",
              validation: [minLength],
            },
          },
        ),
      ).toEqual([
        ["rule-kind", at(0, 0, "validation", 0, "type")],
        ["rule-kind", at(0, 1, "overrides", "validation", "integer", "type")],
        // The component's own rule.
        ["rule-kind", at(0, 2, "ref")],
      ]));
  });

  describe("processors", () => {
    const cams = (config: object, pages: unknown[] = []) =>
      issues(
        form(
          [
            page("about", [text("name"), text("email"), text("phone")]),
            ...pages,
          ],
          {
            processors: [
              {
                type: "cams",
                config: {
                  programmeCode: "A_PROGRAMME",
                  groupByStep: true,
                  applicant: { name: ["name"], email: "email", phone: "phone" },
                  ...config,
                },
              },
            ],
          },
        ),
      );
    const config = (...rest: PropertyKey[]) => [
      "processors",
      0,
      "config",
      ...rest,
    ];

    it("accepts a CAMS connector without exclusions or routing", () =>
      expect(cams({})).toEqual([]));

    it("reports the ids a CAMS connector names that don't resolve", () =>
      expect(
        cams(
          {
            applicant: {
              name: ["name", "nobody"],
              email: "about",
              phone: "plate",
            },
            excludeSteps: ["name"],
            catchmentRouting: { coordinates: "nothing", parish: "name" },
          },
          [repeating("vehicles", [text("plate")])],
        ),
      ).toEqual([
        ["unknown-reference", config("applicant", "name", 1)],
        ["unknown-reference", config("applicant", "email")],
        ["repeat-scope", config("applicant", "phone")],
        ["unknown-reference", config("excludeSteps", 0)],
        ["unknown-reference", config("catchmentRouting", "coordinates")],
        ["catchment-target", config("catchmentRouting", "parish")],
      ]));

    // What the router reads (processors.ts), as an address lookup fills it.
    it("accepts catchment routing from hidden coordinates and a parish choice", () =>
      expect(
        cams(
          {
            catchmentRouting: { coordinates: "coordinates", parish: "parish" },
          },
          [
            page("site", [
              lookup("address", {
                coordinates: "coordinates",
                parish: "parish",
              }),
              hidden("coordinates"),
              ref("parish"),
            ]),
          ],
        ),
      ).toEqual([]));

    // #82: every applicant answers the parish routing reads, and it is the
    // one the address lookup filling the coordinates fills, as v1 checks its
    // routed recipes (catchment-coordinate-to-cams.spec.ts).
    describe("the parish catchment routing reads", () => {
      const routed = (
        where: object,
        parish: object,
        logic: unknown[] = [],
        targets: object = { coordinates: "coordinates", parish: "parish" },
      ) =>
        issues(
          form(
            [
              page("about", [text("name"), text("email"), text("phone")]),
              page("site", [lookup("address", targets), hidden("coordinates")]),
              page(
                "where",
                [ref("parish", parish), ref("parish", { id: "other-parish" })],
                where,
              ),
            ],
            {
              logic,
              processors: [
                {
                  type: "cams",
                  config: {
                    programmeCode: "A_PROGRAMME",
                    applicant: {
                      name: ["name"],
                      email: "email",
                      phone: "phone",
                    },
                    catchmentRouting: {
                      coordinates: "coordinates",
                      parish: "parish",
                    },
                  },
                },
              ],
            },
          ),
        );
      const parish: Issue = [
        "catchment-target",
        config("catchmentRouting", "parish"),
      ];

      it("accepts one on a page that always shows", () =>
        expect(routed({}, {})).toEqual([]));

      it.each<[string, object, object, unknown[]]>([
        ["its page starts hidden", { visible: false }, {}, []],
        [
          "a rule hides its page",
          {},
          {},
          [rule("a", [{ ...show("where"), value: false }])],
        ],
        [
          "a goTo skips its page",
          {},
          {},
          [
            rule("a", [
              { type: "goTo", from: "site", target: "check-your-answers" },
            ]),
          ],
        ],
        ["it starts hidden", {}, { visible: false }, []],
        [
          "a rule hides it",
          {},
          {},
          [rule("a", [{ ...show("parish"), value: false }])],
        ],
      ])("reports one when %s", (_, where, question, logic) =>
        expect(routed(where, question, logic)).toEqual([parish]),
      );

      it("accepts one only a disabled rule hides", () =>
        expect(
          routed({}, {}, [
            rule("a", [{ ...show("parish"), value: false }], {
              enabled: false,
            }),
          ]),
        ).toEqual([]));

      it.each<[string, object]>([
        [
          "another parish",
          { coordinates: "coordinates", parish: "other-parish" },
        ],
        ["no parish", { coordinates: "coordinates" }],
      ])(
        "reports one the coordinates' address lookup doesn't fill: it fills %s",
        (_, targets) => expect(routed({}, {}, [], targets)).toEqual([parish]),
      );
    });

    it("reports catchment routing from questions of the wrong kind", () =>
      expect(
        cams(
          { catchmentRouting: { coordinates: "name", parish: "parishes" } },
          [
            page("site", [
              choice("parishes", {
                config: { selection: "multiple", presentation: "checkboxes" },
              }),
            ]),
          ],
        ),
      ).toEqual([
        ["catchment-target", config("catchmentRouting", "coordinates")],
        ["catchment-target", config("catchmentRouting", "parish")],
      ]));

    it("resolves the answers and values a processor reads", () =>
      expect(
        issues(
          form([page("about", [text("email")])], {
            calculated: [{ id: "fee", valueType: "number", expression: 10 }],
            processors: [
              { type: "email", config: { recipient: { answer: "nobody" } } },
              {
                type: "payment",
                config: {
                  provider: "ezpay",
                  department: "a-department",
                  paymentCode: "A_CODE",
                  amount: { value: "fee" },
                  description: "A fee",
                  customerEmail: { answer: "email" },
                  customerName: "A name",
                },
              },
            ],
          }),
        ),
      ).toEqual([["unknown-reference", config("recipient")]]));

    // #240: an address other than the bare receipt gets every answer and
    // file, so an applicant can't choose it.
    const emailTo = (
      recipient: unknown,
      calculated: unknown[] = [],
      logic?: unknown[],
    ) =>
      issues(
        form([page("about", [text("email"), choice("school")])], {
          calculated,
          logic,
          processors: [{ type: "email", config: { recipient } }],
        }),
      );
    const toText = (arg: unknown) => ({ op: "toText", args: [arg] });
    const calc = (id: string, expression: unknown) => ({
      id,
      valueType: "string",
      expression,
    });
    // The textbook grant's `schoolEmail`, as the conversion writes it.
    const schoolEmail = (key: unknown) => ({
      op: "lookup",
      args: [key],
      entries: [{ key: "yes", value: "office@example.invalid" }],
      fallback: "textbooks@example.invalid",
    });
    // A fixed value that a rule sets from an answer.
    const office = [calc("office", "office@example.invalid")];
    const setOffice = [
      rule("set-office", [
        { type: "setValue", target: "office", value: { answer: "email" } },
      ]),
    ];

    it.each<[string, unknown, unknown[]?, unknown[]?]>([
      ["the applicant's receipt", { answer: "email" }],
      ["the department", { context: "departmentEmail" }],
      ["the form's contact", { contact: "email" }],
      ["a fixed address", "office@example.invalid"],
      [
        "a context value in an expression",
        {
          op: "concat",
          args: [{ context: "submissionReference" }, "@example.invalid"],
        },
      ],
      ["a fixed lookup on an answer", schoolEmail({ answer: "school" })],
      [
        "a fixed lookup on a value that reads an answer",
        schoolEmail({ value: "school-copy" }),
        [calc("school-copy", { answer: "school" })],
      ],
      [
        "a value that reads no answer",
        { value: "office" },
        [calc("office", toText(schoolEmail({ answer: "school" })))],
      ],
      [
        "values that read each other but no answer",
        { value: "a" },
        [calc("a", toText({ value: "b" })), calc("b", toText({ value: "a" }))],
      ],
      [
        "a value beside one a rule sets from an answer",
        { value: "office" },
        [...office, calc("other", "other@example.invalid")],
        [
          rule("set-other", [
            { type: "setValue", target: "other", value: { answer: "email" } },
          ]),
        ],
      ],
    ])("accepts an email to %s", (_, recipient, calculated, logic) =>
      expect(emailTo(recipient, calculated, logic)).toEqual([]),
    );

    it.each<[string, unknown, unknown[]?, unknown[]?]>([
      ["an answer as text", toText({ answer: "email" })],
      [
        "an answer with a fallback",
        { op: "coalesce", args: [{ answer: "email" }, "a@example.invalid"] },
      ],
      [
        "an answer with a domain",
        { op: "concat", args: [{ answer: "email" }, "@example.invalid"] },
      ],
      [
        "a value that reads an answer",
        { value: "copy" },
        [calc("copy", toText({ answer: "email" }))],
      ],
      [
        "a value that reads one that reads an answer",
        { value: "outer" },
        [calc("outer", { value: "inner" }), calc("inner", { answer: "email" })],
      ],
      [
        "a lookup that gives an answer",
        {
          ...schoolEmail({ answer: "school" }),
          entries: [{ key: "yes", value: { answer: "email" } }],
        },
      ],
      [
        "a lookup that falls back to an answer",
        { ...schoolEmail({ answer: "school" }), fallback: { answer: "email" } },
      ],
      [
        "a value a rule sets from an answer",
        { value: "office" },
        office,
        setOffice,
      ],
      [
        "a value a disabled rule sets from an answer",
        { value: "office" },
        office,
        setOffice.map((r) => ({ ...r, enabled: false })),
      ],
      [
        "a lookup that gives a value a rule sets from an answer",
        {
          ...schoolEmail({ answer: "school" }),
          entries: [{ key: "yes", value: { value: "office" } }],
        },
        office,
        setOffice,
      ],
    ])(
      "refuses an email to %s, at its recipient",
      (_, recipient, calculated, logic) =>
        expect(emailTo(recipient, calculated, logic)).toEqual([
          ["answer-recipient", config("recipient")],
        ]),
    );

    // #253: the API sends only to an email address (#247), so a literal
    // address that isn't one fails every submission that picks it.
    it("refuses a fixed address that isn't an email, once, in the schema", () =>
      expect(emailTo("not-an-email")).toEqual([
        ["schema", config("recipient")],
      ]));

    it.each<[string, unknown, PropertyKey[]]>([
      [
        "a lookup entry",
        {
          ...schoolEmail({ answer: "school" }),
          entries: [
            { key: "no", value: "office@example.invalid" },
            { key: "yes", value: "not-an-email" },
          ],
        },
        ["entries", 1, "value"],
      ],
      [
        "a lookup fallback",
        { ...schoolEmail({ answer: "school" }), fallback: "not-an-email" },
        ["fallback"],
      ],
      [
        "a lookup entry of a number",
        {
          ...schoolEmail({ answer: "school" }),
          entries: [{ key: "yes", value: 42 }],
        },
        ["entries", 0, "value"],
      ],
      [
        "a nested lookup's fallback",
        {
          ...schoolEmail({ answer: "school" }),
          fallback: {
            ...schoolEmail({ answer: "school" }),
            fallback: "not-an-email",
          },
        },
        ["fallback", "fallback"],
      ],
      [
        "a coalesce's literal",
        {
          op: "coalesce",
          args: [{ context: "submissionReference" }, "not-an-email"],
        },
        ["args", 1],
      ],
      [
        "a coalesce in a nested lookup's entry",
        {
          ...schoolEmail({ answer: "school" }),
          fallback: {
            ...schoolEmail({ answer: "school" }),
            entries: [
              {
                key: "yes",
                value: {
                  op: "coalesce",
                  args: ["not-an-email", { context: "submissionReference" }],
                },
              },
            ],
          },
        },
        ["fallback", "entries", 0, "value", "args", 0],
      ],
    ])("refuses %s that isn't an email, at it", (_, recipient, at) =>
      expect(emailTo(recipient)).toEqual([
        ["recipient-not-email", config("recipient", ...at)],
      ]),
    );

    it("leaves a lookup's other kinds of value alone", () =>
      expect(
        emailTo(
          {
            ...schoolEmail({ answer: "school" }),
            entries: [
              { key: "yes", value: { context: "submissionReference" } },
              { key: "no", value: { value: "office" } },
            ],
            fallback: { op: "concat", args: ["office", "@example.invalid"] },
          },
          office,
        ),
      ).toEqual([]));

    const webhook = (rest: object) =>
      issues(
        form([page("about", [text("name")])], {
          processors: [
            {
              type: "webhook",
              config: {
                endpoint: { env: "FORM_WEBHOOK_BASE", path: "in" },
                ...rest,
              },
            },
          ],
        }),
      );

    // #170: a secret in a URL's path can't be told apart by name.
    it("refuses a literal url, at the url", () =>
      expect(
        webhook({ url: "https://hooks.example.com/services/T0/B0/X" }),
      ).toEqual([["schema", config("url")]]));

    it("accepts a webhook that names its secrets", () =>
      expect(
        webhook({
          endpoint: { env: "FORM_WEBHOOK_BASE", path: "in?form=a-form" },
          headers: { "X-Form": "a-form", "X-Name": { answer: "name" } },
          auth: { scheme: "hmac", secretEnv: "FORM_WEBHOOK_SECRET" },
        }),
      ).toEqual([]));

    it.each([
      "Authorization",
      "Authentication",
      "X-Auth-Key",
      "X-Access-Key",
      "x-functions-key",
      "Ocp-Apim-Subscription-Key",
      "X-Session-Id",
    ])("reports a %s header", (name) =>
      expect(webhook({ headers: { [name]: { answer: "name" } } })).toEqual([
        ["inline-secret", config("headers", name)],
      ]),
    );

    it.each<unknown>([
      "Bearer abc123",
      " Bearer abc123",
      "Basic YWxhZGRpbg==",
      "Token abc123",
      "ApiKey abc123",
      { op: "concat", args: ["Bearer ", { answer: "name" }] },
    ])("reports a header holding the credential %j", (value) =>
      expect(webhook({ headers: { "X-Custom": value } })).toEqual([
        ["inline-secret", config("headers", "X-Custom")],
      ]),
    );

    it.each([
      "?api_key=abc123",
      "?api%5Fkey=abc123",
      "?%74oken=abc123",
      "?key=abc123",
      "?sig=abc123",
      "?pwd=abc123",
      "?pass=abc123",
      "?auth=abc123",
      "?form=a-form&api_key=abc123",
      "?form=a-form&api+key=abc123",
    ])("reports an endpoint path query %s", (query) =>
      expect(
        webhook({ endpoint: { env: "FORM_WEBHOOK_BASE", path: `in${query}` } }),
      ).toEqual([["inline-secret", config("endpoint", "path")]]),
    );

    it.each<[string, object]>([
      [
        "a query of other names",
        { endpoint: { env: "FORM_WEBHOOK_BASE", path: "in?page=2&lang=en" } },
      ],
      [
        "other headers",
        {
          headers: {
            Accept: "application/json",
            "X-Request-Id": "abc123",
            "X-Count": { op: "toText", args: [5] },
          },
        },
      ],
      [
        "an endpoint with no query, or no path",
        { endpoint: { env: "FORM_WEBHOOK_BASE", path: "in/hooks" } },
      ],
      ["an endpoint with no path", { endpoint: { env: "FORM_WEBHOOK_BASE" } }],
    ])("accepts %s", (_, config) => expect(webhook(config)).toEqual([]));

    // #260: the API refuses a value of the wrong type on submit, so a field
    // whose expression can only give one is reported when it loads.
    describe("the type a field's expression gives", () => {
      const processed = (processor: object) =>
        issues(
          form(
            [
              page("about", [
                text("name"),
                text("email"),
                { type: "question", id: "copies", kind: "number", label: "N" },
                choice("band", {
                  options: [
                    { id: "low", label: "Low", value: 5 },
                    { id: "high", label: "High", value: 10 },
                  ],
                }),
                choice("mixed", {
                  options: [
                    { id: "low", label: "Low", value: 5 },
                    { id: "free", label: "Free", value: "free" },
                  ],
                }),
                choice("numbers", {
                  options: [
                    { id: "low", label: "Low", value: 5 },
                    { id: "high", label: "High", value: 10 },
                  ],
                  config: { selection: "multiple", presentation: "checkboxes" },
                }),
              ]),
            ],
            {
              calculated: [
                { id: "fee", valueType: "number", expression: 5 },
                { id: "due", valueType: "date", expression: "2027-01-01" },
              ],
              processors: [processor],
            },
          ),
        );
      const email = (
        subject: unknown,
        recipient: unknown = "a@example.bb",
      ) => ({
        type: "email",
        config: { recipient, subject },
      });
      const payment = (amount: unknown, rest: object = {}) => ({
        type: "payment",
        config: {
          provider: "ezpay",
          department: "a-department",
          paymentCode: "A_CODE",
          amount,
          description: "A fee",
          customerEmail: { answer: "email" },
          customerName: "A name",
          ...rest,
        },
      });
      const add = { op: "add", args: [{ answer: "copies" }, 1] };

      it.each<[string, object, PropertyKey[]]>([
        ["a number value as a subject", email({ value: "fee" }), ["subject"]],
        ["a sum as a subject", email(add), ["subject"]],
        [
          "a number answer as a recipient",
          email(undefined, { answer: "copies" }),
          ["recipient"],
        ],
        ["a text answer as an amount", payment({ answer: "name" }), ["amount"]],
        [
          "a concat as an amount",
          payment({ op: "concat", args: ["1", "0"] }),
          ["amount"],
        ],
        ["a date value as an amount", payment({ value: "due" }), ["amount"]],
        ["today as an amount", payment({ context: "today" }), ["amount"]],
        [
          "a lookup of text as an amount",
          payment({
            op: "lookup",
            args: [{ answer: "band" }],
            entries: [{ key: 5, value: "5" }],
            fallback: { op: "toText", args: [10] },
          }),
          ["amount"],
        ],
        [
          "a number choice as a description",
          payment(5, { description: { answer: "band" } }),
          ["description"],
        ],
        [
          "a number as a header",
          {
            type: "webhook",
            config: {
              endpoint: { env: "FORM_WEBHOOK_BASE" },
              headers: { "X-Count": add },
            },
          },
          ["headers", "X-Count"],
        ],
      ])("refuses %s, at it", (_, processor, at) =>
        expect(processed(processor)).toEqual([
          ["processor-type", ["processors", 0, "config", ...at]],
        ]),
      );

      it.each<[string, object]>([
        ["a number answer as an amount", payment({ answer: "copies" })],
        ["a number choice as an amount", payment({ answer: "band" })],
        [
          "arithmetic as an amount",
          payment({
            op: "round",
            args: [add],
            increment: 1,
            ties: "towardPositiveInfinity",
          }),
        ],
        [
          "a lookup of numbers as an amount",
          payment({
            op: "lookup",
            args: [{ op: "coalesce", args: [{ answer: "name" }, ""] }],
            entries: [{ key: "a", value: 5 }],
            fallback: { value: "fee" },
          }),
        ],
        ["a date as a subject", email({ context: "today" })],
        ["a number as text as a subject", email({ op: "toText", args: [add] })],
        [
          "a concat as a subject",
          email({ op: "concat", args: [{ answer: "name" }, "!"] }),
        ],
        // Can't be known from its shape, so it isn't reported.
        ["a choice of mixed values as an amount", payment({ answer: "mixed" })],
        [
          "a choice of mixed values as a description",
          payment(5, { description: { answer: "mixed" } }),
        ],
        [
          "a multiple choice of numbers as a description",
          payment(5, { description: { answer: "numbers" } }),
        ],
        [
          "a coalesce of two types as an amount",
          payment({ op: "coalesce", args: ["none", { answer: "copies" }] }),
        ],
        [
          "the department as a recipient",
          email("Hi", { context: "departmentEmail" }),
        ],
        ["the contact as a recipient", email("Hi", { contact: "email" })],
      ])("accepts %s", (_, processor) =>
        expect(processed(processor)).toEqual([]),
      );
    });
  });
});
