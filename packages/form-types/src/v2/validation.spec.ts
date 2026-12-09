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
const message = "Enter a valid value";

describe("v2 validationRuleSchema", () => {
  it.each<v2.ValidationRule>([
    { id: "minLength", type: "minLength", value: 2, message },
    { id: "maxLength", type: "maxLength", value: 300, message },
    { id: "minAge", type: "minAge", value: 16, message },
    { id: "maxAge", type: "maxAge", value: 33, message },
    { id: "minSelections", type: "minSelections", value: 1, message },
    { id: "maxSelections", type: "maxSelections", value: 3, message },
    { id: "minItems", type: "minFiles", value: 2, message },
    { id: "maxItems", type: "maxFiles", value: 2, message },
    { id: "min", type: "minimum", value: 0, message },
    { id: "gt", type: "maximum", value: 34.5, inclusive: false, message },
    { id: "max", type: "maximum", value: answer("rooms"), message },
    {
      id: "maxYear",
      type: "maximum",
      value: { op: "year", args: [today] },
      message,
    },
    {
      id: "pattern",
      type: "pattern",
      pattern: "^\\p{L}+$",
      flags: "u",
      message,
    },
    { id: "integer", type: "integer", message },
    { id: "email", type: "email", message },
    { id: "phone", type: "phone", message },
    { id: "equal", type: "equals", value: "no", message },
    { id: "equals", type: "equals", value: answer("email"), message },
    { id: "past", type: "dateBefore", value: today, inclusive: false, message },
    { id: "minYear", type: "dateAfter", value: "2010-01-01", message },
    {
      id: "onOrBefore",
      type: "dateBefore",
      value: { op: "addMonths", args: [answer("start-date"), 6] },
      message,
    },
    { id: "dateIn", type: "dateIn", value: ["2027-08-01"], message },
    {
      id: "fileTypes",
      type: "fileTypes",
      value: [".pdf", "image/png"],
      message,
    },
    { id: "itemMaxSize", type: "maxFileSize", value: 5, unit: "MB", message },
    { id: "maxSize", type: "maxTotalFileSize", value: 25, unit: "MB", message },
    // A second rule of one type takes a hyphenated suffix.
    {
      id: "pattern-digits",
      type: "pattern",
      pattern: "^\\d+$",
      flags: "",
      message,
    },
    { id: "before-today", type: "dateBefore", value: today, message },
    { id: "pattern", type: "maxDecimalPlaces", value: 2, message },
    // Kept from v1: summer camp's always-failing field has an empty message.
    { id: "pattern", type: "pattern", pattern: "^$", flags: "u", message: "" },
    // A message is RichText, so it can show an answer.
    {
      id: "gt",
      type: "minimum",
      value: answer("primary-start-year"),
      inclusive: false,
      message: ["Must be greater than ", answer("primary-start-year")],
    },
  ])("accepts %j", ok(v2.validationRuleSchema));

  it.each([
    // The v1 record shape, and v1 option names.
    { minLength: { value: 2, error: message } },
    { id: "minLength", type: "minLength", value: 2, error: message },
    {
      id: "min",
      type: "minimum",
      value: answer("a"),
      referenceFieldId: "a",
      message,
    },
    { id: "gt", type: "minimum", value: 1, targetStepId: "s", message },
    // An id, a known type and a message are required.
    { type: "email", message },
    { id: "email", type: "email" },
    { id: "email", type: "email", message: 5 },
    { id: "email", type: "email", message: [{ answer: "a.b" }] },
    // No links: the error summary already links each message.
    {
      id: "email",
      type: "email",
      message: [
        "Enter an ",
        { link: "https://alpha.gov.bb", content: "email" },
      ],
    },
    { id: "itemMaxSize", type: "itemMaxSize", value: 5242880, message },
    // Rule ids: a validation key with an optional -suffix.
    { id: "", type: "email", message },
    { id: "Email", type: "email", message },
    { id: "min_length", type: "minLength", value: 2, message },
    { id: "pattern.2", type: "email", message },
    { id: "pattern-", type: "email", message },
    // Counts are whole and not negative.
    { id: "minLength", type: "minLength", value: 2.5, message },
    { id: "maxFiles", type: "maxFiles", value: -1, message },
    { id: "minAge", type: "minAge", value: "16", message },
    { id: "pattern", type: "maxDecimalPlaces", value: 1.5, message },
    // A literal bound has the bound's type.
    { id: "min", type: "minimum", value: "0", message },
    { id: "min", type: "minimum", value: true, message },
    { id: "past", type: "dateBefore", value: 2024, message },
    { id: "past", type: "dateBefore", value: "27/03/1990", message },
    { id: "past", type: "dateBefore", value: "2024-02-30", message },
    {
      id: "max",
      type: "maximum",
      value: { op: "power", args: [2, 3] },
      message,
    },
    { id: "min", type: "minimum", value: 0, inclusive: "no", message },
    // Only bound rules take `inclusive`; markers take no value.
    { id: "minLength", type: "minLength", value: 2, inclusive: false, message },
    { id: "email", type: "email", value: true, message },
    // Patterns compile, and are not empty. With g or y, test() keeps state.
    { id: "pattern", type: "pattern", pattern: "(", flags: "u", message },
    { id: "pattern", type: "pattern", pattern: "^a$", flags: "x", message },
    { id: "pattern", type: "pattern", pattern: "^a$", flags: "gu", message },
    { id: "pattern", type: "pattern", pattern: "^a$", flags: "y", message },
    { id: "pattern", type: "pattern", pattern: "^a$", flags: "uv", message },
    { id: "pattern", type: "pattern", pattern: "", flags: "u", message },
    { id: "pattern", type: "pattern", value: "^a$", message },
    // Lists are not empty and hold no repeats.
    { id: "fileTypes", type: "fileTypes", value: [], message },
    { id: "fileTypes", type: "fileTypes", value: [".pdf", ".pdf"], message },
    { id: "fileTypes", type: "fileTypes", value: ".pdf,.png", message },
    { id: "fileTypes", type: "fileTypes", value: [""], message },
    { id: "dateIn", type: "dateIn", value: ["1 August 2027"], message },
    {
      id: "dateIn",
      type: "dateIn",
      value: ["2027-08-01", "2027-08-01"],
      message,
    },
    // Sizes are positive, in MB.
    { id: "itemMaxSize", type: "maxFileSize", value: 0, unit: "MB", message },
    { id: "itemMaxSize", type: "maxFileSize", value: 5242880, message },
    { id: "itemMaxSize", type: "maxFileSize", value: 5, unit: "MiB", message },
  ])("rejects %j", bad(v2.validationRuleSchema));
});

describe("v2 validationSchema", () => {
  const rules: v2.ValidationRule[] = [
    { id: "minLength", type: "minLength", value: 2, message },
    { id: "pattern", type: "pattern", pattern: "^\\d+$", flags: "u", message },
    {
      id: "pattern-digits",
      type: "pattern",
      pattern: "^\\d{4}$",
      flags: "u",
      message,
    },
  ];

  it("keeps the rules in order", () => {
    expect(v2.validationSchema.parse(rules).map(({ id }) => id)).toEqual([
      "minLength",
      "pattern",
      "pattern-digits",
    ]);
  });

  it("accepts an empty list", () => ok(v2.validationSchema)([]));

  it("rejects two rules with one id", () =>
    bad(v2.validationSchema)([...rules, { ...rules[0], value: 5 }]));

  it("rejects a list holding a bad rule", () =>
    bad(v2.validationSchema)([...rules, { id: "email", type: "email" }]));
});

describe("v2 requiredRuleSchema", () => {
  it.each<v2.RequiredRule>([
    { value: true, message: "Enter your first name" },
    { value: false, message: "" },
    { value: true, message: [{ text: "Enter a date", marks: ["bold"] }] },
  ])("accepts %j", ok(v2.requiredRuleSchema));

  it.each([
    { value: true },
    { value: true, error: "Enter your first name" },
    { value: true, message: [{ link: "mailto:a@b.bb", content: "Email us" }] },
    { value: "true", message },
    { id: "required", type: "required", value: true, message },
  ])("rejects %j", bad(v2.requiredRuleSchema));
});

// One row per line of the module's table, with the recipes' values. These
// check that each v2 shape parses; what it does when run is #112's and #113's.
describe("v1 rules convert to v2 rules", () => {
  it.each<[string, v2.ValidationRule]>([
    ["minLength", { id: "minLength", type: "minLength", value: 2, message }],
    [
      "pattern, with the u flag v1 always uses",
      {
        id: "pattern",
        type: "pattern",
        pattern: "^\\s*\\p{L}(?:[\\p{L}\\p{M}\\s'’.-]*[\\p{L}\\p{M}.])?\\s*$",
        flags: "u",
        message,
      },
    ],
    [
      'pattern "^yes$" on a radio',
      { id: "pattern", type: "equals", value: "yes", message },
    ],
    [
      'pattern "^\\d+$" on a number',
      { id: "pattern", type: "integer", message },
    ],
    [
      'pattern "^-?\\d+(\\.\\d{1,2})?$" on a number',
      { id: "pattern", type: "maxDecimalPlaces", value: 2, message },
    ],
    ["email", { id: "email", type: "email", message }],
    ["phone", { id: "phone", type: "phone", message }],
    ["min", { id: "min", type: "minimum", value: 0, message }],
    ["gt", { id: "gt", type: "minimum", value: 0, inclusive: false, message }],
    ["equal", { id: "equal", type: "equals", value: "no", message }],
    [
      "gt with referenceFieldId",
      {
        id: "gt",
        type: "minimum",
        value: answer("education-start-year"),
        inclusive: false,
        message,
      },
    ],
    [
      "max with referenceFieldId, from a repeat to a form-level answer",
      {
        id: "max",
        type: "maximum",
        value: { answer: "property-number-of-rooms", scope: "form" },
        message,
      },
    ],
    [
      "max with scaleBy",
      {
        id: "max",
        type: "maximum",
        value: {
          op: "divide",
          args: [
            3000,
            {
              op: "lookup",
              args: [answer("income-frequency")],
              entries: [
                { key: "weekly", value: 4.333333 },
                { key: "twice-a-month", value: 2 },
                { key: "monthly", value: 1 },
              ],
              fallback: 0,
            },
          ],
        },
        message,
      },
    ],
    ["gt 15, yearsSince", { id: "gt", type: "minAge", value: 16, message }],
    ["lt 34, yearsSince", { id: "lt", type: "maxAge", value: 33, message }],
    [
      "min 0, daysUntil",
      { id: "min", type: "dateAfter", value: today, message },
    ],
    [
      "past",
      {
        id: "past",
        type: "dateBefore",
        value: today,
        inclusive: false,
        message,
      },
    ],
    [
      "pastOrToday",
      { id: "pastOrToday", type: "dateBefore", value: today, message },
    ],
    [
      "futureOrToday",
      { id: "futureOrToday", type: "dateAfter", value: today, message },
    ],
    [
      "after",
      {
        id: "after",
        type: "dateAfter",
        value: answer("redirection-start-date"),
        inclusive: false,
        message,
      },
    ],
    [
      "after with no error: v1's sentence, with the start date",
      {
        id: "after",
        type: "dateAfter",
        value: answer("redirection-start-date"),
        inclusive: false,
        message: [
          "When do you want the redirection to end? must be after ",
          {
            answer: "redirection-start-date",
            format: { type: "date", style: "long" },
          },
        ],
      },
    ],
    [
      "onOrAfter",
      {
        id: "onOrAfter",
        type: "dateAfter",
        value: answer("event-from"),
        message,
      },
    ],
    [
      "onOrBefore with offsetMonths",
      {
        id: "onOrBefore",
        type: "dateBefore",
        value: { op: "addMonths", args: [answer("redirection-start-date"), 6] },
        message,
      },
    ],
    [
      "minYear on a date",
      { id: "minYear", type: "dateAfter", value: "2010-01-01", message },
    ],
    [
      "maxYear on a date",
      { id: "maxYear", type: "dateBefore", value: "2014-12-31", message },
    ],
    [
      "maxYear with currentYear",
      {
        id: "maxYear",
        type: "maximum",
        value: { op: "year", args: [today] },
        message,
      },
    ],
    ["minItems", { id: "minItems", type: "minFiles", value: 2, message }],
    [
      "fileTypes",
      {
        id: "fileTypes",
        type: "fileTypes",
        value: ["application/pdf", "image/jpeg", ".docx"],
        message,
      },
    ],
    // 5,242,880 and 10,485,760 bytes; 5, 20 and 25 MB in total.
    ...[5242880, 10485760].map((bytes): [string, v2.ValidationRule] => [
      `itemMaxSize ${bytes}`,
      {
        id: "itemMaxSize",
        type: "maxFileSize",
        value: bytes / 1048576,
        unit: "MB",
        message,
      },
    ]),
    ...[5242880, 20971520, 26214400].map(
      (bytes): [string, v2.ValidationRule] => [
        `maxSize ${bytes}`,
        {
          id: "maxSize",
          type: "maxTotalFileSize",
          value: bytes / 1048576,
          unit: "MB",
          message,
        },
      ],
    ),
  ])("%s", (_, rule) => ok(v2.validationRuleSchema)(rule));

  // Rows that become several rules on one question.
  const year = "Start Year must be a 4-digit year, for example 2008";
  const fourDigits: v2.ValidationRule[] = [
    { id: "pattern", type: "integer", message: year },
    { id: "pattern-min", type: "minimum", value: 1000, message: year },
    { id: "pattern-max", type: "maximum", value: 9999, message: year },
  ];
  it.each<[string, v2.ValidationRule[]]>([
    ['pattern "^\\d{4}$" on a number', fourDigits],
    [
      "a jobstart end year: a number question, and gt with no error",
      [
        ...fourDigits,
        {
          id: "gt",
          type: "minimum",
          value: answer("primary-start-year"),
          inclusive: false,
          message: ["Must be greater than ", answer("primary-start-year")],
        },
      ],
    ],
    [
      "minYear and maxYear on a number",
      [
        {
          id: "maxYear",
          type: "maximum",
          value: { op: "year", args: [today] },
          message,
        },
        { id: "minYear", type: "minimum", value: 1990, message: year },
        { id: "integer", type: "integer", message: year },
      ],
    ],
  ])("%s", (_, rules) => ok(v2.validationSchema)(rules));

  it("keeps v1's order: the post-office redirection end date", () => {
    const required: v2.RequiredRule = {
      value: true,
      message: "Enter the end date",
    };
    const validation: v2.ValidationRule[] = [
      {
        id: "after",
        type: "dateAfter",
        value: answer("redirection-start-date"),
        inclusive: false,
        message: [
          "When do you want the redirection to end? must be after ",
          {
            answer: "redirection-start-date",
            format: { type: "date", style: "long" },
          },
        ],
      },
      {
        id: "onOrBefore",
        type: "dateBefore",
        value: { op: "addMonths", args: [answer("redirection-start-date"), 6] },
        message,
      },
      { id: "futureOrToday", type: "dateAfter", value: today, message },
    ];
    ok(v2.requiredRuleSchema)(required);
    expect(v2.validationSchema.parse(validation)).toEqual(validation);
  });
});
