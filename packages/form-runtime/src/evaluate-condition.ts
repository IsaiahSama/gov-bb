import type { v2 } from "@govtech-bb/form-types";
import {
  type ExpressionContext,
  evaluateExpression,
} from "./evaluate-expression";
import { Invalid, Missing, type Parsed, isDate, isTime } from "./parse-answer";

/*
 * Evaluating conditions (#108).
 *
 * What each op means is form-types' v2/expressions.ts (#68): conditions are
 * three-valued, and its v1 → v2 table says how each v1 operator converts.
 * Sides are expressions (#107). A rule fires only when its condition is true,
 * so Unknown is never a match.
 *
 * - A comparison needs two strings, two numbers or two booleans. A list or a
 *   file is never compared: `selected` tests a choice's answers.
 * - gt, gte, lt and lte order two numbers, two dates or two times, the last
 *   two as ISO strings. Other text, booleans, or a date against a time, is
 *   unknown. contains, startsWith and endsWith test two strings.
 * - `selected` is unknown for an Invalid answer, as for a Missing one.
 * - Pin `today` in `context.today` once per evaluation pass, so conditions
 *   judged around midnight agree. `scope: "current"` outside a repeat, or an
 *   option the question lacks, throws: the definition is wrong (#90).
 */

/** Neither true nor false: a side is Missing or Invalid, or types differ. */
export const Unknown = Symbol("Unknown");
export type Truth = boolean | typeof Unknown;

export type ConditionContext = ExpressionContext & {
  /** Reads a question by its form-unique id, for `selected`'s options. */
  question: (id: string) => v2.Question;
};

const primitive = (value: Parsed): value is string | number | boolean =>
  typeof value !== "symbol" && typeof value !== "object";

/** Evaluate a condition: true, false or `Unknown`. */
export const evaluateCondition = (
  condition: v2.Condition,
  context: ConditionContext,
): Truth => {
  if (typeof condition === "boolean") return condition;
  const judge = (input: v2.Condition) => evaluateCondition(input, context);
  const evaluate = (input: v2.Expression) => evaluateExpression(input, context);

  switch (condition.op) {
    case "all":
    case "any": {
      // A false decides `all`, a true decides `any`.
      const decides = condition.op === "any";
      const results = condition.conditions.map(judge);
      if (results.includes(decides)) return decides;
      return results.includes(Unknown) ? Unknown : !decides;
    }
    case "not": {
      const result = judge(condition.condition);
      return result === Unknown ? Unknown : !result;
    }
    case "empty": {
      const value = evaluate(condition.value);
      return value === Invalid ? Unknown : value === Missing || value === "";
    }
    case "selected": {
      const { question, option: id, scope } = condition;
      const definition = context.question(question);
      const option =
        definition.kind === "choice" &&
        definition.options.find((option) => option.id === id);
      if (!option) throw new Error(`"${question}" has no option "${id}"`);
      const answer = evaluate({ answer: question, scope });
      if (answer === Missing || answer === Invalid) return Unknown;
      return Array.isArray(answer)
        ? answer.includes(option.value)
        : answer === option.value;
    }
  }

  const left = evaluate(condition.left);
  const right = evaluate(condition.right);
  if (!primitive(left) || !primitive(right) || typeof left !== typeof right)
    return Unknown;
  const text = (test: (left: string, right: string) => boolean) =>
    typeof left === "string" && typeof right === "string"
      ? test(left, right)
      : Unknown;
  switch (condition.op) {
    case "eq":
      return left === right;
    case "ne":
      return left !== right;
    case "contains":
      return text((left, right) => left.includes(right));
    case "startsWith":
      return text((left, right) => left.startsWith(right));
    case "endsWith":
      return text((left, right) => left.endsWith(right));
  }

  if (
    typeof left !== "number" &&
    !(isDate(left) && isDate(right)) &&
    !(isTime(left) && isTime(right))
  )
    return Unknown;
  // Both numbers, or both ISO dates or times, which order as strings.
  const [a, b] = [left, right] as [number, number];
  switch (condition.op) {
    case "gt":
      return a > b;
    case "gte":
      return a >= b;
    case "lt":
      return a < b;
    case "lte":
      return a <= b;
  }
};
