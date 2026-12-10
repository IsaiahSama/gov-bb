import { v2 } from "@govtech-bb/form-types";
import type { SubmissionValues } from "./submissions.types";

/*
 * The one place the API finds an answer in the submitted values (#51).
 * Answers are grouped by page key, then question key, and a repeating page's
 * entries are a list under its key (#7). v1's step and field ids are those
 * keys.
 *
 * - A v1 path is "stepId.fieldId". On a repeating step it reads nothing, as
 *   every v1 reader did. A longer path walks to its end, through lists too,
 *   as the payment processor's walk did: "stepId.0.fieldId" reads entry 0,
 *   and "stepId.fieldId.0" a list answer's first item. v1's other readers
 *   read a longer path their own way, and keep it: CAMS reads nothing, and
 *   email reads its first two segments.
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

// A v2 reference's question and the page it sits on.
function find({ reference, form }: Exclude<AnswerAt, string>) {
  for (const page of form.steps) {
    const question = page.elements.find(
      (element) => v2.effectiveId(element) === reference.answer,
    );
    if (question) return { page, question };
  }
  return undefined;
}

function pathOf(at: AnswerAt): Path | undefined {
  if (typeof at === "string") return at.split(".");
  const found = find(at);
  if (!found) return undefined;
  const { page, question } = found;
  const [pageKey, key] = [v2.effectiveKey(page), v2.effectiveKey(question)];
  if (!page.repeat) return [pageKey, key];
  const { reference, entry } = at;
  return reference.scope !== "form" && entry?.page === page.id
    ? [pageKey, entry.index, key]
    : undefined;
}

const isGroup = (node: unknown): node is Record<string, unknown> =>
  typeof node === "object" && node !== null && !Array.isArray(node);

/** The answer at `at`, or undefined. A two-segment path reads from a page
 * group, never from a list. */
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
  return isGroup(group) || (Array.isArray(group) && path.length > 2)
    ? (group as Record<string | number, unknown>)[path[path.length - 1]]
    : undefined;
}

/**
 * A copy of `values` with `value` as a page's answer; `values` itself when
 * `at` names no answer. A step that isn't a group becomes a new group, as
 * v1's catchment fill did. Only the catchment fill writes, to a step's own
 * field, so a v2 reference on a repeating page and a path of three or more
 * segments throw.
 */
export function writeAnswer(
  values: SubmissionValues,
  at: AnswerAt,
  value: unknown,
): SubmissionValues {
  if (typeof at === "string" ? at.split(".").length > 2 : find(at)?.page.repeat)
    throw new Error(
      `writeAnswer: "${typeof at === "string" ? at : at.reference.answer}" is not a page's own answer`,
    );
  const path = pathOf(at);
  if (!path || path.length < 2) return values;
  const [page, question] = path;
  const group = values[page];
  return {
    ...values,
    [page]: { ...(isGroup(group) ? group : {}), [question]: value },
  };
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
