import { kebabIdSchema } from "../id-pattern";

/*
 * Ids and submitted keys (#64).
 *
 * Every page, element and calculated value has an `id`: kebab-case and unique
 * across the form, all in one namespace. Logic and references name an element
 * by its id alone, never with its page, so v2 has no step-scoped reference
 * fields and no "page.question" paths.
 *
 * A `key` names an answer in the submitted payload. It is optional and
 * defaults to the id (`effectiveKey`). Answers are grouped by page key, then
 * question key (#7), so:
 * - Pages, questions and calculated values have keys. Content does not.
 * - Page keys are unique across the form.
 * - Question keys are unique within their page. A repeating page is one scope:
 *   each entry holds its questions' keys. Questions on different pages may
 *   share a key.
 * - A calculated value's key is unique within the repeating page its `scope`
 *   names, or, with no scope, across the form beside the page keys. Submitted
 *   values (`submit: true`) sit under the reserved top-level key
 *   `_calculated` (`CALCULATED_KEY`, #181), shaped as the answers are: an
 *   unscoped value under its key, a scoped one in a list of entries under
 *   its repeating page's key, entry i holding entry i's values. So
 *   `{ "_calculated": { total: 5, crew: [{ fee: 2 }, { fee: 3 }] } }`, and no
 *   two keys there clash. No page key is `_calculated`: keys are kebab-case.
 *
 * A converted form keeps each step id as its page's key and each field id as
 * its question's key. Where a field id repeats across steps, or equals its own
 * step's id, the question takes a new id and keeps the old one as its key.
 */

/** Where the answers hold submitted calculated values (#181). */
export const CALCULATED_KEY = "_calculated";

/** A page, element or calculated value id. */
export const idSchema = kebabIdSchema;

/**
 * A submitted key. It takes the same characters as an id: converted keys are
 * today's step and field ids, which v1 already holds to `KEBAB_ID_PATTERN`,
 * and kebab-case has no ".", "_" or "/", which answer paths, the forms app's
 * `${page}_${question}` composite and S3 upload keys split on.
 */
export const keySchema = kebabIdSchema;

type Identified = { id: string; key?: string };
// A component ref may leave its id to its component's name (#8, #84).
type RefIdentified = { id?: string; key?: string; ref: string };
// What the v2 form checks read of an element (#84): questions, component refs
// and content blocks all fit.
type ElementIds = (Identified | RefIdentified) & {
  type: string;
  hint?: unknown;
  config?: object;
  submit?: boolean;
  overrides?: { submit?: boolean; hint?: unknown };
};

/**
 * The parts of a form `checkIdsAndKeys` reads: pages (#86) with their
 * elements (#84), and calculated values (#68).
 * - A component ref is a question. Its id is `effectiveId`'s.
 * - Content blocks nested in a question's hint, a ref's `overrides.hint`, a
 *   callout or an expandable share the namespace, so the check reads them
 *   too. List items don't: their ids are unique within their list (#81). A
 *   component's own hint needs the registry: the validator (#90) checks it.
 */
export type FormIds = {
  steps: (Identified & { elements: ElementIds[] })[];
  calculated?: (Identified & { scope?: string })[];
};

// The content blocks an element holds, each with its path in the element: a
// hint's or a ref's override hint's, or a callout's or an expandable's
// `config.blocks`. Inline rich text has no `type`.
const nestedBlocks = ({
  hint,
  config,
  overrides,
}: ElementIds): [ElementIds, PropertyKey[]][] =>
  (
    [
      [hint, ["hint"]],
      [overrides?.hint, ["overrides", "hint"]],
      [
        config && "blocks" in config ? config.blocks : undefined,
        ["config", "blocks"],
      ],
    ] as const
  ).flatMap(([list, at]) =>
    Array.isArray(list)
      ? list.flatMap((block, k): [ElementIds, PropertyKey[]][] =>
          typeof block?.type === "string" ? [[block, [...at, k]]] : [],
        )
      : [],
  );

/** An id: a component ref with none takes its component's name (#8). */
export const effectiveId = (block: Identified | RefIdentified): string =>
  "ref" in block
    ? (block.id ?? block.ref.slice("components/".length))
    : block.id;

/** The key an answer is submitted under: its key, else its id. */
export const effectiveKey = (block: Identified | RefIdentified): string =>
  block.key ?? effectiveId(block);

/** A problem a form-wide check finds, at its path in the form. */
export type FormIssue = { path: PropertyKey[]; message: string };

/**
 * Reports ids used twice in the form and keys used twice in one scope, each
 * at the element that uses it again.
 */
export function checkIdsAndKeys(form: FormIds): FormIssue[] {
  const issues: FormIssue[] = [];
  const ids = new Set<string>();
  // Keys used per scope: a page id, or "" for the form.
  const keys = new Map<string, Set<string>>();

  const addId = (block: Identified | RefIdentified, path: PropertyKey[]) => {
    const id = effectiveId(block);
    if (ids.has(id)) issues.push({ path, message: `duplicate id "${id}"` });
    ids.add(id);
  };
  const addKey = (
    block: Identified | RefIdentified,
    scope: string,
    path: PropertyKey[],
  ) => {
    const key = effectiveKey(block);
    const used = keys.get(scope) ?? new Set<string>();
    if (used.has(key))
      issues.push({
        path,
        message: `duplicate key "${key}" ${scope ? `on page "${scope}"` : "at form level"}`,
      });
    keys.set(scope, used.add(key));
  };

  const addElement = (
    element: ElementIds,
    page: string,
    path: PropertyKey[],
  ) => {
    addId(element, path);
    if (element.type === "question") addKey(element, page, path);
    for (const [block, at] of nestedBlocks(element))
      addElement(block, page, [...path, ...at]);
  };

  form.steps.forEach((step, i) => {
    const path = ["steps", i];
    addId(step, path);
    addKey(step, "", path);
    step.elements.forEach((element, j) =>
      addElement(element, step.id, [...path, "elements", j]),
    );
  });
  form.calculated?.forEach((value, i) => {
    addId(value, ["calculated", i]);
    addKey(value, value.scope ?? "", ["calculated", i]);
  });
  return issues;
}
