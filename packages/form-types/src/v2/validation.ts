import { z } from "zod";
import { expressionSchema } from "./expressions";

/*
 * Validation rules (#76).
 *
 * A question carries `required` and an ordered `validation` list of rules, as
 * the canvas does (apps/editor_v2/src/forms/formats/native/schema/types.ts),
 * plus one rule beyond the canvas set: `maxTotalFileSize`. #84 places both on
 * the question. These schemas are strict and replace v1's `ruleValueIssues`
 * for definitions; whether the served contract stays tolerant is #10's. The
 * shared runtime runs the rules (#112, #113).
 *
 * Ids and messages
 * - A rule's `id` is unique within its question. A converted rule keeps
 *   today's validation key as its id (`minLength`, `pastOrToday`), so
 *   overrides convert one to one. A second rule of one type takes a
 *   hyphenated suffix (`pattern-digits`). An override patches a rule by id and
 *   `null` removes it; a patched rule keeps its place and an added one goes
 *   last. That merge is #8's.
 * - Every rule, and `required`, has its own `message`. The runtime writes no
 *   wording of its own, except the date kind's input errors ("must be a real
 *   date", "Year must include 4 numbers", "Year must be 1900 or later"), which
 *   belong to reading a date (#113). Where v1 falls back to
 *   `defaultValidationMessage` or the GOV.UK date wording, the converter
 *   writes the text v1 shows as the message.
 *
 * Running
 * - `required` with `value: true` fails an unanswered question with its
 *   message. Logic's `setRequired` changes `value` (#72). The other rules run
 *   only on an answered question, as today.
 * - Rules run in list order, and each failure reports its message. The order
 *   matters: a date question shows only its first failure today (#113), and
 *   14 recipes depend on their rule order (ADR 0142).
 * - A bound may be an expression (#68). On a repeating page it is evaluated
 *   per entry: a reference reads the current entry, and `scope: "form"` reads
 *   outside the repeat. A bound that is missing (unanswered or hidden) skips
 *   the rule. One that is invalid (a bad date, a division by zero) fails it.
 *
 * Rules
 * - minLength, maxLength: the text's length.
 * - pattern: `new RegExp(pattern, flags)` matches the trimmed text.
 * - email, phone: today's checks (zod's email; libphonenumber, with Barbados
 *   as the default country).
 * - integer: a whole number.
 * - minimum, maximum: the number is at least, or at most, the bound; strictly
 *   when `inclusive` is false.
 * - equals: the answer equals the value, compared typed.
 * - dateBefore, dateAfter: the date is on or before, or on or after, the
 *   bound; strictly when `inclusive` is false. dateIn: one of the dates.
 * - minAge, maxAge: wholeYearsBetween(answer, today) is at least, or at most,
 *   the value (#68's count). `today` is #68's, in America/Barbados; if #88
 *   gives a form a time zone, it is the date there.
 * - minSelections, maxSelections: how many options are selected.
 * - fileTypes: each file's extension or MIME type is in the list. An entry is
 *   a MIME type, ".ext" or "ext", and jpeg and jpg match each other.
 * - minFiles, maxFiles: how many files. maxFileSize: each file's size.
 *   maxTotalFileSize: the files' total size. An MB is 1,048,576 bytes.
 *
 * From v1 (`packages/form-validation/src/rules/`), every rule type and option
 * in the 95 recipes and the registry. `today` is `{ context: "today" }`, and
 * `f` is `{ answer: referenceFieldId }`.
 *
 * | v1                                   | v2                                                   | Today's behaviour |
 * | ------------------------------------ | ---------------------------------------------------- | ----------------- |
 * | required v                           | `required: { value: v, message }`, outside the list  | Kept |
 * | minLength, maxLength n               | minLength, maxLength n                               | Kept |
 * | pattern s                            | pattern s, flags "u"                                 | Kept: v1 compiles every pattern with "u" |
 * | pattern "^yes$" or "^no$" on a radio | equals "yes" or "no"                                 | Kept |
 * | pattern on a number                  | open, see note 2                                     | |
 * | email, phone                         | email, phone                                         | Kept |
 * | min, max n                           | minimum, maximum n                                   | Kept |
 * | gt, lt n                             | minimum, maximum n, inclusive false                  | Kept |
 * | equal v (one radio)                  | equals v                                             | Kept for the radio's values; v1 ignores case |
 * | referenceFieldId on min, max, gt, lt | the bound is f                                       | Kept, see note 3 |
 * | max v with scaleBy                   | maximum divide(v, lookup(f, factors, fallback 0))    | Kept: an unanswered f skips, an unknown one fails (÷ 0). See note 4 |
 * | min n, transform yearsSince          | minAge n                                             | Kept |
 * | gt n, transform yearsSince           | minAge n + 1                                         | Kept: whole years |
 * | max n, transform yearsSince          | maxAge n                                             | Kept |
 * | lt n, transform yearsSince           | maxAge n - 1                                         | Kept: whole years |
 * | min 0, transform daysUntil           | dateAfter today                                      | Kept |
 * | past                                 | dateBefore today, inclusive false                    | Kept |
 * | pastOrToday                          | dateBefore today                                     | Kept |
 * | futureOrToday                        | dateAfter today                                      | Kept |
 * | after f                              | dateAfter f, inclusive false                         | Kept, see notes 1 and 3 |
 * | onOrAfter f                          | dateAfter f                                          | Kept, see note 3 |
 * | onOrBefore f, offsetMonths n         | dateBefore addMonths(f, n)                           | Kept, see note 3 |
 * | minYear, maxYear n on a date         | dateAfter "n-01-01", dateBefore "n-12-31"            | Kept |
 * | minYear, maxYear n on a number       | minimum, maximum n, and one integer rule             | Kept: v1 rejects a year that is not whole |
 * | maxYear with currentYear             | maximum year(today)                                  | Kept |
 * | minItems, maxItems n (files only)    | minFiles, maxFiles n                                 | Kept |
 * | fileTypes                            | fileTypes                                            | Kept |
 * | itemMaxSize bytes                    | maxFileSize bytes / 1,048,576, unit "MB"             | Kept: 5 or 10 MB |
 * | maxSize bytes                        | maxTotalFileSize bytes / 1,048,576, unit "MB"        | Kept: 5, 20 or 25 MB |
 * | radio (components/sex)               | dropped                                              | Kept: v1 skips it, as its value is not a list |
 * | targetStepId, referenceStepId        | dropped: ids are form-unique                         | Kept |
 * | error                                | message; when absent, v1's default wording           | Kept, except note 1 |
 *
 * Nothing uses conditionalOn, future, before, minSelection, maxSelection,
 * notEqual, contains or strictEquality, so they don't convert.
 *
 * Notes
 * 1. Open: the three `after` rules in the post-office-redirection recipes
 *    have no `error`. v1 writes "{label} must be after {the start date}",
 *    with the date the citizen entered. A v2 message is fixed text.
 * 2. Open: 9 recipe rules and components/money-bds put a pattern on a number.
 *    The canvas allows pattern only on text kinds, and a v2 number answer is
 *    a number (#7), not the text typed.
 * 3. v1 skips a rule only when its bound's answer is absent. A blank one is
 *    compared: a blank date fails the rule, and a blank number counts as 0.
 *    v2 skips both. No live verdict changes: every bound is required, except
 *    jobstart-plus-programme's `post-sec-start-year-1`, a year bounding a
 *    `gt`, where 0 and a skip give the same verdict for any year above 0.
 * 4. v1 checks amount × factor <= 3000, and v2 amount <= 3000 ÷ factor.
 *    Floating point can split the two only at the exact limit, which no
 *    amount in cents reaches for nhc-rental-application's factors (4.333333,
 *    2 and 1). #32's parity harness should allow for it.
 */

// Today's validation keys are camelCase; a suffix is hyphenated.
export const ruleIdSchema = z
  .string()
  .regex(
    /^[a-z][a-zA-Z0-9]*(-[a-zA-Z0-9]+)*$/,
    "Use a validation key such as minLength, with an optional -suffix",
  );

const unique = (list: unknown[]) => new Set(list).size === list.length;

// An expression; a literal one must already be of the bound's type.
const bound = (literal: z.ZodType, what: string) =>
  expressionSchema.refine(
    (value) => typeof value === "object" || literal.safeParse(value).success,
    `A literal bound must be ${what}`,
  );

const count = z.number().int().nonnegative();
const rule = { id: ruleIdSchema, message: z.string() };

export const validationRuleSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...rule,
    type: z.enum([
      "minLength",
      "maxLength",
      "minAge",
      "maxAge",
      "minSelections",
      "maxSelections",
      "minFiles",
      "maxFiles",
    ]),
    value: count,
  }),
  z.strictObject({
    ...rule,
    type: z.enum(["minimum", "maximum"]),
    value: bound(z.number(), "a number"),
    inclusive: z.boolean().optional(),
  }),
  z
    .strictObject({
      ...rule,
      type: z.literal("pattern"),
      pattern: z.string().min(1),
      flags: z.string(),
    })
    .refine(({ pattern, flags }) => {
      try {
        new RegExp(pattern, flags);
        return true;
      } catch {
        return false;
      }
    }, "The pattern or its flags are invalid"),
  z.strictObject({ ...rule, type: z.enum(["integer", "email", "phone"]) }),
  z.strictObject({
    ...rule,
    type: z.literal("equals"),
    value: expressionSchema,
  }),
  z.strictObject({
    ...rule,
    type: z.enum(["dateBefore", "dateAfter"]),
    value: bound(z.iso.date(), "a YYYY-MM-DD date"),
    inclusive: z.boolean().optional(),
  }),
  z.strictObject({
    ...rule,
    type: z.literal("fileTypes"),
    value: z.array(z.string().min(1)).min(1).refine(unique, "Repeated type"),
  }),
  z.strictObject({
    ...rule,
    type: z.literal("dateIn"),
    value: z.array(z.iso.date()).min(1).refine(unique, "Repeated date"),
  }),
  z.strictObject({
    ...rule,
    type: z.enum(["maxFileSize", "maxTotalFileSize"]),
    value: z.number().positive(),
    unit: z.literal("MB"),
  }),
]);
export type ValidationRule = z.infer<typeof validationRuleSchema>;

/** A question's `validation`: its rules, in the order they run. */
export const validationSchema = z
  .array(validationRuleSchema)
  .refine(
    (rules) => unique(rules.map(({ id }) => id)),
    "Each rule id must be unique within its question",
  );

/** A question's `required`, kept apart from its rules. */
export const requiredRuleSchema = z.strictObject({
  value: z.boolean(),
  message: z.string(),
});
export type RequiredRule = z.infer<typeof requiredRuleSchema>;
