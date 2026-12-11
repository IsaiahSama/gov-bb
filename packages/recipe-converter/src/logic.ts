import type {
  Behaviour,
  Condition,
  FieldConditionalOnBehaviour,
  v2,
} from "@govtech-bb/form-types";
import { only, optionId, refuse, type Path } from "./question";

/*
 * Behaviours to logic rules and placement (#264, slice S4): form-types'
 * v2/logic.ts table for fieldConditionalOn, stepConditionalOn and
 * optionalIf, v2/expressions.ts for each condition, and v2/questions.ts for
 * `layout.under`. A condition is converted only where v1 and v2 judge it the
 * same; anything else is refused at its path.
 */

/** A question a condition can read, by its v1 field id. */
export type Target = { stepId: string; question: v2.Question };

const today = { context: "today" } as const;
const TEXT = ["text", "long-text", "email", "phone"];
const COMPARE = { gte: "gte", lte: "lte", gt: "gt", lt: "lt" } as const;
const TRANSFORMS = {
  yearsSince: "wholeYearsBetween",
  monthsSince: "monthsBetween",
  daysSince: "daysBetween",
  daysUntil: "daysBetween",
} as const;

// v1 compares `String(answer)` with `String(value)`, or `Number`s for a
// comparison: the literal v2 compares the typed answer with.
function literal(question: v2.Question, value: unknown, path: Path) {
  if (question.kind === "number" && typeof value !== "boolean") {
    const n = Number(value);
    if (String(value).trim() !== "" && Number.isFinite(n)) return n;
  } else if (question.kind === "boolean") {
    if (value === true || value === "true") return true;
    if (value === false || value === "false") return false;
  } else if (TEXT.includes(question.kind) && typeof value === "string") {
    // An answer is never "": v1's `equal ""` matches an unanswered question.
    if (value !== "") return value;
  }
  return refuse(`a condition value ${JSON.stringify(value)}`, path);
}

/**
 * A v1 condition on `target`, as v2/expressions.ts's table writes it.
 * `path` is where the condition sits in the recipe. `scope: "form"` reads a
 * question outside the repeat the rule runs in (#72).
 */
export function convertCondition(
  c: Condition,
  target: Target,
  path: Path,
  scope?: "form",
): v2.Condition {
  only(
    c,
    ["type", "targetFieldId", "targetStepId", "operator", "value", "transform"],
    path,
  );
  const { question } = target;
  // v1 compares a fieldArray's list as one string.
  if ("repeat" in question && question.repeat)
    refuse("a condition on a repeated question", path);
  const a = { answer: question.id, ...(scope && { scope }) };
  const at = [...path, "value"];
  const values = Array.isArray(c.value) ? c.value : [c.value];

  if (c.transform) {
    const op = COMPARE[c.operator as keyof typeof COMPARE];
    if (!op || question.kind !== "date")
      refuse(`${c.operator} ${c.transform} on ${question.kind}`, path);
    const n = Number(c.value);
    if (Array.isArray(c.value) || !Number.isFinite(n) || c.value === "")
      refuse(`a condition value ${JSON.stringify(c.value)}`, at);
    const args: [v2.Expression, v2.Expression] =
      c.transform === "daysUntil" ? [today, a] : [a, today];
    return {
      op,
      left: { op: TRANSFORMS[c.transform], args },
      right: n,
    };
  }

  if (c.operator === "exists") return { op: "not", condition: empty(a) };

  if (question.kind === "choice") {
    const multiple = question.config.selection === "multiple";
    const selected = (value: unknown): v2.Condition => {
      const option = question.options.find((o) => o.value === String(value));
      if (!option) return refuse(`no option ${String(value)}`, at);
      return {
        op: "selected",
        question: question.id,
        option: option.id,
        ...(scope && { scope }),
      };
    };
    // v1 compares a multiple choice's list as one string.
    if (multiple && c.operator !== "in")
      refuse(`${c.operator} on a multiple choice`, path);
    if (c.operator === "equal" && !Array.isArray(c.value))
      return selected(c.value);
    if (c.operator === "notEqual" && !Array.isArray(c.value))
      return { op: "any", conditions: [empty(a), not(selected(c.value))] };
    if (c.operator === "in")
      return { op: "any", conditions: values.map(selected) };
    return refuse(`${c.operator} on a choice`, path);
  }

  const op = COMPARE[c.operator as keyof typeof COMPARE];
  // v1 compares a number's text: "5.0" isn't "5", which v2's parsed number is.
  if (question.kind === "number" && !op)
    refuse(`${c.operator} on number`, path);
  if (op) {
    // v1 compares Numbers: off a number, of text or a date's boxes.
    if (question.kind !== "number")
      refuse(`${c.operator} on ${question.kind}`, path);
    // v1 reads a blank number as 0 and v2 as Missing, so a comparison 0
    // satisfies would hide a follow-up v1 shows (parity.spec.ts: "v1's lte
    // and lt read a blank number as 0"). The one in use is `gte 1`.
    const n = literal(question, c.value, at) as number;
    if ({ gte: 0 >= n, lte: 0 <= n, gt: 0 > n, lt: 0 < n }[op])
      refuse(`${c.operator} ${n}, which a blank number satisfies`, path);
    return { op, left: a, right: n };
  }
  if (c.operator === "equal" && !Array.isArray(c.value))
    return { op: "eq", left: a, right: literal(question, c.value, at) };
  if (c.operator === "notEqual" && !Array.isArray(c.value))
    return {
      op: "any",
      conditions: [
        empty(a),
        { op: "ne", left: a, right: literal(question, c.value, at) },
      ],
    };
  if (c.operator === "in")
    return {
      op: "any",
      conditions: values.map((v) => ({
        op: "eq",
        left: a,
        right: literal(question, v, at),
      })),
    };
  return refuse(`${c.operator} on ${question.kind}`, path);
}

const empty = (value: v2.Expression): v2.Condition => ({ op: "empty", value });
const not = (condition: v2.Condition): v2.Condition => ({
  op: "not",
  condition,
});

/** A v1 field as buildFieldGroups (apps/forms form-renderer.tsx) reads it. */
export type Placed = {
  fieldId: string;
  htmlType: string;
  options?: unknown[];
  behaviours?: Behaviour[];
  ui?: { indent?: boolean };
};

/** Where a field sits, by v1 field id: a show-hide, or one option. */
export type Placement =
  | { block: string }
  | { question: string; value: string }
  | undefined;

const hostsOptions = (f: Placed) =>
  f.htmlType === "radio" ||
  f.htmlType === "select" ||
  (f.htmlType === "checkbox" && (f.options?.length ?? 0) > 1);

// The one option a reveal names, as buildFieldGroups reads it.
const revealed = (b: FieldConditionalOnBehaviour) =>
  b.operator === "equal" && !Array.isArray(b.value)
    ? String(b.value)
    : b.operator === "in" && Array.isArray(b.value) && b.value.length === 1
      ? String(b.value[0])
      : null;

export const shows = (f: Placed) =>
  (f.behaviours ?? []).filter(
    (b): b is FieldConditionalOnBehaviour => b.type === "fieldConditionalOn",
  );

/**
 * Where the forms app nests `field` among its page's `fields`
 * (v2/questions.ts table, layout-parity-84 on v2-parity-prototypes): under
 * a show-hide it names; else under the option of a question it names that
 * sits at its own level, the inner one of two; else, with `ui.indent`,
 * under the question it reads, as a block; else nowhere. Questions that
 * show each other in a cycle are refused at `path`, `field`'s behaviours:
 * no recipe has one.
 */
export function placement(
  field: Placed,
  fields: Placed[],
  path: Path,
  seen = new Set<string>(),
): Placement {
  if (seen.has(field.fieldId)) refuse("conditions that show each other", path);
  const conditions = shows(field);
  const host = (b: FieldConditionalOnBehaviour) =>
    fields.find((f) => f.fieldId === b.targetFieldId);
  const toggle = conditions.map(host).find((h) => h?.htmlType === "show-hide");
  if (toggle) return { block: toggle.fieldId };
  const named = new Set(
    conditions.map((b) => `${b.targetFieldId}:${revealed(b)}`),
  );
  let best: Placement;
  for (const b of conditions) {
    const h = host(b);
    const value = revealed(b);
    if (!h || !hostsOptions(h) || value === null) continue;
    const outer = placement(
      { ...h, ui: {} },
      fields,
      path,
      new Set([...seen, field.fieldId]),
    );
    if (!outer) best ??= { question: h.fieldId, value };
    else if ("value" in outer && named.has(`${outer.question}:${outer.value}`))
      best = { question: h.fieldId, value };
  }
  if (best || !field.ui?.indent) return best;
  const read = conditions[0] && host(conditions[0]);
  return read ? { block: read.fieldId } : undefined;
}

/** A placement as a `layout`, with the ids the questions took. */
export function layout(
  placed: Placement,
  id: (fieldId: string) => string,
):
  | { under: { block: string } | { question: string; option: string } }
  | undefined {
  if (!placed) return undefined;
  if ("block" in placed) return { under: { block: id(placed.block) } };
  return {
    under: { question: id(placed.question), option: optionId(placed.value) },
  };
}
