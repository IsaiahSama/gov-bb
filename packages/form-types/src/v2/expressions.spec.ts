import { v2 } from "../index";

const ok =
  (schema: { safeParse: (value: unknown) => { success: boolean } }) =>
  (value: unknown) =>
    expect(schema.safeParse(value).success).toBe(true);
const bad =
  (schema: { safeParse: (value: unknown) => { success: boolean } }) =>
  (value: unknown) =>
    expect(schema.safeParse(value).success).toBe(false);

const answer = (id: string): v2.Reference => ({ answer: id });
const today = { context: "today" } as const;

describe("v2 referenceSchema", () => {
  it.each<v2.Reference>([
    { answer: "applicant-email" },
    { answer: "still-in-role", scope: "current" },
    { answer: "applicant-email", scope: "form" },
    { value: "section-b-subtotal" },
    { context: "today" },
    { context: "submissionReference" },
    { context: "submittedAt" },
  ])("accepts %j", ok(v2.referenceSchema));

  it.each([
    // A page-qualified path or a v1 step reference: ids are form-unique.
    { answer: "child-details.is-parent-or-guardian" },
    { answer: "is-parent-or-guardian", targetStepId: "child-details" },
    // No entry index: nothing reads one entry of a repeat from outside it.
    { answer: "is-parent-or-guardian", entry: 0 },
    // A reference's scope is form or current; a rule's scope names the page.
    { answer: "still-in-role", scope: "work-history" },
    { answer: "a", value: "b" },
    { context: "now" },
  ])("rejects %j", bad(v2.referenceSchema));
});

describe("v2 expressionSchema", () => {
  it.each<v2.Expression>([
    "text",
    0,
    -1.5,
    true,
    { op: "add", args: [1, 2, answer("fee")] },
    { op: "concat", args: [answer("first-name"), " ", answer("last-name")] },
    { op: "year", args: [today] },
    { op: "toText", args: [answer("age")] },
    { op: "coalesce", args: [answer("fee"), 0] },
    { op: "daysBetween", args: [today, answer("event-date")] },
    { op: "monthsBetween", args: [answer("start-date"), today] },
    { op: "wholeYearsBetween", args: [answer("date-of-birth"), today] },
    { op: "addMonths", args: [answer("redirection-start-date"), 6] },
    {
      op: "round",
      args: [{ op: "divide", args: [answer("income"), 12] }],
      increment: 0.01,
      ties: "towardPositiveInfinity",
    },
    {
      op: "lookup",
      args: [answer("income-frequency")],
      entries: [
        { key: "weekly", value: 4.333333 },
        { key: "monthly", value: 1 },
      ],
      fallback: 1,
    },
    // Keys compare typed, so 1 and "1" are two keys.
    {
      op: "lookup",
      args: [answer("count")],
      entries: [
        { key: 1, value: "one" },
        { key: "1", value: "one" },
      ],
      fallback: "",
    },
  ])("accepts %j", ok(v2.expressionSchema));

  it.each([
    null,
    Infinity,
    NaN,
    [1, 2],
    { op: "power", args: [2, 3] },
    { op: "add", args: [1] },
    { op: "year", args: [] },
    { op: "year", args: [today, today] },
    { op: "addMonths", args: [answer("start-date")] },
    { op: "wholeYearsBetween", args: [answer("date-of-birth"), today, today] },
    { op: "round", args: [1], increment: 0, ties: "towardPositiveInfinity" },
    { op: "round", args: [1], increment: 1, ties: "halfEven" },
    { op: "add", args: [1, 2], extra: true },
    {
      op: "lookup",
      args: [answer("income-frequency")],
      entries: [
        { key: "weekly", value: 4 },
        { key: "weekly", value: 5 },
      ],
      fallback: 1,
    },
    { op: "lookup", args: [answer("income-frequency")], entries: [] },
  ])("rejects %j", bad(v2.expressionSchema));
});

describe("v2 conditionSchema", () => {
  it.each<v2.Condition>([
    true,
    false,
    { op: "eq", left: answer("is-parent-or-guardian"), right: "no" },
    { op: "contains", left: answer("email"), right: "@" },
    { op: "empty", value: answer("career") },
    { op: "selected", question: "services", option: "nursing" },
    {
      op: "selected",
      question: "still-in-role",
      option: "yes",
      scope: "current",
    },
    { op: "not", condition: { op: "empty", value: answer("career") } },
    { op: "all", conditions: [true, { op: "any", conditions: [false] }] },
  ])("accepts %j", ok(v2.conditionSchema));

  it.each([
    "yes",
    { op: "all", conditions: [] },
    { op: "eq", left: answer("a") },
    { op: "in", left: answer("a"), right: ["x"] },
    { op: "selected", question: "child-details.services", option: "x" },
    { op: "selected", question: "services", option: "" },
    { op: "selected", question: "services", option: "Nursing" },
    { op: "empty", value: answer("a"), negate: true },
  ])("rejects %j", bad(v2.conditionSchema));
});

// One row per v1 operator and transform, as the module's table converts them.
// These check that each v2 shape parses; what it evaluates to is #108's.
describe("v1 conditions convert to v2 conditions", () => {
  const empty = (id: string): v2.Condition => ({
    op: "empty",
    value: answer(id),
  });

  it.each<[string, v2.Condition]>([
    [
      "equal on a text answer",
      { op: "eq", left: answer("parish"), right: "st-michael" },
    ],
    [
      "equal on a choice",
      { op: "selected", question: "is-parent-or-guardian", option: "no" },
    ],
    [
      "equal on a number, typed from the question's kind",
      { op: "eq", left: answer("number-of-children"), right: 5 },
    ],
    [
      "notEqual → any(empty, ne)",
      {
        op: "any",
        conditions: [
          empty("country"),
          { op: "ne", left: answer("country"), right: "barbados" },
        ],
      },
    ],
    [
      "notEqual on a choice → any(empty, not(selected))",
      {
        op: "any",
        conditions: [
          empty("same-address"),
          {
            op: "not",
            condition: {
              op: "selected",
              question: "same-address",
              option: "yes",
            },
          },
        ],
      },
    ],
    [
      "in on a multiple choice",
      {
        op: "any",
        conditions: [
          { op: "selected", question: "services", option: "nursing" },
          { op: "selected", question: "services", option: "physiotherapy" },
        ],
      },
    ],
    ["exists", { op: "not", condition: empty("career") }],
    ...(["gte", "lte", "gt", "lt"] as const).map(
      (op): [string, v2.Condition] => [
        op,
        { op, left: answer("household-size"), right: 4 },
      ],
    ),
    [
      "transform yearsSince",
      {
        op: "gte",
        left: {
          op: "wholeYearsBetween",
          args: [answer("date-of-birth"), today],
        },
        right: 25,
      },
    ],
    [
      "transform monthsSince",
      {
        op: "lt",
        left: { op: "monthsBetween", args: [answer("start-date"), today] },
        right: 6,
      },
    ],
    [
      "transform daysSince",
      {
        op: "lte",
        left: { op: "daysBetween", args: [answer("incident-date"), today] },
        right: 30,
      },
    ],
    [
      "transform daysUntil",
      {
        op: "lt",
        left: { op: "daysBetween", args: [today, answer("event-date")] },
        right: 14,
      },
    ],
    [
      "a per-entry rule reading outside its repeat",
      {
        op: "eq",
        left: { answer: "applicant-type", scope: "form" },
        right: "school",
      },
    ],
  ])("%s", (_, condition) => ok(v2.conditionSchema)(condition));

  it("the school-email recipient is a lookup on the chosen school", () => {
    ok(v2.expressionSchema)({
      op: "lookup",
      args: [answer("child-school")],
      entries: [{ key: "st-gabriels", value: "office@example.invalid" }],
      fallback: "textbooks@example.invalid",
    });
  });
});

describe("v2 calculatedSchema", () => {
  const subtotal = {
    id: "section-b-subtotal",
    key: "subtotal",
    valueType: "number",
    expression: {
      op: "multiply",
      args: [
        answer("section-b-hours"),
        { value: "hourly-rate", scope: "form" },
      ],
    },
    submit: true,
    scope: "section-b",
  };

  it("accepts an entry with every field", () =>
    ok(v2.calculatedSchema)(subtotal));

  it("accepts an entry with only an id, a value type and an expression", () =>
    ok(v2.calculatedSchema)({ id: "age", valueType: "number", expression: 1 }));

  it("keys into checkIdsAndKeys", () => {
    expect(
      v2.checkIdsAndKeys({
        steps: [{ id: "section-b", elements: [] }],
        calculated: [v2.calculatedSchema.parse(subtotal)],
      }),
    ).toEqual([]);
  });

  it.each([
    { ...subtotal, expression: undefined },
    { ...subtotal, valueType: "string[]" },
    { ...subtotal, key: "sub_total" },
    // A calculated value's scope names its repeating page.
    { ...subtotal, scope: "section_b" },
    { ...subtotal, type: "calculated" },
  ])("rejects %j", bad(v2.calculatedSchema));
});
