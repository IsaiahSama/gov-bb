import { z } from "zod";
import { idSchema, keySchema } from "./ids";

/*
 * Expressions, conditions and calculated values (#68).
 *
 * These are the canvas's shapes (apps/editor_v2/src/forms/formats/native/
 * schema/types.ts), plus `addMonths`. They are the one expression language
 * for logic, calculated values, validation bounds and processor values.
 * json-logic (`dynamic()`) stays for v1 only. This module defines the shapes
 * and what they mean; the shared runtime evaluates them (#107, #108). It
 * checks shapes only: whether an id exists, and in which scope, is checked
 * against the whole form.
 *
 * Values
 * - A literal is a string, a finite number or a boolean. A date is an ISO
 *   "YYYY-MM-DD" string. Answers are typed (#7), so `"5"` never equals `5`.
 * - A value can be missing (unanswered, or its question is hidden) or invalid
 *   (a bad date, a division by zero). An op with an invalid argument is
 *   invalid, else one with a missing argument is missing. `coalesce` skips a
 *   missing first argument, and `lookup` only needs its key.
 *
 * References
 * - `{ answer: id }` reads a question's answer and `{ value: id }` a
 *   calculated value, by its form-unique id (#64), never with its page.
 * - A logic rule or calculated value with a `scope` runs once per entry of the
 *   repeating page it names (#72). Inside one, a reference reads the current
 *   entry; `scope: "form"` reads a question outside the repeat instead, and
 *   `scope: "current"` names the current entry explicitly. Elsewhere a
 *   reference reads the form, and `scope: "current"` is an error.
 * - Nothing reads one entry of a repeat from outside it. The one recipe that
 *   did (get-a-primary-school-textbook-grant, `guardian-details` on
 *   `child-details.is-parent-or-guardian`) was restructured in #131.
 * - `{ context: "today" }` is today's date in the form's `timeZone` (#88),
 *   America/Barbados in every converted form, as today.
 *   `submissionReference` and `submittedAt` exist once the form is submitted.
 *
 * Expression ops. Numbers in, a number out, unless said otherwise.
 * - add, subtract, multiply, divide, min, max: two or more arguments, left to
 *   right. Dividing by zero is invalid. Results are plain floats, so 5360 ×
 *   0.1725 is 924.5999999999999, and conditions and validation bounds see
 *   that number. Two outlets strip the noise, keeping a number that isn't
 *   whole to 12 significant digits: toText, and a submitted calculated value.
 *   Both give 924.6 (#156). This sets no precision: use round for cents.
 *   Cents are exact below 10 billion.
 * - round: the nearest multiple of `increment`, halves rounding up.
 * - coalesce: the first argument, or the second when the first is missing.
 * - concat: two or more strings joined. toText: its argument as a string.
 * - lookup: the value of the entry whose key equals the argument, compared
 *   typed, else `fallback`.
 * - year: a date's year.
 * - daysBetween(start, end): calendar days from start to end, negative when
 *   end is earlier.
 * - addMonths(date, months): the date `months` whole months later (earlier
 *   when negative), as a date. A day past the end of that month becomes its
 *   last day: 31 August plus 6 is 28 or 29 February. It replaces
 *   `offsetMonths` on date rules (3 recipes).
 * - monthsBetween(start, end): the largest whole n where addMonths(start, n)
 *   is on or before end. 31 January to 28 February is 1. When end is before
 *   start, minus the smallest n where addMonths(end, n) is on or after start:
 *   31 January 2000 back to 30 April 1999 is -10.
 * - wholeYearsBetween(start, end): the same in years, n × 12 months. Someone
 *   born on 29 February is a year older on 28 February in a non-leap year.
 * These date counts are today's (Luxon in America/Barbados). The canvas's own
 * interpreter differs: its monthsBetween ignores the day, its
 * wholeYearsBetween counts 29 February birthdays on 1 March, and it rejects
 * an end before the start.
 *
 * Conditions are three-valued: true, false or unknown. A rule fires only when
 * its condition is true (canvas ADR 0004).
 * - all: false if any is false, else unknown if any is unknown, else true.
 *   any: true if any is true, else unknown if any is unknown, else false.
 *   not: unknown stays unknown.
 * - eq, ne, gt, gte, lt, lte: unknown when either side is missing or invalid,
 *   or the two have different types. gt to lte compare numbers, or dates and
 *   times as their ISO strings.
 * - contains, startsWith, endsWith: on strings.
 * - empty: true when the value is missing, "" or no options selected; never
 *   unknown for a missing value, so it can test an unanswered question.
 *   Unknown when the value is invalid.
 * - selected: true when the question's answer is the option's value, or
 *   holds it on a multiple choice (answers hold option values, #7). Unknown
 *   when unanswered.
 *
 * From v1 (`packages/form-conditions/src/internals.ts`). `a` is
 * `{ answer: targetFieldId }`. The converter types each literal from the
 * question's kind, or as a number when the row has a transform: v1's
 * `gte "25"` with `yearsSince` (jobstart-plus-programme) becomes 25.
 *
 * | v1                          | v2                                                    | Today's behaviour |
 * | --------------------------- | ----------------------------------------------------- | ----------------- |
 * | equal v                     | eq(a, v); on a choice, selected(q, v's option)        | Kept; typed answers replace String() |
 * | notEqual v                  | any(empty(a), ne(a, v)); on a choice, any(empty(a), not(selected(q, v's option))) | Kept: an unanswered question still matches |
 * | in [v, …]                   | any(selected(q, v's option), …); off a choice, any(eq(a, v), …) | Kept: any selected option in the list matches; a bare v is a list of one |
 * | exists                      | not(empty(a))                                         | Kept, except for whitespace-only text, which v1 counts as an answer and the runtime reads as missing (#106): a `career` of only spaces in apply-to-the-barbados-youthadvance-corps no longer shows `alternative-careers` |
 * | gte, lte, gt, lt v          | gte, lte, gt, lt(a, v)                                | Kept in every recipe. v1 reads "" as 0, but its one use off a date is `gte 1` |
 * | transform yearsSince        | wholeYearsBetween(a, today)                           | Kept, 29 February included |
 * | transform monthsSince       | monthsBetween(a, today)                               | Kept (no recipe uses it) |
 * | transform daysSince         | daysBetween(a, today)                                 | Kept (no recipe uses it) |
 * | transform daysUntil         | daysBetween(today, a)                                 | Kept |
 * | targetStepId                | dropped: ids are form-unique                          | Kept |
 * | in a repeat, no targetStepId: the entry, then the form | a rule `scope`, and `scope: "form"` on references outside the repeat | Kept |
 * | targetStepId of a repeat: entry 0 | not expressible                                 | None left: #131 restructured the one recipe |
 * | `{ schoolEmail: { var } }` (processors) | lookup(coalesce(child-school answer, "")), the school table and fallback in the definition | Kept: v1 looks up an unanswered school as no school, so it sends to the fallback |
 */

const literalSchema = z.union([z.string(), z.number(), z.boolean()]);
const scopeSchema = z.enum(["form", "current"]).optional();

export const referenceSchema = z.union([
  z.strictObject({ answer: idSchema, scope: scopeSchema }),
  z.strictObject({ value: idSchema, scope: scopeSchema }),
  z.strictObject({
    context: z.enum(["today", "submissionReference", "submittedAt"]),
  }),
]);
export type Reference = z.infer<typeof referenceSchema>;

const variadicOps = [
  "add",
  "subtract",
  "multiply",
  "divide",
  "min",
  "max",
  "concat",
] as const;
const unaryOps = ["year", "toText"] as const;
const binaryOps = [
  "coalesce",
  "daysBetween",
  "monthsBetween",
  "wholeYearsBetween",
  "addMonths",
] as const;
const comparisonOps = [
  "eq",
  "ne",
  "gt",
  "gte",
  "lt",
  "lte",
  "contains",
  "startsWith",
  "endsWith",
] as const;

type Literal = z.infer<typeof literalSchema>;

// Recursive, so written out: tsc can't emit the inferred declaration.
export type Expression =
  | Literal
  | Reference
  | { op: (typeof variadicOps)[number]; args: Expression[] }
  | { op: (typeof unaryOps)[number]; args: [Expression] }
  | { op: (typeof binaryOps)[number]; args: [Expression, Expression] }
  | {
      op: "round";
      args: [Expression];
      increment: number;
      ties: "towardPositiveInfinity";
    }
  | {
      op: "lookup";
      args: [Expression];
      entries: { key: Literal; value: Expression }[];
      fallback: Expression;
    };

export type Condition =
  | boolean
  | { op: "all" | "any"; conditions: Condition[] }
  | { op: "not"; condition: Condition }
  | { op: (typeof comparisonOps)[number]; left: Expression; right: Expression }
  | { op: "empty"; value: Expression }
  | {
      op: "selected";
      question: string;
      option: string;
      scope?: z.infer<typeof scopeSchema>;
    };

export const expressionSchema: z.ZodType<Expression> = z.lazy(() => {
  const one = z.tuple([expressionSchema]);
  return z.union([
    literalSchema,
    referenceSchema,
    z.strictObject({
      op: z.enum(variadicOps),
      args: z.array(expressionSchema).min(2),
    }),
    z.strictObject({ op: z.enum(unaryOps), args: one }),
    z.strictObject({
      op: z.enum(binaryOps),
      args: z.tuple([expressionSchema, expressionSchema]),
    }),
    z.strictObject({
      op: z.literal("round"),
      args: one,
      increment: z.number().positive(),
      ties: z.literal("towardPositiveInfinity"),
    }),
    z
      .strictObject({
        op: z.literal("lookup"),
        args: one,
        entries: z.array(
          z.strictObject({ key: literalSchema, value: expressionSchema }),
        ),
        fallback: expressionSchema,
      })
      .refine(
        ({ entries }) =>
          new Set(entries.map(({ key }) => key)).size === entries.length,
        "Each lookup key must be unique",
      ),
  ]);
});

export const conditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    z.boolean(),
    z.strictObject({
      op: z.enum(["all", "any"]),
      conditions: z.array(conditionSchema).min(1),
    }),
    z.strictObject({ op: z.literal("not"), condition: conditionSchema }),
    z.strictObject({
      op: z.enum(comparisonOps),
      left: expressionSchema,
      right: expressionSchema,
    }),
    z.strictObject({ op: z.literal("empty"), value: expressionSchema }),
    z.strictObject({
      op: z.literal("selected"),
      question: idSchema,
      // An option id, unique within its question (#84).
      option: idSchema,
      scope: scopeSchema,
    }),
  ]),
);

/**
 * A form-level `calculated[]` entry. Its id and key follow #64. With
 * `submit: true` the value is stored in the answers under the reserved
 * top-level key `_calculated`, by its key (#181, `CALCULATED_KEY`):
 * `{ "_calculated": { <key>: value } }`, and goes to processors. A scoped
 * value sits in a list of entries under its repeating page's key, as that
 * page's answers do (ids.ts). The API computes it itself
 * (`evaluateSubmission`) and never takes the browser's. A missing or invalid
 * value is left out, as an answer is. A number loses its float noise and is
 * otherwise not rounded (#156).
 * Otherwise it only feeds logic and display.
 */
export const calculatedSchema = z.strictObject({
  id: idSchema,
  key: keySchema.optional(),
  valueType: z.enum(["string", "number", "boolean", "date"]),
  expression: expressionSchema,
  submit: z.boolean().optional(),
  // The repeating page it is computed per entry of.
  scope: idSchema.optional(),
});
export type Calculated = z.infer<typeof calculatedSchema>;
