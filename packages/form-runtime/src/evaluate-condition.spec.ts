import type { v2 } from "@govtech-bb/form-types";
import {
  type ConditionContext,
  Missing,
  Unknown,
  evaluateCondition,
  parseAnswer,
} from "./index";

const TODAY = "2026-10-04";

const question = (id: string, kind: string, fields = {}) =>
  ({ type: "question", id, label: id, kind, ...fields }) as v2.Question;

// An option's id is its value in lower case, so `selected` names it by id.
const choice = (
  id: string,
  selection: "single" | "multiple",
  ...values: (string | number)[]
) =>
  question(id, "choice", {
    options: values.map((value) => ({
      id: String(value).toLowerCase(),
      label: String(value),
      value,
    })),
    config: {
      selection,
      presentation: selection === "single" ? "radio" : "checkboxes",
    },
  });

const QUESTIONS = new Map(
  [
    question("name", "text"),
    question("age", "number"),
    question("dob", "date"),
    question("event-date", "date"),
    question("start", "time"),
    question("nationality", "text"),
    question("first-nationality", "text"),
    question("second-nationality", "text"),
    question("status", "text"),
    question("employer", "text"),
    question("other-condition", "text"),
    question("x", "text"),
    question("score", "number"),
    question("dependants", "number"),
    choice("colour", "single", "red", "blue"),
    choice("country", "single", "JM", "BB", "TT", "US"),
    choice("condition", "single", "asthma", "other"),
    choice("conditions", "multiple", "asthma", "other"),
    choice("contact-methods", "multiple", "email", "sms", "phone"),
    choice("dependant-counts", "multiple", "1", "2", "3", "4", "5"),
    choice("roles", "multiple", "a", "b"),
    choice("children", "single", 0, 1, 2),
  ].map((q) => [q.id, q]),
);

const ask = (id: string) => {
  const found = QUESTIONS.get(id);
  if (!found) throw new Error(`no question "${id}"`);
  return found;
};

// Raw answers are parsed by their question's kind, as the runtime does (#106).
const judge = (
  condition: unknown,
  raw: Record<string, unknown> = {},
  fields: Partial<ConditionContext> = {},
) =>
  evaluateCondition(condition as v2.Condition, {
    answer: (id) => parseAnswer(ask(id), raw[id]),
    value: () => Missing,
    question: ask,
    today: TODAY,
    ...fields,
  });

const a = (id: string) => ({ answer: id });
const cmp = (op: string, left: unknown, right: unknown) => ({
  op,
  left,
  right,
});
const all = (...conditions: unknown[]) => ({ op: "all", conditions });
const any = (...conditions: unknown[]) => ({ op: "any", conditions });
const not = (condition: unknown) => ({ op: "not", condition });
const empty = (value: unknown) => ({ op: "empty", value });
const selected = (q: string, option: string, scope?: string) => ({
  op: "selected",
  question: q,
  option,
  scope,
});

// `age` unanswered: an eq on it is unknown.
const UNKNOWN = cmp("eq", a("age"), 1);

const COMPARISONS = [
  "eq",
  "ne",
  "gt",
  "gte",
  "lt",
  "lte",
  "contains",
  "startsWith",
  "endsWith",
];

describe("true and false", () => {
  it("are themselves", () => {
    expect(judge(true)).toBe(true);
    expect(judge(false)).toBe(false);
  });
});

describe("all, any and not: Kleene logic", () => {
  it("all is false if any is false, else unknown if any is unknown", () => {
    expect(judge(all(true, true))).toBe(true);
    expect(judge(all(true, false))).toBe(false);
    expect(judge(all(UNKNOWN, false))).toBe(false);
    expect(judge(all(true, UNKNOWN))).toBe(Unknown);
  });

  it("any is true if any is true, else unknown if any is unknown", () => {
    expect(judge(any(false, true))).toBe(true);
    expect(judge(any(false, false))).toBe(false);
    expect(judge(any(UNKNOWN, true))).toBe(true);
    expect(judge(any(false, UNKNOWN))).toBe(Unknown);
  });

  it("not flips true and false; unknown stays unknown", () => {
    expect(judge(not(true))).toBe(false);
    expect(judge(not(false))).toBe(true);
    expect(judge(not(UNKNOWN))).toBe(Unknown);
  });
});

describe("comparisons", () => {
  it("eq and ne compare typed values", () => {
    expect(judge(cmp("eq", "a", "a"))).toBe(true);
    expect(judge(cmp("eq", "a", "b"))).toBe(false);
    expect(judge(cmp("eq", a("age"), 5), { age: "5" })).toBe(true);
    expect(judge(cmp("ne", 1, 2))).toBe(true);
    expect(judge(cmp("ne", true, true))).toBe(false);
  });

  it.each([
    ["numbers", 9, 10],
    ["dates", "2026-09-30", "2026-10-04"],
    ["times", "09:30", "10:00"],
  ])("gt, gte, lt and lte order %s", (_, low, high) => {
    const order = (op: string, left: unknown, right: unknown) =>
      judge(cmp(op, left, right));
    expect(order("gt", high, low)).toBe(true);
    expect(order("gt", low, low)).toBe(false);
    expect(order("gte", low, low)).toBe(true);
    expect(order("gte", low, high)).toBe(false);
    expect(order("lt", low, high)).toBe(true);
    expect(order("lt", low, low)).toBe(false);
    expect(order("lte", low, low)).toBe(true);
    expect(order("lte", high, low)).toBe(false);
  });

  it("compares answers and expressions, not just literals", () => {
    expect(
      judge(cmp("lt", a("dob"), { context: "today" }), { dob: "2000-01-01" }),
    ).toBe(true);
    expect(judge(cmp("gte", a("start"), "12:00"), { start: "09:00" })).toBe(
      false,
    );
  });

  it.each(["gt", "gte", "lt", "lte"])(
    "%s is unknown on text, booleans, or a date against a time",
    (op) => {
      expect(judge(cmp(op, "b", "a"))).toBe(Unknown);
      expect(judge(cmp(op, true, false))).toBe(Unknown);
      expect(judge(cmp(op, "2026-10-04", "10:00"))).toBe(Unknown);
      expect(judge(cmp(op, "2026-10-04", "abc"))).toBe(Unknown);
    },
  );

  it("contains, startsWith and endsWith test strings", () => {
    expect(judge(cmp("contains", "foobar", "oba"))).toBe(true);
    expect(judge(cmp("contains", "foobar", "baz"))).toBe(false);
    expect(judge(cmp("startsWith", "foobar", "foo"))).toBe(true);
    expect(judge(cmp("startsWith", "foobar", "bar"))).toBe(false);
    expect(judge(cmp("endsWith", "foobar", "bar"))).toBe(true);
    expect(judge(cmp("endsWith", "foobar", "foo"))).toBe(false);
  });

  it.each(["contains", "startsWith", "endsWith"])(
    "%s is unknown on numbers or booleans",
    (op) => {
      expect(judge(cmp(op, 123, 1))).toBe(Unknown);
      expect(judge(cmp(op, true, true))).toBe(Unknown);
    },
  );

  it.each(COMPARISONS)(
    "%s is unknown when either side is Missing or Invalid",
    (op) => {
      for (const raw of [{}, { age: "abc" }]) {
        expect(judge(cmp(op, a("age"), 5), raw)).toBe(Unknown);
        expect(judge(cmp(op, 5, a("age")), raw)).toBe(Unknown);
      }
    },
  );

  it.each(COMPARISONS)(
    "%s is unknown when the types differ, never a coerced match",
    (op) => {
      expect(judge(cmp(op, a("age"), "5"), { age: "5" })).toBe(Unknown);
      expect(judge(cmp(op, "5", 5))).toBe(Unknown);
      expect(judge(cmp(op, "true", true))).toBe(Unknown);
      expect(judge(cmp(op, 1, true))).toBe(Unknown);
    },
  );

  it.each(COMPARISONS)(
    "%s is unknown on a list of choices: selected tests those",
    (op) => {
      const raw = { "contact-methods": ["email"] };
      const list = a("contact-methods");
      expect(judge(cmp(op, list, list), raw)).toBe(Unknown);
      expect(judge(cmp(op, list, "email"), raw)).toBe(Unknown);
    },
  );
});

describe("empty", () => {
  it("is true for a Missing value, never unknown, and for an empty string", () => {
    expect(judge(empty(a("name")))).toBe(true);
    expect(judge(empty(a("name")), { name: "   " })).toBe(true);
    expect(judge(empty(""))).toBe(true);
  });

  it("is false for an answer", () => {
    expect(judge(empty(a("name")), { name: "Ada" })).toBe(false);
    expect(judge(empty(a("age")), { age: 0 })).toBe(false);
  });

  it("is unknown for an Invalid value", () => {
    expect(judge(empty(a("age")), { age: "abc" })).toBe(Unknown);
  });

  it("on a single choice: true unanswered, false answered", () => {
    expect(judge(empty(a("colour")))).toBe(true);
    expect(judge(empty(a("colour")), { colour: "red" })).toBe(false);
  });

  it("on a multiple choice: true for an empty selection, false for one ticked", () => {
    expect(judge(empty(a("roles")), { roles: [] })).toBe(true);
    expect(judge(empty(a("roles")))).toBe(true);
    expect(judge(empty(a("roles")), { roles: ["a"] })).toBe(false);
  });
});

describe("selected", () => {
  it("on a single choice: whether the answer is the option's value", () => {
    expect(judge(selected("colour", "red"), { colour: "red" })).toBe(true);
    expect(judge(selected("colour", "blue"), { colour: "red" })).toBe(false);
  });

  it("on a multiple choice: whether the answers hold the option's value", () => {
    const raw = { "contact-methods": ["sms", "email"] };
    expect(judge(selected("contact-methods", "email"), raw)).toBe(true);
    expect(judge(selected("contact-methods", "phone"), raw)).toBe(false);
  });

  it("works with option values that aren't strings", () => {
    expect(judge(selected("children", "0"), { children: 0 })).toBe(true);
    expect(judge(selected("children", "1"), { children: 0 })).toBe(false);
  });

  it("is unknown unanswered, for an empty selection, or for an Invalid answer", () => {
    expect(judge(selected("colour", "red"))).toBe(Unknown);
    expect(judge(selected("contact-methods", "email"))).toBe(Unknown);
    expect(
      judge(selected("contact-methods", "email"), { "contact-methods": [] }),
    ).toBe(Unknown);
    expect(judge(selected("colour", "red"), { colour: "green" })).toBe(Unknown);
  });

  it("reads the current entry inside a repeat, or the form with scope form", () => {
    const entry: ConditionContext["entry"] = {
      answer: () => "blue",
      value: () => Missing,
    };
    const raw = { colour: "red" };
    expect(judge(selected("colour", "blue"), raw, { entry })).toBe(true);
    expect(judge(selected("colour", "blue", "current"), raw, { entry })).toBe(
      true,
    );
    expect(judge(selected("colour", "red", "form"), raw, { entry })).toBe(true);
  });

  it("throws on a definition bug: scope current outside a repeat, or no such option", () => {
    expect(() => judge(selected("colour", "red", "current"))).toThrow(
      '"colour" has scope "current" outside a repeat',
    );
    expect(() => judge(selected("colour", "green"))).toThrow(
      '"colour" has no option "green"',
    );
    expect(() => judge(selected("name", "red"))).toThrow(
      '"name" has no option "red"',
    );
  });
});

it("reads today as the caller pinned it for the pass", () => {
  const soon = cmp(
    "lt",
    { op: "daysBetween", args: [{ context: "today" }, a("event-date")] },
    14,
  );
  const raw = { "event-date": "2026-10-20" };
  expect(judge(soon, raw)).toBe(false);
  expect(judge(soon, raw, { today: "2026-10-07" })).toBe(true);
});

/*
 * Ported from v1: every evaluateCondition case in
 * packages/form-conditions/src/index.spec.ts. Each shows the v2 condition the
 * converter writes for the v1 row (form-types' v2/expressions.ts table, #68),
 * with `today` pinned where v1 read the clock. A changed result says CHANGED
 * and names the decision. Unknown is never a match: a rule fires only when
 * its condition is true (#68), so every v1 false that becomes unknown still
 * leaves the rule unfired.
 */
describe("ported from v1 evaluateCondition", () => {
  describe('equal "JM" → eq(a, "JM")', () => {
    const condition = cmp("eq", a("nationality"), "JM");

    it("returns true when values match", () => {
      expect(judge(condition, { nationality: "JM" })).toBe(true);
    });

    it("returns false when values differ", () => {
      expect(judge(condition, { nationality: "US" })).toBe(false);
    });

    it("CHANGED: unknown, not false, when the target is unanswered; still no match (#68)", () => {
      expect(judge(condition)).toBe(Unknown);
    });

    it("matches a numeric value against a number answer, typed, not String() (#336, #7)", () => {
      const numeric = cmp("eq", a("age"), 18);
      expect(judge(numeric, { age: "18" })).toBe(true);
      expect(judge(numeric, { age: "19" })).toBe(false);
      // CHANGED: a text answer "18" is not 18, so unknown, never coerced (#7).
      expect(judge(cmp("eq", a("name"), 18), { name: "18" })).toBe(Unknown);
    });
  });

  describe('notEqual "inactive" → any(empty(a), ne(a, "inactive"))', () => {
    const status = a("status");
    const condition = any(empty(status), cmp("ne", status, "inactive"));

    it("returns true when values differ", () => {
      expect(judge(condition, { status: "active" })).toBe(true);
    });

    it("returns false when values match", () => {
      expect(judge(condition, { status: "inactive" })).toBe(false);
    });

    it("returns true when the target is unanswered: kept by any(empty, ne) (Q6 from #16 on #5, #68)", () => {
      expect(judge(condition)).toBe(true);
      // ne alone would be unknown: empty carries the unanswered case.
      expect(judge(cmp("ne", status, "inactive"))).toBe(Unknown);
    });

    it("on a choice, any(empty(a), not(selected(q, option))) does the same", () => {
      const onChoice = any(empty(a("country")), not(selected("country", "us")));
      expect(judge(onChoice, { country: "JM" })).toBe(true);
      expect(judge(onChoice, { country: "US" })).toBe(false);
      expect(judge(onChoice)).toBe(true);
    });
  });

  describe('in ["JM", "BB", "TT"] → any(selected(q, jm), selected(q, bb), selected(q, tt))', () => {
    const condition = any(
      selected("country", "jm"),
      selected("country", "bb"),
      selected("country", "tt"),
    );

    it("returns true when the value is in the list", () => {
      expect(judge(condition, { country: "JM" })).toBe(true);
    });

    it("returns false when the value is not in the list", () => {
      expect(judge(condition, { country: "US" })).toBe(false);
    });

    it("CHANGED: unknown, not false, when the target is unanswered; still no match (#68)", () => {
      expect(judge(condition)).toBe(Unknown);
    });

    it("matches a numeric list entry against a number answer, typed (#336, #7): off a choice, any(eq(a, 1), eq(a, 2), eq(a, 3))", () => {
      const numeric = any(
        ...[1, 2, 3].map((v) => cmp("eq", a("dependants"), v)),
      );
      expect(judge(numeric, { dependants: "2" })).toBe(true);
      expect(judge(numeric, { dependants: "4" })).toBe(false);
    });
  });

  describe('in ["email"] on a multi-select → any(selected(q, email)): membership (Q9 from #16 on #5, #68)', () => {
    const condition = any(selected("contact-methods", "email"));
    const ticked = (...values: string[]) =>
      judge(condition, { "contact-methods": values });

    it("matches when 2+ ticked and one is in the list (#1709 regression)", () => {
      expect(ticked("email", "sms")).toBe(true);
    });

    it("matches a single-element selection", () => {
      expect(ticked("email")).toBe(true);
    });

    it("does not match when no selected option is in the list", () => {
      expect(ticked("sms", "phone")).toBe(false);
    });

    it("CHANGED: an empty selection is unknown, not false; still no match (#106: an empty list is Missing; #68: selected is unknown unanswered)", () => {
      expect(ticked()).toBe(Unknown);
    });

    it('matches a string answer against a numeric list entry (#336): the converter names "2"\'s option', () => {
      const numeric = any(
        ...["1", "2", "3"].map((option) =>
          selected("dependant-counts", option),
        ),
      );
      expect(judge(numeric, { "dependant-counts": ["2", "5"] })).toBe(true);
    });
  });

  describe('in "other", a bare value → any(selected(q, other)): a list of one (#1738)', () => {
    it("matches a single choice", () => {
      const condition = any(selected("condition", "other"));
      expect(judge(condition, { condition: "other" })).toBe(true);
      expect(judge(condition, { condition: "asthma" })).toBe(false);
    });

    it("matches a multi-select", () => {
      const condition = any(selected("conditions", "other"));
      expect(judge(condition, { conditions: ["asthma", "other"] })).toBe(true);
    });

    it('a bare "" matches nothing: no option holds "" (B3), so off a choice any(eq(a, ""))', () => {
      const condition = any(cmp("eq", a("other-condition"), ""));
      // CHANGED: "" reads as unanswered (#106), so unknown, not false; still no match (#68).
      expect(judge(condition, { "other-condition": "" })).toBe(Unknown);
      expect(judge(condition, { "other-condition": "other" })).toBe(false);
    });
  });

  describe("exists → not(empty(a))", () => {
    const condition = not(empty(a("employer")));

    it("returns true for a non-empty string", () => {
      expect(judge(condition, { employer: "ACME" })).toBe(true);
    });

    it("returns false for undefined, null or an empty string", () => {
      expect(judge(condition)).toBe(false);
      expect(judge(condition, { employer: null })).toBe(false);
      expect(judge(condition, { employer: "" })).toBe(false);
    });

    it("returns false for an empty selection and true for a ticked one (#337)", () => {
      const roles = not(empty(a("roles")));
      expect(judge(roles, { roles: [] })).toBe(false);
      expect(judge(roles, { roles: ["a"] })).toBe(true);
    });
  });

  describe("targetStepId → dropped: ids are form-unique (#64), so each step's field has its own id", () => {
    const raw = { "first-nationality": "JM", "second-nationality": "US" };

    it("reads one step's answer", () => {
      expect(judge(cmp("eq", a("first-nationality"), "JM"), raw)).toBe(true);
    });

    it("reads the other step's answer", () => {
      expect(judge(cmp("eq", a("second-nationality"), "JM"), raw)).toBe(false);
    });

    it("reads its own answer where v1 fell back to the last write", () => {
      expect(judge(cmp("eq", a("second-nationality"), "US"), raw)).toBe(true);
    });

    it("exists on an unanswered question is false", () => {
      expect(judge(not(empty(a("nationality"))), raw)).toBe(false);
    });
  });

  it("CHANGED: v1's unknown operator startsWith is false; v2 has startsWith (#68)", () => {
    const condition = cmp("startsWith", a("x"), "foo");
    expect(() => judge(condition, { x: "foobar" })).not.toThrow();
    expect(judge(condition, { x: "foobar" })).toBe(true);
  });

  describe("gte, lte, gt, lt v → the same op on (a, v)", () => {
    const score = (op: string, v: number, raw: unknown) =>
      judge(cmp(op, a("score"), v), { score: raw });

    it("gte: true when target >= value (boundary inclusive)", () => {
      expect(score("gte", 18, "18")).toBe(true);
      expect(score("gte", 18, "17")).toBe(false);
    });

    it("lte: true when target <= value (boundary inclusive)", () => {
      expect(score("lte", 24, "24")).toBe(true);
      expect(score("lte", 24, "25")).toBe(false);
    });

    it("gt: strict greater-than", () => {
      expect(score("gt", 18, "19")).toBe(true);
      expect(score("gt", 18, "18")).toBe(false);
    });

    it("lt: strict less-than", () => {
      expect(score("lt", 24, "23")).toBe(true);
      expect(score("lt", 24, "24")).toBe(false);
    });

    it("CHANGED: a non-numeric or missing answer is unknown, not false; still no match (#68)", () => {
      expect(score("gte", 18, "abc")).toBe(Unknown);
      expect(score("gte", 18, undefined)).toBe(Unknown);
    });
  });

  describe("transform yearsSince → wholeYearsBetween(a, today)", () => {
    const age = {
      op: "wholeYearsBetween",
      args: [a("dob"), { context: "today" }],
    };
    const atLeast16 = cmp("gte", age, 16);
    const atMost24 = cmp("lte", age, 24);
    const bornYearsAgo = (years: number) => ({
      dob: `${2026 - years}-10-04`,
    });

    it("derives age from a date of birth before comparing", () => {
      expect(judge(atLeast16, bornYearsAgo(20))).toBe(true);
      expect(judge(atLeast16, bornYearsAgo(10))).toBe(false);
    });

    it("upper bound: lte 24 rejects an older applicant", () => {
      expect(judge(atMost24, bornYearsAgo(20))).toBe(true);
      expect(judge(atMost24, bornYearsAgo(30))).toBe(false);
    });

    it("CHANGED: a { day, month, year } date is Invalid, so unknown, not true: the browser converts on submit (B2, #7)", () => {
      expect(judge(atLeast16, { dob: { day: 4, month: 10, year: 1986 } })).toBe(
        Unknown,
      );
    });

    it("CHANGED: an empty date is unknown, not false; still no match (#68)", () => {
      expect(judge(atLeast16, { dob: "" })).toBe(Unknown);
    });

    it("composes an age range: all(gte 16, lte 24)", () => {
      expect(judge(all(atLeast16, atMost24), bornYearsAgo(20))).toBe(true);
      expect(judge(all(atLeast16, atMost24), bornYearsAgo(30))).toBe(false);
    });
  });

  describe("transform daysUntil → daysBetween(today, a)", () => {
    const daysUntil = {
      op: "daysBetween",
      args: [{ context: "today" }, a("event-date")],
    };
    const atLeast14 = cmp("gte", daysUntil, 14);
    const under14 = cmp("lt", daysUntil, 14);
    // TODAY is 2026-10-04.
    const ahead = (days: number) => {
      const date = new Date(`${TODAY}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() + days);
      return { "event-date": date.toISOString().slice(0, 10) };
    };

    it("gte 14: matches a date at least 14 days ahead, not one sooner", () => {
      expect(judge(atLeast14, ahead(14))).toBe(true);
      expect(judge(atLeast14, ahead(13))).toBe(false);
    });

    it("lt 14: matches a date inside the window, not one exactly 14 days out", () => {
      expect(judge(under14, ahead(13))).toBe(true);
      expect(judge(under14, ahead(14))).toBe(false);
    });

    it("all(gte 0, lt 14): matches today and inside the window, not the past", () => {
      const window = all(cmp("gte", daysUntil, 0), under14);
      expect(judge(window, ahead(0))).toBe(true);
      expect(judge(window, ahead(13))).toBe(true);
      expect(judge(window, ahead(14))).toBe(false);
      expect(judge(window, ahead(-1))).toBe(false);
    });

    it("CHANGED: an empty date is unknown, not false, for gte and lt; still no match (#68)", () => {
      expect(judge(atLeast14, { "event-date": "" })).toBe(Unknown);
      expect(judge(under14, { "event-date": "" })).toBe(Unknown);
    });
  });
});
