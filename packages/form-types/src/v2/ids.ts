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
 * - Provisional: a calculated value's key is unique within the repeating page
 *   its `scope` names, or, with no scope, across the form beside the page
 *   keys. Where a submitted calculated value sits in the answers is still
 *   #7's to settle: an unscoped value at the top level beside the page keys
 *   extends the shape decided there.
 *
 * A converted form keeps each step id as its page's key and each field id as
 * its question's key. Where a field id repeats across steps, or equals its own
 * step's id, the question takes a new id and keeps the old one as its key.
 */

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
// What the check reads of an element (#84): questions, component refs and
// content blocks all fit, as their schemas parse them.
type ElementIds = Identified & {
  type: string;
  hint?: unknown;
  config?: object;
};

/**
 * The parts of a form `checkIdsAndKeys` reads: pages (#86) with their
 * elements as `elementSchema` parses them, and calculated values (#68).
 * - A component ref is a question. Parsed, its id is its component's name
 *   when it sets none (#8).
 * - Content blocks nested in a question's hint, a callout or an expandable
 *   share the namespace, so the check reads them too. List items don't: their
 *   ids are unique within their list (#81).
 */
export type FormIds = {
  steps: (Identified & { elements: ElementIds[] })[];
  calculated?: (Identified & { scope?: string })[];
};

// The content blocks an element holds: a hint's, or a callout's or an
// expandable's `config.blocks`. Inline rich text has no `type`.
const nestedBlocks = ({ hint, config }: ElementIds): ElementIds[] =>
  [hint, config && "blocks" in config ? config.blocks : undefined]
    .flatMap((list) => (Array.isArray(list) ? list : []))
    .filter((block) => typeof block?.type === "string");

/** The key an answer is submitted under: its key, else its id. */
export const effectiveKey = (block: Identified): string =>
  block.key ?? block.id;

/** Reports ids used twice in the form and keys used twice in one scope. */
export function checkIdsAndKeys(form: FormIds): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  // Keys used per scope: a page id, or "" for the form.
  const keys = new Map<string, Set<string>>();

  const addId = ({ id }: Identified) => {
    if (ids.has(id)) errors.push(`duplicate id "${id}"`);
    ids.add(id);
  };
  const addKey = (block: Identified, scope: string) => {
    const key = effectiveKey(block);
    const used = keys.get(scope) ?? new Set<string>();
    if (used.has(key))
      errors.push(
        `duplicate key "${key}" ${scope ? `on page "${scope}"` : "at form level"}`,
      );
    keys.set(scope, used.add(key));
  };

  const addElement = (element: ElementIds, page: string) => {
    addId(element);
    if (element.type === "question") addKey(element, page);
    for (const block of nestedBlocks(element)) addElement(block, page);
  };

  for (const step of form.steps) {
    addId(step);
    addKey(step, "");
    for (const element of step.elements) addElement(element, step.id);
  }
  for (const value of form.calculated ?? []) {
    addId(value);
    addKey(value, value.scope ?? "");
  }
  return errors;
}
