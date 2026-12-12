import { v2 } from "@govtech-bb/form-types";
import {
  type DateInput,
  type DatePart,
  type ExpressionContext,
  Missing,
  type RichTextContext,
  type RuleError,
  isAllowedFileType,
  parseAnswer,
  readDateInput,
  resolveRichText,
  segmentsToText,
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
  "start-date": question("date"),
  "end-date": question("date"),
  "course-start": question("date"),
  "redirection-start-date": question("date"),
  "event-from": question("date"),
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

// Every rule type: tsc fails this table if one is left out.
const CASES: Record<
  v2.ValidationRule["type"],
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
  dateBefore: {
    kind: "date",
    rule: { value: { context: "today" } },
    pass: TODAY,
    fail: "2026-10-05",
  },
  dateAfter: {
    kind: "date",
    rule: { value: { context: "today" } },
    pass: TODAY,
    fail: "2026-10-03",
  },
  dateIn: {
    kind: "date",
    rule: { value: ["2026-12-25", "2026-12-26"] },
    pass: "2026-12-26",
    fail: "2026-12-24",
  },
  // 18 on 4 October 2026, and 16 on the same day.
  minAge: {
    kind: "date",
    rule: { value: 18 },
    pass: "2008-10-04",
    fail: "2008-10-05",
  },
  maxAge: {
    kind: "date",
    rule: { value: 15 },
    pass: "2010-10-05",
    fail: "2010-10-04",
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

  it("asks for a whole number when the number question has an integer rule (owner decision on #112)", () => {
    expect(check(ask("number", [rule("integer")]), ".5")).toEqual([
      { ruleId: "invalid", message: "Enter a whole number, like 9" },
    ]);
    expect(
      check(ask("number", [rule("maxDecimalPlaces", { value: 0 })]), ".5"),
    ).toEqual([{ ruleId: "invalid", message: INVALID_NUMBER }]);
  });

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

  // The start year shows its own error (owner decision on #287).
  it("skips the rule when the answer it names can't be read", () => {
    expect(check(end, "2020", { "start-year": "abc" })).toEqual([]);
    expect(check(end, "2020", { "start-year": "1e3" })).toEqual([]);
  });

  it("skips the rule when a blank answer it reads leaves the bound Invalid", () => {
    const either = ask("number", [
      rule("maximum", {
        value: {
          op: "coalesce",
          args: [{ answer: "start-year" }, { op: "divide", args: [1, 0] }],
        },
      }),
    ]);
    expect(check(either, "1", { "start-year": " " })).toEqual([]);
  });

  it("fails the rule when another bound is Invalid, or not a number", () => {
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

  // v1 fails it; the frequency shows its own error (owner decision on #287).
  it("skips the limit on a frequency that isn't an option", () => {
    expect(check(amount, "1", { "income-frequency": "yearly" })).toEqual([]);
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

    it("skips when the referenced value is non-numeric (v2: Invalid, which shows its own error; #287)", () => {
      expect(
        check(gt({ answer: "min-age" }), 10, { "min-age": "not-a-number" }),
      ).toEqual([]);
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
  // transform yearsSince and daysUntil: minAge, maxAge and dateAfter, under
  // "ported from rules/number.spec.ts's transforms" below.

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

    // v2: [] isn't a radio's answer, so it is Invalid and skips, as below.
    it("is skipped when the referenced answer is empty or missing", () => {
      const max = bounded("maximum", scaled(-1));
      for (const frequency of ["", undefined, null, "  "])
        expect(check(max, 1_000_000, at(frequency))).toEqual([]);
    });

    // A crafted request only: the answer shows its own error (#287).
    it("skips when the referenced answer has no factor (v2: not an option, so Invalid)", () => {
      const max = bounded("maximum", scaled(1_000_000_000));
      for (const frequency of ["yearly", "__proto__", "constructor", []])
        expect(check(max, 1000, at(frequency))).toEqual([]);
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

/*
 * Dates (#113). v1's verdicts, with today pinned to 2026-10-04 where v1 read
 * the clock in America/Barbados. The browser runs readDateInput on the boxes
 * and validateQuestion on the ISO date it returns; the API runs
 * validateQuestion on the ISO date it gets (#7).
 */

// What the applicant reads. These labels and messages are plain text.
const plain = (message: v2.RichText) =>
  typeof message === "string" ? message : message.join("");
const said = (errors: RuleError[]) =>
  errors.map(({ ruleId, message }) => ({ ruleId, message: plain(message) }));
const fails = (ruleId: string, message: string) => [{ ruleId, message }];

const DATE_OF_BIRTH = question("date", {
  label: "Date of birth",
  required: { value: true, message: "Enter date of birth" },
});
const dob = (rules: v2.ValidationRule[]) =>
  ({ ...DATE_OF_BIRTH, validation: rules }) as v2.Question;
// A date question for these tests, labelled "Date".
const date = (...rules: v2.ValidationRule[]) =>
  ask("date", rules, { label: "Date" });

// The boxes as typed; one left out is blank.
const boxes = (day?: string, month?: string, year?: string): DateInput => ({
  day,
  month,
  year,
});
// readDateInput, its message as the applicant reads it.
const read = (input: DateInput, q = DATE_OF_BIRTH) => {
  const result = readDateInput(q, input);
  return typeof result === "object"
    ? { ...result, message: plain(result.message) }
    : result;
};
// The browser's turn: the input check, then the rules on its ISO date.
const typeIn = (q: v2.Question, input: DateInput, others: Fields = {}) => {
  const value = readDateInput(q, input);
  if (typeof value === "object") return said([value]);
  return said(check(q, value === Missing ? undefined : value, others));
};

const today = { context: "today" } as const;
// v1's rules on today, by their v1 keys (validation.ts's table).
const past = (message = "past failed") =>
  rule("dateBefore", { value: today, inclusive: false, message }, "past");
const pastOrToday = rule("dateBefore", { value: today }, "pastOrToday");
const future = rule("dateAfter", { value: today, inclusive: false }, "future");
const futureOrToday = rule("dateAfter", { value: today }, "futureOrToday");

describe("dates", () => {
  it("returns at most one error: the first failing rule, in list order", () => {
    const rules = [rule("dateBefore", { value: "2020-01-01" }), pastOrToday];
    expect(check(date(...rules), "2030-01-01")).toEqual(failed("dateBefore"));
    expect(check(date(...[...rules].reverse()), "2030-01-01")).toEqual(
      failed("pastOrToday"),
    );
  });

  it("runs each rule on each entry of a repeat, still showing one error", () => {
    const repeated = ask("date", [pastOrToday, past()], { repeat: { min: 1 } });
    expect(check(repeated, ["2020-01-01", "2021-01-01"])).toEqual([]);
    expect(check(repeated, ["2020-01-01", "2030-01-01"])).toEqual(
      failed("pastOrToday"),
    );
  });

  // v1 checked the boxes the browser sent; v2's API gets the ISO date (#7).
  it("applies the 1900 floor to the date the API gets, before any rule", () => {
    const floor = fails("invalid", "Year must be 1900 or later");
    expect(said(check(dob([past()]), "1899-12-31"))).toEqual(floor);
    expect(said(check(dob([past()]), "0090-06-05"))).toEqual(floor);
    expect(check(dob([past()]), "1900-01-01")).toEqual([]);
    const repeated = ask("date", [], { repeat: { min: 1 } });
    expect(said(check(repeated, ["1990-01-01", "1899-01-01"]))).toEqual(floor);
  });

  it("fails a date the API can't read as a real date, naming the label as logic leaves it", () => {
    expect(said(check(DATE_OF_BIRTH, "2023-02-29"))).toEqual(
      fails("invalid", "Date of birth must be a real date"),
    );
    const relabelled = { ...DATE_OF_BIRTH, label: "Child's date of birth" };
    expect(said(check(relabelled as v2.Question, "05/06/1990"))).toEqual(
      fails("invalid", "Child's date of birth must be a real date"),
    );
  });

  it("keeps a label's references and marks in its messages, and a link's text alone", () => {
    const label: v2.RichText = [
      { text: "When did ", marks: ["bold"] },
      { answer: "child-name" },
      " start? ",
      { link: "https://alpha.gov.bb/terms", content: "See terms" },
      { link: "https://alpha.gov.bb/help", content: [{ text: " or help" }] },
    ];
    const q = { ...DATE_OF_BIRTH, label } as v2.Question;
    const sentence = [
      { text: "When did ", marks: ["bold"] },
      { answer: "child-name" },
      " start? ",
      "See terms",
      { text: " or help" },
    ];
    expect(readDateInput(q, boxes("5"))).toEqual({
      ruleId: "incomplete",
      message: [...sentence, " must include a month and year"],
      parts: ["month", "year"],
    });
    expect(check(q, "2023-02-29")).toEqual([
      { ruleId: "invalid", message: [...sentence, " must be a real date"] },
    ]);
  });

  it("fails a rule whose bound isn't a date, and skips one whose bound is Missing", () => {
    // As strings, "2026-10-04" is before "Barbados" and not after it.
    for (const type of ["dateBefore", "dateAfter"]) {
      const byName = date(rule(type, { value: { answer: "country" } }));
      expect(check(byName, "2026-10-04", { country: "Barbados" })).toEqual(
        failed(type),
      );
      expect(check(byName, "2026-10-04")).toEqual([]);
    }
  });

  it("fails a date rule on a value that isn't a date: no converted rule meets one", () => {
    expect(check(ask("text", [pastOrToday]), "2020-01-01x")).toEqual(
      failed("pastOrToday"),
    );
  });
});

describe("ported from validate-date.spec.ts", () => {
  const incomplete = (message: string, parts: DatePart[]) => ({
    ruleId: "incomplete",
    message,
    parts,
  });
  const invalid = (message: string, parts: DatePart[]) => ({
    ruleId: "invalid",
    message,
    parts,
  });
  const REAL = "Date of birth must be a real date";
  const ALL: DatePart[] = ["day", "month", "year"];

  describe("priority 1 — missing or incomplete", () => {
    it("returns 'Enter [label]' when nothing is entered and the field is required (v2: Missing, then required's message, which the converter writes, E5)", () => {
      expect(read({})).toBe(Missing);
      expect(typeIn(DATE_OF_BIRTH, {})).toEqual(
        fails("required", "Enter date of birth"),
      );
    });

    it("treats an all-empty parts object as nothing entered", () => {
      expect(read({})).toBe(Missing);
    });

    it("treats empty-string parts as nothing entered", () => {
      expect(read(boxes("", "", ""))).toBe(Missing);
    });

    it("keeps an acronym label's casing in the 'Enter' message, and honours a configured required error (v2: required's message, written by the converter, E5)", () => {
      for (const message of ["Enter NIS registration date", "Custom required"])
        expect(
          typeIn(question("date", { required: { value: true, message } }), {}),
        ).toEqual(fails("required", message));
    });

    it("returns null when empty and not required", () => {
      expect(typeIn(date(past()), {})).toEqual([]);
      expect(typeIn(date(past()), boxes("", "", ""))).toEqual([]);
    });

    it("names the single missing part and highlights it", () => {
      expect(read(boxes("5", undefined, "1990"))).toEqual(
        incomplete("Date of birth must include a month", ["month"]),
      );
    });

    it("names two missing parts and highlights both", () => {
      expect(read(boxes(undefined, undefined, "1990"))).toEqual(
        incomplete("Date of birth must include a day and month", [
          "day",
          "month",
        ]),
      );
    });

    it("flags incomplete dates even when the field is not required", () => {
      expect(read(boxes("5"), date(past()))).toEqual(
        incomplete("Date must include a month and year", ["month", "year"]),
      );
    });

    it("requires 4 numbers in the year", () => {
      expect(read(boxes("5", "6", "90"))).toEqual(
        incomplete("Year must include 4 numbers", ["year"]),
      );
    });

    // "validates numeric parts identically to string parts": v2's boxes hold
    // text only, as the browser has stored them since #815 (ADR 0076).

    it.each(["925", "12345"])("rejects the year %s", (year) => {
      expect(read(boxes("5", "6", year))).toEqual(
        incomplete("Year must include 4 numbers", ["year"]),
      );
    });

    // v1's asPart: Number() of the text, and not a number is blank.
    it("reads each box as v1 did: a letter is blank, a space is 0 (v2: the same)", () => {
      expect(read(boxes("x", "6", "1990"))).toEqual(
        incomplete("Date of birth must include a day", ["day"]),
      );
      expect(read(boxes(" ", "6", "1990"))).toEqual(invalid(REAL, ["day"]));
      expect(read(boxes("5", "6", " 1990"))).toEqual(
        incomplete("Year must include 4 numbers", ["year"]),
      );
    });
  });

  describe("priority 2 — information that cannot be correct", () => {
    it.each(["1899", "1800", "0090"])(
      "rejects the implausible year %s with the year bound message",
      (year) => {
        expect(read(boxes("5", "6", year))).toEqual(
          invalid("Year must be 1900 or later", ["year"]),
        );
      },
    );

    it("rejects an impossible month and highlights the month field", () => {
      expect(read(boxes("5", "13", "1990"))).toEqual(invalid(REAL, ["month"]));
      expect(read(boxes("5", "0", "1990"))).toEqual(invalid(REAL, ["month"]));
    });

    it("rejects an impossible day for the month and highlights the day field", () => {
      expect(read(boxes("31", "2", "1990"))).toEqual(invalid(REAL, ["day"]));
      expect(read(boxes("0", "2", "1990"))).toEqual(invalid(REAL, ["day"]));
      expect(read(boxes("31", "4", "1990"))).toEqual(invalid(REAL, ["day"]));
      expect(read(boxes("31", "13", "1990"))).toEqual(invalid(REAL, ["month"]));
    });

    it("accepts 29 February in a leap year (v2: as its ISO date)", () => {
      expect(read(boxes("29", "2", "2024"))).toBe("2024-02-29");
      expect(read(boxes("29", "2", "2000"))).toBe("2000-02-29");
    });

    it("accepts a valid date whose parts carry leading zeros (v2: as its ISO date)", () => {
      expect(read(boxes("09", "06", "1990"))).toBe("1990-06-09");
      expect(read(boxes("9", "6", "1990"))).toBe("1990-06-09");
      expect(read(boxes("009", "006", "1990"))).toBe("1990-06-09");
    });

    it("rejects 29 February in a non-leap year", () => {
      expect(read(boxes("29", "2", "2023"))).toEqual(invalid(REAL, ["day"]));
      expect(read(boxes("29", "2", "1900"))).toEqual(invalid(REAL, ["day"]));
    });

    it("highlights the whole input when more than one part is impossible", () => {
      expect(read(boxes("32", "13", "1990"))).toEqual(invalid(REAL, ALL));
      expect(read(boxes("0", "0", "1990"))).toEqual(invalid(REAL, ALL));
    });

    it("takes priority over configured rules (v2: on a date the rule fails too)", () => {
      expect(typeIn(dob([past()]), boxes("31", "2", "9000"))).toEqual(
        fails("invalid", REAL),
      );
    });
  });

  describe("priority 3 — configured rules (v2: each rule's message, which the converter writes in v1's wording, E5)", () => {
    const named = (r: v2.ValidationRule, message: string) =>
      ({ ...r, message }) as v2.ValidationRule;

    it.each([
      ["past", past(), "Date of birth must be in the past", "9000"],
      [
        "pastOrToday",
        pastOrToday,
        "Date of birth must be today or in the past",
        "9000",
      ],
      ["future", future, "Date of birth must be in the future", "2000"],
      [
        "futureOrToday",
        futureOrToday,
        "Date of birth must be today or in the future",
        "2000",
      ],
    ] as const)("uses %s's wording", (_, r, message, year) => {
      expect(typeIn(dob([named(r, message)]), boxes("1", "1", year))).toEqual(
        fails(r.id, message),
      );
    });

    it("formats a literal threshold date in comparison messages (v2: an ISO bound, and the sentence as v1 shows it)", () => {
      const after = named(
        rule("dateAfter", { value: "2017-09-01", inclusive: false }, "after"),
        "Date of birth must be after 1 September 2017",
      );
      expect(typeIn(dob([after]), boxes("1", "1", "2017"))).toEqual(
        fails("after", "Date of birth must be after 1 September 2017"),
      );
      const onOrAfter = named(
        rule("dateAfter", { value: "2017-09-01" }, "onOrAfter"),
        "Date of birth must be the same as or after 1 September 2017",
      );
      expect(typeIn(dob([onOrAfter]), boxes("1", "1", "2017"))).toEqual(
        fails(
          "onOrAfter",
          "Date of birth must be the same as or after 1 September 2017",
        ),
      );
      const onOrBefore = named(
        rule("dateBefore", { value: "2017-08-31" }, "onOrBefore"),
        "Date of birth must be the same as or before 31 August 2017",
      );
      expect(typeIn(dob([onOrBefore]), boxes("1", "1", "2020"))).toEqual(
        fails(
          "onOrBefore",
          "Date of birth must be the same as or before 31 August 2017",
        ),
      );
    });

    it("uses 'before' wording with a formatted referenced date (v2: the message references the answer, validation.ts note 1)", () => {
      const before = rule(
        "dateBefore",
        {
          value: { answer: "course-start" },
          inclusive: false,
          message: [
            "Date of birth must be before ",
            {
              answer: "course-start",
              format: { type: "date", style: "long" },
            },
          ],
        },
        "before",
      );
      const others = { "course-start": "2017-09-01" };
      const [error] = check(dob([before]), "2020-01-01", others);
      const context: RichTextContext = {
        answer: resolve(others),
        value: () => Missing,
        question: () => DATE_OF_BIRTH,
      };
      expect(error?.ruleId).toBe("before");
      expect(
        segmentsToText(resolveRichText(error?.message ?? "", context)),
      ).toBe("Date of birth must be before 1 September 2017");
    });

    it("prefers a configured error string over the default wording (v2: every rule has its message)", () => {
      expect(
        typeIn(dob([past("Custom past message")]), boxes("1", "1", "9000")),
      ).toEqual(fails("past", "Custom past message"));
    });

    it("skips comparison rules whose reference is missing", () => {
      const after = rule("dateAfter", { value: { answer: "other-date" } });
      expect(typeIn(dob([after]), boxes("1", "1", "2020"))).toEqual([]);
    });

    it("returns null for a valid date", () => {
      expect(typeIn(dob([past()]), boxes("5", "6", "1990"))).toEqual([]);
    });
  });

  describe("legacy string values (v2: the answer is an ISO date, #7)", () => {
    it("validates ISO string dates against configured rules", () => {
      expect(check(dob([past()]), "1990-06-05")).toEqual([]);
      expect(check(dob([past()]), "9000-01-01")).toEqual(failed("past"));
    });

    it("rejects an unparseable string as not a real date (v2: Invalid, with no boxes to highlight)", () => {
      expect(said(check(DATE_OF_BIRTH, "not-a-date"))).toEqual(
        fails("invalid", REAL),
      );
    });
  });

  // helpers: isDateValidationError has no v2 counterpart, as
  // `DateInputError` is a type. isCompleteDateValue is readDateInput giving
  // an ISO date, below. formatDateValue is rich text's date format (#114),
  // above.
  describe("helpers", () => {
    it("isCompleteDateValue accepts both string and numeric { day, month, year } (v2: readDateInput gives an ISO date only when complete)", () => {
      expect(read(boxes("5", "6", "1990"))).toBe("1990-06-05");
      expect(read(boxes("09", "06", "2024"))).toBe("2024-06-09");
      expect(typeof read(boxes("5", "6"))).toBe("object");
      expect(typeof read(boxes("", "6", "1990"))).toBe("object");
    });
  });
});

describe("ported from rules/date.spec.ts", () => {
  const PAST = "2000-01-01";
  const FUTURE = "2099-12-31";

  describe("parseDate — DateValue object format (v2: readDateInput reads the boxes, catching what the runner failed, as validateDateField did first)", () => {
    it("parses a valid DateValue object with string parts", () => {
      expect(typeIn(date(past()), boxes("1", "1", "2000"))).toEqual([]);
    });

    it("parses string parts that carry leading zeros", () => {
      expect(typeIn(date(past()), boxes("01", "01", "2000"))).toEqual([]);
    });

    // "still parses numeric parts": v2's boxes are text (#815).

    it.each([
      [boxes("0", "1", "2000"), "invalid"],
      [boxes("1", "0", "2000"), "invalid"],
      [boxes("1", "1", "0"), "incomplete"],
      [boxes("", "1", "2000"), "incomplete"],
      [boxes("31", "2", "2020"), "invalid"],
    ])("returns an error for %j (v2: the input's)", (input, ruleId) => {
      expect(typeIn(date(past()), input)[0]?.ruleId).toBe(ruleId);
    });

    it("returns error for non-string non-object value (v2: Invalid)", () => {
      expect(said(check(date(past()), 12345))).toEqual(
        fails("invalid", "Date must be a real date"),
      );
    });

    it("returns error for null value (v2: Missing, so the rule doesn't run, as validateDateField never ran it)", () => {
      expect(check(date(past()), null)).toEqual([]);
    });
  });

  describe("past (dateBefore today, inclusive false)", () => {
    it("passes for a past date", () => {
      expect(check(date(past()), PAST)).toEqual([]);
    });

    it("fails for a future date", () => {
      expect(check(date(past()), FUTURE)).toEqual(failed("past"));
    });

    it("fails for today", () => {
      expect(check(date(past()), TODAY)).toEqual(failed("past"));
    });

    it("uses custom error", () => {
      expect(check(date(past("Past only")), FUTURE)).toEqual([
        { ruleId: "past", message: "Past only" },
      ]);
    });

    it('fails for invalid date string (v2: Invalid, "must be a real date")', () => {
      expect(said(check(date(past()), "not-a-date"))).toEqual(
        fails("invalid", "Date must be a real date"),
      );
    });
  });

  describe("pastOrToday (dateBefore today)", () => {
    it("passes for a past date and for today", () => {
      expect(check(date(pastOrToday), PAST)).toEqual([]);
      expect(check(date(pastOrToday), TODAY)).toEqual([]);
    });

    it("fails for a future date", () => {
      expect(check(date(pastOrToday), FUTURE)).toEqual(failed("pastOrToday"));
    });
  });

  describe("future (dateAfter today, inclusive false)", () => {
    it("passes for a future date", () => {
      expect(check(date(future), FUTURE)).toEqual([]);
    });

    it("fails for a past date and for today", () => {
      expect(check(date(future), PAST)).toEqual(failed("future"));
      expect(check(date(future), TODAY)).toEqual(failed("future"));
    });
  });

  describe("futureOrToday (dateAfter today)", () => {
    it("passes for a future date and for today", () => {
      expect(check(date(futureOrToday), FUTURE)).toEqual([]);
      expect(check(date(futureOrToday), TODAY)).toEqual([]);
    });

    it("fails for a past date", () => {
      expect(check(date(futureOrToday), PAST)).toEqual(failed("futureOrToday"));
    });
  });

  describe("today() timezone — Barbados vs UTC evening window (#1825) (v2: today unpinned, in the form's time zone, E3)", () => {
    // 2026-07-01T02:00Z is 2026-06-30 22:00 in America/Barbados (UTC-4).
    beforeEach(() => {
      vi.useFakeTimers({
        now: new Date("2026-07-01T02:00:00Z"),
        toFake: ["Date"],
      });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const now = (q: v2.Question, raw: string) =>
      check(q, raw, {}, { today: undefined });

    it("treats the Barbados calendar date as today, not the UTC date", () => {
      expect(now(date(futureOrToday), "2026-06-30")).toEqual([]);
      expect(now(date(past()), "2026-06-30")).toEqual(failed("past"));
    });

    it("treats the UTC-ahead date as the future", () => {
      expect(now(date(future), "2026-07-01")).toEqual([]);
      expect(now(date(pastOrToday), "2026-07-01")).toEqual(
        failed("pastOrToday"),
      );
    });
  });

  // v2: a reference is the answer's form-unique id (#64), so targetStepId
  // goes, and "flat fallback" and "scoped to targetStepId" are one case.
  const START = { answer: "start-date" };
  const END = { answer: "end-date" };

  describe("after (dateAfter, inclusive false)", () => {
    const after = (value: v2.Expression) =>
      date(rule("dateAfter", { value, inclusive: false }, "after"));

    it("passes when date is after reference value", () => {
      expect(check(after("2020-01-01"), "2020-06-01")).toEqual([]);
    });

    it("fails when date equals reference value", () => {
      expect(check(after("2020-01-01"), "2020-01-01")).toEqual(failed("after"));
    });

    it("uses referenced field", () => {
      const others = { "start-date": "2020-01-01" };
      expect(check(after(START), "2020-06-01", others)).toEqual([]);
      expect(check(after(START), "2020-01-01", others)).toEqual(
        failed("after"),
      );
    });

    it("skips when reference field is missing", () => {
      expect(check(after(START), "2020-01-01", {})).toEqual([]);
    });

    // Only a crafted request sends one: the browser sends ISO dates.
    it("skips when the referenced field can't be read as a date (v2: Invalid, which shows its own error; #287)", () => {
      expect(
        check(after(START), "2020-06-01", { "start-date": "not-a-date" }),
      ).toEqual([]);
    });
  });

  describe("before (dateBefore, inclusive false)", () => {
    const before = (value: v2.Expression) =>
      date(rule("dateBefore", { value, inclusive: false }, "before"));

    it("passes when date is before reference value", () => {
      expect(check(before("2020-06-01"), "2020-01-01")).toEqual([]);
    });

    it("fails when date equals reference value", () => {
      expect(check(before("2020-06-01"), "2020-06-01")).toEqual(
        failed("before"),
      );
    });

    it("skips when reference field is missing", () => {
      expect(check(before(END), "2020-06-01", {})).toEqual([]);
    });

    it("uses referenced field, and fails when date is after it", () => {
      const others = { "end-date": "2020-06-01" };
      expect(check(before(END), "2020-01-01", others)).toEqual([]);
      expect(check(before(END), "2020-12-01", others)).toEqual(
        failed("before"),
      );
    });
  });

  describe("onOrAfter (dateAfter)", () => {
    const onOrAfter = (value: v2.Expression) =>
      date(rule("dateAfter", { value }, "onOrAfter"));

    it("passes when date equals or is after reference", () => {
      expect(check(onOrAfter("2020-01-01"), "2020-01-01")).toEqual([]);
      expect(check(onOrAfter("2020-01-01"), "2020-06-01")).toEqual([]);
    });

    it("fails when date is before reference", () => {
      expect(check(onOrAfter("2020-01-01"), "2019-12-31")).toEqual(
        failed("onOrAfter"),
      );
    });

    it("skips when reference field is missing", () => {
      expect(check(onOrAfter(START), "2019-01-01", {})).toEqual([]);
    });

    it("uses referenced field, and fails when date is before it", () => {
      const others = { "start-date": "2020-01-01" };
      expect(check(onOrAfter(START), "2020-06-01", others)).toEqual([]);
      expect(check(onOrAfter(START), "2019-12-31", others)).toEqual(
        failed("onOrAfter"),
      );
    });
  });

  describe("onOrBefore (dateBefore)", () => {
    const onOrBefore = (value: v2.Expression) =>
      date(rule("dateBefore", { value }, "onOrBefore"));

    it("passes when date equals or is before reference", () => {
      expect(check(onOrBefore("2020-01-01"), "2020-01-01")).toEqual([]);
      expect(check(onOrBefore("2020-01-01"), "2019-12-31")).toEqual([]);
    });

    it("fails when date is after reference", () => {
      expect(check(onOrBefore("2020-01-01"), "2020-06-01")).toEqual(
        failed("onOrBefore"),
      );
    });
  });

  describe("offsetMonths — reference + N months bound (v2: addMonths in the bound, D7)", () => {
    const plus = (value: v2.Expression, months: number) => ({
      op: "addMonths" as const,
      args: [value, months] as [v2.Expression, v2.Expression],
    });
    const onOrBefore = (value: v2.Expression) =>
      date(rule("dateBefore", { value }, "onOrBefore"));

    it("onOrBefore passes when date equals or is before reference + offsetMonths, and fails past it", () => {
      const limit = onOrBefore(plus("2020-01-10", 6));
      expect(check(limit, "2020-07-10")).toEqual([]);
      expect(check(limit, "2020-05-01")).toEqual([]);
      expect(check(limit, "2020-07-11")).toEqual(failed("onOrBefore"));
    });

    it("applies offsetMonths to a resolved reference field", () => {
      const limit = onOrBefore(plus(START, 6));
      const others = { "start-date": "2020-01-10" };
      expect(check(limit, "2020-07-10", others)).toEqual([]);
      expect(check(limit, "2020-07-11", others)).toEqual(failed("onOrBefore"));
    });

    it("clamps to the last day when the target month is shorter", () => {
      const limit = onOrBefore(plus("2020-08-31", 6));
      expect(check(limit, "2021-02-28")).toEqual([]);
      expect(check(limit, "2021-03-01")).toEqual(failed("onOrBefore"));
    });

    it("also shifts the bound for the after runner", () => {
      const after = date(
        rule(
          "dateAfter",
          { value: plus("2020-01-01", 1), inclusive: false },
          "after",
        ),
      );
      expect(check(after, "2020-02-02")).toEqual([]);
      expect(check(after, "2020-02-01")).toEqual(failed("after"));
    });

    // Only a crafted request sends one (owner decision on #287).
    it("skips when the reference can't be read as a date", () => {
      const limit = onOrBefore(plus(START, 6));
      const others = { "start-date": "not-a-date" };
      expect(check(limit, "2020-07-11", others)).toEqual([]);
    });

    it("leaves the bound unchanged when offsetMonths is absent", () => {
      expect(check(onOrBefore("2020-01-01"), "2020-01-01")).toEqual([]);
    });
  });

  // v2: a literal bound is an ISO date. The schema refuses anything else,
  // and the converter writes ISO.
  describe("parseDate — DD/MM/YYYY literal thresholds (#633) (v2: refused, a literal bound is ISO)", () => {
    const parses = (value: string) =>
      v2.validationRuleSchema.safeParse({
        id: "after",
        type: "dateAfter",
        value,
        message: "after failed",
      }).success;

    it("parses ISO (YYYY-MM-DD) thresholds", () => {
      expect(parses("2020-12-31")).toBe(true);
    });

    it.each([
      "31/12/2020",
      "01/02/2020",
      "1/2/2020",
      "31/12",
      "1/2/3/4",
      "aa/bb/cccc",
      "0x10/01/2020",
      "12.5/6/2020",
      " 5 /6/2020",
      "1/2/3",
      "31/02/2020",
      "32/01/2020",
      "31/13/2020",
      "00/00/0000",
      "2020",
    ])("refuses the threshold %j", (value) => {
      expect(parses(value)).toBe(false);
    });
  });

  // v2: minYear and maxYear on a date are a literal date bound.
  describe("minYear and maxYear on a date (dateAfter n-01-01, dateBefore n-12-31)", () => {
    const minYear = (message = "minYear failed") =>
      date(rule("dateAfter", { value: "2000-01-01", message }, "minYear"));
    const maxYear = date(
      rule("dateBefore", { value: "2099-12-31" }, "maxYear"),
    );

    it("minYear passes when year >= minYear, and fails when it is less", () => {
      expect(check(minYear(), "2000-06-15")).toEqual([]);
      expect(check(minYear(), "2000-01-01")).toEqual([]);
      expect(check(minYear(), "1999-12-31")).toEqual(failed("minYear"));
    });

    it("uses custom error", () => {
      expect(check(minYear("Too old"), "1999-01-01")).toEqual([
        { ruleId: "minYear", message: "Too old" },
      ]);
    });

    it("maxYear passes when year <= maxYear, and fails when it is more", () => {
      expect(check(maxYear, "2099-06-15")).toEqual([]);
      expect(check(maxYear, "2099-12-31")).toEqual([]);
      expect(check(maxYear, "2100-01-01")).toEqual(failed("maxYear"));
    });
  });

  // v2: a year typed as a number is a number question, with minimum and
  // maximum (validation.ts's table, note 2).
  describe("minYear/maxYear — plain numeric year inputs (v2: minimum, maximum)", () => {
    const year = (type: "minimum" | "maximum", value: v2.Expression) =>
      ask("number", [rule(type, { value })]);

    it("maxYear passes for a numeric year <= max, and fails above it", () => {
      expect(check(year("maximum", 2099), 2020)).toEqual([]);
      expect(check(year("maximum", 2099), "2020")).toEqual([]);
      expect(check(year("maximum", 2099), 2100)).toEqual(failed("maximum"));
    });

    it("minYear passes for a numeric year >= min, and fails below it", () => {
      expect(check(year("minimum", 2000), 2005)).toEqual([]);
      expect(check(year("minimum", 2000), 1999)).toEqual(failed("minimum"));
    });

    // currentYear: the bound is year(today), so today's year is 2026.
    const thisYear = { op: "year", args: [today] } as v2.Expression;

    it("currentYear: maxYear passes for this year and a past one, and fails a future one", () => {
      expect(check(year("maximum", thisYear), 2026)).toEqual([]);
      expect(check(year("maximum", thisYear), 2021)).toEqual([]);
      expect(check(year("maximum", thisYear), 2027)).toEqual(failed("maximum"));
    });

    it("currentYear: minYear treats this year as the lower bound", () => {
      expect(check(year("minimum", thisYear), 2026)).toEqual([]);
      expect(check(year("minimum", thisYear), 2025)).toEqual(failed("minimum"));
    });
  });
});

// rules/number.spec.ts's transforms, with today pinned to 2026-10-04.
describe("ported from rules/number.spec.ts's transforms", () => {
  const age = (type: "minAge" | "maxAge", value: number) =>
    date(rule(type, { value }));
  // A date of birth `years` before today.
  const yearsAgo = (years: number) => `${2026 - years}-10-04`;

  describe("yearsSince (v2: minAge, maxAge)", () => {
    it("min: derives age from a DOB and enforces the lower bound", () => {
      expect(check(age("minAge", 16), yearsAgo(20))).toEqual([]);
      expect(check(age("minAge", 16), yearsAgo(10))).toEqual(failed("minAge"));
    });

    it("max: an out-of-range DOB (e.g. 1903) fails the upper bound (#992)", () => {
      expect(check(age("maxAge", 24), "1903-01-01")).toEqual(failed("maxAge"));
      expect(check(age("maxAge", 24), yearsAgo(20))).toEqual([]);
    });

    it("min + max compose to an age window (16–24)", () => {
      const window = date(
        rule("minAge", { value: 16 }),
        rule("maxAge", { value: 24 }),
      );
      expect(check(window, yearsAgo(20))).toEqual([]);
      expect(check(window, yearsAgo(15))).toEqual(failed("minAge"));
      expect(check(window, yearsAgo(25))).toEqual(failed("maxAge"));
    });

    it('an empty/invalid date under transform fails (v2: Missing doesn\'t run the rule; Invalid is "must be a real date")', () => {
      expect(check(age("maxAge", 24), "")).toEqual([]);
      expect(check(age("maxAge", 24), "not-a-date")[0]?.ruleId).toBe("invalid");
    });

    it("gt / lt honour the transform (v2: gt n is minAge n + 1, lt n is maxAge n - 1)", () => {
      expect(check(age("minAge", 17), yearsAgo(20))).toEqual([]);
      expect(check(age("minAge", 17), yearsAgo(10))).toEqual(failed("minAge"));
      expect(check(age("maxAge", 23), yearsAgo(20))).toEqual([]);
      expect(check(age("maxAge", 23), yearsAgo(30))).toEqual(failed("maxAge"));
    });
  });

  // daysUntil: only `min: 0` is in a recipe, and it is dateAfter today. The
  // 14-day lead time and scaleBy on a transform convert to nothing: no recipe
  // uses them (validation.ts).
  describe("daysUntil with min 0 (v2: dateAfter today)", () => {
    const leadTime = date(rule("dateAfter", { value: today }, "min"));

    it("accepts today and later, and rejects a date in the past", () => {
      expect(check(leadTime, TODAY)).toEqual([]);
      expect(check(leadTime, "2026-10-05")).toEqual([]);
      expect(check(leadTime, "2026-10-03")).toEqual(failed("min"));
    });
  });
});

/*
 * The live recipes' date questions, converted as validation.ts's table says,
 * with v1's verdicts for realistic dates (today 2026-10-04). A recipe's rules
 * keep v1's key order, which is what v1 showed first.
 */
describe("live recipes' date questions", () => {
  it("components/date-of-birth: before today", () => {
    const q = dob([past("Date of birth must be in the past")]);
    for (const raw of ["1990-06-05", "2026-10-03", "1900-01-01"])
      expect(check(q, raw), raw).toEqual([]);
    for (const raw of [TODAY, "2026-10-05", "2090-01-01"])
      expect(said(check(q, raw)), raw).toEqual(
        fails("past", "Date of birth must be in the past"),
      );
  });

  // post-office-redirection-business, -deceased and -individual.
  describe("the redirection end date: after the start, within 6 months of it, and today or later", () => {
    const START_DATE = { answer: "redirection-start-date" };
    const end = date(
      rule("dateAfter", { value: START_DATE, inclusive: false }, "after"),
      rule(
        "dateBefore",
        { value: { op: "addMonths", args: [START_DATE, 6] } },
        "onOrBefore",
      ),
      rule("dateAfter", { value: today }, "futureOrToday"),
    );

    it.each([
      // start, end, v1's error
      [TODAY, TODAY, "after"],
      [TODAY, "2026-10-03", "after"],
      [TODAY, "2026-10-05", null],
      [TODAY, "2027-04-04", null],
      [TODAY, "2027-04-05", "onOrBefore"],
      ["2026-08-31", "2027-02-28", null],
      ["2026-08-31", "2027-03-01", "onOrBefore"],
      ["2027-08-31", "2028-02-29", null],
      ["2027-08-31", "2028-03-01", "onOrBefore"],
      ["2026-12-31", "2027-06-30", null],
      ["2026-12-31", "2027-07-01", "onOrBefore"],
      ["2026-09-01", "2026-10-01", "futureOrToday"],
      [undefined, "2026-10-03", "futureOrToday"],
      [undefined, "2030-01-01", null],
    ])("from %s, ending %s: %s", (start, raw, error) => {
      expect(check(end, raw, { "redirection-start-date": start })).toEqual(
        error ? failed(error) : [],
      );
    });
  });

  // apply-for-temporary-restaurant-permit, request-an-environmental-health-
  // officer: the event starts today or later, and ends on or after its start.
  describe("an event's dates", () => {
    const from = date(rule("dateAfter", { value: today }, "min"));
    const to = date(
      rule("dateAfter", { value: { answer: "event-from" } }, "onOrAfter"),
    );

    it("starts today or later", () => {
      expect(check(from, TODAY)).toEqual([]);
      expect(check(from, "2026-12-01")).toEqual([]);
      expect(check(from, "2026-10-03")).toEqual(failed("min"));
    });

    it("ends on or after the start, unless the start is unanswered", () => {
      const others = { "event-from": "2026-12-01" };
      expect(check(to, "2026-12-01", others)).toEqual([]);
      expect(check(to, "2026-12-03", others)).toEqual([]);
      expect(check(to, "2026-11-30", others)).toEqual(failed("onOrAfter"));
      expect(check(to, "2026-11-30")).toEqual([]);
    });
  });

  describe("age limits (D6: a 29 February birthday is a year older on 28 February)", () => {
    // jobstart-plus-programme: gt 15 and lt 34, with yearsSince.
    const jobstart = dob([
      past(),
      rule("minAge", { value: 16 }, "gt"),
      rule("maxAge", { value: 33 }, "lt"),
    ]);
    // apply-for-national-summer-camp-programme: min 4 and max 15.
    const camper = dob([
      past(),
      rule("maxAge", { value: 15 }, "max"),
      rule("minAge", { value: 4 }, "min"),
    ]);

    it.each([
      ["2010-10-04", null],
      ["2010-10-05", "gt"],
      ["1992-10-05", null],
      ["1992-10-04", "lt"],
      ["2030-01-01", "past"],
    ])("jobstart-plus-programme, born %s: %s", (raw, error) => {
      expect(check(jobstart, raw)).toEqual(error ? failed(error) : []);
    });

    it.each([
      ["2022-10-04", null],
      ["2022-10-05", "min"],
      ["2010-10-05", null],
      ["2010-10-04", "max"],
    ])("national summer camp, born %s: %s", (raw, error) => {
      expect(check(camper, raw)).toEqual(error ? failed(error) : []);
    });

    it.each([
      ["2026-02-27", "2008-02-29", "gt"],
      ["2026-02-28", "2008-02-29", null],
      ["2026-03-01", "2008-02-29", null],
      ["2028-02-28", "2012-02-29", "gt"],
      ["2028-02-29", "2012-02-29", null],
    ])("on %s, born %s: %s", (on, raw, error) => {
      const sixteen = dob([rule("minAge", { value: 16 }, "gt")]);
      const adult = dob([rule("minAge", { value: 18 }, "gt")]);
      const q = raw === "2008-02-29" ? adult : sixteen;
      expect(check(q, raw, {}, { today: on })).toEqual(
        error ? failed(error) : [],
      );
    });
  });

  // apply-for-national-summer-camp-programme-tropical-trails-and-tales-
  // science-camp-2026: maxYear 2014, then minYear 2010, on a date.
  it("a camper born between 2010 and 2014", () => {
    const message = "Enter a date of birth between 2010 and 2014";
    const camper = dob([
      past(),
      rule("dateBefore", { value: "2014-12-31", message }, "maxYear"),
      rule("dateAfter", { value: "2010-01-01", message }, "minYear"),
    ]);
    for (const raw of ["2010-01-01", "2012-06-15", "2014-12-31"])
      expect(check(camper, raw), raw).toEqual([]);
    expect(check(camper, "2009-12-31")[0]?.ruleId).toBe("minYear");
    expect(check(camper, "2015-01-01")[0]?.ruleId).toBe("maxYear");
  });
});
