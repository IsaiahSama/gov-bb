import { readFileSync } from "node:fs";
import path from "node:path";
import { evaluateFormConditions } from "@govtech-bb/form-conditions";
import {
  type PlacedForm,
  evaluateLogic,
  evaluateSubmission,
  placeRefs,
} from "@govtech-bb/form-runtime";
import {
  type FieldOverrides,
  type FormStep,
  type Primitive,
  type v2,
  applyFieldOverrides,
} from "@govtech-bb/form-types";
import {
  REGISTRY_COMPONENTS,
  REGISTRY_COMPONENTS_V2,
} from "@govtech-bb/registry";
import {
  type SubmissionVisibility,
  buildSubmissionSections,
  buildSubmissionSectionsV2,
  resolveOptionDisplayV2,
} from "./index";

/* ── fixtures ─────────────────────────────────────────────────────────────── */

const question = (id: string, fields: object = {}) => ({
  type: "question",
  id,
  label: `Label ${id}`,
  kind: "text",
  ...fields,
});
const choice = (
  id: string,
  presentation: "radio" | "dropdown" | "checkboxes",
  values: string[],
  selection = presentation === "checkboxes" ? "multiple" : "single",
) =>
  question(id, {
    kind: "choice",
    options: values.map((value) => ({
      id: value,
      label: `Label ${value}`,
      value,
    })),
    config: { selection, presentation },
  });
const page = (id: string, elements: unknown[], fields: object = {}) => ({
  id,
  title: `Title ${id}`,
  role: "questions",
  elements,
  ...fields,
});

/** Sections for raw answers, with the logic the runtime leaves them in. */
function build(
  steps: unknown[],
  answers: Record<string, unknown>,
  logic: unknown[] = [],
) {
  const definition = {
    timeZone: "America/Barbados",
    locale: "en-GB",
    steps,
    logic,
  } as unknown as PlacedForm;
  return buildSubmissionSectionsV2({
    definition,
    logic: evaluateLogic(definition, answers),
  });
}

/* ── tests ────────────────────────────────────────────────────────────────── */

describe("buildSubmissionSectionsV2", () => {
  it("names a section by its page key and a field by its question key", () => {
    const sections = build(
      [page("about", [question("full-name", { key: "name" })], { key: "you" })],
      { you: { name: "Addie" } },
    );

    expect(sections).toEqual([
      {
        stepId: "you",
        title: "Title about",
        fields: [{ fieldId: "name", label: "Label full-name", value: "Addie" }],
      },
    ]);
  });

  it("shows option labels, joining several", () => {
    const [section] = build(
      [
        page("about", [
          choice("gender", "radio", ["male", "female"]),
          choice("parish", "dropdown", ["st-michael"]),
          choice("interests", "checkboxes", ["sports", "music"]),
          choice("confirm", "checkboxes", ["confirmed"], "single"),
        ]),
      ],
      {
        about: {
          gender: "female",
          parish: "st-michael",
          interests: ["sports", "music"],
          confirm: "confirmed",
        },
      },
    );

    expect(section.fields.map((f) => f.value)).toEqual([
      "Label female",
      "Label st-michael",
      "Label sports, Label music",
      "Label confirmed",
    ]);
  });

  it("lists a ticked one-option checkbox's statements, as v1's markdown label (#294)", () => {
    const block = (id: string, kind: string, fields: object = {}) => ({
      type: "content",
      id,
      kind,
      content: `Text ${id}`,
      ...fields,
    });
    const list = (id: string) =>
      block(id, "list", {
        content: "",
        config: {
          items: [
            { id: "item-1", content: [{ text: "a", marks: ["bold"] }] },
            {
              id: "item-2",
              content: "b",
              items: [{ id: "item-3", content: "c" }],
            },
          ],
        },
      });
    const sections = build(
      [
        page("declaration", [
          block("confirm-statements", "paragraph"),
          list("confirm-statements-2"),
          block("confirm-statements-3", "callout", {
            config: { blocks: [block("inner", "paragraph")] },
          }),
          block("confirm-statements-4", "expandable", {
            config: { blocks: [block("body", "paragraph")] },
          }),
          block("confirm-statements-5", "list", {
            config: {
              ordered: true,
              items: [
                { id: "item-1", content: "one", visible: false },
                { id: "item-2", content: "two" },
                { id: "item-3", content: "three" },
              ],
            },
          }),
          block("confirm-statements-6", "paragraph", { visible: false }),
          // Not the question's: another suffix, another question's.
          block("confirm-statements-note", "paragraph"),
          block("confirm-statementsx", "paragraph"),
          block("other-statements", "paragraph"),
          choice("confirm", "checkboxes", ["confirmed"], "single"),
          choice("other", "checkboxes", ["confirmed"], "single"),
          // Only a one-option checkbox's row is its statements.
          block("colour-statements", "paragraph"),
          block("pets-statements", "paragraph"),
          block("size-statements", "paragraph"),
          choice("colour", "radio", ["blue", "red"]),
          choice("pets", "checkboxes", ["cat", "dog"]),
          choice("size", "dropdown", ["small"]),
        ]),
        // Another page's block with the question's id isn't its.
        page("other-page", [
          block("confirm-statements-9", "paragraph"),
          question("name"),
        ]),
      ],
      {
        declaration: {
          confirm: "confirmed",
          other: "confirmed",
          colour: "blue",
          pets: ["cat"],
          size: "small",
        },
        "other-page": { name: "Ada" },
      },
    );

    expect(sections[0]?.fields.map((f) => f.value)).toEqual([
      [
        "Text confirm-statements",
        "* a\n* b\n  * c",
        "Text confirm-statements-3",
        "Text inner",
        "Text confirm-statements-4",
        "Text body",
        "Text confirm-statements-5",
        "1. two\n2. three",
      ].join("\n\n"),
      "Text other-statements",
      "Label blue",
      "Label cat",
      "Label small",
    ]);
  });

  it("formats a date as today's answers read", () => {
    const [section] = build(
      [page("about", [question("dob", { kind: "date" })])],
      {
        about: { dob: "2026-06-05" },
      },
    );

    expect(section.fields[0].value).toBe("5 June 2026");
  });

  it("joins a repeated question's answers with a comma and a space", () => {
    const [section] = build(
      [page("about", [question("phone", { repeat: { min: 1 } })])],
      { about: { phone: ["555-0100", "555-0101"] } },
    );

    expect(section.fields[0].value).toBe("555-0100, 555-0101");
  });

  it("shows a number with its step's decimal places (#202)", () => {
    const amount = { kind: "number", config: { step: 0.01 } };
    const [section] = build(
      [
        page("money", [
          question("typed-with-cents", amount),
          question("whole", amount),
          question("one-digit", amount),
          question("more-digits", amount),
          question("each", { ...amount, repeat: { min: 1 } }),
          question("age", { kind: "number", config: { step: 1 } }),
          question("count", { kind: "number" }),
        ]),
      ],
      {
        money: {
          "typed-with-cents": "1250.50",
          whole: "2400",
          "one-digit": "0.5",
          "more-digits": "1.234",
          each: ["5", "2.5"],
          age: "07",
          count: "3.0",
        },
      },
    );

    expect(section.fields.map((f) => f.value)).toEqual([
      "1250.50",
      "2400.00",
      "0.50",
      // Never fewer digits than the answer has.
      "1.234",
      "5.00, 2.50",
      // A whole step, or none, shows the number as today.
      "7",
      "3",
    ]);
  });

  it("pads the digits as typed, at any step", () => {
    const [section] = build(
      [
        page("money", [
          question("large", { kind: "number", config: { step: 1e-7 } }),
          // toFixed throws past 100 places.
          question("tiny", { kind: "number", config: { step: 1e-101 } }),
          // String() writes an exponent, which takes no padding.
          question("huge", { kind: "number", config: { step: 0.01 } }),
        ]),
      ],
      {
        money: {
          large: "1234567890.1",
          tiny: "2400",
          huge: "1000000000000000000000",
        },
      },
    );

    expect(section.fields.map((f) => f.value)).toEqual([
      "1234567890.1000000",
      `2400.${"0".repeat(101)}`,
      "1e+21",
    ]);
  });

  it("shows the money component's amounts with cents", () => {
    const definition = placeRefs(
      {
        timeZone: "America/Barbados",
        locale: "en-GB",
        steps: [
          page("income", [
            { type: "question", id: "amount", ref: "components/money-bds" },
          ]),
        ],
      } as unknown as v2.FormDefinition,
      REGISTRY_COMPONENTS_V2,
    );
    const [section] = buildSubmissionSectionsV2({
      definition,
      logic: evaluateLogic(definition, { income: { amount: "900" } }),
    });

    expect(section.fields[0].value).toBe("900.00");
  });

  it("lists each entry of a repeating page, numbered when there are several", () => {
    const vehicles = page("vehicles", [question("reg")], {
      repeat: { min: 1, addLabel: "Add another?" },
    });

    expect(
      build([vehicles], { vehicles: [{ reg: "M 1" }, { reg: "M 2" }] }).map(
        (s) => [s.stepId, s.title, s.fields[0].value],
      ),
    ).toEqual([
      ["vehicles", "Title vehicles (1)", "M 1"],
      ["vehicles", "Title vehicles (2)", "M 2"],
    ]);
    expect(
      build([vehicles], { vehicles: [{ reg: "M 1" }] }).map((s) => s.title),
    ).toEqual(["Title vehicles"]);
  });

  it("lists each entry's statements as its own rules show them (#294)", () => {
    const sections = build(
      [
        page(
          "people",
          [
            question("mode"),
            {
              type: "content",
              id: "ok-statements",
              kind: "paragraph",
              content: "I confirm that:",
            },
            {
              type: "content",
              id: "ok-statements-2",
              kind: "list",
              content: "",
              config: {
                ordered: true,
                items: [
                  { id: "item-1", content: "a" },
                  { id: "item-2", content: "b" },
                  { id: "item-3", content: "c" },
                ],
              },
            },
            choice("ok", "checkboxes", ["confirmed"], "single"),
          ],
          { repeat: { min: 1, addLabel: "Add another?" } },
        ),
      ],
      {
        people: [
          { mode: "show", ok: "confirmed" },
          { mode: "hide", ok: "confirmed" },
        ],
      },
      [
        {
          id: "hide-statements",
          scope: "people",
          when: { op: "eq", left: { answer: "mode" }, right: "hide" },
          actions: [
            {
              type: "setVisible",
              targets: [
                "ok-statements",
                { list: "ok-statements-2", item: "item-1" },
              ],
              value: false,
            },
          ],
        },
      ],
    );

    expect(sections.map((s) => s.fields.at(-1)?.value)).toEqual([
      "I confirm that:\n\n1. a\n2. b\n3. c",
      "1. b\n2. c",
    ]);
  });

  it("leaves out hidden questions, hidden pages and pages a goTo skips", () => {
    const sections = build(
      [
        page("first", [
          question("shown"),
          question("hidden", { visible: false }),
        ]),
        page("hidden-page", [question("a")], { visible: false }),
        page("skipped", [question("b")]),
        page("last", [question("c")]),
      ],
      {
        first: { shown: "yes", hidden: "stale" },
        "hidden-page": { a: "stale" },
        skipped: { b: "stale" },
        last: { c: "kept" },
      },
      [
        {
          id: "skip",
          when: true,
          actions: [{ type: "goTo", from: "first", target: "last" }],
        },
      ],
    );

    expect(
      sections.map((s) => [s.stepId, s.fields.map((f) => f.fieldId)]),
    ).toEqual([
      ["first", ["shown"]],
      ["last", ["c"]],
    ]);
  });

  it("leaves out hidden inputs, questions with review false and empty pages", () => {
    const sections = build(
      [
        page("first", [
          question("coords", { kind: "hidden" }),
          question("more", { kind: "boolean", review: false }),
          question("name"),
        ]),
        page("unanswered", [question("other")]),
      ],
      { first: { coords: "13.09,-59.57", more: true, name: "Addie" } },
    );

    expect(
      sections.map((s) => [s.stepId, s.fields.map((f) => f.fieldId)]),
    ).toEqual([["first", ["name"]]]);
  });

  it("keeps only the file items that were durably uploaded", () => {
    const docs = page("docs", [question("cert", { kind: "file" })]);
    const uploaded = { key: "uploads/a", name: "cert.pdf", size: 120 };

    expect(
      build([docs], {
        docs: { cert: [uploaded, { name: "x.pdf", size: 1 }] },
      })[0].fields[0].value,
    ).toEqual([uploaded]);
    expect(
      build([docs], { docs: { cert: [{ name: "x.pdf", size: 1 }] } }),
    ).toEqual([]);
  });

  it("takes titles and labels from logic, with their answer references filled", () => {
    const [, section] = build(
      [
        page("who", [choice("for", "radio", ["self", "other"])]),
        page("details", [
          question("name", { label: ["Name of ", { answer: "for" }] }),
        ]),
      ],
      { who: { for: "self" }, details: { name: "Addie" } },
      [
        {
          id: "retitle",
          when: { op: "selected", question: "for", option: "self" },
          actions: [
            { type: "setTitle", target: "details", value: "Your details" },
          ],
        },
      ],
    );

    expect(section.title).toBe("Your details");
    expect(section.fields[0].label).toBe("Name of self");
  });

  it("fills an entry's labels from its own answers", () => {
    const people = page(
      "people",
      [
        question("name"),
        question("age", { label: ["Age of ", { answer: "name" }] }),
      ],
      { repeat: { min: 1, addLabel: "Add another?" } },
    );

    expect(
      build([people], {
        people: [
          { name: "Tom", age: "7" },
          { name: "Ann", age: "19" },
        ],
      }).map((s) => s.fields[1].label),
    ).toEqual(["Age of Tom", "Age of Ann"]);
  });

  it("reads stored answers with their `_calculated` values, which are no section (#181)", () => {
    const definition = {
      timeZone: "America/Barbados",
      locale: "en-GB",
      steps: [
        page("fees", [
          question("copies", { kind: "number" }),
          question("collect", { label: ["Collect ", { value: "total" }] }),
        ]),
      ],
      calculated: [
        {
          id: "total",
          valueType: "number",
          submit: true,
          expression: { op: "multiply", args: [{ answer: "copies" }, 5] },
        },
      ],
    } as unknown as PlacedForm;
    const { answers } = evaluateSubmission(
      definition,
      { fees: { copies: 3, collect: "yes" } },
      { today: "2026-12-10" },
    );
    expect(answers._calculated).toEqual({ total: 15 });

    expect(
      buildSubmissionSectionsV2({
        definition,
        logic: evaluateLogic(definition, answers),
      }),
    ).toEqual([
      {
        stepId: "fees",
        title: "Title fees",
        fields: [
          { fieldId: "copies", label: "Label copies", value: "3" },
          { fieldId: "collect", label: "Collect 15", value: "yes" },
        ],
      },
    ]);
  });

  it("fills a title's references", () => {
    const [, section] = build(
      [
        page("who", [choice("for", "radio", ["self", "other"])]),
        page("details", [question("name")], {
          title: [
            "Details for ",
            { answer: "for", format: { type: "choice-label" } },
          ],
        }),
      ],
      { who: { for: "other" }, details: { name: "Addie" } },
    );

    expect(section.title).toBe("Details for Label other");
  });

  // A rebuild after submit reads the submission's own day and details (#67).
  it("fills titles and labels from the context it is given", () => {
    const definition = {
      timeZone: "America/Barbados",
      locale: "en-GB",
      steps: [
        page("details", [question("name", { label: [{ context: "today" }] })], {
          title: [
            { context: "submissionReference" },
            " ",
            { context: "polyclinic", fallback: "your local polyclinic" },
            " ",
            { context: "submittedAt", format: { type: "date" } },
          ],
        }),
      ],
    } as unknown as PlacedForm;
    const today = "2026-06-05";
    const [section] = buildSubmissionSectionsV2({
      definition,
      logic: evaluateLogic(definition, { details: { name: "Addie" } }),
      context: {
        today,
        submittedAt: "2026-06-05T12:00:00.000Z",
        submissionReference: "REF-1",
        polyclinic: "Maurice Byer Polyclinic",
      },
    });

    expect(section.title).toBe("REF-1 Maurice Byer Polyclinic 05/06/2026");
    expect(section.fields[0]?.label).toBe(today);
  });
});

describe("resolveOptionDisplayV2", () => {
  const context = {
    answer: () => undefined as never,
    value: () => undefined as never,
    question: () => undefined as never,
  };
  const one = (presentation: "radio" | "checkboxes", selection = "single") =>
    choice("q", presentation, ["confirmed", "other"], selection) as never;

  // #157: CAMS form_data gets a ticked declaration as a list of labels, as v1.
  it("lists a ticked one-option checkbox's label, keyed on presentation", () => {
    expect(
      resolveOptionDisplayV2(one("checkboxes"), "confirmed", context),
    ).toEqual(["Label confirmed"]);
  });

  it("gives a radio its label, and falls back to the raw value", () => {
    expect(resolveOptionDisplayV2(one("radio"), "confirmed", context)).toBe(
      "Label confirmed",
    );
    expect(resolveOptionDisplayV2(one("radio"), "gone", context)).toBe("gone");
  });

  it("gives an accordion its labels", () => {
    const food = question("food", {
      kind: "choice",
      options: [
        { id: "a", label: "Apple", value: "a" },
        { id: "b", label: "Bun", value: "b" },
      ],
      config: {
        selection: "multiple",
        presentation: "accordion",
        groups: [{ id: "g", label: "G", optionIds: ["a", "b"] }],
      },
    });

    expect(
      build([page("p", [food])], { p: { food: ["a", "b"] } })[0].fields[0]
        .value,
    ).toBe("Apple, Bun");
    expect(resolveOptionDisplayV2(food as never, ["a"], context)).toEqual([
      "Apple",
    ]);
    // A bare value still gives a list, as v1 wraps it for CAMS.
    expect(resolveOptionDisplayV2(food as never, "a", context)).toEqual([
      "Apple",
    ]);
  });

  it("lists each answer of a repeated choice", () => {
    const pets = {
      ...choice("pets", "radio", ["cat", "dog"]),
      repeat: { min: 1 },
    };

    expect(
      build([page("p", [pets])], { p: { pets: ["cat", "dog"] } })[0].fields[0]
        .value,
    ).toBe("Label cat, Label dog");
    expect(
      resolveOptionDisplayV2(pets as never, ["cat", "dog"], context),
    ).toEqual(["Label cat", "Label dog"]);
  });
});

/* ── parity: #88's worked example against its v1 recipe ───────────────────── */

describe("a converted recipe", () => {
  const read = (file: string) =>
    JSON.parse(readFileSync(path.resolve(__dirname, "../../..", file), "utf8"));
  const v1Recipe = read(
    "apps/api/src/forms/form-definitions/recipes/apply-for-offensive-matter-licence.json",
  );
  const definition = placeRefs(
    read(
      "packages/form-types/src/v2/fixtures/apply-for-offensive-matter-licence.json",
    ) as v2.FormDefinition,
    REGISTRY_COMPONENTS_V2,
  );

  // Hydrated as the API hydrates a recipe: each ref is its component with the
  // overrides applied.
  type RecipeStep = Omit<FormStep, "elements"> & {
    elements: { ref: string; overrides: FieldOverrides }[];
  };
  const steps: FormStep[] = (v1Recipe.steps as RecipeStep[]).map((step) => ({
    ...step,
    elements: step.elements.map(({ ref, overrides }) =>
      applyFieldOverrides(
        REGISTRY_COMPONENTS[ref as `components/${string}`] as Primitive,
        overrides,
      ),
    ),
  }));

  // The same answers under both: v2 keys equal v1's step and field ids. Stale
  // answers to a hidden page and hidden questions are in too.
  const values = {
    "applying-for": {
      "applying-for": "another-person",
      "has-permission": "yes",
    },
    "personal-and-contact-details": {
      "applicant-first-name": "Ada",
      "applicant-middle-name": "",
      "applicant-last-name": "Lovelace",
      "applicant-telephone": ["(246) 555-0100", "(246) 555-0101"],
      "applicant-email": "ada@example.com",
      "applicant-address-line-1": "1 Bay Street",
      "applicant-parish": "st-michael",
    },
    "person-details": {
      "person-first-name": "Grace",
      "person-last-name": "Hopper",
      "person-same-address": "yes",
      "person-address-line-1": "stale",
    },
    "business-details": { "business-name": "Stale Ltd" },
    "operator-address": {
      "operator-address-line-1": "2 Broad Street",
      "operator-parish": "christ-church",
      "operator-address-coordinates": "13.09,-59.57",
    },
    "vehicle-details": [
      { "application-type": "new", "vehicle-registration-number": "M 123" },
      { "application-type": "renew", "vehicle-registration-number": "M 456" },
    ],
    declaration: { "declaration-confirmed": "confirmed" },
  };

  // v1's visibility record, as the API writes it to the audit trail.
  function visibility(): SubmissionVisibility {
    const cond = evaluateFormConditions({ steps }, values as never);
    const perStep = (byInstance: Map<string, Set<string>[]>) =>
      Object.fromEntries(
        [...byInstance].map(([stepId, sets]) => [
          stepId,
          sets.length === 1 ? [...sets[0]] : sets.map((s) => [...s]),
        ]),
      );
    return {
      activeStepIds: [...cond.activeStepIds],
      hiddenStepIds: [...cond.hiddenStepIds],
      activeFieldIds: perStep(cond.activeFieldsByInstance),
      hiddenFieldIds: perStep(cond.hiddenFieldsByInstance),
    };
  }

  it("gives the same sections through the v1 and v2 paths", () => {
    const v1 = buildSubmissionSections({
      contract: { steps },
      values: values as never,
      visibility: visibility(),
    });
    const v2Sections = buildSubmissionSectionsV2({
      definition,
      logic: evaluateLogic(definition, values),
    });

    expect(v2Sections).toEqual(v1);
    // What the comparison covers: a hidden page left out, a repeating page's
    // entries, a question repeat, option labels and the declaration.
    expect(v1.map((s) => s.title)).toEqual([
      "Who are you applying for?",
      "Your details",
      "Tell us about the person you are applying for",
      "Where is the business or operator located?",
      "Tell us about the vehicle (1)",
      "Tell us about the vehicle (2)",
      "Confirm and submit your application",
    ]);
  });
});
