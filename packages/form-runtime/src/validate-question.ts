import type { v2 } from "@govtech-bb/form-types";
import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { z } from "zod";
import {
  type ExpressionContext,
  evaluateExpression,
  wholeYearsBetween,
} from "./evaluate-expression";
import {
  type FileAnswer,
  Invalid,
  Missing,
  type Parsed,
  type Value,
  isDate,
} from "./parse-answer";

/*
 * Running validation rules (#112, #113).
 *
 * What each rule means is form-types' v2/validation.ts (#76). This runs them
 * on a parsed answer (#106).
 *
 * - Missing: only `required`, which fails when its `value` is true. Pass the
 *   question as logic leaves it, with setRequired's `value` (#109).
 * - Invalid: one message, under rule id "invalid": "Enter a number, like 1250
 *   or 0.50" for a number ("Enter a whole number, like 9" when it has an
 *   `integer` rule) and "Check your answer" for most kinds, all the owner's
 *   wording (#112), and the date input's "{label} must be a real
 *   date" for a date (below). Only a number can arrive Invalid from the
 *   browser (".5", "1e3", #106); any other kind is Invalid only in a crafted
 *   request.
 * - An answer: every rule, in list order, each failure with its id and
 *   message. A repeated question runs each rule on each entry, and fails it
 *   if any entry does. Within an answer, text rules test each line of opening
 *   hours, count rules count a choice's selections or an upload's files, and
 *   maxTotalFileSize totals one entry's files. A value a rule can't read,
 *   such as a number under minLength or text under fileTypes, fails it; no
 *   converted rule meets one.
 * - Bounds of minimum, maximum, equals, dateBefore and dateAfter are
 *   expressions (#107), evaluated once per run: inside a page repeat, pass
 *   the entry's resolvers in `context.entry`. A Missing bound skips its rule.
 *   So does an Invalid one when any answer the bound names, at any depth
 *   (inside addMonths, lookup or divide too, and in a branch the evaluation
 *   didn't take), is blank or can't be read: that answer shows its own error
 *   (owner decisions on #287). Calculated values (`{ value }`) are not
 *   followed. Any other Invalid bound, such as ÷ 0 when every answer it
 *   names is readable, or one of the wrong type, fails it. minAge and maxAge
 *   count wholeYearsBetween(answer, today) (D6, E3).
 *
 * Dates (#113). A date question shows at most one error, as today: its
 * input's, else its first failing rule's.
 * - `readDateInput` is the date kind's input check on the boxes of the date
 *   input. The browser runs it as the applicant types, and submits the ISO
 *   date it returns (#7). It follows the GOV.UK date input guidance, in v1's
 *   order and wording, and names the boxes to highlight:
 *   1. Every box blank: Missing, so `required` speaks.
 *   2. Some blank: "{label} must include a day" (or "a day and month"),
 *      highlighting those, under rule id "incomplete".
 *   3. A year that isn't 4 digits: "Year must include 4 numbers", "incomplete".
 *   4. A year before 1900: "Year must be 1900 or later", "invalid".
 *   5. An impossible month or day: "{label} must be a real date", "invalid",
 *      highlighting that box, or all three when both are wrong.
 *   A box reads as v1's `Number()` reads it: blank or not a number is blank.
 * - On the answer, as the API gets it: an Invalid date fails with "{label}
 *   must be a real date", and a year before 1900 with the floor's message,
 *   both under "invalid". A rule's failure highlights the whole input.
 * - The label in a message is the question's, as logic leaves it. A link in
 *   it keeps only its text: the error summary already links each message.
 *
 * From v1 (`packages/form-validation/src/validate-field.ts` and `rules/`).
 * validation.ts's table says how each v1 rule converts; this lists what
 * running them changes.
 *
 * | v1                                     | v2                                  | Today's behaviour |
 * | -------------------------------------- | ----------------------------------- | ----------------- |
 * | `required` first; if it fails, only its message | the same                   | Kept |
 * | An empty answer skips every other rule | Missing skips them                  | Kept, except whitespace-only text, now Missing (#106, B5) |
 * | Other failures, in key order           | in list order, with their rule ids  | Kept |
 * | minLength, maxLength count code points (zod 4.6.7, through the root override) | the same: "😀" is 1 | Kept |
 * | A number field's text read with `Number()`; ".5" or "1e3" passes, "abc" fails each number rule | Invalid: "Enter a number, like 1250 or 0.50", or "Enter a whole number, like 9" with an `integer` rule | Changed (owner decisions on #112: numbers read strictly, and this wording): one message, which replaces money-bds's "Enter the amount as a number, like 1250 or 1250.50" for those typings |
 * | A file entry that isn't a file fails each file rule | Invalid                  | Changed for crafted requests only |
 * | pattern compiled with "u", on the trimmed text; a bad regex fails | the authored flags, trimmed; the schema refuses a bad regex | Kept: the converter writes "u" |
 * | Text rules check each item of a list, skipping blanks | each value; the parser drops blanks | Kept |
 * | equal: case-insensitive, or numeric when both sides read as numbers | equals, typed | Kept for the one radio's values |
 * | A reference that is absent skips the rule; a blank one is compared | a Missing bound skips | Kept, see validation.ts note 3 |
 * | scaleBy: value × factor against the bound; no answer skips, no factor fails | the bound divides by a lookup | Kept for an option with no factor, see validation.ts note 4 |
 * | itemMaxSize, maxSize in bytes          | maxFileSize, maxTotalFileSize in MB of 1,048,576 bytes | Kept |
 * | fileTypes: the extension, or the MIME type verbatim; jpg and jpeg match | the same, and `isAllowedFileType` checks one file | Kept: `application/octet-stream` proves nothing, as no list names it |
 * | `validateDateField`: one error, the input's, else the first failing rule's | the same, in list order | Kept |
 * | The input check on the `{ day, month, year }` the browser stores, in the browser and the API | `readDateInput` in the browser; the API gets its ISO date (#7) and checks that it is real and from 1900 on | Kept for every date the browser sends |
 * | A string answer: "must be a real date" if Luxon can't read it; no 1900 floor | an ISO date only, with the floor | Changed for crafted requests only |
 * | "Enter {label}" when nothing is entered and `required` has no `error` | `required`'s message: the converter writes v1's sentence | Kept (E5) |
 * | Date parts as numbers or digit text (#815) | text, as the v2 browser stores it | Kept: `Number()` reads both alike |
 * | GOV.UK wording for a date rule with no `error` | the rule's message: the converter writes v1's sentence | Kept (E5) |
 * | `today` in America/Barbados            | today in the form's `timeZone`      | Kept (E3): America/Barbados in converted forms |
 * | A date reference that is absent skips the rule; a blank or unreadable one fails it | the rule is skipped when any answer its bound names, at any depth, is blank or unreadable | Kept, see validation.ts note 3; the browser sends only readable dates, so the skip changes crafted requests only |
 * | A number reference that can't be read (`Number()` gives NaN) fails the rule, its message showing the reference as typed | the rule is skipped; the reference shows its own error | Changed (owner decision on #287): "Must be greater than abc" no longer shows beside the start year's own error |
 * | scaleBy with an answer that isn't an option fails the rule | the rule is skipped: the answer is unreadable and shows its own error | Changed for crafted requests only (owner decision on #287) |
 * | offsetMonths, clamped to the end of the month | addMonths in the bound      | Kept (D7) |
 * | min, max, gt, lt with transform yearsSince (Luxon's diff) | minAge, maxAge | Kept, 29 February included (D6) |
 * | min 0 with transform daysUntil         | dateAfter today                     | Kept |
 * | minYear, maxYear on a date             | dateAfter, dateBefore a literal date | Kept |
 */

/**
 * A failed rule: its id, or "required", "invalid" or (from readDateInput)
 * "incomplete", and its message.
 */
export type RuleError = { ruleId: string; message: v2.RichText };

const MB = 1_048_576;
// The owner's wording (#112), for plain numbers and money amounts alike.
const INVALID_NUMBER = "Enter a number, like 1250 or 0.50";
// On a number question with an `integer` rule (owner decision on #112).
const INVALID_WHOLE_NUMBER = "Enter a whole number, like 9";
const INVALID = "Check your answer";
// The date input's own errors (#113), in v1's wording.
const YEAR_DIGITS = "Year must include 4 numbers";
const YEAR_FLOOR = "Year must be 1900 or later";

export type DatePart = "day" | "month" | "year";
/** The text in each box of a date input, as the applicant typed it. */
export type DateInput = Partial<Record<DatePart, string>>;
/** A date input's error, with the boxes to highlight. */
export type DateInputError = RuleError & { parts: DatePart[] };

const DATE_PARTS: DatePart[] = ["day", "month", "year"];

// The label, then the rest of the sentence. A link keeps only its text.
const sentence = (label: v2.RichText, rest: string): v2.RichText => [
  ...(typeof label === "string" ? [label] : label).flatMap((part) =>
    typeof part === "object" && "link" in part
      ? typeof part.content === "string"
        ? [part.content]
        : part.content
      : [part],
  ),
  rest,
];
const realDate = (label: v2.RichText) =>
  sentence(label, " must be a real date");

/**
 * The date kind's input check (#113) on the boxes of a date input: #7's ISO
 * answer, Missing when every box is blank, or the error to show.
 */
export const readDateInput = (
  question: v2.Question,
  input: DateInput,
): string | typeof Missing | DateInputError => {
  const numbers = DATE_PARTS.map((part) => Number(input[part] || NaN));
  const blank = DATE_PARTS.filter((_, i) => Number.isNaN(numbers[i]));
  if (blank.length === 3) return Missing;
  if (blank.length > 0)
    return {
      ruleId: "incomplete",
      message: sentence(
        question.label,
        ` must include a ${blank.join(" and ")}`,
      ),
      parts: blank,
    };
  // The text, not the number: "0090" is 4 numbers, "12345" is not.
  if (!/^\d{4}$/.test(String(input.year)))
    return { ruleId: "incomplete", message: YEAR_DIGITS, parts: ["year"] };
  const [day, month, year] = numbers;
  if (year < 1900)
    return { ruleId: "invalid", message: YEAR_FLOOR, parts: ["year"] };
  const wrong: DatePart[] = [];
  if (!Number.isInteger(month) || month < 1 || month > 12) wrong.push("month");
  // With the month wrong too, any day up to 31 could be right.
  const days = wrong.length
    ? 31
    : new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (!Number.isInteger(day) || day < 1 || day > days) wrong.push("day");
  if (wrong.length > 0)
    return {
      ruleId: "invalid",
      message: realDate(question.label),
      parts: wrong.length > 1 ? DATE_PARTS : wrong,
    };
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${input.year}-${pad(month)}-${pad(day)}`;
};

// A file name's lower-case extension: "doc.PDF" is "pdf", "README" is "".
const extension = (name: string) => {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
};

// A fileTypes entry as extensions: "image/jpeg", ".jpeg" and "jpeg" all
// match "jpeg" and "jpg" (#2708).
const extensions = (entry: string) => {
  const lower = entry.toLowerCase();
  const ext = lower.includes("/")
    ? lower.slice(lower.indexOf("/") + 1)
    : lower.replace(/^\./, "");
  return ext === "jpeg" || ext === "jpg" ? ["jpeg", "jpg"] : [ext];
};

/**
 * Whether a fileTypes rule's `types` allow one file, by its extension or its
 * MIME type. The browser's pre-check checks each file with this. The API's
 * presign gate uses form-validation's `fileTypesRunner`, which allows the
 * same files: keep the two in step.
 */
export const isAllowedFileType = (
  file: { name: string; type?: string },
  types: string[],
) => {
  const type = file.type?.toLowerCase();
  return types.some(
    (entry) =>
      extensions(entry).includes(extension(file.name)) ||
      entry.toLowerCase() === type,
  );
};

// Digits after the point in the shortest plain decimal, where String() may
// write an exponent: 1e-7 has 7.
export const decimalPlaces = (n: number) => {
  const [digits, exponent = "0"] = String(n).split("e");
  return Math.max(0, (digits.split(".")[1]?.length ?? 0) - Number(exponent));
};

// The answers an expression names, at any depth, in every branch.
const answersIn = (expression: unknown): v2.Expression[] =>
  typeof expression !== "object" || expression === null
    ? []
    : "answer" in expression
      ? [expression as v2.Expression]
      : Object.values(expression).flatMap(answersIn);

// Whether one answer, or one entry of a repeated question's, passes a rule.
const passes = (
  rule: v2.ValidationRule,
  entry: Value,
  // Invalid matches no value, so it fails every rule that reads it.
  bound: Parsed | undefined,
): boolean => {
  const values = Array.isArray(entry) ? entry : [entry];
  const texts = (test: (text: string) => boolean) =>
    values.every((value) => typeof value === "string" && test(value));
  const numbers = (test: (n: number) => boolean) =>
    values.every((value) => typeof value === "number" && test(value));
  // A value that is an object but not a list is a file (#106).
  const files = (test: (file: FileAnswer) => boolean) =>
    values.every(
      (value) =>
        typeof value === "object" && !Array.isArray(value) && test(value),
    );
  const dates = (test: (date: string) => boolean) =>
    values.every((value) => isDate(value) && test(value));
  // Code points, as v1's zod counts them.
  const length = (text: string) => [...text].length;

  switch (rule.type) {
    case "minLength":
      return texts((text) => length(text) >= rule.value);
    case "maxLength":
      return texts((text) => length(text) <= rule.value);
    case "pattern": {
      const regex = new RegExp(rule.pattern, rule.flags);
      return texts((text) => regex.test(text.trim()));
    }
    case "email":
      return texts((text) => z.email().safeParse(text).success);
    case "phone":
      return texts(
        (text) => parsePhoneNumberFromString(text, "BB")?.isValid() === true,
      );
    case "integer":
      return numbers(Number.isInteger);
    case "maxDecimalPlaces":
      return numbers((n) => decimalPlaces(n) <= rule.value);
    case "minimum":
      return (
        typeof bound === "number" &&
        numbers((n) => (rule.inclusive === false ? n > bound : n >= bound))
      );
    case "maximum":
      return (
        typeof bound === "number" &&
        numbers((n) => (rule.inclusive === false ? n < bound : n <= bound))
      );
    case "equals":
      // A list bound, such as another checkbox's answer: the same selections.
      return Array.isArray(bound)
        ? Array.isArray(entry) &&
            entry.length === bound.length &&
            entry.every((value) => bound.includes(value))
        : values.every((value) => value === bound);
    case "minSelections":
    case "minFiles":
      return values.length >= rule.value;
    case "maxSelections":
    case "maxFiles":
      return values.length <= rule.value;
    case "fileTypes":
      return files((file) => isAllowedFileType(file, rule.value));
    case "maxFileSize":
      return files((file) => file.size <= rule.value * MB);
    case "maxTotalFileSize": {
      // Sizes are 0 or more (#106), so the running total goes over the limit
      // only if the whole total does.
      let total = 0;
      return files((file) => (total += file.size) <= rule.value * MB);
    }
    // ISO dates compare as strings.
    case "dateBefore":
      return (
        isDate(bound) &&
        dates((date) =>
          rule.inclusive === false ? date < bound : date <= bound,
        )
      );
    case "dateAfter":
      return (
        isDate(bound) &&
        dates((date) =>
          rule.inclusive === false ? date > bound : date >= bound,
        )
      );
    case "dateIn":
      return dates((date) => rule.value.includes(date));
    // The bound is today.
    case "minAge":
      return (
        isDate(bound) &&
        dates((date) => wholeYearsBetween(date, bound) >= rule.value)
      );
    case "maxAge":
      return (
        isDate(bound) &&
        dates((date) => wholeYearsBetween(date, bound) <= rule.value)
      );
  }
};

/** Run a question's `required` and rules on its parsed answer. */
export const validateQuestion = (
  question: v2.Question,
  answer: Parsed,
  context: ExpressionContext,
): RuleError[] => {
  if (answer === Invalid)
    return [
      {
        ruleId: "invalid",
        message:
          question.kind === "number"
            ? question.validation?.some((rule) => rule.type === "integer")
              ? INVALID_WHOLE_NUMBER
              : INVALID_NUMBER
            : question.kind === "date"
              ? realDate(question.label)
              : INVALID,
      },
    ];
  if (question.kind === "hidden") return [];
  const { required, validation = [] } = question;
  if (answer === Missing)
    return required?.value
      ? [{ ruleId: "required", message: required.message }]
      : [];
  const entries = question.repeat ? (answer as Value[]) : [answer];
  // ISO dates compare as strings: "1899-12-31" < "1900".
  if (question.kind === "date" && entries.some((date) => String(date) < "1900"))
    return [{ ruleId: "invalid", message: YEAR_FLOOR }];
  const errors = validation.flatMap((rule) => {
    const bound =
      rule.type === "minimum" ||
      rule.type === "maximum" ||
      rule.type === "equals" ||
      rule.type === "dateBefore" ||
      rule.type === "dateAfter"
        ? evaluateExpression(rule.value, context)
        : rule.type === "minAge" || rule.type === "maxAge"
          ? evaluateExpression({ context: "today" }, context)
          : undefined;
    // A blank or unreadable answer the bound names shows its own error
    // (owner decisions on #287).
    const unread =
      bound === Invalid &&
      "value" in rule &&
      answersIn(rule.value).some((read) => {
        const answer = evaluateExpression(read, context);
        return answer === Missing || answer === Invalid;
      });
    if (bound === Missing || unread) return [];
    return entries.every((entry) => passes(rule, entry, bound))
      ? []
      : [{ ruleId: rule.id, message: rule.message }];
  });
  // A date shows only its first failure, as today.
  return question.kind === "date" ? errors.slice(0, 1) : errors;
};
