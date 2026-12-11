import type { Condition, v2 } from "@govtech-bb/form-types";
// Relative: the parity table is test-only, outside form-runtime's index.
import { v1ToV2 } from "../../form-runtime/src/parity/v1-to-v2";
import { convertCondition, layout, placement, type Placed } from "./logic";
import { UnsupportedConstructError } from "./question";

const convert = (v1: Condition, question: v2.Question) =>
  convertCondition(v1, { stepId: "page", question }, ["at"]);

// The condition rows of form-runtime's parity table (#116), whose parity
// spec runs each v2 shape against v1 on the same answers.
describe("convertCondition: v1ToV2's condition rows", () => {
  it.each(Object.entries(v1ToV2.conditions))("%s", (_, row) => {
    expect(convert(row.v1, row.question)).toEqual(row.v2);
  });
});

describe("convertCondition refuses what v1 and v2 would judge apart", () => {
  const row = (name: string) => v1ToV2.conditions[name]!.question;
  const radio = row("equal v on a choice → selected(q, v's option)");
  const checkboxes = row("in v, a bare value → a list of one");
  const text = row("equal v off a choice → eq(a, v)");
  const number = row("gte n → gte(a, n)");
  const date = row(
    'transform yearsSince, gte "25" → gte(wholeYearsBetween(a, today), 25)',
  );
  const on = (question: v2.Question, rest: Partial<Condition>) =>
    [question, { targetFieldId: question.id, ...rest } as Condition] as const;

  it.each<[string, v2.Question, Condition, string, (string | number)[]]>([
    [
      "a value that is no option",
      ...on(radio, { operator: "equal", value: "maybe" }),
      "no option maybe",
      ["at", "value"],
    ],
    [
      "equal on a multiple choice, which v1 compares as one string",
      ...on(checkboxes, { operator: "equal", value: "other-income" }),
      "equal on a multiple choice",
      ["at"],
    ],
    [
      'equal "" , which v1 matches on an unanswered question',
      ...on(text, { operator: "equal", value: "" }),
      'a condition value ""',
      ["at", "value"],
    ],
    [
      "a comparison on text, which v1 reads as a number",
      ...on(text, { operator: "gt", value: 1 }),
      "gt on text",
      ["at"],
    ],
    [
      "a comparison with a value that isn't a number",
      ...on(number, { operator: "gt", value: "many" }),
      'a condition value "many"',
      ["at", "value"],
    ],
    [
      "a transform off a date",
      ...on(number, { operator: "gte", value: 1, transform: "yearsSince" }),
      "gte yearsSince on number",
      ["at"],
    ],
    [
      "a transform with equal",
      ...on(date, { operator: "equal", value: 25, transform: "yearsSince" }),
      "equal yearsSince on date",
      ["at"],
    ],
    [
      "a transform's value that isn't a number",
      ...on(date, { operator: "gte", value: "x", transform: "daysUntil" }),
      'a condition value "x"',
      ["at", "value"],
    ],
    [
      "a transform's empty value",
      ...on(date, { operator: "lt", value: "", transform: "daysUntil" }),
      'a condition value ""',
      ["at", "value"],
    ],
    [
      "equal on a date, which v1 compares as its boxes",
      ...on(date, { operator: "equal", value: "2026-01-01" }),
      'a condition value "2026-01-01"',
      ["at", "value"],
    ],
    [
      "a key a condition doesn't have",
      ...on(text, { operator: "exists", value: "x", extra: 1 } as never),
      "extra",
      ["at", "extra"],
    ],
  ])("%s", (_, question, v1, construct, path) => {
    expect(() => convert(v1, question)).toThrow(
      expect.objectContaining({
        name: "UnsupportedConstructError",
        construct,
        path,
      }),
    );
  });

  it("throws an UnsupportedConstructError", () => {
    expect(() =>
      convert({ targetFieldId: "x", operator: "lt", value: 0 }, text),
    ).toThrow(UnsupportedConstructError);
  });
});

// buildFieldGroups' nesting (apps/forms form-renderer.tsx), as the
// questions.ts table states it. The api spec checks it over the recipes.
describe("placement", () => {
  const show = (targetFieldId: string, operator: string, value: unknown) => ({
    type: "fieldConditionalOn" as const,
    targetFieldId,
    operator,
    value,
  });
  const f = (
    fieldId: string,
    htmlType: string,
    behaviours: object[] = [],
    rest: object = {},
  ) => ({ fieldId, htmlType, behaviours, ...rest }) as Placed;
  const radio = f("has", "radio", [], { options: [{}, {}] });
  const tick = f("agree", "checkbox", [], { options: [{}] });
  const toggle = f("toggle", "show-hide");

  it.each<[string, Placed, Placed[], ReturnType<typeof placement>]>([
    [
      "under the show-hide it names",
      f("x", "text", [
        show("has", "equal", "yes"),
        show("toggle", "equal", true),
      ]),
      [radio, toggle],
      { block: "toggle" },
    ],
    [
      "under the one option an equal names",
      f("x", "text", [show("has", "equal", "yes")]),
      [radio],
      { question: "has", value: "yes" },
    ],
    [
      "under the one option a one-value in names",
      f("x", "text", [show("has", "in", ["yes"])]),
      [radio],
      { question: "has", value: "yes" },
    ],
    [
      "nowhere for two options",
      f("x", "text", [show("has", "in", ["yes", "no"])]),
      [radio],
      undefined,
    ],
    [
      "nowhere for notEqual",
      f("x", "text", [show("has", "notEqual", "yes")]),
      [radio],
      undefined,
    ],
    [
      "nowhere under a one-option checkbox",
      f("x", "text", [show("agree", "equal", "agree")]),
      [tick],
      undefined,
    ],
    [
      "nowhere for a question on another page",
      f("x", "text", [show("elsewhere", "equal", "yes")]),
      [radio],
      undefined,
    ],
    [
      "under the inner of two nested options it names",
      f("x", "text", [
        show("has", "equal", "yes"),
        show("inner", "equal", "a"),
      ]),
      [
        radio,
        f("inner", "radio", [show("has", "equal", "yes")], {
          options: [{}, {}],
        }),
      ],
      { question: "inner", value: "a" },
    ],
    [
      "nowhere under a nested option when it doesn't name the outer one",
      f("x", "text", [show("inner", "equal", "a")]),
      [
        radio,
        f("inner", "radio", [show("has", "equal", "yes")], {
          options: [{}, {}],
        }),
      ],
      undefined,
    ],
    [
      "with ui.indent and no option, under the question it reads, as a block",
      f("x", "text", [show("has", "in", ["yes", "no"])], {
        ui: { indent: true },
      }),
      [radio],
      { block: "has" },
    ],
  ])("%s", (_, field, fields, want) => {
    expect(placement(field, fields)).toEqual(want);
  });

  it("names options by their id and questions by theirs", () => {
    const id = (fieldId: string) => `${fieldId}-question`;
    expect(layout({ question: "has", value: "2-bedroom" }, id)).toEqual({
      under: { question: "has-question", option: "bedroom-2" },
    });
    expect(layout({ block: "toggle" }, id)).toEqual({
      under: { block: "toggle-question" },
    });
    expect(layout(undefined, id)).toBeUndefined();
  });
});
