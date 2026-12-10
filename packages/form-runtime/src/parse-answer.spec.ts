import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { v2 } from "@govtech-bb/form-types";
import { Invalid, Missing, parseAnswer, readDateInput } from "./index";

const question = (fields: Record<string, unknown>) =>
  ({ type: "question", id: "q", label: "Q", ...fields }) as v2.Question;

const ask = (kind: string, raw: unknown, fields = {}) =>
  parseAnswer(question({ kind, ...fields }), raw);

const options = (...values: (string | number | boolean)[]) =>
  values.map((value, i) => ({ id: `o${i}`, label: String(value), value }));

const single = {
  options: options("yes", "no", 5, false),
  config: { selection: "single", presentation: "radio" },
};
const multiple = {
  options: options("a", "b", "c"),
  config: { selection: "multiple", presentation: "checkboxes" },
};
const blanks = [undefined, null, "", "   ", "\n\t"];

describe("text kinds", () => {
  const kinds = [
    "text",
    "long-text",
    "email",
    "phone",
    "address-lookup",
    "hidden",
  ];

  it.each(kinds)("%s keeps the string as typed, untrimmed", (kind) => {
    expect(ask(kind, "hello")).toBe("hello");
    expect(ask(kind, "  hi ")).toBe("  hi ");
  });

  it.each(kinds)(
    "%s reads a blank or whitespace-only string as Missing",
    (kind) => {
      for (const raw of blanks) expect(ask(kind, raw)).toBe(Missing);
    },
  );

  it.each(kinds)("%s rejects a value that isn't a string", (kind) => {
    for (const raw of [5, true, {}, ["a"]])
      expect(ask(kind, raw)).toBe(Invalid);
  });
});

describe("number", () => {
  it("takes a real number (#7)", () => {
    expect(ask("number", 12)).toBe(12);
    expect(ask("number", -0.5)).toBe(-0.5);
  });

  it("reads digits with an optional minus and decimal part, trimmed", () => {
    expect(ask("number", "12")).toBe(12);
    expect(ask("number", " 12 ")).toBe(12);
    expect(ask("number", "-3.25")).toBe(-3.25);
    expect(ask("number", "0")).toBe(0);
  });

  it("reads a number typed in a longer form as the number it names", () => {
    expect(ask("number", "1.230")).toBe(1.23);
    expect(ask("number", "5.0")).toBe(5);
    expect(ask("number", "0042")).toBe(42);
    expect(ask("number", "2015.0")).toBe(2015);
  });

  it("rejects exponents, signs, bare points, hex and grouping", () => {
    for (const raw of [
      "1e3",
      "2.015e3",
      "+5",
      ".5",
      "5.",
      "0x10",
      "1,000",
      "1 000",
      "abc",
      "Infinity",
    ])
      expect(ask("number", raw)).toBe(Invalid);
  });

  it("rejects a number that isn't finite and a value that isn't a number", () => {
    for (const raw of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "9".repeat(400),
      true,
      [1],
    ])
      expect(ask("number", raw)).toBe(Invalid);
  });

  it("reads a blank as Missing", () => {
    for (const raw of blanks) expect(ask("number", raw)).toBe(Missing);
  });
});

describe("date", () => {
  it("takes an ISO date that names a real day", () => {
    expect(ask("date", "2020-02-29")).toBe("2020-02-29");
    expect(ask("date", "1999-12-31")).toBe("1999-12-31");
  });

  it("rejects an impossible day, a short form and other shapes", () => {
    for (const raw of [
      "2021-02-29",
      "2020-04-31",
      "2020-1-5",
      "20-01-05",
      20200105,
    ])
      expect(ask("date", raw)).toBe(Invalid);
  });

  it("reads a blank as Missing", () => {
    for (const raw of blanks) expect(ask("date", raw)).toBe(Missing);
  });
});

describe("time", () => {
  it("takes a 24-hour HH:MM", () => {
    expect(ask("time", "09:30")).toBe("09:30");
    expect(ask("time", "00:00")).toBe("00:00");
    expect(ask("time", "23:59")).toBe("23:59");
  });

  it("rejects anything else", () => {
    for (const raw of [
      "24:00",
      "12:60",
      "9:30",
      "09:30:00",
      "9.30am",
      930,
      ["09:30"],
    ])
      expect(ask("time", raw)).toBe(Invalid);
  });

  it("reads a blank as Missing", () => {
    for (const raw of blanks) expect(ask("time", raw)).toBe(Missing);
  });
});

describe("boolean", () => {
  it("takes true and false; false is an answer (a closed show-hide)", () => {
    expect(ask("boolean", true)).toBe(true);
    expect(ask("boolean", false)).toBe(false);
  });

  it("rejects a string or number", () => {
    for (const raw of ["true", "false", 0, 1])
      expect(ask("boolean", raw)).toBe(Invalid);
  });

  it("reads a blank as Missing", () => {
    for (const raw of blanks) expect(ask("boolean", raw)).toBe(Missing);
  });
});

describe("choice, single", () => {
  it("takes an option's value", () => {
    expect(ask("choice", "yes", single)).toBe("yes");
    expect(ask("choice", 5, single)).toBe(5);
    expect(ask("choice", false, single)).toBe(false);
  });

  it("rejects an answer that matches no option", () => {
    expect(ask("choice", "maybe", single)).toBe(Invalid);
    expect(ask("choice", "Yes", single)).toBe(Invalid);
    expect(ask("choice", ["yes"], single)).toBe(Invalid);
  });

  it("compares typed (#7): the string 5 is not the number 5", () => {
    expect(ask("choice", "5", single)).toBe(Invalid);
    expect(ask("choice", "false", single)).toBe(Invalid);
  });

  it("reads a blank, as an unticked one-option checkbox leaves, as Missing", () => {
    const declaration = {
      options: options("i-agree"),
      config: { selection: "single", presentation: "checkboxes" },
    };
    expect(ask("choice", "i-agree", declaration)).toBe("i-agree");
    for (const raw of blanks)
      expect(ask("choice", raw, declaration)).toBe(Missing);
  });
});

describe("choice, multiple", () => {
  it("takes a list of option values", () => {
    expect(ask("choice", ["a", "c"], multiple)).toEqual(["a", "c"]);
  });

  it("reads an empty list, or one of blanks, as Missing", () => {
    for (const raw of [...blanks, [], [""]])
      expect(ask("choice", raw, multiple)).toBe(Missing);
  });

  it("rejects a value that matches no option, a repeated value or a bare value", () => {
    expect(ask("choice", ["a", "z"], multiple)).toBe(Invalid);
    expect(ask("choice", ["a", "a"], multiple)).toBe(Invalid);
    expect(ask("choice", "a", multiple)).toBe(Invalid);
  });
});

describe("file", () => {
  const scan = { name: "scan.pdf", size: 1024, type: "application/pdf" };

  it("takes a list of files; other fields, such as the storage key, pass through", () => {
    const uploaded = { ...scan, key: "uploads/abc" };
    expect(ask("file", [uploaded, { name: "photo", size: 0 }])).toEqual([
      uploaded,
      { name: "photo", size: 0 },
    ]);
  });

  it("rejects a malformed entry, as v1's file rules do", () => {
    for (const entry of [
      "x",
      null,
      {},
      { name: "a" },
      { name: "a", size: "1" },
      { ...scan, type: 1 },
    ])
      expect(ask("file", [scan, entry])).toBe(Invalid);
  });

  // Changed: v1 took any number, which size rules would then have to distrust.
  it("rejects a size that isn't a finite number of 0 or more", () => {
    for (const size of [Number.NaN, -1, Number.POSITIVE_INFINITY])
      expect(ask("file", [{ ...scan, size }])).toBe(Invalid);
  });

  it("rejects a file that isn't in a list", () => {
    expect(ask("file", scan)).toBe(Invalid);
  });

  it("reads an empty list as Missing", () => {
    for (const raw of [...blanks, []]) expect(ask("file", raw)).toBe(Missing);
  });
});

describe("opening-hours", () => {
  it("takes a list of strings, dropping blanks", () => {
    expect(ask("opening-hours", ["Monday 09:00 - 17:00", " "])).toEqual([
      "Monday 09:00 - 17:00",
    ]);
  });

  it("reads an empty list as Missing and rejects anything else", () => {
    expect(ask("opening-hours", [])).toBe(Missing);
    expect(ask("opening-hours", [9])).toBe(Invalid);
    expect(ask("opening-hours", "Monday 09:00 - 17:00")).toBe(Invalid);
  });
});

describe("a repeated question", () => {
  const repeat = { repeat: { min: 1 } };

  it("parses each item by its kind and drops blank items", () => {
    expect(ask("text", ["a", "", "  ", "b"], repeat)).toEqual(["a", "b"]);
    expect(ask("number", ["1", 2, ""], repeat)).toEqual([1, 2]);
    expect(ask("choice", [["a"], []], { ...multiple, ...repeat })).toEqual([
      ["a"],
    ]);
  });

  it("reads a list with nothing left as Missing", () => {
    for (const raw of [...blanks, [], ["", " "]])
      expect(ask("text", raw, repeat)).toBe(Missing);
  });

  it("is Invalid when any item is, or when it isn't a list", () => {
    expect(ask("number", ["1", "x"], repeat)).toBe(Invalid);
    expect(ask("text", "a", repeat)).toBe(Invalid);
  });
});

// packages/expressions/src/parse-date-value.spec.ts, against parseAnswer. A
// date answer is an ISO date (#7). The boxes of the date input are read by
// readDateInput (#113), which gives that ISO date, so the object and
// DD/MM/YYYY shapes are Invalid here. Each object case is also asked of
// readDateInput, and in ISO form.
describe("ported from parse-date-value.spec.ts", () => {
  const date = (raw: unknown) => ask("date", raw);
  const boxes = (day: string, month: string, year: string) =>
    readDateInput({ kind: "date", label: "Date" } as v2.Question, {
      day,
      month,
      year,
    });

  describe("object shape { day, month, year }", () => {
    it("parses a valid object (digit-string parts, as the date field stores) (v2: Invalid; readDateInput reads the parts into the ISO date, which parses, B2)", () => {
      expect(date({ day: "5", month: "3", year: "1990" })).toBe(Invalid);
      expect(boxes("5", "3", "1990")).toBe("1990-03-05");
      expect(date("1990-03-05")).toBe("1990-03-05");
    });

    it("parses numeric parts too (v2: Invalid; the boxes are text, #815, and the ISO form parses)", () => {
      expect(date({ day: 15, month: 1, year: 2020 })).toBe(Invalid);
      expect(boxes("15", "1", "2020")).toBe("2020-01-15");
      expect(date("2020-01-15")).toBe("2020-01-15");
    });

    it("rejects an impossible object date instead of rolling it over (v2: readDateInput's error)", () => {
      expect(boxes("31", "2", "2020")).toMatchObject({ parts: ["day"] });
      expect(boxes("31", "4", "2020")).toMatchObject({ parts: ["day"] });
      expect(date("2020-02-31")).toBe(Invalid);
      expect(date("2020-04-31")).toBe(Invalid);
    });

    it("rejects empty / zero / non-numeric parts (v2: readDateInput's error)", () => {
      expect(boxes("", "3", "1990")).toMatchObject({ ruleId: "incomplete" });
      expect(boxes("0", "3", "1990")).toMatchObject({ ruleId: "invalid" });
      expect(boxes("x", "3", "1990")).toMatchObject({ ruleId: "incomplete" });
      expect(date("1990-03-")).toBe(Invalid);
      expect(date("1990-03-00")).toBe(Invalid);
      expect(date("1990-03-xx")).toBe(Invalid);
    });
  });

  describe("Barbados DD/MM/YYYY string", () => {
    it("parses a valid DD/MM/YYYY (v2: Invalid, not #7's ISO shape)", () => {
      expect(date("05/03/1990")).toBe(Invalid);
    });

    it("rejects an impossible DD/MM/YYYY", () => {
      expect(date("31/02/2020")).toBe(Invalid);
    });

    it("rejects non-canonical numerics and short years", () => {
      expect(date("12.5/03/1990")).toBe(Invalid);
      expect(date("5/3/90")).toBe(Invalid);
      expect(date("1/2/3/4")).toBe(Invalid);
    });
  });

  describe("ISO string", () => {
    it("parses a date-only ISO string", () => {
      expect(date("2020-01-15")).toBe("2020-01-15");
    });

    it("reduces a full ISO datetime to its calendar day (v2: Invalid, an answer is a date, not a date-time, #7)", () => {
      expect(date("2020-01-15T10:30:00")).toBe(Invalid);
    });

    it("rejects a malformed ISO string", () => {
      expect(date("not-a-date")).toBe(Invalid);
      expect(date("2020-13-40")).toBe(Invalid);
    });
  });

  it("returns null for absent / wrong-typed input (v2: Missing when absent, Invalid when wrong-typed)", () => {
    expect(date(null)).toBe(Missing);
    expect(date(undefined)).toBe(Missing);
    expect(date("")).toBe(Missing);
    expect(date(12345)).toBe(Invalid);
    expect(date({})).toBe(Invalid);
  });
});

// packages/form-types/src/value-empty.spec.ts, against parseAnswer: "empty"
// is Missing, and an answer that isn't empty is its value.
describe("ported from value-empty.spec.ts", () => {
  describe("valueIsEmpty", () => {
    it("returns true for null-ish values and empty strings", () => {
      expect(ask("text", null)).toBe(Missing);
      expect(ask("text", undefined)).toBe(Missing);
      expect(ask("text", "")).toBe(Missing);
    });

    it("returns false for a non-empty string", () => {
      expect(ask("text", "hello")).toBe("hello");
    });

    it("treats arrays by their length", () => {
      expect(ask("choice", [], multiple)).toBe(Missing);
      expect(ask("choice", ["a"], multiple)).toEqual(["a"]);
    });

    it("treats an all-blank string array as empty (no answer was given)", () => {
      const repeat = { repeat: { min: 1 } };
      expect(ask("text", [""], repeat)).toBe(Missing);
      expect(ask("text", ["", "  "], repeat)).toBe(Missing);
      expect(ask("text", ["", "a"], repeat)).toEqual(["a"]);
    });

    // v1 counted `false` empty for `required` on a checkbox. A v2 checkbox is
    // a choice, unticked is "", and `false` is a closed show-hide, which v1's
    // `exists` already counted as an answer.
    it('treats `false` as empty and `true` as non-empty (v2: an unticked checkbox, "", is Missing; false is an answer)', () => {
      const declaration = {
        options: options("yes"),
        config: { selection: "single", presentation: "checkboxes" },
      };
      expect(ask("choice", "", declaration)).toBe(Missing);
      expect(ask("boolean", false)).toBe(false);
      expect(ask("boolean", true)).toBe(true);
    });

    it("returns false for a number", () => {
      expect(ask("number", 42)).toBe(42);
    });

    it("delegates date objects to isDateComplete (v2: Invalid, the answer is an ISO date, #7, and readDateInput reads the parts)", () => {
      expect(ask("date", { day: "1", month: "1" })).toBe(Invalid);
      expect(ask("date", "2024-01-01")).toBe("2024-01-01");
    });

    it("returns undefined for an unrecognised object shape (v2: Invalid)", () => {
      expect(ask("text", { some: "object" })).toBe(Invalid);
    });
  });

  describe("isDateComplete", () => {
    it("returns true only when day, month, and year are all present", () => {
      expect(ask("date", "2024-01-01")).toBe("2024-01-01");
      expect(ask("date", "2024-01")).toBe(Invalid);
      expect(ask("date", "2024--01")).toBe(Invalid);
      expect(ask("date", "-01-01")).toBe(Invalid);
    });

    it("treats an empty-string part as missing (#815) (v2: an empty answer is Missing; an object is Invalid)", () => {
      expect(ask("date", "")).toBe(Missing);
      expect(ask("date", {})).toBe(Invalid);
    });
  });
});

it("imports nothing from the v1 runtime packages outside the parity suite, so #35 can delete them", () => {
  const v1 = /@govtech-bb\/(form-conditions|expressions|form-validation)/;
  const sources = readdirSync(__dirname, {
    recursive: true,
    encoding: "utf8",
  }).filter((f) => f.endsWith(".ts") && !f.startsWith("parity" + path.sep));
  expect(sources).toContain("parse-answer.ts");
  for (const file of sources)
    expect(readFileSync(path.join(__dirname, file), "utf8")).not.toMatch(v1);
  // The parity suite's are devDependencies (#116).
  const { dependencies } = JSON.parse(
    readFileSync(path.join(__dirname, "../package.json"), "utf8"),
  );
  expect(Object.keys(dependencies).join()).not.toMatch(v1);
});
