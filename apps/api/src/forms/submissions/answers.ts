import { v2 } from "@govtech-bb/form-types";
import type { SubmissionValues } from "./submissions.types";

/*
 * The one place the API finds an answer in the submitted values (#51).
 * Answers are grouped by page key, then question key, and a repeating page's
 * entries are a list under its key (#7). v1's step and field ids are those
 * keys.
 *
 * - A v1 path is "stepId.fieldId". "stepId.fieldId" on a repeating step
 *   reads nothing, as every v1 reader does; "stepId.0.fieldId" reads entry 0,
 *   as the payment processor and json-logic's `values.step.0.field` do.
 * - A v2 answer reference (#68) names a question by its form-unique id, so it
 *   is read against the form. A question on a repeating page is read only in
 *   the entry being evaluated (`entry`, the page's id and the entry's
 *   index), and not with `scope: "form"`: nothing reads one entry of a repeat
 *   from outside it.
 */

type AnswerReference = Extract<v2.Reference, { answer: string }>;

/** Where an answer sits: a v1 path, or a v2 reference with its form. */
export type AnswerAt =
  | string
  | {
      reference: AnswerReference;
      // The parts `checkCamsFormData` reads: page and question ids, keys and
      // repeats.
      form: v2.CamsForm;
      entry?: { page: string; index: number };
    };

type Path = (string | number)[];

function pathOf(at: AnswerAt): Path | undefined {
  if (typeof at === "string") return at.split(".");
  const { reference, form, entry } = at;
  for (const page of form.steps) {
    const question = page.elements.find(({ id }) => id === reference.answer);
    if (!question) continue;
    const [pageKey, key] = [v2.effectiveKey(page), v2.effectiveKey(question)];
    if (!page.repeat) return [pageKey, key];
    return reference.scope !== "form" && entry?.page === page.id
      ? [pageKey, entry.index, key]
      : undefined;
  }
  return undefined;
}

const isGroup = (node: unknown): node is Record<string, unknown> =>
  typeof node === "object" && node !== null && !Array.isArray(node);

/** The answer at `at`, or undefined. An answer is read from a page group or
 * a repeat entry, never from a list. */
export function readAnswer(values: SubmissionValues, at: AnswerAt): unknown {
  const path = pathOf(at);
  if (!path || path.length < 2) return undefined;
  const group = path
    .slice(0, -1)
    .reduce<unknown>(
      (node, key) =>
        node && typeof node === "object"
          ? (node as Record<string | number, unknown>)[key]
          : undefined,
      values,
    );
  return isGroup(group) ? group[path[path.length - 1]] : undefined;
}

// Copies each level on the way down. A field's group that isn't one becomes
// a new group, as v1's catchment fill did.
function put(node: unknown, [key, ...rest]: Path, value: unknown): unknown {
  if (rest.length === 0)
    return { ...(isGroup(node) ? node : {}), [key]: value };
  const copy = (
    Array.isArray(node) ? [...node] : { ...(isGroup(node) ? node : {}) }
  ) as Record<string | number, unknown>;
  copy[key] = put(copy[key], rest, value);
  return copy;
}

/** A copy of `values` with `value` at `at`; `values` itself when `at`
 * names no answer. */
export function writeAnswer(
  values: SubmissionValues,
  at: AnswerAt,
  value: unknown,
): SubmissionValues {
  const path = pathOf(at);
  if (!path || path.length < 2) return values;
  return put(values, path, value) as SubmissionValues;
}

/**
 * An answer as text for CAMS: trimmed, or null when blank or not text. A
 * list (a fieldArray answer, #2317) joins its non-blank entries comma-space,
 * as the review screen shows it. Null instead would lose the answer, since
 * CAMS also drops an applicant answer from `form_data`.
 */
export function answerText(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (!Array.isArray(value)) return null;
  const entries = value
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim())
    .filter(Boolean);
  return entries.length > 0 ? entries.join(", ") : null;
}
