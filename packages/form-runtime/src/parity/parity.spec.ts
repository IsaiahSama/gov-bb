import {
  evaluateFormConditions,
  flattenStepValues,
  evaluateCondition as v1Condition,
  resolveFieldLabel,
} from "@govtech-bb/form-conditions";
import {
  type Primitive,
  durationTransformSchema,
  equalityOperationsSchema,
  primitiveSchema,
  v2,
} from "@govtech-bb/form-types";
import { validateField } from "@govtech-bb/form-validation";
import {
  Missing,
  type RichTextContext,
  Unknown,
  evaluateCondition,
  evaluateLogic,
  evaluateSubmission,
  isDate,
  parseAnswer,
  resolveRichText,
  segmentsToText,
  validateQuestion,
} from "../index";
import { type ConditionRow, type RuleRow, TODAY, v1ToV2 } from "./v1-to-v2";

/*
 * v1 against v2 on the same answers (#116): for every condition operator,
 * transform and validation rule type a recipe uses, the v1 evaluator and the
 * v2 shape v1-to-v2.ts maps it to. They agree, except where a test below
 * shows a difference and names its decision. This is the one list of those
 * differences. v1 is imported here and nowhere else in this package, as
 * devDependencies, so #35 deletes this folder with v1.
 */

const { conditions, rules, references } = v1ToV2;

// v1's browser stores a date as its boxes; v2's sends the ISO date (#7).
const boxes = (question: v2.Question | undefined, raw: unknown) => {
  if (question?.kind !== "date" || !isDate(raw)) return raw;
  const [year, month, day] = raw.split("-");
  return { day, month, year };
};

// v1 reads the clock in America/Barbados: pin it to noon there.
const pin = (today: string) =>
  vi.setSystemTime(new Date(`${today}T12:00:00-04:00`));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  pin(TODAY);
});
afterEach(() => vi.useRealTimers());

type Judged = Pick<ConditionRow, "v1" | "question" | "v2">;

/** Whether v1's condition matches, and v2's truth, on one raw answer. */
const judge = (row: Judged, raw: unknown, today = TODAY) => {
  pin(today);
  const values = { page: { [row.question.id]: boxes(row.question, raw) } };
  return {
    v1: v1Condition(row.v1, values, flattenStepValues(values)),
    v2: evaluateCondition(row.v2, {
      answer: () => parseAnswer(row.question, raw),
      value: () => Missing,
      question: () => row.question,
      today,
    }),
  };
};

/**
 * The messages v1 and v2 show for one raw answer, with `others` answering
 * the questions a bound reads. v2's are resolved to text.
 */
const messages = (
  row: Pick<RuleRow, "v1" | "v2">,
  raw: unknown,
  others: Record<string, unknown> = {},
  today = TODAY,
  // v1's answer, when not the boxes or text the browser sends.
  v1Raw = boxes(row.v2, raw),
) => {
  pin(today);
  const step: Record<string, unknown> = { [row.v1.fieldId]: v1Raw };
  for (const [id, other] of Object.entries(others))
    step[id] = boxes(references[id], other);
  const context: RichTextContext = {
    answer: (id) => parseAnswer(references[id], others[id]),
    value: () => Missing,
    question: (id) => references[id],
    today,
  };
  return {
    v1: validateField(row.v1, v1Raw, { page: step }, step),
    v2: validateQuestion(row.v2, parseAnswer(row.v2, raw), context).map(
      ({ message }) => segmentsToText(resolveRichText(message, context)),
    ),
  };
};

describe("v1 and v2 agree", () => {
  it.each(Object.entries(conditions))("%s", (_, row) => {
    expect(v2.conditionSchema.parse(row.v2)).toEqual(row.v2);
    for (const raw of row.answers) {
      const { v1, v2: truth } = judge(row, raw);
      expect({ raw, fires: truth === true }).toEqual({ raw, fires: v1 });
    }
  });

  it.each(Object.entries(rules))("%s", (_, row) => {
    primitiveSchema.parse(row.v1);
    expect(v2.questionSchema.parse(row.v2)).toEqual(row.v2);
    for (const others of row.others ?? [{}])
      for (const raw of row.answers) {
        const got = messages(row, raw, others);
        expect({ raw, others, shows: got.v2 }).toEqual({
          raw,
          others,
          shows: got.v1,
        });
      }
  });

  it("on every v1 operator and transform", () => {
    const rows = Object.values(conditions);
    expect(new Set(rows.map(({ v1 }) => v1.operator))).toEqual(
      new Set(equalityOperationsSchema.options),
    );
    expect(new Set(rows.flatMap(({ v1 }) => v1.transform ?? []))).toEqual(
      new Set(durationTransformSchema.options),
    );
  });

  it("on every validation rule type the 95 recipes use, with refs and blocks expanded", () => {
    // No recipe uses conditionalOn, future, before, minSelection,
    // maxSelection, notEqual, contains or strictEquality (validation.ts).
    const used = [
      "required",
      "minLength",
      "maxLength",
      "pattern",
      "email",
      "phone",
      "min",
      "max",
      "gt",
      "lt",
      "equal",
      "radio",
      "past",
      "pastOrToday",
      "futureOrToday",
      "after",
      "onOrAfter",
      "onOrBefore",
      "minYear",
      "maxYear",
      "minItems",
      "maxItems",
      "fileTypes",
      "itemMaxSize",
      "maxSize",
    ];
    const pinned = Object.values(rules).flatMap((row) =>
      Object.keys(row.v1.validations ?? {}),
    );
    expect(new Set(pinned)).toEqual(new Set(used));
  });
});

const a = (id: string) => ({ answer: id });
const INVALID_NUMBER = "Enter a number, like 1250 or 0.50";
const INVALID_WHOLE_NUMBER = "Enter a whole number, like 9";

describe("#116's table: each difference, and the decision behind it", () => {
  it("notEqual matches an unanswered question in v1, where `ne` or not(selected) alone is unknown, so the converter writes any(empty(a), …) (B5, Q6 from #16)", () => {
    const row = conditions["notEqual v on a one-option checkbox → the same"];
    const bare = {
      ...row,
      v2: {
        op: "not",
        condition: { op: "selected", question: "resit", option: "yes" },
      } as v2.Condition,
    };
    expect(judge(bare, "")).toEqual({ v1: true, v2: Unknown });
    expect(judge(row, "")).toEqual({ v1: true, v2: true });
  });

  it("v1's first matching conditional* entry wins, v2's last matching rule does, so the converter writes the entries in reverse (#72): nhc-rental-application's owns-property", () => {
    const JOINT = "Do you own any land or property?";
    const SPOUSE = "Do you or your spouse own land or property?";
    const field = {
      label: JOINT,
      conditionalLabel: [
        {
          targetStepId: "applying-with",
          targetFieldId: "applying-with",
          operator: "equal" as const,
          value: "with-another-person",
          label: JOINT,
        },
        {
          targetStepId: "applicant-details",
          targetFieldId: "marital-status",
          operator: "equal" as const,
          value: "married",
          label: SPOUSE,
        },
      ],
    };
    const values = {
      "applying-with": { "applying-with": "with-another-person" },
      "applicant-details": { "marital-status": "married" },
    };
    const radio = (id: string, ...options: string[]) => ({
      type: "question",
      id,
      label: id,
      kind: "choice",
      options: options.map((value) => ({ id: value, label: value, value })),
      config: { selection: "single", presentation: "radio" },
    });
    const page = (id: string, ...elements: unknown[]) => ({
      id,
      title: id,
      role: "questions",
      elements,
    });
    const setLabel = (id: string, when: v2.Condition, value: string) => ({
      id,
      when,
      actions: [{ type: "setLabel", target: "owns-property", value }],
    });
    const entries = [
      setLabel(
        "joint-label",
        {
          op: "selected",
          question: "applying-with",
          option: "with-another-person",
        },
        JOINT,
      ),
      setLabel(
        "spouse-label",
        { op: "selected", question: "marital-status", option: "married" },
        SPOUSE,
      ),
    ];
    const label = (logic: unknown[]) =>
      evaluateLogic(
        {
          timeZone: "America/Barbados",
          steps: [
            page(
              "applying-with",
              radio("applying-with", "with-another-person", "alone"),
            ),
            page(
              "applicant-details",
              radio("marital-status", "married", "single"),
            ),
            page("housing", radio("owns-property", "yes", "no")),
          ],
          logic,
        } as Parameters<typeof evaluateLogic>[0],
        values,
        { today: TODAY },
      ).labels["owns-property"];

    expect(resolveFieldLabel(field, values)).toBe(JOINT);
    expect(label([...entries].reverse())).toBe(JOINT);
    expect(label(entries)).toBe(SPOUSE);
  });

  it("equal on a checkbox compares String(answers) in v1, and selected checks membership; they agree on one-option checkboxes, all an equal reads today (B6, Q9 from #16)", () => {
    const { question } =
      conditions[
        "in [v, …] on a multiple choice → the same: any selected option in the list matches"
      ];
    const row = {
      v1: {
        targetFieldId: "income-types",
        operator: "equal" as const,
        value: "other-income",
      },
      question,
      v2: {
        op: "selected",
        question: "income-types",
        option: "other-income",
      } as v2.Condition,
    };
    expect(judge(row, ["other-income"])).toEqual({ v1: true, v2: true });
    expect(judge(row, ["welfare-grant", "other-income"])).toEqual({
      v1: false,
      v2: true,
    });
  });

  it("a condition reads a later question's answer as it stands, before that question is judged, in v1 and v2 alike (D2, #72), so none of the 16 forward references changes", () => {
    // `early` reads `late`, which a later rule hides; its stale "yes" stays.
    const shown = (target: string, value: string) => ({
      type: "fieldConditionalOn" as const,
      targetFieldId: target,
      operator: "equal" as const,
      value,
    });
    const values = {
      first: { early: "x" },
      second: { gate: "shut", late: "yes" },
    };
    const v1 = evaluateFormConditions(
      {
        steps: [
          {
            stepId: "first",
            elements: [
              { fieldId: "early", behaviours: [shown("late", "yes")] },
            ],
          },
          {
            stepId: "second",
            elements: [
              { fieldId: "gate" },
              { fieldId: "late", behaviours: [shown("gate", "open")] },
            ],
          },
        ],
      },
      values,
    );
    const text = (id: string, visible?: boolean) => ({
      type: "question",
      id,
      label: id,
      kind: "text",
      visible,
    });
    const show = (target: string, read: string, value: string) => ({
      id: target,
      when: { op: "eq", left: a(read), right: value },
      actions: [{ type: "setVisible", targets: [target], value: true }],
    });
    const result = evaluateLogic(
      {
        timeZone: "America/Barbados",
        steps: [
          {
            id: "first",
            title: "first",
            role: "questions",
            elements: [text("early", false)],
          },
          {
            id: "second",
            title: "second",
            role: "questions",
            elements: [text("gate"), text("late", false)],
          },
        ],
        logic: [show("early", "late", "yes"), show("late", "gate", "open")],
      } as Parameters<typeof evaluateLogic>[0],
      values,
      { today: TODAY },
    );
    expect(v1.activeFieldsByInstance.get("first")?.[0].has("early")).toBe(true);
    expect(v1.hiddenFieldsByInstance.get("second")?.[0].has("late")).toBe(true);
    expect(result.visible).toMatchObject({ early: true, late: false });
  });

  it("both skip a cross-field rule whose bound is unanswered (E2, Q2 from #16); v1 compares a blank one, which v2 skips too (validation.ts note 3: every live bound is required)", () => {
    const after =
      rules[
        "after f with no error → dateAfter f, inclusive false, with the sentence v1 shows (the post-office-redirection recipes)"
      ];
    const bounds = rules["referenceFieldId on min, max → the bound is f"];
    expect(messages(after, "2026-11-05")).toEqual({ v1: [], v2: [] });
    expect(messages(bounds, "-1")).toEqual({ v1: [], v2: [] });
    // A blank date fails the rule in v1; a blank number counts as 0.
    expect(
      messages(after, "2026-11-05", { "new-redirection-start-date": "" }),
    ).toEqual({
      v1: ["When do you want the redirection to end? must be after "],
      v2: [],
    });
    expect(
      messages(bounds, "-1", { "start-year": "", "total-rooms": "" }),
    ).toEqual({ v1: ["min"], v2: [] });
  });

  it("yearsSince and wholeYearsBetween agree on 29 February births, a year older on 28 February, as D6 keeps Luxon's count: #116's row no longer applies (D6, Q4 from #16)", () => {
    const condition =
      conditions[
        "transform yearsSince, lt 18 → lt(wholeYearsBetween(a, today), 18)"
      ];
    expect(judge(condition, "2008-02-29", "2026-02-27")).toEqual({
      v1: true,
      v2: true,
    });
    expect(judge(condition, "2008-02-29", "2026-02-28")).toEqual({
      v1: false,
      v2: false,
    });
    const age =
      rules[
        "gt, lt n, transform yearsSince → minAge n + 1, maxAge n - 1 (jobstart-plus-programme)"
      ];
    expect(messages(age, "1992-02-29", {}, "2026-02-27")).toEqual({
      v1: [],
      v2: [],
    });
    expect(messages(age, "1992-02-29", {}, "2026-02-28")).toEqual({
      v1: ["You must be no more than 34 years old"],
      v2: ["You must be no more than 34 years old"],
    });
  });

  it("a radio or dropdown answer that no option holds passes v1's server, and is Invalid in v2 (#7, #29): stricter, and a draft may hold an old option's value", () => {
    const radio = rules["radio → dropped (components/sex)"];
    const dropdown = rules["minLength 2 on a select → dropped"];
    expect(messages(radio, "other")).toEqual({
      v1: [],
      v2: ["Check your answer"],
    });
    expect(messages(dropdown, "dr")).toEqual({
      v1: [],
      v2: ["Check your answer"],
    });
  });

  it("a rule whose bound reads an answer that can't be read fails in v1 and is skipped in v2, where that answer shows its own error (owner decisions on #287)", () => {
    const income =
      rules[
        "max v with scaleBy → maximum divide(v, lookup(f, factors, fallback 0)) (nhc-rental-application)"
      ];
    expect(
      messages(income, "1", { "income-frequency": "fortnightly" }),
    ).toEqual({ v1: ["max"], v2: [] });
    const endYear =
      rules[
        'text years with pattern "^[0-9]{4}$", and gt f with no error → number questions: the pattern as above, and minimum f, inclusive false, with the sentence v1 shows (jobstart-plus-programme)'
      ];
    expect(messages(endYear, "2020", { "primary-start-year": "abc" })).toEqual({
      v1: ["Must be greater than abc"],
      v2: [],
    });
  });

  it("whitespace-only text is an answer in v1 and Missing in v2 (#106, B5): exists no longer matches, and an optional question's rules don't run on it", () => {
    expect(judge(conditions["exists → not(empty(a))"], "   ")).toEqual({
      v1: true,
      v2: false,
    });
    expect(messages(rules["email → email"], "   ")).toEqual({
      v1: ["email"],
      v2: [],
    });
  });

  it("v1 reads a number with Number(); v2 reads plain decimals only, and anything else is Invalid, with one message, a whole number's on a question with an integer rule (#106; owner decisions on #112)", () => {
    const row = rules["min, max n → minimum, maximum n"];
    expect(messages(row, ".5")).toEqual({ v1: [], v2: [INVALID_NUMBER] });
    expect(messages(row, "1e1")).toEqual({ v1: [], v2: [INVALID_NUMBER] });
    expect(messages(row, "abc")).toEqual({
      v1: ["min", "max"],
      v2: [INVALID_NUMBER],
    });
    // jobstart-plus-programme's year was a text question in v1.
    const endYear =
      rules[
        'text years with pattern "^[0-9]{4}$", and gt f with no error → number questions: the pattern as above, and minimum f, inclusive false, with the sentence v1 shows (jobstart-plus-programme)'
      ];
    expect(messages(endYear, "abc", { "primary-start-year": "2010" })).toEqual({
      v1: ["Must be greater than 2010", "End year must be a valid year"],
      v2: [INVALID_WHOLE_NUMBER],
    });
    // A question with an integer rule asks for a whole number, as v1's
    // occupant-age did in its own words (owner decision on #112).
    const age =
      rules[
        'pattern "^\\d+$" on a number → integer (nhc-rental-application\'s occupant-age)'
      ];
    expect(messages(age, ".5")).toEqual({
      v1: ["Enter age as a whole number, like 9"],
      v2: [INVALID_WHOLE_NUMBER],
    });
  });
});

describe("other recorded differences", () => {
  const years =
    rules[
      'pattern "^\\d{4}$" on a number → integer, minimum 1000 and maximum 9999, each with its message (temp-teacher-application-barbados)'
    ];
  const youth =
    rules[
      "minYear n and maxYear with currentYear on a number → minimum n, maximum year(today), and an integer rule with minYear's message (apply-to-the-barbados-youthadvance-corps)"
    ];
  const FUTURE = "Year you started primary school cannot be in the future";
  const IN_FULL =
    "Enter the year you started primary school in full, for example 2015";

  it("a number typed in a longer form reads as the number it names, where v1's pattern tested the text (#106; validation.ts note 2)", () => {
    const message = "Start Year must be a 4-digit year, for example 2008";
    expect(messages(years, "0999")).toEqual({ v1: [], v2: [message] });
    expect(messages(years, "2008.0")).toEqual({ v1: [message], v2: [] });
  });

  it("minYear and maxYear on a number: v1's Luxon fallback took 201501 as a year, and failed both rules on a year that isn't whole; v2 refuses the first and fails only `integer` (validation.ts note 2)", () => {
    expect(messages(youth, "201501")).toEqual({ v1: [], v2: [FUTURE] });
    expect(messages(youth, "2015.5")).toEqual({
      v1: [FUTURE, IN_FULL],
      v2: [IN_FULL],
    });
  });

  it("a v1 rule that becomes several can show its message twice (#160's parity run)", () => {
    const message = "Start Year must be a 4-digit year, for example 2008";
    expect(messages(years, "12.5")).toEqual({
      v1: [message],
      v2: [message, message],
    });
    expect(messages(youth, "0.5")).toEqual({
      v1: [FUTURE, IN_FULL],
      v2: [IN_FULL, IN_FULL],
    });
  });

  it("apply-to-the-barbados-youthadvance-corps years: 0, 1, 120 and 999 lose v1's wrong 'cannot be in the future', and 10000 keeps it but loses 'in full'; 12 and 00, which v1 accepted, are refused (#160's parity run)", () => {
    for (const year of ["0", "1", "120", "999", "10000"])
      expect({ year, ...messages(youth, year) }).toEqual({
        year,
        v1: [FUTURE, IN_FULL],
        v2: year === "10000" ? [FUTURE] : [IN_FULL],
      });
    for (const year of ["12", "00"])
      expect({ year, ...messages(youth, year) }).toEqual({
        year,
        v1: [],
        v2: [IN_FULL],
      });
  });

  it("nhc-rental-application's occupant-age: -1 loses its second message, as -1 is an integer (#160's parity run)", () => {
    const row =
      rules[
        'pattern "^\\d+$" on a number → integer (nhc-rental-application\'s occupant-age)'
      ];
    expect(messages(row, "-1")).toEqual({
      v1: ["Enter age as a whole number, like 9", "Age must be 0 or more"],
      v2: ["Age must be 0 or more"],
    });
  });

  it("a date the API gets as text: v1 read any form Luxon reads, with no 1900 floor; v2 takes an ISO date from 1900 on (#7, #113). Only a crafted request sends one", () => {
    const row = rules["past → dateBefore today, inclusive false"];
    expect(messages(row, "1899-12-31", {}, TODAY, "1899-12-31")).toEqual({
      v1: [],
      v2: ["Year must be 1900 or later"],
    });
    expect(messages(row, "31/12/2000", {}, TODAY, "31/12/2000")).toEqual({
      v1: [],
      v2: ["Q must be a real date"],
    });
    // The boxes v1's browser stores have the floor, as readDateInput does.
    expect(messages(row, "1899-12-31")).toEqual({
      v1: ["Year must be 1900 or later"],
      v2: ["Year must be 1900 or later"],
    });
  });

  it("v1's lte and lt read a blank number as 0; v2's are unknown. No recipe has one: the one numeric condition off a date is gte 1 (#68)", () => {
    expect(judge(conditions["lte n → lte(a, n) (no recipe)"], "")).toEqual({
      v1: true,
      v2: Unknown,
    });
  });

  it("a fieldArray's min and max: v1 never counts its items, as the forms app only hides Add at max; v2 refuses fewer answered items than min, or more than max (owner decision on #214)", () => {
    const v1 = {
      fieldId: "phones",
      label: "phones",
      htmlType: "text",
      behaviours: [{ type: "fieldArray", min: 2, max: 3 }],
      validations: { required: { value: true, error: "required" } },
    } as Primitive;
    const form = {
      timeZone: "America/Barbados",
      locale: "en-GB",
      steps: [
        {
          id: "p",
          title: "p",
          role: "questions",
          elements: [
            {
              type: "question",
              id: "phones",
              label: "phones",
              kind: "text",
              repeat: { min: 2, max: 3 },
              required: { value: true, message: "required" },
            },
          ],
        },
      ],
    } as Parameters<typeof evaluateSubmission>[0];
    const shows = (phones: string[]) => ({
      v1: validateField(v1, phones, { p: { phones } }, { phones }),
      v2: evaluateSubmission(form, { p: { phones } }, { today: TODAY }).errors,
    });
    expect(shows(["1"])).toEqual({
      v1: [],
      v2: { p: { phones: ["Provide at least 2 entries"] } },
    });
    expect(shows(["1", "2", "3", "4"])).toEqual({
      v1: [],
      v2: { p: { phones: ["Provide at most 3 entries"] } },
    });
    expect(shows(["1", "2"])).toEqual({ v1: [], v2: {} });
  });

  it("answers only a crafted request sends are Invalid in v2 (#106): files that aren't a list, or a checkbox value twice", () => {
    const files =
      rules["minItems, maxItems n (files only) → minFiles, maxFiles n"];
    expect(messages(files, { name: "a.jpg", size: 1 })).toEqual({
      v1: ["minItems"],
      v2: ["Check your answer"],
    });
    const checkboxes = {
      v1: {
        fieldId: "income-types",
        label: "income-types",
        htmlType: "checkbox",
        options: [{ label: "other-income", value: "other-income" }],
        validations: { required: { value: true, error: "required" } },
      } as Primitive,
      v2: conditions[
        "in [v, …] on a multiple choice → the same: any selected option in the list matches"
      ].question,
    };
    expect(messages(checkboxes, ["other-income", "other-income"])).toEqual({
      v1: [],
      v2: ["Check your answer"],
    });
  });
});
