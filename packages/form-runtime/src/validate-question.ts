import type { v2 } from "@govtech-bb/form-types";
import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { z } from "zod";
import {
  type ExpressionContext,
  evaluateExpression,
} from "./evaluate-expression";
import {
  type FileAnswer,
  Invalid,
  Missing,
  type Parsed,
  type Value,
} from "./parse-answer";

/*
 * Running validation rules (#112).
 *
 * What each rule means is form-types' v2/validation.ts (#76). This runs them
 * on a parsed answer (#106), for every kind but date, whose input check and
 * rules are #113's: until then a date rule passes here.
 *
 * - Missing: only `required`, which fails when its `value` is true. Pass the
 *   question as logic leaves it, with setRequired's `value` (#109).
 * - Invalid: the kind's Invalid message alone, under rule id "invalid".
 *   Only a number can arrive Invalid from the browser (".5", "1e3", #106), so
 *   only a number has its own wording. Any other kind is Invalid only in a
 *   crafted request. Both are the owner's wording (#112).
 * - An answer: every rule, in list order, each failure with its id and
 *   message. A repeated question runs each rule on each entry, and fails it
 *   if any entry does. Within an answer, text rules test each line of opening
 *   hours, count rules count a choice's selections or an upload's files, and
 *   maxTotalFileSize totals one entry's files. A value a rule can't read,
 *   such as a number under minLength or text under fileTypes, fails it; no
 *   converted rule meets one.
 * - Bounds of minimum, maximum and equals are expressions (#107), evaluated
 *   once per run: inside a page repeat, pass the entry's resolvers in
 *   `context.entry`. A Missing bound skips its rule; an Invalid one, or one
 *   of the wrong type, fails it.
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
 * | A number field's text read with `Number()`; ".5" or "1e3" passes, "abc" fails each number rule | Invalid: "Enter a number, like 1250 or 0.50" | Changed (owner decisions on #112: numbers read strictly, and this wording): one message, which replaces money-bds's "Enter the amount as a number, like 1250 or 1250.50" for those typings |
 * | A file entry that isn't a file fails each file rule | Invalid                  | Changed for crafted requests only |
 * | pattern compiled with "u", on the trimmed text; a bad regex fails | the authored flags, trimmed; the schema refuses a bad regex | Kept: the converter writes "u" |
 * | Text rules check each item of a list, skipping blanks | each value; the parser drops blanks | Kept |
 * | equal: case-insensitive, or numeric when both sides read as numbers | equals, typed | Kept for the one radio's values |
 * | A reference that is absent skips the rule; a blank one is compared | a Missing bound skips | Kept, see validation.ts note 3 |
 * | scaleBy: value × factor against the bound; no answer skips, no factor fails | the bound divides by a lookup | Kept, see validation.ts note 4 |
 * | itemMaxSize, maxSize in bytes          | maxFileSize, maxTotalFileSize in MB of 1,048,576 bytes | Kept |
 * | fileTypes: the extension, or the MIME type verbatim; jpg and jpeg match | the same, and `isAllowedFileType` checks one file | Kept: `application/octet-stream` proves nothing, as no list names it |
 */

/** A failed rule: its id, or "required" or "invalid", and its message. */
export type RuleError = { ruleId: string; message: v2.RichText };

const MB = 1_048_576;
// The owner's wording (#112), for plain numbers and money amounts alike.
const INVALID_NUMBER = "Enter a number, like 1250 or 0.50";
const INVALID = "Check your answer";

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
 * MIME type. The browser's pre-check and the API's presign gate check each
 * file with this, so they agree.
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
const decimalPlaces = (n: number) => {
  const [digits, exponent = "0"] = String(n).split("e");
  return Math.max(0, (digits.split(".")[1]?.length ?? 0) - Number(exponent));
};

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
    default:
      // dateBefore, dateAfter, dateIn, minAge and maxAge are #113's.
      return true;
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
        message: question.kind === "number" ? INVALID_NUMBER : INVALID,
      },
    ];
  if (question.kind === "hidden") return [];
  const { required, validation = [] } = question;
  if (answer === Missing)
    return required?.value
      ? [{ ruleId: "required", message: required.message }]
      : [];
  const entries = question.repeat ? (answer as Value[]) : [answer];
  return validation.flatMap((rule) => {
    const bound =
      rule.type === "minimum" ||
      rule.type === "maximum" ||
      rule.type === "equals"
        ? evaluateExpression(rule.value, context)
        : undefined;
    if (bound === Missing) return [];
    return entries.every((entry) => passes(rule, entry, bound))
      ? []
      : [{ ruleId: rule.id, message: rule.message }];
  });
};
