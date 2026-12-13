import { z } from "zod";
import { expressionSchema } from "./expressions";
import type { Question } from "./questions";
import { richTextSchema } from "./rich-text";

/*
 * Validation rules (#76).
 *
 * A question carries `required` and an ordered `validation` list of rules, as
 * the canvas does (apps/editor_v2/src/forms/formats/native/schema/types.ts),
 * plus two rules beyond the canvas set: `maxTotalFileSize` and
 * `maxDecimalPlaces`. #84 places both on the question. These schemas are strict and replace v1's `ruleValueIssues`
 * for definitions; whether the served contract stays tolerant is #10's. The
 * shared runtime runs the rules (#112, #113).
 *
 * Ids and messages
 * - A rule's `id` is unique within its question. A converted rule keeps
 *   today's validation key as its id (`minLength`, `pastOrToday`), so
 *   overrides convert one to one. A second rule of one type takes a
 *   hyphenated suffix (`pattern-digits`), and so does each rule after the
 *   first when one v1 key becomes several (`pattern`, `pattern-min`,
 *   `pattern-max`). An override patches a rule by id and
 *   `null` removes it; a patched rule keeps its place and an added one goes
 *   last. That merge is #8's.
 * - Every rule, and `required`, has its own `message`, in #81's RichText
 *   without links: a plain string, or text with answer references. The GOV.UK
 *   error summary wraps each message in a link, so a link in one would nest
 *   `<a>` in `<a>`. The runtime writes no wording of its own, with two
 *   exceptions. One is the Invalid messages, in the owner's wording (#112):
 *   "Enter a number, like 1250 or 0.50" for a number ("Enter a whole number,
 *   like 9" when it has an `integer` rule), and "Check your answer" for any
 *   other kind. The other is the date kind's input errors ("{label}
 *   must include a {part}", "must be a real date", "Year must include 4
 *   numbers", "Year must be 1900 or later"), which belong to reading a date
 *   (#113). Where v1 falls back to
 *   `defaultValidationMessage` or the GOV.UK date wording, the converter
 *   writes the sentence v1 shows, with a reference where v1 puts an answer in
 *   it (note 1). The cost: the API's 422 body and analytics' rebuilt messages
 *   must resolve those references in the form's `locale` (#88).
 *
 * Running
 * - `required` with `value: true` fails an unanswered question with its
 *   message. Logic's `setRequired` changes `value` (#72). The other rules run
 *   only on an answered question, as today, except that whitespace-only text
 *   is now unanswered (#106): v1 ran an optional question's other rules on
 *   it, and could fail it.
 * - Rules run in list order, and each failure reports its message. The order
 *   matters: a date question shows only its first failure today (#113), and
 *   14 recipes depend on their rule order (ADR 0142).
 * - A bound may be an expression (#68). On a repeating page it is evaluated
 *   per entry: a reference reads the current entry, and `scope: "form"` reads
 *   outside the repeat. A bound that is missing (unanswered or hidden) skips
 *   the rule. One that is invalid fails it, unless an answer it names is
 *   blank or can't be read: then the rule is skipped, and that answer shows
 *   its own error (#287).
 *
 * Rules
 * - minLength, maxLength: the text's length in code points ("😀" is 1),
 *   untrimmed, as v1 counts it: zod 4.6.7, through the root override.
 * - pattern: `new RegExp(pattern, flags)` matches the trimmed text. Flags are
 *   i, m, s, u and v: with g or y, `test` advances `lastIndex`.
 * - email, phone: today's checks (zod's email; libphonenumber, with Barbados
 *   as the default country).
 * - integer: a whole number. maxDecimalPlaces: at most `value` digits after
 *   the point, counted in the number's shortest plain decimal notation (1.5,
 *   not 1.50; 0.0000001, not `String(1e-7)`'s "1e-7"). Count digits; don't
 *   test `n * 100` for a whole number, as 1.15 * 100 is 114.99999999999999.
 *   Both are for number questions.
 * - minimum, maximum: the number is at least, or at most, the bound; strictly
 *   when `inclusive` is false.
 * - equals: the answer equals the value, compared typed.
 * - dateBefore, dateAfter: the date is on or before, or on or after, the
 *   bound; strictly when `inclusive` is false. dateIn: one of the dates.
 * - minAge, maxAge: wholeYearsBetween(answer, today) is at least, or at most,
 *   the value (#68's count). `today` is #68's: the date in the form's
 *   `timeZone` (#88).
 * - minSelections, maxSelections: how many options are selected.
 * - fileTypes: each file's extension or MIME type is in the list. An entry is
 *   a MIME type, ".ext" or "ext", and jpeg and jpg match each other.
 * - minFiles, maxFiles: how many files. maxFileSize: each file's size is at
 *   most the value. maxTotalFileSize: the files' total size is at most the
 *   value. An MB is 1,048,576 bytes.
 * - `ruleKinds`, below, says which question kinds each rule applies to.
 *
 * From v1 (`packages/form-validation/src/rules/`), every rule type and option
 * in the 95 recipes and the registry. `today` is `{ context: "today" }`, and
 * `f` is `{ answer: referenceFieldId }`.
 *
 * | v1                                          | v2                                                   | Today's behaviour |
 * | ------------------------------------------- | ---------------------------------------------------- | ----------------- |
 * | required v                                  | `required: { value: v, message }`, outside the list  | Kept |
 * | minLength, maxLength n                      | minLength, maxLength n                               | Kept |
 * | minLength 2 on a select (7 questions)       | dropped                                              | Kept: every option value has 2 or more characters |
 * | pattern s                                   | pattern s, flags "u"                                 | Kept: v1 compiles every pattern with "u" |
 * | pattern "^yes$" or "^no$" on a radio (14)   | equals "yes" or "no"                                 | Kept |
 * | pattern "^\d+$" on a number (1)             | integer                                              | Kept, see note 2 |
 * | pattern "^\d{4}$" on a number (5)           | integer, minimum 1000 and maximum 9999 (ids pattern, pattern-min, pattern-max), each with the pattern's message | Kept, see note 2 |
 * | pattern "^-?\d+(\.\d{1,2})?$" on a number (3, and components/money-bds) | maxDecimalPlaces 2       | Kept, see note 2 |
 * | jobstart-plus-programme's six year questions: text with pattern "^[0-9]{4}$", and gt f on the three end years | number questions, with the pattern converted as in the `pattern "^\d{4}$" on a number` row; gt f becomes minimum f, inclusive false | Kept, see notes 1 to 3. The answer becomes a number (#7) |
 * | email, phone                                | email, phone                                         | Kept |
 * | min, max n                                  | minimum, maximum n                                   | Kept |
 * | gt, lt n                                    | minimum, maximum n, inclusive false                  | Kept |
 * | equal v (one radio)                         | equals v                                             | Kept for the radio's values; v1 ignores case |
 * | referenceFieldId on min, max, gt, lt        | the bound is f                                       | Kept, see note 3 |
 * | max v with scaleBy                          | maximum divide(v, lookup(f, factors, fallback 0))    | Kept: an unanswered f, or one that isn't an option, skips; an option with no factor fails (÷ 0). Changed for crafted requests only (#287). See note 4 |
 * | min n, transform yearsSince                 | minAge n                                             | Kept |
 * | gt n, transform yearsSince                  | minAge n + 1                                         | Kept: whole years |
 * | max n, transform yearsSince                 | maxAge n                                             | Kept |
 * | lt n, transform yearsSince                  | maxAge n - 1                                         | Kept: whole years |
 * | min 0, transform daysUntil                  | dateAfter today                                      | Kept |
 * | past                                        | dateBefore today, inclusive false                    | Kept |
 * | pastOrToday                                 | dateBefore today                                     | Kept |
 * | futureOrToday                               | dateAfter today                                      | Kept |
 * | after f                                     | dateAfter f, inclusive false                         | Kept, see notes 1 and 3 |
 * | onOrAfter f                                 | dateAfter f                                          | Kept, see note 3 |
 * | onOrBefore f, offsetMonths n                | dateBefore addMonths(f, n)                           | Kept, see note 3 |
 * | minYear, maxYear n on a date                | dateAfter "n-01-01", dateBefore "n-12-31"            | Kept |
 * | minYear, maxYear n on a number              | minimum, maximum n, and an integer rule (id integer) with the minYear rule's message, unless a pattern row gave one | Changed for some answers, and one wording, see note 2 |
 * | maxYear with currentYear                    | maximum year(today)                                  | Kept, see note 2 |
 * | minItems, maxItems n (files only)           | minFiles, maxFiles n                                 | Kept |
 * | fileTypes                                   | fileTypes                                            | Kept |
 * | itemMaxSize bytes                           | maxFileSize bytes / 1,048,576, unit "MB"             | Kept: 5 or 10 MB |
 * | maxSize bytes                               | maxTotalFileSize bytes / 1,048,576, unit "MB"        | Kept: 5, 20 or 25 MB |
 * | radio (components/sex, blocks/personal-information) | dropped                                      | Kept: v1 skips it, as its value is not a list |
 * | targetStepId, referenceStepId               | dropped: ids are form-unique                         | Kept |
 * | error                                       | message; when absent, the sentence v1 shows          | Kept, see note 1 |
 *
 * Nothing uses conditionalOn, future, before, minSelection, maxSelection,
 * notEqual, contains or strictEquality, so they don't convert.
 *
 * Notes
 * 1. Where v1 puts an answer into a message, the v2 message references it.
 *    The three `after` rules in the post-office-redirection recipes have no
 *    `error`, and v1 shows "{label} must be after {the start date}", for
 *    example `["When do you want the redirection to end? must be after ",
 *    { answer: "redirection-start-date", format: { type: "date", style:
 *    "long" } }]`, which reads "5 March 2027" in en-GB, as v1's does.
 *    jobstart-plus-programme's three `gt` rules have none either, and v1 shows
 *    "Must be greater than {the start year}": `["Must be greater than ",
 *    { answer: "primary-start-year" }]`. With no format, the year shows as
 *    stored, without digit grouping (rich-text.ts).
 * 2. A v2 number rule sees the number, not the text typed (#7).
 *    - The pattern rows and the jobstart year questions match v1 for every
 *      number typed in its shortest form. Other typings differ: "1.230",
 *      "5.0", "1e3" and "0042". How those read is the number kind's text
 *      reader's (#106, #113), not these rules'.
 *    - minYear and maxYear on a number: "2015.0", "02015" and "2.015e3",
 *      which v1 rejects, read as 2015 (the reader's, as above). Some shortest
 *      forms change too, by design: v1's `toYear` falls back to a Luxon ISO
 *      parse and accepts 201501, 201512, 2015001, 2015123, 20150101, 20151231
 *      and 19900101 as years. The reader keeps them as they are, and v2's
 *      `maximum` rejects them, which fixes that v1 bug.
 *    - Wording: for a year that isn't whole, such as 2015.5, v1 fails maxYear
 *      and minYear and the field shows the first, maxYear's message. v2 fails
 *      only `integer`, which shows the minYear rule's message. And when a
 *      number can't be read as a year, such as 999, 0, -2015 or 12.5, v1 adds
 *      maxYear's "cannot be in the future" to the pattern or in-full message.
 *      v2 drops it (owner decision on #309, 12 Dec, extending #116's of 10 Dec).
 * 3. v1 skips a rule only when its bound's answer is absent. A blank one is
 *    compared: a blank date fails the rule, and v1's API counts a blank
 *    number as 0. v1's browser holds a blank number as undefined, which
 *    compares as NaN, so even an answer of 0 fails the rule. v2 skips the
 *    rule. Every bound is required, so its own required message fails its
 *    page either way, except jobstart-plus-programme's
 *    `post-sec-start-year-1`, a year bounding a `gt`, where 0 and a skip give
 *    the same verdict for any year above 0000. A year below that fails its
 *    own rules in both, and v2 doesn't add the `gt` message. That year is in
 *    a repeat (#298). v1's API and v2 read the entry's own answer. v1's
 *    browser makes each entry its own step, and a year never typed has no
 *    key, so it reads another entry's start year: "Must be greater than
 *    2020" can block an end year of 2015. v2's fix is owner-accepted (#298).
 *    A bound on another page, named by a `targetStepId`, converts when that
 *    page is earlier and doesn't repeat, and its answer is required and
 *    can't be hidden (#310). From a repeat, v2 reads it with `scope: "form"`,
 *    so every entry compares against that one answer, as in v1. A
 *    `targetStepId` naming a repeat, its own or another, is refused: v1
 *    reads that repeat's first entry.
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
// RichText with no links: the error summary already links each message.
const messageSchema = richTextSchema.refine(
  (text) =>
    typeof text === "string" ||
    !text.some((part) => typeof part === "object" && "link" in part),
  "A message can't hold a link",
);
const rule = { id: ruleIdSchema, message: messageSchema };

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
      "maxDecimalPlaces",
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
      flags: z.string().regex(/^[imsuv]*$/, "Use the flags i, m, s, u and v"),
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

const texts: Question["kind"][] = [
  "text",
  "long-text",
  "email",
  "phone",
  "address-lookup",
];

/**
 * The question kinds each rule type applies to; `equals` applies to any. The
 * definition validator (#90, #153) reports a rule on any other kind. These
 * are the canvas's `allowedKinds` (apps/editor_v2/src/forms/formats/native/
 * schema/validation.ts), plus the two rules beyond its set.
 */
export const ruleKinds: Record<
  Exclude<ValidationRule["type"], "equals">,
  Question["kind"][]
> = {
  minLength: texts,
  maxLength: texts,
  // components/opening-hours checks each line with one.
  pattern: [...texts, "opening-hours"],
  email: texts,
  phone: texts,
  integer: ["number"],
  maxDecimalPlaces: ["number"],
  minimum: ["number"],
  maximum: ["number"],
  dateBefore: ["date"],
  dateAfter: ["date"],
  dateIn: ["date"],
  minAge: ["date"],
  maxAge: ["date"],
  minSelections: ["choice"],
  maxSelections: ["choice"],
  fileTypes: ["file"],
  minFiles: ["file"],
  maxFiles: ["file"],
  maxFileSize: ["file"],
  maxTotalFileSize: ["file"],
};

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
  message: messageSchema,
});
export type RequiredRule = z.infer<typeof requiredRuleSchema>;
