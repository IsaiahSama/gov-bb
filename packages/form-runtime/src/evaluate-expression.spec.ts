import type { v2 } from "@govtech-bb/form-types";
import {
  type ExpressionContext,
  Invalid,
  Missing,
  type Parsed,
  evaluateExpression,
  parseAnswer,
} from "./index";

const TODAY = "2026-10-04";

const answers: Record<string, Parsed> = {
  missing: Missing,
  invalid: Invalid,
  five: 5,
  name: "Ada",
};

const context = (
  fields: Partial<ExpressionContext> = {},
): ExpressionContext => ({
  answer: (id) => answers[id] ?? Missing,
  value: () => Missing,
  today: TODAY,
  ...fields,
});

// Expressions are written loosely here; the schema checks their shape.
const run = (expression: unknown, fields?: Partial<ExpressionContext>) =>
  evaluateExpression(expression as v2.Expression, context(fields));

const op = (name: string, ...args: unknown[]) => run({ op: name, args });

const missing = { answer: "missing" };
const invalid = { answer: "invalid" };

describe("Missing and Invalid", () => {
  const ops = [
    ["add", 1],
    ["subtract", 1],
    ["multiply", 1],
    ["divide", 1],
    ["min", 1],
    ["max", 1],
    ["concat", "a"],
    ["daysBetween", TODAY],
    ["monthsBetween", TODAY],
    ["wholeYearsBetween", TODAY],
    ["addMonths", 1],
  ] as const;

  it.each(ops)("%s is Missing when an argument is Missing", (name, arg) => {
    expect(op(name, missing, arg)).toBe(Missing);
    expect(op(name, arg, missing)).toBe(Missing);
  });

  it.each(ops)(
    "%s is Invalid when an argument is Invalid, even beside a Missing one",
    (name, arg) => {
      expect(op(name, invalid, arg)).toBe(Invalid);
      expect(op(name, arg, invalid)).toBe(Invalid);
      expect(op(name, missing, invalid)).toBe(Invalid);
    },
  );

  it.each(["year", "toText"])("%s passes Missing and Invalid on", (name) => {
    expect(op(name, missing)).toBe(Missing);
    expect(op(name, invalid)).toBe(Invalid);
  });

  it("round passes Missing and Invalid on", () => {
    const round = (arg: unknown) =>
      run({
        op: "round",
        args: [arg],
        increment: 1,
        ties: "towardPositiveInfinity",
      });
    expect(round(missing)).toBe(Missing);
    expect(round(invalid)).toBe(Invalid);
  });
});

describe("arithmetic", () => {
  it("works left to right over two or more numbers", () => {
    expect(op("add", 1, 2, 3)).toBe(6);
    expect(op("subtract", 10, 3, 2)).toBe(5);
    expect(op("multiply", 2, 3, 4)).toBe(24);
    expect(op("divide", 12, 3, 2)).toBe(2);
    expect(op("min", 3, -1, 2)).toBe(-1);
    expect(op("max", 3, -1, 2)).toBe(3);
  });

  it("reads numbers from references", () => {
    expect(op("add", { answer: "five" }, 1)).toBe(6);
  });

  it("is Invalid when dividing by zero", () => {
    expect(op("divide", 1, 0)).toBe(Invalid);
    expect(op("divide", 1, 2, 0)).toBe(Invalid);
    expect(op("divide", 0, 0)).toBe(Invalid);
    expect(op("divide", 0, 2)).toBe(0);
  });

  it("is Invalid when the result isn't finite", () => {
    expect(op("multiply", 1e308, 10)).toBe(Invalid);
  });

  it("keeps chains exact: only toText and submission strip float noise (#156)", () => {
    // nis.json's path to `pension-weekly-monthly`, insurable earnings capped
    // at 5360: trimming each step would give 2143.99999999.
    const weeklyInsurable = {
      op: "divide",
      args: [{ op: "multiply", args: [5360, 12] }, 52],
    };
    const pensionWeekly = { op: "multiply", args: [weeklyInsurable, 0.4] };
    expect(
      run({
        op: "divide",
        args: [{ op: "multiply", args: [pensionWeekly, 52] }, 12],
      }),
    ).toBe(2144);
    expect(run({ op: "multiply", args: [5360, 0.1725] })).toBe(
      924.5999999999999,
    );
  });

  it.each(["add", "subtract", "multiply", "divide", "min", "max"])(
    "%s takes numbers only: a numeric string or a date is Invalid (#7)",
    (name) => {
      expect(op(name, 1, "5")).toBe(Invalid);
      expect(op(name, 1, true)).toBe(Invalid);
      expect(op(name, TODAY, 1)).toBe(Invalid);
    },
  );

  it("rounds to the nearest multiple of the increment, halves up", () => {
    const round = (arg: unknown, increment: number) =>
      run({
        op: "round",
        args: [arg],
        increment,
        ties: "towardPositiveInfinity",
      });
    expect(round(2.4, 1)).toBe(2);
    expect(round(2.5, 1)).toBe(3);
    expect(round(-2.5, 1)).toBe(-2);
    expect(round(7, 5)).toBe(5);
    expect(round(7.5, 5)).toBe(10);
    expect(round(0.3, 0.5)).toBe(0.5);
    expect(round("2", 1)).toBe(Invalid);
    expect(round(1e308, 0.5)).toBe(Invalid);
    // The decimal multiple, without float noise.
    expect(round(0.35, 0.01)).toBe(0.35);
    expect(round(1.15, 0.01)).toBe(1.15);
    expect(round(0.31, 0.1)).toBe(0.3);
  });
});

describe("coalesce", () => {
  it("is the first argument unless it is Missing", () => {
    expect(op("coalesce", 3, 5)).toBe(3);
    expect(op("coalesce", 3, invalid)).toBe(3);
    expect(op("coalesce", missing, 5)).toBe(5);
    expect(op("coalesce", missing, missing)).toBe(Missing);
  });

  it("keeps an Invalid first argument", () => {
    expect(op("coalesce", invalid, 5)).toBe(Invalid);
    expect(op("coalesce", missing, invalid)).toBe(Invalid);
  });
});

describe("lookup", () => {
  const lookup = (key: unknown) =>
    run({
      op: "lookup",
      args: [key],
      entries: [
        { key: "a", value: "first" },
        { key: 5, value: "five" },
        { key: "broken", value: invalid },
      ],
      fallback: "other",
    });

  it("is the value of the entry whose key equals the argument", () => {
    expect(lookup("a")).toBe("first");
    expect(lookup({ answer: "five" })).toBe("five");
  });

  it('compares typed, so "5" falls back (#7)', () => {
    expect(lookup("5")).toBe("other");
    expect(lookup("z")).toBe("other");
  });

  it("needs only its key: other entries' values don't matter", () => {
    expect(lookup("a")).toBe("first");
    expect(lookup("broken")).toBe(Invalid);
  });

  it("passes a Missing or Invalid key on", () => {
    expect(lookup(missing)).toBe(Missing);
    expect(lookup(invalid)).toBe(Invalid);
  });
});

describe("text", () => {
  it("concat joins two or more strings", () => {
    expect(op("concat", "a", "b", "c")).toBe("abc");
    expect(op("concat", { answer: "name" }, "!")).toBe("Ada!");
  });

  it("concat takes strings only", () => {
    expect(op("concat", "a", 1)).toBe(Invalid);
  });

  it("toText writes a literal as a string", () => {
    expect(op("toText", 5)).toBe("5");
    expect(op("toText", -2.5)).toBe("-2.5");
    expect(op("toText", true)).toBe("true");
    expect(op("toText", "x")).toBe("x");
  });

  it("toText strips float noise to 12 significant digits, without rounding (#156)", () => {
    const toText = (arg: unknown) => op("toText", arg);
    // nis.json's `stronger`: 5360 × 0.1725 is 924.5999999999999 in floats.
    expect(toText({ op: "multiply", args: [5360, 0.1725] })).toBe("924.6");
    expect(toText({ op: "divide", args: [0.3, 0.1] })).toBe("3");
    expect(
      toText({ op: "multiply", args: [{ op: "divide", args: [100, 3] }, 3] }),
    ).toBe("100");
    // Whole numbers, and cents up to BBD 10 billion, are kept.
    expect(toText({ op: "divide", args: [2, 3] })).toBe("0.666666666667");
    expect(toText(1234567890123457)).toBe("1234567890123457");
    expect(toText(1e15)).toBe("1000000000000000");
    expect(toText({ op: "add", args: [9999999999.98, 0.01] })).toBe(
      "9999999999.99",
    );
  });

  it("toText is Invalid for a list or a file", () => {
    const list = () => ["a", "b"];
    const file = () => ({ name: "a.pdf", size: 1 });
    expect(
      run({ op: "toText", args: [{ answer: "x" }] }, { answer: list }),
    ).toBe(Invalid);
    expect(
      run({ op: "toText", args: [{ answer: "x" }] }, { answer: file }),
    ).toBe(Invalid);
  });
});

describe("dates", () => {
  it("year is a date's year", () => {
    expect(op("year", "2024-02-29")).toBe(2024);
    expect(op("year", { context: "today" })).toBe(2026);
  });

  it.each(["year", "daysBetween", "monthsBetween", "wholeYearsBetween"])(
    "%s takes ISO dates naming a real day only",
    (name) => {
      for (const bad of ["2023-02-29", "04/10/2026", "2026-10-04T00:00", 2026])
        expect(op(name, bad, TODAY)).toBe(Invalid);
      if (name !== "year") expect(op(name, TODAY, "2026-13-01")).toBe(Invalid);
    },
  );

  it("daysBetween counts calendar days, negative when end is earlier (D6)", () => {
    expect(op("daysBetween", "2026-01-01", "2026-01-11")).toBe(10);
    expect(op("daysBetween", "2026-01-11", "2026-01-01")).toBe(-10);
    expect(op("daysBetween", "2024-02-28", "2024-03-01")).toBe(2);
    expect(op("daysBetween", "2023-02-28", "2023-03-01")).toBe(1);
    expect(op("daysBetween", "2025-12-31", "2026-01-01")).toBe(1);
  });

  describe("addMonths", () => {
    it("moves by whole months, either way", () => {
      expect(op("addMonths", "2026-01-15", 1)).toBe("2026-02-15");
      expect(op("addMonths", "2026-01-15", 12)).toBe("2027-01-15");
      expect(op("addMonths", "2026-01-15", -1)).toBe("2025-12-15");
      expect(op("addMonths", "2026-01-15", -13)).toBe("2024-12-15");
      expect(op("addMonths", "2026-01-15", 0)).toBe("2026-01-15");
    });

    it("clamps a day past the end of the month to its last day", () => {
      expect(op("addMonths", "2026-08-31", 6)).toBe("2027-02-28");
      expect(op("addMonths", "2023-08-31", 6)).toBe("2024-02-29");
      expect(op("addMonths", "2024-03-31", -1)).toBe("2024-02-29");
      expect(op("addMonths", "2026-05-31", 1)).toBe("2026-06-30");
      expect(op("addMonths", "2000-02-29", 12)).toBe("2001-02-28");
      expect(op("addMonths", "1900-01-29", 1)).toBe("1900-02-28");
      expect(op("addMonths", "2000-01-31", 1)).toBe("2000-02-29");
      expect(op("addMonths", "0001-01-31", 1)).toBe("0001-02-28");
    });

    it("takes a date and a whole number of months", () => {
      expect(op("addMonths", "2026-01-15", 1.5)).toBe(Invalid);
      expect(op("addMonths", "2026-01-15", "1")).toBe(Invalid);
      expect(op("addMonths", "2026-02-30", 1)).toBe(Invalid);
    });

    it("is Invalid when the result leaves the years 0000 to 9999", () => {
      expect(op("addMonths", "9999-12-31", 1)).toBe(Invalid);
      expect(op("addMonths", "0000-01-01", -1)).toBe(Invalid);
    });
  });

  describe("monthsBetween (D6)", () => {
    it("is the largest n where addMonths(start, n) is on or before end", () => {
      expect(op("monthsBetween", "2026-01-15", "2026-03-15")).toBe(2);
      expect(op("monthsBetween", "2026-01-15", "2026-03-14")).toBe(1);
      expect(op("monthsBetween", "2026-01-31", "2026-02-28")).toBe(1);
      expect(op("monthsBetween", "2026-01-31", "2026-02-27")).toBe(0);
      expect(op("monthsBetween", "2026-01-15", "2026-01-15")).toBe(0);
      // addMonths("2025-11-30", 3) is 28 February, the end of that month.
      expect(op("monthsBetween", "2025-11-30", "2026-02-28")).toBe(3);
      expect(op("monthsBetween", "2025-11-30", "2026-02-27")).toBe(2);
    });

    it("before the start, is minus the smallest n where addMonths(end, n) is on or after start", () => {
      expect(op("monthsBetween", "2000-01-31", "1999-04-30")).toBe(-10);
      expect(op("monthsBetween", "2026-03-15", "2026-01-15")).toBe(-2);
      expect(op("monthsBetween", "2026-03-15", "2026-01-16")).toBe(-2);
      expect(op("monthsBetween", "2026-03-15", "2026-01-14")).toBe(-3);
      expect(op("monthsBetween", "2026-01-31", "2026-01-30")).toBe(-1);
    });
  });

  describe("wholeYearsBetween (D6)", () => {
    it("counts whole years of 12 months either way", () => {
      expect(op("wholeYearsBetween", "2000-06-15", "2026-06-15")).toBe(26);
      expect(op("wholeYearsBetween", "2000-06-15", "2026-06-14")).toBe(25);
      expect(op("wholeYearsBetween", "2026-06-15", "2000-06-15")).toBe(-26);
      expect(op("wholeYearsBetween", "2026-06-15", "2000-06-16")).toBe(-26);
      expect(op("wholeYearsBetween", "2026-06-15", "2000-06-14")).toBe(-27);
    });

    it("makes someone born on 29 February a year older on 28 February in a non-leap year", () => {
      const age = (today: string) =>
        op("wholeYearsBetween", "2000-02-29", today);
      expect(age("2001-02-27")).toBe(0);
      expect(age("2001-02-28")).toBe(1);
      expect(age("2001-03-01")).toBe(1);
      // In a leap year the birthday is 29 February itself.
      expect(age("2004-02-28")).toBe(3);
      expect(age("2004-02-29")).toBe(4);
    });
  });
});

describe("references", () => {
  it("reads answers and calculated values through the caller's resolvers", () => {
    const value = (id: string) => (id === "total" ? 10 : Missing);
    expect(run({ answer: "five" })).toBe(5);
    expect(run({ value: "total" }, { value })).toBe(10);
    expect(run({ value: "other" }, { value })).toBe(Missing);
    expect(run({ answer: "unknown" })).toBe(Missing);
  });

  describe("inside a repeat entry (#72)", () => {
    const entry = {
      answer: (id: string) => `entry ${id}`,
      value: (id: string) => `entry value ${id}`,
    };
    const inEntry = (expression: unknown) => run(expression, { entry });

    it("reads the current entry, unscoped or with scope current", () => {
      expect(inEntry({ answer: "q" })).toBe("entry q");
      expect(inEntry({ answer: "q", scope: "current" })).toBe("entry q");
      expect(inEntry({ value: "v" })).toBe("entry value v");
      expect(inEntry({ value: "v", scope: "current" })).toBe("entry value v");
    });

    it("reads the form with scope form", () => {
      expect(inEntry({ answer: "five", scope: "form" })).toBe(5);
      expect(inEntry({ value: "v", scope: "form" })).toBe(Missing);
    });
  });

  it("reads the form outside a repeat, where scope current is an error", () => {
    expect(run({ answer: "five", scope: "form" })).toBe(5);
    expect(() => run({ answer: "five", scope: "current" })).toThrow(
      '"five" has scope "current" outside a repeat',
    );
    expect(() => run({ value: "v", scope: "current" })).toThrow(
      '"v" has scope "current" outside a repeat',
    );
  });
});

describe("context", () => {
  it("today is the caller's when pinned", () => {
    expect(run({ context: "today" })).toBe(TODAY);
  });

  it("submissionReference and submittedAt are Missing until submitted", () => {
    expect(run({ context: "submissionReference" })).toBe(Missing);
    expect(run({ context: "submittedAt" })).toBe(Missing);
    const submitted = {
      submissionReference: "ABC-123",
      submittedAt: "2026-10-04T14:00:00.000Z",
    };
    expect(run({ context: "submissionReference" }, submitted)).toBe("ABC-123");
    expect(run({ context: "submittedAt" }, submitted)).toBe("2026-10-04");
  });

  // The API sends the moment; validateDefinition types submittedAt as a date.
  describe("submittedAt is its day in the form's time zone (#113)", () => {
    // 23:30 on 8 December in Barbados (UTC-4).
    const submittedAt = "2026-12-09T03:30:00.000Z";
    const at = (fields: Partial<ExpressionContext> = {}) =>
      run({ context: "submittedAt" }, { submittedAt, ...fields });

    it("defaults to America/Barbados, and follows the form's time zone", () => {
      expect(at()).toBe("2026-12-08");
      expect(at({ timeZone: "UTC" })).toBe("2026-12-09");
      expect(at({ timeZone: "Asia/Tokyo" })).toBe("2026-12-09");
    });

    it("works with the date ops", () => {
      const day = { context: "submittedAt" };
      const fields = { submittedAt };
      expect(run({ op: "year", args: [day] }, fields)).toBe(2026);
      expect(
        run({ op: "daysBetween", args: [day, "2026-12-10"] }, fields),
      ).toBe(2);
    });

    it.each(["", "garbage"])("is Invalid when unreadable, %j", (unreadable) => {
      expect(at({ submittedAt: unreadable })).toBe(Invalid);
    });
  });

  describe("today in the form's time zone (E3)", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    // 02:00 on 1 March UTC is 22:00 on 28 February in Barbados (UTC-4).
    const today = (timeZone?: string) => {
      // Fakes Date only, so today must read the clock through Date.now.
      vi.useFakeTimers({
        now: new Date("2026-03-01T02:00:00Z"),
        toFake: ["Date"],
      });
      return run({ context: "today" }, { today: undefined, timeZone });
    };

    it("defaults to America/Barbados", () => {
      expect(today()).toBe("2026-02-28");
      expect(today("America/Barbados")).toBe("2026-02-28");
    });

    it("follows the form's time zone across the UTC day boundary", () => {
      expect(today("UTC")).toBe("2026-03-01");
      expect(today("Asia/Tokyo")).toBe("2026-03-01");
      expect(today("Pacific/Honolulu")).toBe("2026-02-28");
    });
  });
});

/*
 * Ported from packages/expressions/src/operations: every case of
 * duration-since, duration-until, age, days-between and today. v1 read "now";
 * these pin today to 2026-10-04, as callers can. v1 took the raw value, so the
 * answer here goes through parseAnswer as the logic evaluator's resolver will.
 */
describe("ported from v1's date operations", () => {
  const dateQuestion = {
    type: "question",
    id: "date",
    label: "Date",
    kind: "date",
  } as v2.Question;
  const answer = { answer: "date" };
  const today = { context: "today" };
  const withAnswer = (raw: unknown) => ({
    answer: () => parseAnswer(dateQuestion, raw),
  });
  // `transform: "yearsSince"` and friends: op(answer, today).
  const since = (name: string, raw: unknown) =>
    run({ op: name, args: [answer, today] }, withAnswer(raw));
  // `daysUntil` and durationUntil: op(today, answer).
  const until = (name: string, raw: unknown) =>
    run({ op: name, args: [today, answer] }, withAnswer(raw));

  // Changed (B2, #7): a date answer is an ISO "YYYY-MM-DD" only. The browser
  // converts its parts on submit, so a { day, month, year } object is Invalid.
  const dateValue = { day: 4, month: 10, year: 2008 };
  // Changed (#68's Missing and Invalid replace NaN): an empty answer is
  // Missing and an unreadable one Invalid. Neither makes a condition true.
  const unreadable = ["not-a-date", { day: 1, month: 1 }];
  const empty = ["", null, undefined];

  describe("durationSince", () => {
    it("returns whole years since an ISO date", () => {
      expect(since("wholeYearsBetween", "1995-10-04")).toBe(31);
    });

    it("returns whole months since an ISO date", () => {
      expect(since("monthsBetween", "2026-05-04")).toBe(5);
    });

    it("returns whole days since an ISO date", () => {
      expect(since("daysBetween", "2026-09-24")).toBe(10);
    });

    it("truncates a partial year down (24y 11m → 24)", () => {
      expect(since("wholeYearsBetween", "2001-11-04")).toBe(24);
    });

    it("counts a birthday today as a full year (no off-by-one at the tz boundary)", () => {
      expect(since("wholeYearsBetween", "1986-10-04")).toBe(40);
    });

    it("accepts a { day, month, year } DateValue object: Invalid in v2 (B2)", () => {
      expect(since("wholeYearsBetween", dateValue)).toBe(Invalid);
    });

    it("returns NaN for an unparseable string or incomplete DateValue: Invalid in v2", () => {
      for (const raw of unreadable)
        expect(since("wholeYearsBetween", raw)).toBe(Invalid);
    });

    it("returns NaN for an empty string, null or undefined: Missing in v2", () => {
      for (const raw of empty)
        expect(since("wholeYearsBetween", raw)).toBe(Missing);
    });
  });

  describe("durationUntil", () => {
    it("returns whole days until a future ISO date", () => {
      expect(until("daysBetween", "2026-10-14")).toBe(10);
    });

    it("counts a date exactly 14 calendar days ahead as 14 (date-only, not time-of-day)", () => {
      expect(until("daysBetween", "2026-10-18")).toBe(14);
    });

    it("returns one fewer for a date 13 days ahead", () => {
      expect(until("daysBetween", "2026-10-17")).toBe(13);
    });

    it("returns 0 for today", () => {
      expect(until("daysBetween", TODAY)).toBe(0);
    });

    it("returns a negative count for a past date", () => {
      expect(until("daysBetween", "2026-09-29")).toBe(-5);
    });

    it("accepts a { day, month, year } DateValue object: Invalid in v2 (B2)", () => {
      expect(until("daysBetween", dateValue)).toBe(Invalid);
    });

    it("returns whole years until a future ISO date", () => {
      expect(until("wholeYearsBetween", "2028-10-04")).toBe(2);
    });

    it("returns NaN for an unparseable string or incomplete DateValue: Invalid in v2", () => {
      for (const raw of unreadable)
        expect(until("daysBetween", raw)).toBe(Invalid);
    });

    it("returns NaN for an empty string, null or undefined: Missing in v2", () => {
      for (const raw of empty) expect(until("daysBetween", raw)).toBe(Missing);
    });
  });

  describe("age", () => {
    it("returns whole years for a known DOB", () => {
      expect(since("wholeYearsBetween", "1995-10-04")).toBe(31);
    });

    it("returns NaN for unparseable input: Invalid in v2", () => {
      expect(since("wholeYearsBetween", "not-a-date")).toBe(Invalid);
    });

    it("returns NaN for null/undefined: Missing in v2", () => {
      expect(since("wholeYearsBetween", null)).toBe(Missing);
      expect(since("wholeYearsBetween", undefined)).toBe(Missing);
    });
  });

  describe("daysBetween", () => {
    // Changed (D6): v1's json-logic daysBetween was the absolute difference;
    // v2's counts from start to end, negative when end is earlier, like
    // daysSince and daysUntil. No recipe used v1's (C7: json-logic is v1's).
    it("returns the day difference, signed in v2 (D6)", () => {
      expect(op("daysBetween", "2026-01-01", "2026-01-11")).toBe(10);
      expect(op("daysBetween", "2026-01-11", "2026-01-01")).toBe(-10);
    });

    it("returns NaN on invalid dates: Invalid in v2", () => {
      expect(op("daysBetween", "x", "y")).toBe(Invalid);
    });

    it("handles the { day, month, year } object shape: Invalid in v2 (B2)", () => {
      const start = withAnswer({ day: 1, month: 1, year: 2020 });
      expect(
        run({ op: "daysBetween", args: [answer, "2020-01-31"] }, start),
      ).toBe(Invalid);
    });

    it("mixes object and ISO inputs: Invalid in v2 (B2)", () => {
      const start = withAnswer({ day: 1, month: 1, year: 2020 });
      expect(
        run({ op: "daysBetween", args: [answer, "2020-01-11"] }, start),
      ).toBe(Invalid);
    });
  });

  describe("today", () => {
    it("returns ISO date YYYY-MM-DD", () => {
      expect(run({ context: "today" }, { today: undefined })).toMatch(
        /^\d{4}-\d{2}-\d{2}$/,
      );
    });
  });
});
