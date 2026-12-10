import type { Condition, Primitive, v2 } from "@govtech-bb/form-types";

/*
 * The v1 → v2 mapping the parity suite pins (#116), for the converter (#31)
 * to import or copy as golden cases.
 *
 * One row per row of form-types' conversion tables that a recipe uses:
 * v2/expressions.ts for conditions, v2/validation.ts for rules. The
 * condition operators and transforms no recipe uses yet have a row too. A
 * row is a v1 shape, the v2 shape the converter writes for it, and raw
 * answers on which v1 and the runtime agree; parity.spec.ts runs both on
 * them. Where they differ, the spec's differences say so and name the
 * decision. Ids are today's field ids (#64), and a converted rule keeps
 * today's validation key as its id (#76).
 *
 * Answers are as the v2 browser sends them; the spec gives v1 a date as the
 * boxes v1's browser stores. TODAY is the date the spec pins. The build
 * leaves this folder out (tsconfig.build.json), and #35 deletes it with v1.
 */

export const TODAY = "2026-10-04";

export type ConditionRow = {
  v1: Condition;
  /** The question the condition reads, as the converter writes it. */
  question: v2.Question;
  v2: v2.Condition;
  answers: unknown[];
};

export type RuleRow = {
  v1: Primitive;
  v2: v2.Question;
  answers: unknown[];
  /** Answers to the questions a bound reads (`references`), a run each. */
  others?: Record<string, unknown>[];
};

const today = { context: "today" } as const;
const a = (id: string) => ({ answer: id });

const question = (
  id: string,
  label: string,
  kind: v2.Question["kind"],
  fields: object = {},
) => ({ type: "question", id, label, kind, ...fields }) as v2.Question;

const choice = (
  id: string,
  presentation: "radio" | "dropdown" | "checkboxes",
  values: string[],
  fields: object = {},
) =>
  question(id, id, "choice", {
    options: values.map((value) => ({ id: value, label: value, value })),
    config: {
      selection:
        presentation === "checkboxes" && values.length > 1
          ? "multiple"
          : "single",
      presentation,
    },
    ...fields,
  });

const field = (
  fieldId: string,
  label: string,
  htmlType: Primitive["htmlType"],
  validations: Primitive["validations"],
  fields: object = {},
) => ({ fieldId, label, htmlType, validations, ...fields }) as Primitive;

const v1Options = (...values: string[]) =>
  values.map((value) => ({ label: value, value }));

// A converted rule: its id, type and message, then its own fields.
const rule = (
  id: string,
  type: v2.ValidationRule["type"],
  message: v2.RichText,
  fields: object = {},
) => ({ id, type, message, ...fields }) as v2.ValidationRule;

const selected = (question: string, option: string): v2.Condition => ({
  op: "selected",
  question,
  option,
});
const any = (...conditions: v2.Condition[]): v2.Condition => ({
  op: "any",
  conditions,
});
const not = (condition: v2.Condition): v2.Condition => ({
  op: "not",
  condition,
});
const empty = (value: v2.Expression): v2.Condition => ({ op: "empty", value });
const compare = (
  op: "eq" | "gte" | "lte" | "gt" | "lt",
  left: v2.Expression,
  right: v2.Expression,
): v2.Condition => ({ op, left, right });
const between = (
  op: "daysBetween" | "monthsBetween" | "wholeYearsBetween",
  start: v2.Expression,
  end: v2.Expression,
): v2.Expression => ({ op, args: [start, end] });

const RADIO = choice("has-licence", "radio", ["yes", "no", "not-sure"]);
const TICK = choice("resit", "checkboxes", ["yes"]);
const CHECKBOXES = choice("income-types", "checkboxes", [
  "welfare-grant",
  "old-age-pension",
  "other-income",
]);
const TOGGLE = question(
  "passport-toggle",
  "Use passport number instead",
  "boolean",
  {
    config: { presentation: "disclosure" },
  },
);
const TEXT = question("career", "Career", "text");
const NUMBER = question("bunk-beds", "Bunk beds", "number");
const DOB = question("applicant-dob", "Date of birth", "date");
const EVENT = question("event-from", "Event start date", "date");

const conditions: Record<string, ConditionRow> = {
  "equal v on a choice → selected(q, v's option)": {
    v1: { targetFieldId: "has-licence", operator: "equal", value: "yes" },
    question: RADIO,
    v2: selected("has-licence", "yes"),
    answers: ["yes", "no", undefined],
  },
  "equal v on a one-option checkbox → selected(q, v's option)": {
    v1: { targetFieldId: "resit", operator: "equal", value: "yes" },
    question: TICK,
    v2: selected("resit", "yes"),
    answers: ["yes", ""],
  },
  "equal true on a show-hide → eq(a, true)": {
    v1: { targetFieldId: "passport-toggle", operator: "equal", value: true },
    question: TOGGLE,
    v2: compare("eq", a("passport-toggle"), true),
    answers: [true, false, undefined],
  },
  "equal v off a choice → eq(a, v)": {
    v1: { targetFieldId: "career", operator: "equal", value: "Nursing" },
    question: TEXT,
    v2: compare("eq", a("career"), "Nursing"),
    answers: ["Nursing", "nursing", "", undefined],
  },
  "notEqual v on a choice → any(empty(a), not(selected(q, v's option)))": {
    v1: { targetFieldId: "has-licence", operator: "notEqual", value: "yes" },
    question: RADIO,
    v2: any(empty(a("has-licence")), not(selected("has-licence", "yes"))),
    answers: ["yes", "no", undefined],
  },
  "notEqual v on a one-option checkbox → the same": {
    v1: { targetFieldId: "resit", operator: "notEqual", value: "yes" },
    question: TICK,
    v2: any(empty(a("resit")), not(selected("resit", "yes"))),
    answers: ["yes", "", undefined],
  },
  "in [v, …] on a choice → any(selected(q, v's option), …)": {
    v1: {
      targetFieldId: "has-licence",
      operator: "in",
      value: ["no", "not-sure"],
    },
    question: RADIO,
    v2: any(selected("has-licence", "no"), selected("has-licence", "not-sure")),
    answers: ["yes", "no", "not-sure", undefined],
  },
  "in [v, …] on a multiple choice → the same: any selected option in the list matches":
    {
      v1: {
        targetFieldId: "income-types",
        operator: "in",
        value: ["old-age-pension", "other-income"],
      },
      question: CHECKBOXES,
      v2: any(
        selected("income-types", "old-age-pension"),
        selected("income-types", "other-income"),
      ),
      answers: [
        ["welfare-grant"],
        ["welfare-grant", "other-income"],
        [],
        undefined,
      ],
    },
  "in v, a bare value → a list of one": {
    v1: {
      targetFieldId: "income-types",
      operator: "in",
      value: "other-income",
    },
    question: CHECKBOXES,
    v2: any(selected("income-types", "other-income")),
    answers: [["other-income"], ["welfare-grant"], undefined],
  },
  "exists → not(empty(a))": {
    v1: { targetFieldId: "career", operator: "exists", value: "yes" },
    question: TEXT,
    v2: not(empty(a("career"))),
    answers: ["Nursing", "", undefined],
  },
  "exists on a one-option checkbox → not(empty(a))": {
    v1: { targetFieldId: "resit", operator: "exists", value: "yes" },
    question: TICK,
    v2: not(empty(a("resit"))),
    answers: ["yes", ""],
  },
  "gte n → gte(a, n)": {
    v1: { targetFieldId: "bunk-beds", operator: "gte", value: 1 },
    question: NUMBER,
    v2: compare("gte", a("bunk-beds"), 1),
    answers: ["0", "1", "2", "", undefined],
  },
  "lte n → lte(a, n) (no recipe)": {
    v1: { targetFieldId: "bunk-beds", operator: "lte", value: 1 },
    question: NUMBER,
    v2: compare("lte", a("bunk-beds"), 1),
    answers: ["0", "1", "2", undefined],
  },
  "gt n → gt(a, n) (no recipe)": {
    v1: { targetFieldId: "bunk-beds", operator: "gt", value: 1 },
    question: NUMBER,
    v2: compare("gt", a("bunk-beds"), 1),
    answers: ["1", "2", "", undefined],
  },
  "lt n → lt(a, n) (no recipe)": {
    v1: { targetFieldId: "bunk-beds", operator: "lt", value: 1 },
    question: NUMBER,
    v2: compare("lt", a("bunk-beds"), 1),
    answers: ["0", "1", undefined],
  },
  'transform yearsSince, gte "25" → gte(wholeYearsBetween(a, today), 25)': {
    v1: {
      targetFieldId: "applicant-dob",
      operator: "gte",
      value: "25",
      transform: "yearsSince",
    },
    question: DOB,
    v2: compare(
      "gte",
      between("wholeYearsBetween", a("applicant-dob"), today),
      25,
    ),
    answers: ["2001-10-04", "2001-10-05", "1980-02-29", undefined],
  },
  "transform yearsSince, lt 18 → lt(wholeYearsBetween(a, today), 18)": {
    v1: {
      targetFieldId: "applicant-dob",
      operator: "lt",
      value: 18,
      transform: "yearsSince",
    },
    question: DOB,
    v2: compare(
      "lt",
      between("wholeYearsBetween", a("applicant-dob"), today),
      18,
    ),
    answers: ["2008-10-04", "2008-10-05", "2027-01-01", undefined],
  },
  "transform daysUntil, gte 0 → gte(daysBetween(today, a), 0)": {
    v1: {
      targetFieldId: "event-from",
      operator: "gte",
      value: 0,
      transform: "daysUntil",
    },
    question: EVENT,
    v2: compare("gte", between("daysBetween", today, a("event-from")), 0),
    answers: ["2026-10-03", "2026-10-04", "2026-10-05", undefined],
  },
  "transform daysUntil, lt 14 → lt(daysBetween(today, a), 14)": {
    v1: {
      targetFieldId: "event-from",
      operator: "lt",
      value: 14,
      transform: "daysUntil",
    },
    question: EVENT,
    v2: compare("lt", between("daysBetween", today, a("event-from")), 14),
    answers: ["2026-10-17", "2026-10-18", "2026-10-03", undefined],
  },
  "transform monthsSince → monthsBetween(a, today) (no recipe)": {
    v1: {
      targetFieldId: "applicant-dob",
      operator: "gte",
      value: 6,
      transform: "monthsSince",
    },
    question: DOB,
    v2: compare("gte", between("monthsBetween", a("applicant-dob"), today), 6),
    answers: ["2026-04-04", "2026-04-05", "2026-03-31", undefined],
  },
  "transform daysSince → daysBetween(a, today) (no recipe)": {
    v1: {
      targetFieldId: "applicant-dob",
      operator: "lt",
      value: 7,
      transform: "daysSince",
    },
    question: DOB,
    v2: compare("lt", between("daysBetween", a("applicant-dob"), today), 7),
    answers: ["2026-09-27", "2026-09-28", "2026-10-05", undefined],
  },
};

/** The questions a rule's bound reads, by id. */
const references: Record<string, v2.Question> = Object.fromEntries(
  [
    question("primary-start-year", "Start year", "number"),
    question("start-year", "Start year", "number"),
    question("total-rooms", "Total rooms", "number"),
    // "yearly" has no factor, so a run reaches the lookup's fallback.
    choice("income-frequency", "radio", [
      "weekly",
      "twice-a-month",
      "monthly",
      "yearly",
    ]),
    question("new-redirection-start-date", "Start date", "date"),
    question("event-from", "Event start date", "date"),
    question("redirection-start-date", "Start date", "date"),
  ].map((q) => [q.id, q]),
);

const file = (name: string, size = 100, type?: string) => ({
  name,
  size,
  type,
});
const MB = 1_048_576;

const PERSON_NAME =
  "^\\s*\\p{L}(?:[\\p{L}\\p{M}\\s'’.-]*[\\p{L}\\p{M}.])?\\s*$";
const START_YEAR = "Start Year must be a 4-digit year, for example 2008";
const END_YEAR = "End year must be a valid year";
const FUTURE = "Year you started primary school cannot be in the future";
const IN_FULL =
  "Enter the year you started primary school in full, for example 2015";

const rules: Record<string, RuleRow> = {
  "required v → required: { value: v, message }": {
    v1: field("full-name", "Full name", "text", {
      required: { value: true, error: "Enter your full name" },
    }),
    v2: question("full-name", "Full name", "text", {
      required: { value: true, message: "Enter your full name" },
    }),
    answers: ["Ann", "", "   ", undefined],
  },
  'required with no error → the sentence v1 shows: on a date, "Enter {label}" (E5)':
    {
      v1: field("applicant-dob", "Date of birth", "date", {
        required: { value: true },
      }),
      v2: question("applicant-dob", "Date of birth", "date", {
        required: { value: true, message: "Enter date of birth" },
      }),
      answers: ["2000-01-01", undefined],
    },
  "minLength, maxLength n → minLength, maxLength n: code points, untrimmed": {
    v1: field("q", "Q", "text", {
      minLength: { value: 2, error: "minLength" },
      maxLength: { value: 3, error: "maxLength" },
    }),
    v2: question("q", "Q", "text", {
      validation: [
        rule("minLength", "minLength", "minLength", { value: 2 }),
        rule("maxLength", "maxLength", "maxLength", { value: 3 }),
      ],
    }),
    answers: ["a", "ab", "abcd", " a", "😀", "😀😀😀", "😀😀😀😀"],
  },
  'minLength n with no error → minLength n, with the sentence v1 shows: "Must be at least n characters" (jobstart-plus-programme)':
    {
      v1: field(
        "disability-details",
        "What is your disability or long-term health condition?",
        "textarea",
        { minLength: { value: 5 } },
      ),
      v2: question(
        "disability-details",
        "What is your disability or long-term health condition?",
        "long-text",
        {
          validation: [
            rule("minLength", "minLength", "Must be at least 5 characters", {
              value: 5,
            }),
          ],
        },
      ),
      answers: ["abcd", "abcde", "   ab", "😀😀😀😀", "", undefined],
    },
  "minLength 2 on a select → dropped": {
    v1: field(
      "title",
      "Title",
      "select",
      { minLength: { value: 2, error: "minLength" } },
      { options: v1Options("mr", "mrs") },
    ),
    v2: choice("title", "dropdown", ["mr", "mrs"]),
    answers: ["mr", "mrs"],
  },
  'pattern s → pattern s, flags "u", on the trimmed text': {
    v1: field("first-name", "First name", "text", {
      pattern: { value: PERSON_NAME, error: "pattern" },
    }),
    v2: question("first-name", "First name", "text", {
      validation: [
        rule("pattern", "pattern", "pattern", {
          pattern: PERSON_NAME,
          flags: "u",
        }),
      ],
    }),
    answers: ["Ann", " Ann ", "Zoë", "O'Neil", "4nn", "Ann-"],
  },
  'pattern "^yes$" on a radio → equals "yes"': {
    v1: field(
      "has-permission",
      "has-permission",
      "radio",
      { pattern: { value: "^yes$", error: "pattern" } },
      { options: v1Options("yes", "no") },
    ),
    v2: choice("has-permission", "radio", ["yes", "no"], {
      validation: [rule("pattern", "equals", "pattern", { value: "yes" })],
    }),
    answers: ["yes", "no"],
  },
  'pattern "^\\d+$" on a number → integer (nhc-rental-application\'s occupant-age)':
    {
      v1: field("occupant-age", "Age", "number", {
        required: { value: true, error: "Age is required" },
        pattern: {
          value: "^\\d+$",
          error: "Enter age as a whole number, like 9",
        },
        min: { value: 0, error: "Age must be 0 or more" },
        max: { value: 120, error: "Age must be 120 or less" },
      }),
      v2: question("occupant-age", "Age", "number", {
        required: { value: true, message: "Age is required" },
        validation: [
          rule("pattern", "integer", "Enter age as a whole number, like 9"),
          rule("min", "minimum", "Age must be 0 or more", { value: 0 }),
          rule("max", "maximum", "Age must be 120 or less", { value: 120 }),
        ],
      }),
      answers: ["9", "0", "120", "121", "9.5", undefined],
    },
  'pattern "^\\d{4}$" on a number → integer, minimum 1000 and maximum 9999, each with its message (temp-teacher-application-barbados)':
    {
      v1: field("education-start-year", "Start Year", "number", {
        required: { value: true, error: "Start Year is required" },
        pattern: { value: "^\\d{4}$", error: START_YEAR },
      }),
      v2: question("education-start-year", "Start Year", "number", {
        required: { value: true, message: "Start Year is required" },
        validation: [
          rule("pattern", "integer", START_YEAR),
          rule("pattern-min", "minimum", START_YEAR, { value: 1000 }),
          rule("pattern-max", "maximum", START_YEAR, { value: 9999 }),
        ],
      }),
      answers: ["2008", "1000", "9999", "999", "10000"],
    },
  'pattern "^-?\\d+(\\.\\d{1,2})?$" on a number → maxDecimalPlaces 2 (components/money-bds)':
    {
      v1: field("amount", "Amount", "number", {
        pattern: { value: "^-?\\d+(\\.\\d{1,2})?$", error: "pattern" },
      }),
      v2: question("amount", "Amount", "number", {
        validation: [
          rule("pattern", "maxDecimalPlaces", "pattern", { value: 2 }),
        ],
      }),
      answers: ["1250", "1250.5", "1250.50", "1250.505", "-3.25", "0.5"],
    },
  'text years with pattern "^[0-9]{4}$", and gt f with no error → number questions: the pattern as above, and minimum f, inclusive false, with the sentence v1 shows (jobstart-plus-programme)':
    {
      v1: field("primary-end-year", "End year", "text", {
        gt: {
          targetStepId: "primary-education",
          referenceFieldId: "primary-start-year",
        },
        pattern: { value: "^[0-9]{4}$", error: END_YEAR },
        required: { value: true, error: "End year is required" },
      }),
      v2: question("primary-end-year", "End year", "number", {
        required: { value: true, message: "End year is required" },
        validation: [
          rule(
            "gt",
            "minimum",
            ["Must be greater than ", a("primary-start-year")],
            {
              value: a("primary-start-year"),
              inclusive: false,
            },
          ),
          rule("pattern", "integer", END_YEAR),
          rule("pattern-min", "minimum", END_YEAR, { value: 1000 }),
          rule("pattern-max", "maximum", END_YEAR, { value: 9999 }),
        ],
      }),
      answers: ["2011", "2010", "2009", "999"],
      others: [{ "primary-start-year": "2010" }, {}],
    },
  "email → email": {
    v1: field("email", "Email", "email", {
      email: { value: true, error: "email" },
    }),
    v2: question("email", "Email", "email", {
      validation: [rule("email", "email", "email")],
    }),
    answers: ["a@b.com", "ann.lee@gov.bb", "not-an-email", "a@b"],
  },
  "phone → phone": {
    v1: field("phone", "Phone", "tel", {
      phone: { value: true, error: "phone" },
    }),
    v2: question("phone", "Phone", "phone", {
      validation: [rule("phone", "phone", "phone")],
    }),
    answers: [
      "4181234",
      "246 418 1234",
      "+1 246 418 1234",
      "123",
      "+44 20 7946 0958",
    ],
  },
  "min, max n → minimum, maximum n": {
    v1: field("q", "Q", "number", {
      min: { value: 0, error: "min" },
      max: { value: 10, error: "max" },
    }),
    v2: question("q", "Q", "number", {
      validation: [
        rule("min", "minimum", "min", { value: 0 }),
        rule("max", "maximum", "max", { value: 10 }),
      ],
    }),
    answers: ["-1", "0", "5.5", "10", "11"],
  },
  "gt, lt n → minimum, maximum n, inclusive false": {
    v1: field("q", "Q", "number", {
      gt: { value: 0, error: "gt" },
      lt: { value: 10, error: "lt" },
    }),
    v2: question("q", "Q", "number", {
      validation: [
        rule("gt", "minimum", "gt", { value: 0, inclusive: false }),
        rule("lt", "maximum", "lt", { value: 10, inclusive: false }),
      ],
    }),
    answers: ["0", "0.1", "9.9", "10"],
  },
  "equal v (one radio) → equals v (jobstart-plus-programme's currently-employed)":
    {
      v1: field(
        "currently-employed",
        "currently-employed",
        "radio",
        { equal: { value: "no", error: "equal" } },
        { options: v1Options("yes", "no") },
      ),
      v2: choice("currently-employed", "radio", ["yes", "no"], {
        validation: [rule("equal", "equals", "equal", { value: "no" })],
      }),
      answers: ["no", "yes"],
    },
  "referenceFieldId on min, max → the bound is f": {
    v1: field("q", "Q", "number", {
      min: { referenceFieldId: "start-year", error: "min" },
      max: { referenceFieldId: "total-rooms", error: "max" },
    }),
    v2: question("q", "Q", "number", {
      validation: [
        rule("min", "minimum", "min", { value: a("start-year") }),
        rule("max", "maximum", "max", { value: a("total-rooms") }),
      ],
    }),
    answers: ["1", "2", "5", "6"],
    others: [{ "start-year": "2", "total-rooms": "5" }, {}],
  },
  "max v with scaleBy → maximum divide(v, lookup(f, factors, fallback 0)) (nhc-rental-application)":
    {
      v1: field("income-amount", "Amount", "number", {
        max: {
          value: 3000,
          scaleBy: {
            referenceFieldId: "income-frequency",
            factors: { weekly: 4.333333, "twice-a-month": 2, monthly: 1 },
          },
          error: "max",
        },
      }),
      v2: question("income-amount", "Amount", "number", {
        validation: [
          rule("max", "maximum", "max", {
            value: {
              op: "divide",
              args: [
                3000,
                {
                  op: "lookup",
                  args: [a("income-frequency")],
                  entries: [
                    { key: "weekly", value: 4.333333 },
                    { key: "twice-a-month", value: 2 },
                    { key: "monthly", value: 1 },
                  ],
                  fallback: 0,
                },
              ],
            },
          }),
        ],
      }),
      answers: ["692.30", "692.31", "1500", "1500.01", "3000", "3000.01"],
      others: [
        { "income-frequency": "weekly" },
        { "income-frequency": "twice-a-month" },
        { "income-frequency": "monthly" },
        {},
        // An option with no factor: v1 multiplies by NaN, and v2 divides by
        // the fallback 0, so both fail every amount.
        { "income-frequency": "yearly" },
        // Not an option: v1 has no factor, and v2 reads it as Invalid.
        { "income-frequency": "fortnightly" },
      ],
    },
  "min, max n, transform yearsSince → minAge, maxAge n (apply-for-national-summer-camp-programme)":
    {
      v1: field("child-date-of-birth", "Child's date of birth", "date", {
        max: {
          value: 15,
          transform: "yearsSince",
          error: "The child must be 15 years old or younger",
        },
        min: {
          value: 4,
          transform: "yearsSince",
          error: "The child must be at least 4 years old",
        },
        required: { value: true, error: "Enter the child's date of birth" },
      }),
      v2: question("child-date-of-birth", "Child's date of birth", "date", {
        required: { value: true, message: "Enter the child's date of birth" },
        validation: [
          rule("max", "maxAge", "The child must be 15 years old or younger", {
            value: 15,
          }),
          rule("min", "minAge", "The child must be at least 4 years old", {
            value: 4,
          }),
        ],
      }),
      answers: [
        "2022-10-04",
        "2022-10-05",
        "2010-10-04",
        "2010-10-05",
        undefined,
      ],
    },
  "gt, lt n, transform yearsSince → minAge n + 1, maxAge n - 1 (jobstart-plus-programme)":
    {
      v1: field("applicant-dob", "Date of birth", "date", {
        gt: {
          value: 15,
          transform: "yearsSince",
          error: "You must be at least 16 years old",
        },
        lt: {
          value: 34,
          transform: "yearsSince",
          error: "You must be no more than 34 years old",
        },
      }),
      v2: question("applicant-dob", "Date of birth", "date", {
        validation: [
          rule("gt", "minAge", "You must be at least 16 years old", {
            value: 16,
          }),
          rule("lt", "maxAge", "You must be no more than 34 years old", {
            value: 33,
          }),
        ],
      }),
      answers: ["2010-10-04", "2010-10-05", "1992-10-04", "1992-10-05"],
    },
  "min 0, transform daysUntil → dateAfter today": {
    v1: field("event-from", "Event start date", "date", {
      min: { value: 0, transform: "daysUntil", error: "min" },
    }),
    v2: question("event-from", "Event start date", "date", {
      validation: [rule("min", "dateAfter", "min", { value: today })],
    }),
    answers: ["2026-10-03", "2026-10-04", "2026-10-05"],
  },
  "past → dateBefore today, inclusive false": {
    v1: field("q", "Q", "date", { past: { value: true, error: "past" } }),
    v2: question("q", "Q", "date", {
      validation: [
        rule("past", "dateBefore", "past", { value: today, inclusive: false }),
      ],
    }),
    answers: ["2026-10-03", "2026-10-04"],
  },
  "pastOrToday → dateBefore today": {
    v1: field("q", "Q", "date", {
      pastOrToday: { value: true, error: "pastOrToday" },
    }),
    v2: question("q", "Q", "date", {
      validation: [
        rule("pastOrToday", "dateBefore", "pastOrToday", { value: today }),
      ],
    }),
    answers: ["2026-10-04", "2026-10-05"],
  },
  'pastOrToday with no error → dateBefore today, with the sentence v1 shows: "{label} must be today or in the past" (get-birth-certificate)':
    {
      v1: field("person-death-date", "Date of death", "date", {
        pastOrToday: {},
      }),
      v2: question("person-death-date", "Date of death", "date", {
        validation: [
          rule(
            "pastOrToday",
            "dateBefore",
            "Date of death must be today or in the past",
            { value: today },
          ),
        ],
      }),
      answers: ["2026-10-04", "2026-10-05", undefined],
    },
  "futureOrToday → dateAfter today": {
    v1: field("q", "Q", "date", {
      futureOrToday: { value: true, error: "futureOrToday" },
    }),
    v2: question("q", "Q", "date", {
      validation: [
        rule("futureOrToday", "dateAfter", "futureOrToday", { value: today }),
      ],
    }),
    answers: ["2026-10-03", "2026-10-04"],
  },
  "after f with no error → dateAfter f, inclusive false, with the sentence v1 shows (the post-office-redirection recipes)":
    {
      v1: field(
        "new-redirection-end-date",
        "When do you want the redirection to end?",
        "date",
        {
          after: {
            targetStepId: "new-address",
            referenceFieldId: "new-redirection-start-date",
          },
        },
      ),
      v2: question(
        "new-redirection-end-date",
        "When do you want the redirection to end?",
        "date",
        {
          validation: [
            rule(
              "after",
              "dateAfter",
              [
                "When do you want the redirection to end? must be after ",
                {
                  answer: "new-redirection-start-date",
                  format: { type: "date", style: "long" },
                },
              ],
              { value: a("new-redirection-start-date"), inclusive: false },
            ),
          ],
        },
      ),
      answers: ["2026-11-05", "2026-11-06"],
      others: [{ "new-redirection-start-date": "2026-11-05" }, {}],
    },
  "onOrAfter f → dateAfter f": {
    v1: field("event-to", "Event end date", "date", {
      onOrAfter: { referenceFieldId: "event-from", error: "onOrAfter" },
    }),
    v2: question("event-to", "Event end date", "date", {
      validation: [
        rule("onOrAfter", "dateAfter", "onOrAfter", { value: a("event-from") }),
      ],
    }),
    answers: ["2026-11-04", "2026-11-05"],
    others: [{ "event-from": "2026-11-05" }, {}],
  },
  "onOrBefore f, offsetMonths n → dateBefore addMonths(f, n)": {
    v1: field("redirection-end-date", "End date", "date", {
      onOrBefore: {
        referenceFieldId: "redirection-start-date",
        offsetMonths: 6,
        error: "onOrBefore",
      },
    }),
    v2: question("redirection-end-date", "End date", "date", {
      validation: [
        rule("onOrBefore", "dateBefore", "onOrBefore", {
          value: { op: "addMonths", args: [a("redirection-start-date"), 6] },
        }),
      ],
    }),
    answers: ["2027-02-28", "2027-03-01", "2027-04-05"],
    others: [
      // 31 August plus 6 months is 28 February.
      { "redirection-start-date": "2026-08-31" },
      { "redirection-start-date": "2026-10-05" },
      {},
    ],
  },
  'minYear, maxYear n on a date → dateAfter "n-01-01", dateBefore "n-12-31"': {
    v1: field("child-date-of-birth", "Child's date of birth", "date", {
      minYear: { value: 2010, error: "minYear" },
      maxYear: { value: 2014, error: "maxYear" },
    }),
    v2: question("child-date-of-birth", "Child's date of birth", "date", {
      validation: [
        rule("minYear", "dateAfter", "minYear", { value: "2010-01-01" }),
        rule("maxYear", "dateBefore", "maxYear", { value: "2014-12-31" }),
      ],
    }),
    answers: ["2009-12-31", "2010-01-01", "2014-12-31", "2015-01-01"],
  },
  "minYear n and maxYear with currentYear on a number → minimum n, maximum year(today), and an integer rule with minYear's message (apply-to-the-barbados-youthadvance-corps)":
    {
      v1: field(
        "primary-school-start-year",
        "Year you started primary school",
        "number",
        {
          required: {
            value: true,
            error: "Year you started primary school is required",
          },
          maxYear: { currentYear: true, error: FUTURE },
          minYear: { value: 1990, error: IN_FULL },
        },
      ),
      v2: question(
        "primary-school-start-year",
        "Year you started primary school",
        "number",
        {
          required: {
            value: true,
            message: "Year you started primary school is required",
          },
          validation: [
            rule("maxYear", "maximum", FUTURE, {
              value: { op: "year", args: [today] },
            }),
            rule("minYear", "minimum", IN_FULL, { value: 1990 }),
            rule("integer", "integer", IN_FULL),
          ],
        },
      ),
      answers: ["1990", "2015", "2026", "1989", "2027", undefined],
    },
  "minItems, maxItems n (files only) → minFiles, maxFiles n": {
    v1: field(
      "photos",
      "Photos",
      "file",
      {
        minItems: { value: 2, error: "minItems" },
        maxItems: { value: 2, error: "maxItems" },
      },
      { multiple: true },
    ),
    v2: question("photos", "Photos", "file", {
      config: { multiple: true },
      validation: [
        rule("minItems", "minFiles", "minItems", { value: 2 }),
        rule("maxItems", "maxFiles", "maxItems", { value: 2 }),
      ],
    }),
    answers: [
      [file("a.jpg")],
      [file("a.jpg"), file("b.jpg")],
      [file("a.jpg"), file("b.jpg"), file("c.jpg")],
    ],
  },
  "fileTypes → fileTypes": {
    v1: field(
      "upload",
      "Upload",
      "file",
      { fileTypes: { value: [".pdf", "image/jpeg"], error: "fileTypes" } },
      { multiple: true },
    ),
    v2: question("upload", "Upload", "file", {
      config: { multiple: true },
      validation: [
        rule("fileTypes", "fileTypes", "fileTypes", {
          value: [".pdf", "image/jpeg"],
        }),
      ],
    }),
    answers: [
      [file("a.pdf")],
      [file("a.PDF")],
      [file("a.jpg")],
      [file("scan", 100, "image/jpeg")],
      [file("a.exe")],
      [file("a.pdf"), file("b.exe")],
    ],
  },
  "itemMaxSize bytes → maxFileSize bytes / 1,048,576, unit MB": {
    v1: field(
      "upload",
      "Upload",
      "file",
      { itemMaxSize: { value: 5 * MB, error: "itemMaxSize" } },
      { multiple: false },
    ),
    v2: question("upload", "Upload", "file", {
      validation: [
        rule("itemMaxSize", "maxFileSize", "itemMaxSize", {
          value: 5,
          unit: "MB",
        }),
      ],
    }),
    answers: [[file("a.pdf", 5 * MB)], [file("a.pdf", 5 * MB + 1)]],
  },
  "maxSize bytes → maxTotalFileSize bytes / 1,048,576, unit MB": {
    v1: field(
      "upload",
      "Upload",
      "file",
      { maxSize: { value: 20 * MB, error: "maxSize" } },
      { multiple: true },
    ),
    v2: question("upload", "Upload", "file", {
      config: { multiple: true },
      validation: [
        rule("maxSize", "maxTotalFileSize", "maxSize", {
          value: 20,
          unit: "MB",
        }),
      ],
    }),
    answers: [
      [file("a.pdf", 10 * MB), file("b.pdf", 10 * MB)],
      [file("a.pdf", 10 * MB), file("b.pdf", 10 * MB + 1)],
    ],
  },
  "radio → dropped (components/sex)": {
    v1: field(
      "sex",
      "Sex",
      "radio",
      { radio: { value: true } },
      { options: v1Options("male", "female") },
    ),
    v2: choice("sex", "radio", ["male", "female"]),
    answers: ["male", "female"],
  },
};

export const v1ToV2 = { conditions, rules, references };
