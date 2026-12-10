import { v2 } from "@govtech-bb/form-types";
import {
  type ExpressionContext,
  Missing,
  isAllowedFileType,
  parseAnswer,
  validateQuestion,
} from "./index";

const TODAY = "2026-10-04";
const MB = 1_048_576;
const INVALID_NUMBER = "Enter a number, like 1250 or 0.50";

type Fields = Record<string, unknown>;

const question = (kind: string, fields: Fields = {}) =>
  ({ type: "question", id: "q", label: "Q", kind, ...fields }) as v2.Question;

const choice = (selection: "single" | "multiple", ...values: string[]) => ({
  options: values.map((value) => ({ id: value, label: value, value })),
  config: {
    selection,
    presentation: selection === "single" ? "radio" : "checkboxes",
  },
});

// A rule, checked against the contract. Its message names its id.
const rule = (type: string, fields: Fields = {}, id = type) =>
  v2.validationRuleSchema.parse({
    id,
    type,
    message: `${id} failed`,
    ...fields,
  });
const failed = (...ids: string[]) =>
  ids.map((id) => ({ ruleId: id, message: `${id} failed` }));

const ask = (kind: string, rules: v2.ValidationRule[], fields: Fields = {}) =>
  question(kind, { validation: rules, ...fields });

const REQUIRED = { value: true, message: "Enter it" };
const required = [{ ruleId: "required", message: "Enter it" }];

const file = (name: string, size = 100, type?: string) => ({
  name,
  size,
  type,
});

// The questions a bound reads, by id.
const FREQUENCY = question(
  "choice",
  choice("single", "weekly", "twice-a-month", "monthly"),
);
const OTHERS: Record<string, v2.Question> = {
  "start-year": question("number"),
  "min-age": question("number"),
  "max-age": question("number"),
  qty: question("number"),
  "minimum-wage": question("number"),
  "income-limit": question("number"),
  country: question("text"),
  "email-address": question("text"),
  "income-frequency": FREQUENCY,
  "other-checks": question("choice", choice("multiple", "a", "b", "c")),
};

// Raw answers are parsed by their question's kind, as the runtime does (#106).
const resolve = (raw: Fields) => (id: string) =>
  parseAnswer(OTHERS[id] ?? question("text"), raw[id]);
// A page repeat's current entry, answered with `raw`.
const entryOf = (raw: Fields): ExpressionContext["entry"] => ({
  answer: resolve(raw),
  value: () => Missing,
});

const check = (
  q: v2.Question,
  raw: unknown,
  others: Fields = {},
  fields: Partial<ExpressionContext> = {},
) =>
  validateQuestion(q, parseAnswer(q, raw), {
    answer: resolve(others),
    value: () => Missing,
    today: TODAY,
    ...fields,
  });

type NonDate = Exclude<
  v2.ValidationRule["type"],
  "dateBefore" | "dateAfter" | "dateIn" | "minAge" | "maxAge"
>;

// Every non-date rule type: tsc fails this table if one is left out.
const CASES: Record<
  NonDate,
  { kind: string; fields?: Fields; rule: Fields; pass: unknown; fail: unknown }
> = {
  minLength: { kind: "text", rule: { value: 3 }, pass: "abc", fail: "ab" },
  maxLength: { kind: "text", rule: { value: 3 }, pass: "abc", fail: "abcd" },
  pattern: {
    kind: "text",
    rule: { pattern: "^BB\\d{5}$", flags: "u" },
    pass: "BB17004",
    fail: "BB 17004",
  },
  email: { kind: "email", rule: {}, pass: "a@b.com", fail: "not-an-email" },
  phone: { kind: "phone", rule: {}, pass: "4181234", fail: "123" },
  integer: { kind: "number", rule: {}, pass: "12", fail: "12.5" },
  maxDecimalPlaces: {
    kind: "number",
    rule: { value: 2 },
    pass: "1250.50",
    fail: "1250.505",
  },
  minimum: { kind: "number", rule: { value: 0 }, pass: "0", fail: "-1" },
  maximum: { kind: "number", rule: { value: 10 }, pass: "10", fail: "10.01" },
  equals: {
    kind: "choice",
    fields: choice("single", "yes", "no"),
    rule: { value: "yes" },
    pass: "yes",
    fail: "no",
  },
  minSelections: {
    kind: "choice",
    fields: choice("multiple", "a", "b", "c"),
    rule: { value: 2 },
    pass: ["a", "b"],
    fail: ["a"],
  },
  maxSelections: {
    kind: "choice",
    fields: choice("multiple", "a", "b", "c"),
    rule: { value: 1 },
    pass: ["a"],
    fail: ["a", "b"],
  },
  minFiles: {
    kind: "file",
    rule: { value: 2 },
    pass: [file("a.pdf"), file("b.pdf")],
    fail: [file("a.pdf")],
  },
  maxFiles: {
    kind: "file",
    rule: { value: 1 },
    pass: [file("a.pdf")],
    fail: [file("a.pdf"), file("b.pdf")],
  },
  fileTypes: {
    kind: "file",
    rule: { value: ["application/pdf"] },
    pass: [file("a.pdf")],
    fail: [file("a.exe")],
  },
  maxFileSize: {
    kind: "file",
    rule: { value: 5, unit: "MB" },
    pass: [file("a.pdf", 5 * MB), file("b.pdf", 5 * MB)],
    fail: [file("a.pdf"), file("b.pdf", 5 * MB + 1)],
  },
  maxTotalFileSize: {
    kind: "file",
    rule: { value: 5, unit: "MB" },
    pass: [file("a.pdf", 2 * MB), file("b.pdf", 3 * MB)],
    fail: [file("a.pdf", 2 * MB), file("b.pdf", 3 * MB + 1)],
  },
};

describe.each(Object.entries(CASES))("%s", (type, c) => {
  const q = (fields: Fields = {}) =>
    ask(c.kind, [rule(type, c.rule)], { ...c.fields, ...fields });

  it("passes", () => {
    expect(check(q(), c.pass)).toEqual([]);
  });

  it("fails with its id and message", () => {
    expect(check(q(), c.fail)).toEqual(failed(type));
  });

  it("doesn't run on a Missing answer", () => {
    expect(check(q(), undefined)).toEqual([]);
    expect(check(q({ required: REQUIRED }), undefined)).toEqual(required);
  });
});

describe("running", () => {
  const rules = [
    rule("maxLength", { value: 3 }),
    rule("pattern", { pattern: "^\\d+$", flags: "u" }, "pattern-digits"),
    rule("minLength", { value: 5 }),
  ];

  it("returns only the required message for a Missing answer", () => {
    for (const raw of [undefined, null, "", "   "])
      expect(check(ask("text", rules, { required: REQUIRED }), raw)).toEqual(
        required,
      );
  });

  it("returns nothing for a Missing answer to an optional question", () => {
    expect(check(ask("text", rules), "")).toEqual([]);
    const optional = { value: false, message: "Enter it" };
    expect(check(ask("text", rules, { required: optional }), "")).toEqual([]);
  });

  // Changed (B5): v1 ran an optional question's rules on whitespace.
  it("doesn't run an optional question's rules on whitespace-only text", () => {
    expect(check(ask("email", [rule("email")]), "   ")).toEqual([]);
  });

  it("returns each failure in list order, with its rule id", () => {
    expect(check(ask("text", rules), "abcd")).toEqual(
      failed("maxLength", "pattern-digits", "minLength"),
    );
    expect(check(ask("text", [...rules].reverse()), "abcd")).toEqual(
      failed("minLength", "pattern-digits", "maxLength"),
    );
    expect(check(ask("text", rules), "1234")).toEqual(
      failed("maxLength", "minLength"),
    );
  });

  it("passes a question with no rules", () => {
    expect(check(question("text"), "anything")).toEqual([]);
  });

  // A number input sends ".5", "-.5" and "1e3" as typed; a prefixed text
  // input, as money-bds was, sends any of these (#112's comments).
  it.each([".5", "-.5", "1e3", "5.", "+5", "0x10", "1,000"])(
    "returns only the number's Invalid message for %j",
    (raw) => {
      const q = ask("number", [rule("minimum", { value: 0 })], {
        required: REQUIRED,
      });
      expect(check(q, raw)).toEqual([
        { ruleId: "invalid", message: INVALID_NUMBER },
      ]);
    },
  );

  it("returns one Invalid message for every other kind, in a crafted request", () => {
    const invalid = [{ ruleId: "invalid", message: "Check your answer" }];
    expect(check(question("text"), 5)).toEqual(invalid);
    expect(check(question("choice", choice("single", "a")), "z")).toEqual(
      invalid,
    );
    expect(check(question("file"), [{ name: "a.pdf" }])).toEqual(invalid);
    expect(check(question("hidden"), 5)).toEqual(invalid);
  });

  it("runs no rules on a hidden question", () => {
    expect(check(question("hidden"), "13.1,-59.6")).toEqual([]);
    expect(check(question("hidden"), "")).toEqual([]);
  });

  it("tests each entry of a repeat and each line of opening hours", () => {
    const digits = [rule("pattern", { pattern: "^\\d+$", flags: "u" })];
    const repeat = { repeat: { min: 1 } };
    expect(check(ask("text", digits, repeat), ["1", "", "2"])).toEqual([]);
    expect(check(ask("text", digits, repeat), ["1", "x"])).toEqual(
      failed("pattern"),
    );
    const hours = [
      rule("pattern", {
        pattern: "^\\w+day \\d\\d:\\d\\d - \\d\\d:\\d\\d$",
        flags: "u",
      }),
    ];
    expect(
      check(ask("opening-hours", hours), ["Monday 09:00 - 17:00"]),
    ).toEqual([]);
    expect(
      check(ask("opening-hours", hours), ["Monday 09:00 - 17:00", "Tuesday"]),
    ).toEqual(failed("pattern"));
    const max = [rule("maximum", { value: 10 })];
    expect(check(ask("number", max, repeat), ["1", "10"])).toEqual([]);
    expect(check(ask("number", max, repeat), ["1", "11"])).toEqual(
      failed("maximum"),
    );
  });

  it("runs each rule on each entry of a repeated file question", () => {
    const uploads = ask(
      "file",
      [
        rule("fileTypes", { value: [".pdf"] }),
        rule("maxFiles", { value: 1 }),
        rule("maxFileSize", { value: 1, unit: "MB" }),
        rule("maxTotalFileSize", { value: 1, unit: "MB" }),
      ],
      { repeat: { min: 1 } },
    );
    const half = (name: string) => file(name, MB / 2);
    expect(check(uploads, [[half("a.pdf")], [half("b.pdf")]])).toEqual([]);
    expect(check(uploads, [[half("a.pdf")], [half("b.exe")]])).toEqual(
      failed("fileTypes"),
    );
    expect(
      check(uploads, [[half("a.pdf")], [half("b.pdf"), half("c.pdf")]]),
    ).toEqual(failed("maxFiles"));
    expect(check(uploads, [[file("a.pdf", MB + 1)]])).toEqual(
      failed("maxFileSize", "maxTotalFileSize"),
    );
  });

  it("totals each entry's files on its own", () => {
    const uploads = ask(
      "file",
      [rule("maxTotalFileSize", { value: 1, unit: "MB" })],
      { repeat: { min: 1 } },
    );
    expect(check(uploads, [[file("a.pdf", MB)], [file("b.pdf", MB)]])).toEqual(
      [],
    );
    expect(
      check(uploads, [[file("a.pdf", MB)], [file("b.pdf", MB), file("c", 1)]]),
    ).toEqual(failed("maxTotalFileSize"));
  });

  it("counts each entry's selections in a repeated checkbox question", () => {
    const checks = ask(
      "choice",
      [
        rule("minSelections", { value: 2 }),
        rule("maxSelections", { value: 2 }),
      ],
      { ...choice("multiple", "a", "b", "c"), repeat: { min: 1 } },
    );
    expect(
      check(checks, [
        ["a", "b"],
        ["b", "c"],
      ]),
    ).toEqual([]);
    expect(check(checks, [["a"], ["b"]])).toEqual(failed("minSelections"));
    expect(
      check(checks, [
        ["a", "b"],
        ["a", "b", "c"],
      ]),
    ).toEqual(failed("maxSelections"));
  });

  it("fails a value the rule can't read: no converted rule meets one", () => {
    expect(
      check(ask("number", [rule("minLength", { value: 1 })]), "5"),
    ).toEqual(failed("minLength"));
    expect(check(ask("text", [rule("integer")]), "5")).toEqual(
      failed("integer"),
    );
    const file = ask("text", [
      rule("fileTypes", { value: [".pdf"] }),
      rule("maxFileSize", { value: 1, unit: "MB" }),
      rule("maxTotalFileSize", { value: 1, unit: "MB" }),
    ]);
    expect(check(file, "a.pdf")).toEqual(
      failed("fileTypes", "maxFileSize", "maxTotalFileSize"),
    );
  });

  it("leaves date rules to #113", () => {
    const rules = [
      rule("dateBefore", { value: { context: "today" } }),
      rule("minAge", { value: 18 }),
    ];
    expect(check(ask("date", rules), "2030-01-01")).toEqual([]);
  });
});

describe("maxDecimalPlaces", () => {
  const places = (value: number, raw: unknown) =>
    check(ask("number", [rule("maxDecimalPlaces", { value })]), raw);

  it("counts the number's shortest decimal, not the text typed", () => {
    expect(places(1, "1.50")).toEqual([]);
    expect(places(0, "5.0")).toEqual([]);
    expect(places(2, "1.15")).toEqual([]);
    expect(places(2, "-1250.505")).toEqual(failed("maxDecimalPlaces"));
  });

  it("counts digits written with an exponent", () => {
    expect(places(7, 1e-7)).toEqual([]);
    expect(places(6, 1e-7)).toEqual(failed("maxDecimalPlaces"));
    expect(places(8, 1.5e-7)).toEqual([]);
    expect(places(7, 1.5e-7)).toEqual(failed("maxDecimalPlaces"));
    expect(places(0, 1.5e21)).toEqual([]);
  });
});

describe("bounds", () => {
  const after = rule("minimum", {
    value: { answer: "start-year" },
    inclusive: false,
  });
  const end = ask("number", [after]);

  it("compares with a referenced answer", () => {
    expect(check(end, "2020", { "start-year": "2019" })).toEqual([]);
    expect(check(end, "2019", { "start-year": "2019" })).toEqual(
      failed("minimum"),
    );
  });

  it("skips the rule when the bound's question is unanswered", () => {
    expect(check(end, "1", {})).toEqual([]);
    expect(check(end, "1", { "start-year": "  " })).toEqual([]);
  });

  it("fails the rule when the bound is Invalid or not a number", () => {
    expect(check(end, "2020", { "start-year": "abc" })).toEqual(
      failed("minimum"),
    );
    const byName = ask("number", [
      rule("maximum", { value: { answer: "country" } }),
    ]);
    expect(check(byName, "1", { country: "Barbados" })).toEqual(
      failed("maximum"),
    );
    const divided = ask("number", [
      rule("maximum", { value: { op: "divide", args: [1, 0] } }),
    ]);
    expect(check(divided, "1")).toEqual(failed("maximum"));
  });

  it("evaluates today, as maxYear with currentYear did", () => {
    const year = ask("number", [
      rule(
        "maximum",
        { value: { op: "year", args: [{ context: "today" }] } },
        "maxYear",
      ),
    ]);
    expect(check(year, "2026")).toEqual([]);
    expect(check(year, "2027")).toEqual(failed("maxYear"));
  });

  it("reads the current entry inside a page repeat, and the form's with scope form", () => {
    const limit = ask("number", [
      rule("maximum", { value: { answer: "qty" } }),
      rule("maximum", { value: { answer: "qty", scope: "form" } }, "form"),
    ]);
    const entry = entryOf({ qty: "5" });
    expect(check(limit, "5", { qty: "9" }, { entry })).toEqual([]);
    expect(check(limit, "6", { qty: "9" }, { entry })).toEqual(
      failed("maximum"),
    );
    expect(check(limit, "6", { qty: "5" }, { entry })).toEqual(
      failed("maximum", "form"),
    );
  });
});

describe("nhc-rental-application's income limit", () => {
  // v1: max 3000 with scaleBy, so amount × factor <= 3000. v2 divides the
  // bound by the factor (validation.ts note 4).
  const factors = { weekly: 4.333333, "twice-a-month": 2, monthly: 1 };
  const limit = rule(
    "maximum",
    {
      value: {
        op: "divide",
        args: [
          3000,
          {
            op: "lookup",
            args: [{ answer: "income-frequency" }],
            entries: Object.entries(factors).map(([key, value]) => ({
              key,
              value,
            })),
            fallback: 0,
          },
        ],
      },
    },
    "max",
  );
  const amount = ask("number", [
    rule("maxDecimalPlaces", { value: 2 }, "pattern"),
    limit,
  ]);

  it.each(Object.entries(factors))(
    "gives v1's verdict on every amount in cents near the %s limit",
    (frequency, factor) => {
      const edge = Math.round((3000 / factor) * 100);
      for (let cents = edge - 300; cents <= edge + 300; cents++) {
        const typed = (cents / 100).toFixed(2);
        const v1 = Number(typed) * factor <= 3000;
        expect(
          check(amount, typed, { "income-frequency": frequency }),
          `${typed} ${frequency}`,
        ).toEqual(v1 ? [] : failed("max"));
      }
    },
  );

  it("skips the limit while the frequency is unanswered", () => {
    expect(check(amount, "1000000", {})).toEqual([]);
    expect(check(amount, "1000000", { "income-frequency": "" })).toEqual([]);
  });

  it("fails a frequency that isn't an option, as v1 fails one with no factor", () => {
    expect(check(amount, "1", { "income-frequency": "yearly" })).toEqual(
      failed("max"),
    );
  });
});

describe("isAllowedFileType", () => {
  it("allows a file by extension, as a dotted, dotless or MIME entry", () => {
    for (const types of [[".pdf"], ["pdf"], ["application/pdf"], ["PDF"]])
      expect(isAllowedFileType({ name: "doc.pdf" }, types), `${types}`).toBe(
        true,
      );
    expect(isAllowedFileType({ name: "DOC.PDF" }, ["pdf"])).toBe(true);
  });

  it("allows a file by its MIME type, verbatim", () => {
    expect(
      isAllowedFileType({ name: "logo", type: "image/png" }, ["image/png"]),
    ).toBe(true);
    expect(
      isAllowedFileType({ name: "logo", type: "IMAGE/PNG" }, ["image/png"]),
    ).toBe(true);
  });

  it("refuses a file whose extension and type are both outside the list", () => {
    expect(isAllowedFileType({ name: "virus.exe" }, [".pdf", ".jpg"])).toBe(
      false,
    );
    expect(isAllowedFileType({ name: "README", type: "" }, [".pdf"])).toBe(
      false,
    );
  });

  // application/octet-stream is a browser that couldn't type the file: only
  // the extension can allow it.
  it("lets application/octet-stream prove nothing", () => {
    const unverified = "application/octet-stream";
    expect(
      isAllowedFileType({ name: "scan", type: unverified }, [
        "application/pdf",
      ]),
    ).toBe(false);
    expect(
      isAllowedFileType({ name: "scan.pdf", type: unverified }, [
        "application/pdf",
      ]),
    ).toBe(true);
  });
});

describe("ported from rules/required.spec.ts", () => {
  const text = question("text", { required: REQUIRED });
  const repeated = question("text", { required: REQUIRED, repeat: { min: 1 } });

  it("passes a non-empty string", () => {
    expect(check(text, "hello")).toEqual([]);
  });

  it.each(["", "   ", null, undefined])("fails %j", (raw) => {
    expect(check(text, raw)).toEqual(required);
  });

  it("fails an empty array", () => {
    expect(check(repeated, [])).toEqual(required);
    expect(check(question("file", { required: REQUIRED }), [])).toEqual(
      required,
    );
  });

  it("passes a non-empty array", () => {
    expect(check(repeated, ["a"])).toEqual([]);
  });

  it("fails an array of blank strings (rows added but never typed into)", () => {
    expect(check(repeated, [""])).toEqual(required);
    expect(check(repeated, ["", "  "])).toEqual(required);
  });

  it("passes an array with at least one real entry among blanks", () => {
    expect(check(repeated, ["", "a"])).toEqual([]);
  });

  it("passes an array of files (v2: a file entry has a size, #106)", () => {
    const upload = question("file", { required: REQUIRED });
    expect(check(upload, [{ key: "k", name: "n", size: 1 }])).toEqual([]);
  });

  it("passes 0 (number zero is valid)", () => {
    expect(check(question("number", { required: REQUIRED }), 0)).toEqual([]);
  });

  it("passes false (boolean false is valid)", () => {
    expect(check(question("boolean", { required: REQUIRED }), false)).toEqual(
      [],
    );
  });

  it("uses the authored message (v2: every required has one)", () => {
    const named = { value: true, message: "Custom error" };
    expect(check(question("text", { required: named }), "")).toEqual([
      { ruleId: "required", message: "Custom error" },
    ]);
  });
});

describe("ported from rules/string.spec.ts", () => {
  const minLength = (value: number) =>
    ask("text", [rule("minLength", { value })]);
  const maxLength = (value: number) =>
    ask("text", [rule("maxLength", { value })]);
  const pattern = (source: string) =>
    ask("text", [rule("pattern", { pattern: source, flags: "u" })]);
  const email = ask("email", [rule("email")]);

  describe("minLength", () => {
    it("passes when length >= min", () => {
      expect(check(minLength(3), "hello")).toEqual([]);
    });

    it("fails when length < min", () => {
      expect(check(minLength(5), "hi")).toEqual(failed("minLength"));
    });

    it("coerces non-string value to string (v2: a number fails minLength)", () => {
      expect(
        check(ask("number", [rule("minLength", { value: 3 })]), 12345),
      ).toEqual(failed("minLength"));
    });

    it("coerces null and undefined to empty string (v2: Missing, so the rule doesn't run)", () => {
      expect(check(minLength(1), null)).toEqual([]);
      expect(check(minLength(1), undefined)).toEqual([]);
    });

    it("counts the text untrimmed, in code points, as v1's zod does", () => {
      expect(check(minLength(3), " a ")).toEqual([]);
      expect(check(maxLength(1), "😀")).toEqual([]);
      expect(check(maxLength(1), "😀😀")).toEqual(failed("maxLength"));
      // components/first-name's minLength 2, and job-interests' minLength 4.
      expect(check(minLength(2), "𠀋")).toEqual(failed("minLength"));
      expect(check(minLength(4), "😀😀")).toEqual(failed("minLength"));
    });
  });

  describe("maxLength", () => {
    it("passes when length <= max", () => {
      expect(check(maxLength(5), "hi")).toEqual([]);
    });

    it("fails when length > max", () => {
      expect(check(maxLength(3), "toolong")).toEqual(failed("maxLength"));
    });
  });

  describe("pattern", () => {
    it("passes when matches pattern", () => {
      expect(check(pattern("^[a-z0-9]+$"), "abc123")).toEqual([]);
    });

    it("fails when does not match pattern", () => {
      expect(check(pattern("^[a-z0-9]+$"), "ABC!")).toEqual(failed("pattern"));
    });

    it("compiles patterns in Unicode mode so \\p{L} works (#1843)", () => {
      expect(check(pattern("^\\p{L}+$"), "Владимир")).toEqual([]);
      expect(check(pattern("^\\p{L}+$"), "123")).toEqual(failed("pattern"));
    });

    it("uses the authored flags (v2: the converter writes u)", () => {
      const ignoreCase = ask("text", [
        rule("pattern", { pattern: "^bb\\d{5}$", flags: "iu" }),
      ]);
      expect(check(ignoreCase, "BB17004")).toEqual([]);
    });

    it("trims before testing so a stray space is not a validation error", () => {
      expect(check(pattern("^BB\\d{5}$"), " BB17004 ")).toEqual([]);
      expect(check(pattern("^BB\\d{5}$"), "BB17004\n")).toEqual([]);
      expect(check(pattern("^BB\\d{5}$"), "BB 17004")).toEqual(
        failed("pattern"),
      );
    });

    it("fails closed on an invalid, undefined or non-string pattern (v2: the contract refuses them)", () => {
      for (const source of ["[", undefined, 123])
        expect(
          v2.validationRuleSchema.safeParse({
            id: "pattern",
            type: "pattern",
            pattern: source,
            flags: "u",
            message: "Invalid format",
          }).success,
        ).toBe(false);
    });
  });

  describe("email", () => {
    it("passes a valid email", () => {
      expect(check(email, "user@example.com")).toEqual([]);
    });

    it("fails an invalid email", () => {
      for (const raw of ["not-an-email", "a@b", "a b@c.com", " a@b.com"])
        expect(check(email, raw), raw).toEqual(failed("email"));
    });
  });

  // contains and strictEquality: nothing uses them, so they don't convert
  // (validation.ts). A match with another answer is `equals`, below.

  describe("string rules over array values (per-element)", () => {
    const repeat = { repeat: { min: 1 } };
    const each = (r: v2.ValidationRule) => ask("text", [r], repeat);

    it("maxLength passes when every element is within the limit", () => {
      expect(
        check(each(rule("maxLength", { value: 3 })), ["ab", "cd"]),
      ).toEqual([]);
    });

    it("maxLength fails when any element exceeds the limit", () => {
      expect(
        check(each(rule("maxLength", { value: 3 })), ["ok", "toolong"]),
      ).toEqual(failed("maxLength"));
    });

    it("minLength fails when any element is too short, skipping empty entries", () => {
      expect(check(each(rule("minLength", { value: 5 })), ["", "hi"])).toEqual(
        failed("minLength"),
      );
    });

    it("minLength passes for an array of only empty strings (v2: Missing)", () => {
      expect(check(each(rule("minLength", { value: 5 })), ["", ""])).toEqual(
        [],
      );
    });

    it("pattern validates each element", () => {
      const ids = each(
        rule("pattern", { pattern: "^[A-Z]{2}\\d{5}$", flags: "u" }),
      );
      expect(check(ids, ["AB12345", "nope"])).toEqual(failed("pattern"));
      expect(check(ids, ["AB12345", "CD67890"])).toEqual([]);
    });

    it("email validates each element", () => {
      const emails = ask("email", [rule("email")], repeat);
      expect(check(emails, ["a@b.com", "nope"])).toEqual(failed("email"));
      expect(check(emails, ["a@b.com", "c@d.com"])).toEqual([]);
    });
  });
});

describe("ported from rules/phone.spec.ts", () => {
  const phone = ask("phone", [rule("phone")]);

  it("passes a local Barbados number in various formats", () => {
    for (const raw of [
      "246-418-1234",
      "4181234",
      "246 250 1234",
      "(246) 418-1234",
      "2464181234",
    ])
      expect(check(phone, raw), raw).toEqual([]);
  });

  it("accepts an international number when prefixed with +", () => {
    expect(check(phone, "+447911123456")).toEqual([]);
    expect(check(phone, "+14165550123")).toEqual([]);
  });

  it("rejects an out-of-range or malformed number", () => {
    for (const raw of ["abc", "1234567890", "246-555-0100", "123"])
      expect(check(phone, raw), raw).toEqual(failed("phone"));
  });

  it("validates each element of a multi-value field independently", () => {
    const phones = ask("phone", [rule("phone")], { repeat: { min: 1 } });
    expect(check(phones, ["246-418-1234", "4181234"])).toEqual([]);
    expect(check(phones, ["246-418-1234", ""])).toEqual([]);
    expect(check(phones, ["246-418-1234", "abc"])).toEqual(failed("phone"));
  });
});

describe("ported from rules/number.spec.ts", () => {
  const bounded = (
    type: "minimum" | "maximum",
    value: v2.Expression,
    inclusive?: boolean,
  ) => ask("number", [rule(type, { value, inclusive })]);

  it("min passes when value >= min, and fails when value < min", () => {
    expect(check(bounded("minimum", 5), 5)).toEqual([]);
    expect(check(bounded("minimum", 5), 3)).toEqual(failed("minimum"));
  });

  it("max passes when value <= max, and fails when value > max", () => {
    expect(check(bounded("maximum", 5), 5)).toEqual([]);
    expect(check(bounded("maximum", 5), 10)).toEqual(failed("maximum"));
  });

  describe("gt (v2: minimum, inclusive false)", () => {
    const gt = (value: v2.Expression) => bounded("minimum", value, false);

    it("passes when value > the bound, and fails when value <= it", () => {
      expect(check(gt(5), 6)).toEqual([]);
      expect(check(gt(5), 5)).toEqual(failed("minimum"));
    });

    it("uses the referenced answer", () => {
      expect(check(gt({ answer: "min-age" }), 10, { "min-age": 5 })).toEqual(
        [],
      );
    });

    // targetStepId: v2 ids are form-unique, so a reference names one answer.

    it("skips when the reference is missing", () => {
      expect(check(gt({ answer: "min-age" }), 1)).toEqual([]);
    });

    it("returns an error when the referenced value is non-numeric (v2: Invalid)", () => {
      expect(
        check(gt({ answer: "min-age" }), 10, { "min-age": "not-a-number" }),
      ).toEqual(failed("minimum"));
    });
  });

  describe("lt (v2: maximum, inclusive false)", () => {
    const lt = (value: v2.Expression) => bounded("maximum", value, false);

    it("passes when value < the bound, and fails when value >= it", () => {
      expect(check(lt(5), 4)).toEqual([]);
      expect(check(lt(5), 5)).toEqual(failed("maximum"));
      expect(check(lt(5), 10)).toEqual(failed("maximum"));
    });

    it("skips when the reference is missing", () => {
      expect(check(lt({ answer: "max-age" }), 100)).toEqual([]);
    });

    it("uses the referenced answer", () => {
      expect(check(lt({ answer: "max-age" }), 3, { "max-age": 5 })).toEqual([]);
      expect(check(lt({ answer: "max-age" }), 10, { "max-age": 5 })).toEqual(
        failed("maximum"),
      );
    });
  });

  describe("equal (v2: equals, typed)", () => {
    const equals = (kind: string, value: v2.Expression, fields: Fields = {}) =>
      ask(kind, [rule("equals", { value })], fields);

    it("passes when numbers are equal, and fails when they differ", () => {
      expect(check(equals("number", 42), 42)).toEqual([]);
      expect(check(equals("number", 42), 1)).toEqual(failed("equals"));
    });

    it("uses the referenced answer, and skips when it is missing", () => {
      expect(check(equals("number", { answer: "qty" }), 5, { qty: 5 })).toEqual(
        [],
      );
      expect(check(equals("number", { answer: "qty" }), 1)).toEqual([]);
    });

    it("passes for case-insensitive text equality (v2: typed, so it fails; the one radio's values match)", () => {
      expect(check(equals("text", "yes"), "Yes")).toEqual(failed("equals"));
      const radio = equals("choice", "yes", choice("single", "yes", "no"));
      expect(check(radio, "yes")).toEqual([]);
    });

    it("fails when text values differ", () => {
      expect(check(equals("text", "no"), "yes")).toEqual(failed("equals"));
    });

    it("matches a referenced text answer (v2: typed, so case counts)", () => {
      const country = equals("text", { answer: "country" });
      expect(check(country, "Barbados", { country: "Barbados" })).toEqual([]);
      expect(check(country, "Barbados", { country: "barbados" })).toEqual(
        failed("equals"),
      );
    });

    it("never equals a number and its text (v2: typed, #7)", () => {
      expect(check(equals("text", 5), "5")).toEqual(failed("equals"));
    });

    it("matches another checkbox's answer when the same options are selected", () => {
      const same = equals(
        "choice",
        { answer: "other-checks" },
        choice("multiple", "a", "b", "c"),
      );
      const others = { "other-checks": ["b", "a"] };
      expect(check(same, ["a", "b"], others)).toEqual([]);
      expect(check(same, ["a"], others)).toEqual(failed("equals"));
      expect(check(same, ["a", "c"], others)).toEqual(failed("equals"));
      const text = equals("text", { answer: "other-checks" });
      expect(check(text, "a", { "other-checks": ["a"] })).toEqual(
        failed("equals"),
      );
    });
  });

  // notEqual: nothing uses it, so it doesn't convert (validation.ts).
  // transform yearsSince and daysUntil: minAge, maxAge and dateAfter (#113).

  describe("scaleBy (v2: the bound divides by a lookup)", () => {
    const factors = { weekly: 4, "twice-a-month": 2, monthly: 1 };
    const scaled = (bound: v2.Expression, fallback: v2.Expression = 0) => ({
      op: "divide" as const,
      args: [
        bound,
        {
          op: "lookup" as const,
          args: [{ answer: "income-frequency" }] as [v2.Expression],
          entries: Object.entries(factors).map(([key, value]) => ({
            key,
            value,
          })),
          fallback,
        },
      ] as [v2.Expression, v2.Expression],
    });
    const at = (frequency: unknown) => ({ "income-frequency": frequency });

    it("max fails when the scaled value is over the bound (weekly × 4)", () => {
      expect(
        check(bounded("maximum", scaled(3000)), 1000, at("weekly")),
      ).toEqual(failed("maximum"));
    });

    it("max passes when the scaled value is within the bound (weekly × 4)", () => {
      expect(
        check(bounded("maximum", scaled(3000)), 700, at("weekly")),
      ).toEqual([]);
    });

    it("max applies the factor for the answer given", () => {
      const max = bounded("maximum", scaled(3000));
      expect(check(max, 2000, at("twice-a-month"))).toEqual(failed("maximum"));
      expect(check(max, 2000, at("monthly"))).toEqual([]);
    });

    it("min fails when the scaled value is under the bound, and passes at it", () => {
      const min = bounded("minimum", scaled(1000));
      expect(check(min, 200, at("weekly"))).toEqual(failed("minimum"));
      expect(check(min, 250, at("weekly"))).toEqual([]);
    });

    it("gt and lt compare the scaled value", () => {
      const gt = bounded("minimum", scaled(3000), false);
      expect(check(gt, 750, at("weekly"))).toEqual(failed("minimum"));
      expect(check(gt, 751, at("weekly"))).toEqual([]);
      const lt = bounded("maximum", scaled(3000), false);
      expect(check(lt, 750, at("weekly"))).toEqual(failed("maximum"));
      expect(check(lt, 749, at("weekly"))).toEqual([]);
    });

    // v2: [] isn't a radio's answer, so it is Invalid and fails, as below.
    it("is skipped when the referenced answer is empty or missing", () => {
      const max = bounded("maximum", scaled(-1));
      for (const frequency of ["", undefined, null, "  "])
        expect(check(max, 1_000_000, at(frequency))).toEqual([]);
    });

    it("fails when the referenced answer has no factor (v2: not an option, so Invalid)", () => {
      const max = bounded("maximum", scaled(1_000_000_000));
      for (const frequency of ["yearly", "__proto__", "constructor", []])
        expect(check(max, 1000, at(frequency))).toEqual(failed("maximum"));
    });

    it("fails on the fallback factor of 0 (÷ 0 is Invalid)", () => {
      const yearly = question(
        "choice",
        choice("single", "weekly", "twice-a-month", "monthly", "yearly"),
      );
      const max = bounded("maximum", scaled(1_000_000_000));
      const answer = (id: string) =>
        id === "income-frequency" ? parseAnswer(yearly, "yearly") : Missing;
      expect(
        validateQuestion(max, 1000, { answer, value: () => Missing }),
      ).toEqual(failed("maximum"));
    });

    it("leaves a rule with no scaleBy unscaled", () => {
      expect(check(bounded("maximum", 3000), 1000, at("weekly"))).toEqual([]);
    });
  });
});

describe("ported from rules/array.spec.ts", () => {
  const files = (type: string, value: number) =>
    ask("file", [rule(type, { value })]);
  const checks = (type: string, value: number) =>
    ask("choice", [rule(type, { value })], choice("multiple", "x", "y", "z"));

  it("minItems (v2: minFiles) passes when count >= min, and fails when count < min", () => {
    expect(check(files("minFiles", 2), [file("a"), file("b")])).toEqual([]);
    expect(check(files("minFiles", 2), [file("a")])).toEqual(
      failed("minFiles"),
    );
  });

  it("minItems treats a non-array as empty (v2: Missing, so required speaks)", () => {
    expect(check(files("minFiles", 1), null)).toEqual([]);
  });

  it("maxItems (v2: maxFiles) passes when count <= max, and fails when count > max", () => {
    expect(check(files("maxFiles", 3), [file("a"), file("b")])).toEqual([]);
    expect(
      check(files("maxFiles", 2), [file("a"), file("b"), file("c")]),
    ).toEqual(failed("maxFiles"));
  });

  it("minSelection (v2: minSelections) passes when selections >= min, and fails when fewer", () => {
    expect(check(checks("minSelections", 2), ["x", "y"])).toEqual([]);
    expect(check(checks("minSelections", 2), ["x"])).toEqual(
      failed("minSelections"),
    );
  });

  it("maxSelection (v2: maxSelections) passes when selections <= max, and fails when more", () => {
    expect(check(checks("maxSelections", 2), ["x"])).toEqual([]);
    expect(check(checks("maxSelections", 2), ["x", "y", "z"])).toEqual(
      failed("maxSelections"),
    );
  });

  it("counts a single choice as one selection", () => {
    const single = ask(
      "choice",
      [rule("minSelections", { value: 2 })],
      choice("single", "x"),
    );
    expect(check(single, "x")).toEqual(failed("minSelections"));
  });

  // radio: v1 skips it, so it is dropped (validation.ts).
});

describe("ported from rules/file.spec.ts", () => {
  const types = (...value: string[]) =>
    ask("file", [rule("fileTypes", { value })]);

  // A crafted submission can put anything in a file value (v2: Invalid).
  const MALFORMED_ENTRIES: unknown[] = [
    "x",
    {},
    null,
    { key: 1 },
    { name: 5, size: 1 },
    { name: "a.pdf" },
    { name: "a.pdf", size: "1" },
    { name: "a.pdf", size: 1, type: 5 },
  ];
  const invalid = [{ ruleId: "invalid", message: "Check your answer" }];

  describe("fileTypes", () => {
    it("passes when all files have allowed extension", () => {
      expect(
        check(types(".pdf", ".jpg"), [file("doc.pdf", 100, "application/pdf")]),
      ).toEqual([]);
    });

    it("passes when file mime type matches", () => {
      expect(
        check(types(".pdf", ".jpg"), [file("image.jpg", 100, ".jpg")]),
      ).toEqual([]);
    });

    it("fails when file extension not in allowed list", () => {
      expect(check(types(".pdf", ".jpg"), [file("virus.exe")])).toEqual(
        failed("fileTypes"),
      );
    });

    it("passes for empty file list (v2: Missing)", () => {
      expect(check(types(".pdf"), [])).toEqual([]);
    });

    it("returns null when config.value is not an array (v2: the contract refuses it)", () => {
      expect(
        v2.validationRuleSchema.safeParse({
          id: "fileTypes",
          type: "fileTypes",
          message: "Bad type",
        }).success,
      ).toBe(false);
    });

    it("returns an error when first file passes but second file fails", () => {
      expect(
        check(types(".pdf", ".jpg"), [file("ok.pdf"), file("bad.exe", 200)]),
      ).toEqual(failed("fileTypes"));
    });

    it("fails for a file with no extension and no matching mime type", () => {
      expect(check(types(".pdf", ".jpg"), [file("README")])).toEqual(
        failed("fileTypes"),
      );
      expect(check(types(".txt", ".md"), [file("Makefile", 50)])).toEqual(
        failed("fileTypes"),
      );
    });

    it("passes for a file with no extension when mime type matches allowed list", () => {
      expect(check(types(".pdf"), [file("README", 100, ".pdf")])).toEqual([]);
    });

    it.each(MALFORMED_ENTRIES)(
      "fails a malformed entry %j (v2: Invalid)",
      (entry) => {
        expect(check(types(".pdf"), [entry])).toEqual(invalid);
      },
    );

    it("handles non-array value gracefully (v2: Invalid)", () => {
      expect(check(types(".pdf"), "not-an-array")).toEqual(invalid);
    });

    it("accepts a dotless extension allowlist", () => {
      expect(check(types("pdf", "jpg"), [file("doc.pdf")])).toEqual([]);
    });

    it("accepts a MIME-type allowlist even when the file has no reported type", () => {
      expect(
        check(types("application/pdf"), [file("doc.pdf", 100, "")]),
      ).toEqual([]);
    });

    it("accepts a file by verbatim MIME type when it has no extension", () => {
      expect(
        check(types("image/png"), [file("logo", 100, "image/png")]),
      ).toEqual([]);
    });

    it("still rejects a disallowed file under a dotless allowlist", () => {
      expect(check(types("pdf"), [file("virus.exe")])).toEqual(
        failed("fileTypes"),
      );
    });

    describe("treats .jpg and .jpeg as the same type (#2708)", () => {
      const mimeList = ["application/pdf", "image/jpeg", "image/png"];

      it.each([
        ["photo.jpg", ""],
        ["photo.jpg", "application/octet-stream"],
        ["photo.JPG", undefined],
        ["photo.jpeg", ""],
      ])("accepts %s (type %j) under image/jpeg", (name, type) => {
        expect(isAllowedFileType({ name, type }, mimeList)).toBe(true);
        expect(check(types(...mimeList), [file(name, 100, type)])).toEqual([]);
      });

      it.each([[".jpg"], ["jpg"], [".jpeg"], ["jpeg"]])(
        "accepts both spellings when the list has %s",
        (entry) => {
          for (const name of ["photo.jpg", "photo.jpeg"])
            expect(isAllowedFileType({ name, type: "" }, [entry]), name).toBe(
              true,
            );
        },
      );

      it("still refuses a .jpg when no JPEG type is listed", () => {
        expect(
          isAllowedFileType({ name: "photo.jpg", type: "" }, [
            "application/pdf",
          ]),
        ).toBe(false);
      });
    });
  });

  describe("itemMaxSize (v2: maxFileSize, in MB of 1,048,576 bytes)", () => {
    const each = ask("file", [rule("maxFileSize", { value: 5, unit: "MB" })]);

    it("passes when all files are within size limit", () => {
      expect(check(each, [file("a.pdf", MB), file("b.pdf", 5 * MB)])).toEqual(
        [],
      );
    });

    it("fails when any file exceeds size limit", () => {
      expect(
        check(each, [file("a.pdf", MB), file("b.pdf", 5 * MB + 1)]),
      ).toEqual(failed("maxFileSize"));
    });

    it.each(MALFORMED_ENTRIES)(
      "fails a malformed entry %j (v2: Invalid)",
      (entry) => {
        expect(check(each, [entry])).toEqual(invalid);
      },
    );
  });

  describe("maxSize (v2: maxTotalFileSize, in MB of 1,048,576 bytes)", () => {
    const total = ask("file", [
      rule("maxTotalFileSize", { value: 20, unit: "MB" }),
    ]);

    it("passes when total size is within limit", () => {
      expect(
        check(total, [file("a.pdf", 10 * MB), file("b.pdf", 10 * MB)]),
      ).toEqual([]);
    });

    it("fails when total size exceeds limit", () => {
      expect(
        check(total, [file("a.pdf", 10 * MB), file("b.pdf", 10 * MB + 1)]),
      ).toEqual(failed("maxTotalFileSize"));
    });

    it.each(MALFORMED_ENTRIES)(
      "fails a malformed entry %j (v2: Invalid)",
      (entry) => {
        expect(check(total, [entry])).toEqual(invalid);
      },
    );
  });
});

describe("ported from index.spec.ts", () => {
  it("returns no errors when the question has no validations", () => {
    expect(check(question("text"), "Alice")).toEqual([]);
  });

  it("collects multiple rule errors for a single field", () => {
    const username = ask(
      "text",
      [rule("minLength", { value: 5 }), rule("maxLength", { value: 1 })],
      { required: REQUIRED },
    );
    expect(check(username, "ab")).toEqual(failed("minLength", "maxLength"));
  });

  it("skips all rules when field is empty and not required", () => {
    expect(check(ask("text", [rule("minLength", { value: 5 })]), "")).toEqual(
      [],
    );
  });

  it("runs minLength on a non-empty optional field", () => {
    const nickname = ask("text", [rule("minLength", { value: 5 })], {
      required: { value: false, message: "Enter it" },
    });
    expect(check(nickname, "ab")).toEqual(failed("minLength"));
  });

  it("treats number 0 as a valid value (not empty)", () => {
    expect(check(ask("number", [rule("minimum", { value: 0 })]), 0)).toEqual(
      [],
    );
  });

  it("treats empty checkbox array as empty (skips optional rules)", () => {
    const interests = ask(
      "choice",
      [rule("minSelections", { value: 1 })],
      choice("multiple", "a", "b"),
    );
    expect(check(interests, [])).toEqual([]);
  });

  it("validates checkbox minItems when field has values (v2: minSelections)", () => {
    const interests = ask("choice", [rule("minSelections", { value: 2 })], {
      ...choice("multiple", "a", "b"),
      required: REQUIRED,
    });
    expect(check(interests, ["a"])).toEqual(failed("minSelections"));
  });

  describe("cross-field (v2: equals another answer)", () => {
    const confirm = ask(
      "text",
      [rule("equals", { value: { answer: "email-address" } })],
      { required: REQUIRED },
    );

    it("fails when the answers differ, and passes when they match", () => {
      expect(
        check(confirm, "wrong", { "email-address": "ada@example.com" }),
      ).toEqual(failed("equals"));
      expect(
        check(confirm, "ada@example.com", {
          "email-address": "ada@example.com",
        }),
      ).toEqual([]);
    });

    it("skips the rule when the referenced answer is absent", () => {
      expect(check(confirm, "anything")).toEqual([]);
    });
  });

  // conditionalOn is logic (#109), and the contract refuses an unknown rule.
  it("refuses an unknown rule type", () => {
    expect(
      v2.validationRuleSchema.safeParse({
        id: "unknownRule",
        type: "unknownRule",
        value: "anything",
        message: "x",
      }).success,
    ).toBe(false);
  });

  describe("same-step cross-field", () => {
    const salary = ask(
      "number",
      [
        rule("minimum", {
          value: { answer: "minimum-wage" },
          inclusive: false,
        }),
      ],
      { required: REQUIRED },
    );

    it("passes, or fails, against the referenced answer", () => {
      expect(check(salary, 85000, { "minimum-wage": 40000 })).toEqual([]);
      expect(check(salary, 30000, { "minimum-wage": 40000 })).toEqual(
        failed("minimum"),
      );
    });
  });

  // #3636: a monthly limit checked against an amount paid at a chosen frequency.
  describe("scaleBy", () => {
    const lookup = {
      op: "lookup",
      args: [{ answer: "income-frequency" }],
      entries: [
        { key: "weekly", value: 4 },
        { key: "twice-a-month", value: 2 },
        { key: "monthly", value: 1 },
      ],
      fallback: 0,
    };
    const income = (bound: unknown) =>
      ask("number", [
        rule("maximum", { value: { op: "divide", args: [bound, lookup] } }),
      ]);

    it("resolves the frequency for each repeatable entry from that entry's answers", () => {
      const entry = (frequency: string) =>
        entryOf({ "income-frequency": frequency });
      expect(
        check(income(3000), 1000, {}, { entry: entry("monthly") }),
      ).toEqual([]);
      expect(check(income(3000), 1000, {}, { entry: entry("weekly") })).toEqual(
        failed("maximum"),
      );
    });

    it("keeps the bound reference separate from the scale reference", () => {
      expect(
        check(income({ answer: "income-limit" }), 1000, {
          "income-frequency": "weekly",
          "income-limit": 3999,
        }),
      ).toEqual(failed("maximum"));
      expect(
        check(income({ answer: "income-limit" }), 999, {
          "income-frequency": "weekly",
          "income-limit": 3999,
        }),
      ).toEqual([]);
    });
  });
});
