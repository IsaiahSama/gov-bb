import type { v2 } from "@govtech-bb/form-types";
import {
  Invalid,
  Missing,
  type Parsed,
  type Value,
  isDate,
} from "./parse-answer";

/*
 * Evaluating expressions (#107).
 *
 * The ops and what they mean are form-types' v2/expressions.ts (#68). This
 * evaluates them over parsed values (#106).
 *
 * - An op with an Invalid argument is Invalid, else one with a Missing
 *   argument is Missing. `coalesce` skips a Missing first argument and
 *   `lookup` evaluates only its key and the value it picks. An argument of
 *   the wrong type, a division by zero or a number that isn't finite is
 *   Invalid. Types are #7's: "5" is not 5, and a date is an ISO "YYYY-MM-DD".
 * - `{ answer }` and `{ value }` read through the caller's resolvers, which
 *   return parsed values. Inside a repeat the caller also passes the current
 *   entry's (#72): an unscoped or `scope: "current"` reference reads them,
 *   `scope: "form"` the form's. Outside one, `scope: "current"` throws: the
 *   definition is wrong.
 * - `{ context: "today" }` is the caller's `today` when pinned, else today's
 *   date in the form's `timeZone`, else in America/Barbados (E3).
 *   `submittedAt` is the day the submission's moment fell on in that time
 *   zone, as validateDefinition types it a date (#113); Invalid when `Date`
 *   can't read the moment.
 * - Date ops count calendar dates, with no time of day. Their counts match
 *   v1's Luxon ones in both directions (D6).
 *
 * From v1 (`packages/expressions/src/operations`).
 *
 * | v1                                     | v2                                  | Today's behaviour |
 * | -------------------------------------- | ----------------------------------- | ----------------- |
 * | transform yearsSince                   | wholeYearsBetween(answer, today)    | Kept, 29 February included (D6) |
 * | transform monthsSince                  | monthsBetween(answer, today)        | Kept (no recipe uses it) |
 * | transform daysSince                    | daysBetween(answer, today)          | Kept (no recipe uses it) |
 * | transform daysUntil                    | daysBetween(today, answer)          | Kept |
 * | json-logic `daysBetween`: the absolute difference | daysBetween: negative when end is earlier | Changed; no recipe uses it (D6, C7) |
 * | A date as `{ day, month, year }`, "DD/MM/YYYY" or any ISO form | An ISO "YYYY-MM-DD" only; others are Invalid | Kept: the browser converts on submit (B2, #7) |
 * | NaN for an empty or unreadable date    | Missing or Invalid                  | Kept: a comparison with either is unknown, never true (#68) |
 * | `today` in America/Barbados            | today in the form's `timeZone`, America/Barbados in every converted form | Kept (E3, #88) |
 */

/** Reads an answer or calculated value by its form-unique id, parsed. */
export type Resolver = (id: string) => Parsed;
type Resolvers = { answer: Resolver; value: Resolver };

export type ExpressionContext = Resolvers & {
  /** The current entry's resolvers, when evaluating inside a repeat. */
  entry?: Resolvers;
  /** The form's IANA time zone: America/Barbados when not given. */
  timeZone?: string;
  /** Pins `today`, an ISO date, for tests and the server. */
  today?: string;
  /** Set once the form is submitted. */
  submissionReference?: string;
  /** The moment it was submitted, as the API's ISO timestamp. */
  submittedAt?: string;
};

const DAY = 86_400_000;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** The ISO date a moment falls on in a time zone: `today` there. */
export const dayIn = (timeZone: string, moment: number) => {
  const { year, month, day } = Object.fromEntries(
    new Intl.DateTimeFormat("en", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(moment)
      .map(({ type, value }) => [type, value]),
  );
  return `${year}-${month}-${day}`;
};

// A day past the end of the target month becomes its last day.
const addMonths = (date: string, months: number) => {
  const [year, month, day] = date.split("-").map(Number);
  const index = year * 12 + month - 1 + months;
  const y = Math.floor(index / 12);
  const m = index - y * 12;
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const last = m === 1 && leap ? 29 : DAYS_IN_MONTH[m];
  return [y, m + 1, Math.min(day, last)]
    .map((part, i) => String(part).padStart(i === 0 ? 4 : 2, "0"))
    .join("-");
};

// D6: the largest n where addMonths(start, n) is on or before end; when end
// is earlier, minus the smallest n where addMonths(end, n) is on or after
// start. ISO dates compare as strings.
const monthsBetween = (start: string, end: string) => {
  const months = (date: string) =>
    Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
  // addMonths by n lands in the other date's month; step one further if it
  // overshoots.
  const n = months(end) - months(start);
  const overshoots =
    end >= start ? addMonths(start, n) > end : addMonths(end, -n) < start;
  return overshoots ? n - 1 : n;
};

/**
 * D6's whole years from one ISO date to another, which minAge and maxAge
 * count: n × 12 months, as addMonths(start, m) only grows with m.
 */
export const wholeYearsBetween = (start: string, end: string) =>
  Math.floor(monthsBetween(start, end) / 12);

const ARITHMETIC = {
  add: (x: number, y: number) => x + y,
  subtract: (x: number, y: number) => x - y,
  multiply: (x: number, y: number) => x * y,
  // Dividing by zero isn't finite, so it is Invalid.
  divide: (x: number, y: number) => x / y,
  min: (x: number, y: number) => Math.min(x, y),
  max: (x: number, y: number) => Math.max(x, y),
};

const numbers = (args: Value[]): args is number[] =>
  args.every((arg) => typeof arg === "number");

const finite = (result: number) => (Number.isFinite(result) ? result : Invalid);

/**
 * A number at 12 significant digits, which strips float noise (#156): 5360 ×
 * 0.1725 is 924.5999999999999. For toText and submitted calculated values
 * only, so a chain of ops stays exact. Whole numbers are kept as they are.
 */
export const withoutNoise = (n: number) =>
  Number.isInteger(n) ? n : Number(n.toPrecision(12));

const resolvers = (
  id: string,
  scope: "form" | "current" | undefined,
  context: ExpressionContext,
): Resolvers => {
  if (scope === "form") return context;
  if (context.entry) return context.entry;
  if (scope === "current")
    throw new Error(`"${id}" has scope "current" outside a repeat`);
  return context;
};

/** Evaluate an expression: a value, `Missing` or `Invalid`. */
export const evaluateExpression = (
  expression: v2.Expression,
  context: ExpressionContext,
): Parsed => {
  if (typeof expression !== "object") return expression;
  if ("answer" in expression)
    return resolvers(expression.answer, expression.scope, context).answer(
      expression.answer,
    );
  if ("value" in expression)
    return resolvers(expression.value, expression.scope, context).value(
      expression.value,
    );
  if ("context" in expression) {
    const timeZone = context.timeZone ?? "America/Barbados";
    if (expression.context === "today")
      return context.today ?? dayIn(timeZone, Date.now());
    if (expression.context === "submissionReference")
      return context.submissionReference ?? Missing;
    if (context.submittedAt === undefined) return Missing;
    const moment = Date.parse(context.submittedAt);
    return Number.isNaN(moment) ? Invalid : dayIn(timeZone, moment);
  }

  const evaluate = (input: v2.Expression) => evaluateExpression(input, context);
  if (expression.op === "coalesce") {
    const first = evaluate(expression.args[0]);
    return first === Missing ? evaluate(expression.args[1]) : first;
  }
  if (expression.op === "lookup") {
    const key = evaluate(expression.args[0]);
    if (key === Missing || key === Invalid) return key;
    const entry = expression.entries.find((entry) => entry.key === key);
    return evaluate(entry ? entry.value : expression.fallback);
  }

  const parsed = expression.args.map(evaluate);
  if (parsed.includes(Invalid)) return Invalid;
  if (parsed.includes(Missing)) return Missing;
  const args = parsed as Value[];
  const [a, b] = args;
  switch (expression.op) {
    case "add":
    case "subtract":
    case "multiply":
    case "divide":
    case "min":
    case "max":
      return numbers(args)
        ? finite(args.reduce(ARITHMETIC[expression.op]))
        : Invalid;
    case "round": {
      if (typeof a !== "number") return Invalid;
      const steps = Math.round(a / expression.increment);
      // 1 / 0.01 is exactly 100, and steps / 100 is the double nearest the
      // decimal, where steps * 0.01 can be 0.35000000000000003.
      const per = 1 / expression.increment;
      return finite(
        Number.isInteger(per) ? steps / per : steps * expression.increment,
      );
    }
    case "concat":
      return args.every((arg) => typeof arg === "string")
        ? args.join("")
        : Invalid;
    case "toText":
      if (typeof a === "object") return Invalid;
      return String(typeof a === "number" ? withoutNoise(a) : a);
    case "year":
      return isDate(a) ? Number(a.slice(0, 4)) : Invalid;
    case "addMonths": {
      if (!isDate(a) || !Number.isInteger(b)) return Invalid;
      const date = addMonths(a, b as number);
      return isDate(date) ? date : Invalid;
    }
    case "daysBetween":
    case "monthsBetween":
    case "wholeYearsBetween":
      if (!isDate(a) || !isDate(b)) return Invalid;
      if (expression.op === "daysBetween")
        return (Date.parse(b) - Date.parse(a)) / DAY;
      return expression.op === "monthsBetween"
        ? monthsBetween(a, b)
        : wholeYearsBetween(a, b);
  }
};
