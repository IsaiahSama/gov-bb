import type { v2 } from "@govtech-bb/form-types";

/*
 * Parsing answers by kind (#106).
 *
 * Every raw answer, from the browser's form state or the submitted JSON, is
 * parsed by its question's kind into a value in #7's answer shape, `Missing`
 * or `Invalid`. Everything downstream reads parsed values (#68's semantics).
 *
 * - Missing: undefined, null, a blank or whitespace-only string, or a list
 *   with nothing left in it. Invalid: anything else the kind can't read.
 * - text, long-text, email, phone, address-lookup, hidden: a string, kept as
 *   typed, untrimmed (#76's minLength counts it so).
 * - number: a number, or text that is digits with an optional leading minus
 *   and decimal part (`-?\d+(\.\d+)?`, the canvas interpreter's), trimmed.
 *   One that isn't finite is Invalid.
 * - date: an ISO "YYYY-MM-DD" naming a real day (#7), so "2021-02-29" is
 *   Invalid. The boxes of the date input are read by `readDateInput`, which
 *   writes their errors (#113); the browser submits the ISO date it returns.
 * - time: "HH:MM", 24-hour. boolean: true or false. `false`, a closed
 *   show-hide, is an answer, not Missing.
 * - choice: a single choice answers with one option's value, a multiple one
 *   with a list of them, each once. Values compare typed (#7): "5" is not 5.
 * - file: a list of `{ name, size, type? }`, with a finite size of 0 or more.
 *   Every item must be a file. Other fields on an entry, such as the storage
 *   key, pass through.
 * - opening-hours: a list of strings. Their format is a validation rule's.
 * - A question with `repeat`: a list, each item parsed by the kind.
 * - In a choice, opening-hours or repeat list, a blank item is dropped (a row
 *   added but never filled in). In any list, an empty result is Missing and
 *   one Invalid item makes the whole answer Invalid.
 *
 * From v1, over the 95 recipes with their refs and blocks expanded.
 *
 * | v1                                     | v2                       | Today's behaviour |
 * | -------------------------------------- | ------------------------ | ----------------- |
 * | Emptiness decided in four places (`valueIsEmpty`, `EMPTY_BY_TYPE`, `SHARED_EMPTY_BY_TYPE`, `exists`) | Missing | Kept, except the rows below |
 * | Whitespace-only text, alone or as an item of a repeated text answer: `required` fails it; on an optional question it isn't empty, so the other rules (email, phone, minLength, a pattern that needs a character) run and can fail it, it is submitted, and `exists` is true | Missing | Changed: those rules no longer run and nothing is submitted, on 310 optional text, phone and email fields in 62 recipes. And apply-to-the-barbados-youthadvance-corps shows `alternative-careers` when `career` exists, so a `career` of only spaces no longer shows it (#107) |
 * | `valueIsEmpty(false)` is true, for a checkbox | an answer | Kept: a v2 checkbox is a choice, unticked is "" (#84), and `false` is a closed show-hide, which `exists` already counts as an answer |
 * | Number text read with `Number()` on the server; `<input type="number">`, or free text behind a prefix, in the browser | `-?\d+(\.\d+)?`, trimmed | Kept for every number typed in its shortest form ("12", "-3.25", "0.5"). Longer forms read as the number they name: "1.230", "5.0", "0042", "2015.0". Changed: `Number()` forms that aren't plain decimals, which v1 read as numbers wherever no pattern rule stopped them, are Invalid: "1e3", "2.015e3", "+5", ".5", "5.", "0x10". Of these, `<input type="number">` lets a citizen send ".5", "-.5" and exponents such as "1e3"; "5." and "+5" arrive blank, so Missing. Behind a prefix (a text input) any of them can arrive. Note 2 in form-types' v2/validation.ts lists the rule verdicts this changes |
 * | Date as parts, "DD/MM/YYYY" or any ISO 8601 form Luxon reads (`parseDateValue`) | an ISO "YYYY-MM-DD" only: the parts, "DD/MM/YYYY", a date-time and any other ISO 8601 form Luxon read are Invalid | Kept: the browser converts on submit, with `readDateInput` (#7, #113) |
 * | A choice answer no option holds: accepted by the server | Invalid | Changed for crafted requests only. No live form sets a choice answer from outside its options: none of the 849 choice fields has a default, the 16 parishes an address lookup fills hold every value the geocoder writes (apps/api parish-option-values.spec.ts), and the browser sends only option values. The one field with no options, jobstart-plus-programme's `previous-working-here`, is always empty today and gets an option in v2 (#84) |
 * | A value repeated in a checkbox list    | Invalid                  | Changed for crafted requests only: the browser toggles each option |
 * | A file answer that isn't a list: no files. A size of NaN, -1 or Infinity: a file | Invalid | Changed for crafted requests only |
 * | A fieldArray of blank rows is empty (`isAllBlankStringArray`) | Missing | Kept |
 */

/** No answer: unanswered, blank, or a list with nothing in it. */
export const Missing = Symbol("Missing");
/** An answer its question's kind can't read. */
export const Invalid = Symbol("Invalid");

/** A file entry as the upload widget submits it. */
export type FileAnswer = { name: string; size: number; type?: string };
/** A parsed answer, in #7's shape. */
export type Value = string | number | boolean | FileAnswer | Value[];
export type Parsed = Value | typeof Missing | typeof Invalid;

const NUMBER = /^-?\d+(\.\d+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const blank = (raw: unknown) =>
  raw === undefined ||
  raw === null ||
  (typeof raw === "string" && raw.trim() === "");

// The day must survive the round trip: 31 February would come back as March.
export const isDate = (raw: unknown): raw is string => {
  if (typeof raw !== "string" || !DATE.test(raw)) return false;
  const date = new Date(`${raw}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(raw);
};

export const isTime = (raw: unknown): raw is string =>
  typeof raw === "string" && TIME.test(raw);

const isFile = (entry: unknown): entry is FileAnswer => {
  const file = entry as Partial<FileAnswer> | null;
  return (
    typeof file?.name === "string" &&
    typeof file.size === "number" &&
    Number.isFinite(file.size) &&
    file.size >= 0 &&
    (file.type === undefined || typeof file.type === "string")
  );
};

const text = (raw: unknown): Parsed =>
  blank(raw) ? Missing : typeof raw === "string" ? raw : Invalid;

const list = (raw: unknown, item: (raw: unknown) => Parsed): Parsed => {
  if (blank(raw)) return Missing;
  if (!Array.isArray(raw)) return Invalid;
  const values: Value[] = [];
  for (const entry of raw) {
    const value = item(entry);
    if (value === Invalid) return Invalid;
    if (value !== Missing) values.push(value);
  }
  return values.length > 0 ? values : Missing;
};

const one = (question: v2.Question, raw: unknown): Parsed => {
  if (blank(raw)) return Missing;
  switch (question.kind) {
    case "text":
    case "long-text":
    case "email":
    case "phone":
    case "address-lookup":
    case "hidden":
      return text(raw);
    case "number": {
      const number =
        typeof raw === "number"
          ? raw
          : typeof raw === "string" && NUMBER.test(raw.trim())
            ? Number(raw)
            : Number.NaN;
      return Number.isFinite(number) ? number : Invalid;
    }
    case "date":
      return isDate(raw) ? raw : Invalid;
    case "time":
      return isTime(raw) ? raw : Invalid;
    case "boolean":
      return typeof raw === "boolean" ? raw : Invalid;
    case "choice": {
      const { options } = question;
      const choose = (value: unknown): Parsed =>
        blank(value)
          ? Missing
          : (options.find((option) => option.value === value)?.value ??
            Invalid);
      if (question.config.selection === "single") return choose(raw);
      const values = list(raw, choose);
      return Array.isArray(values) && new Set(values).size < values.length
        ? Invalid
        : values;
    }
    case "file":
      return list(raw, (entry) => (isFile(entry) ? entry : Invalid));
    case "opening-hours":
      return list(raw, text);
  }
};

/** Parse a raw answer by its question's kind: a value, `Missing` or `Invalid`. */
export const parseAnswer = (question: v2.Question, raw: unknown): Parsed =>
  question.kind !== "hidden" && question.repeat
    ? list(raw, (item) => one(question, item))
    : one(question, raw);
