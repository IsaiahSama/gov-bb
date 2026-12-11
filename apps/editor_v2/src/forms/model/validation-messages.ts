/** What the editor once stored for a message nobody had written, whatever the question asked. */
const placeholders = new Set([
  "Enter an answer",
  "Enter a valid answer",
  "Enter a date in the permitted range",
]);

/**
 * Whether a stored error message is the author's own. A blank one, or one of the old placeholders that saved drafts
 * still hold, means none was written: the message is then the default, worded from the question's current label.
 * Rich text, such as a message that shows an answer (#272), is always written.
 */
export const isAuthoredMessage = (message: string | readonly unknown[]) =>
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- A message is the contract's RichText: a string or a list of parts.
  typeof message !== "string" || (!!message.trim() && !placeholders.has(message));

/** Keys used by the existing editable validation-message controls and saved drafts. */
export type ValidationMessageKey =
  | "required"
  | "minLength"
  | "maxLength"
  | "min"
  | "max"
  | "email"
  | "phone"
  | "before"
  | "after"
  | "onOrAfter"
  | "onOrBefore"
  | "minSelection"
  | "maxSelection"
  | "minItems"
  | "maxItems"
  | "fileTypes"
  | "itemMaxSize"
  | "past"
  | "pastOrToday"
  | "future"
  | "futureOrToday"
  | "pattern";

export type RuleName = ValidationMessageKey;

export type ErrorMessage = {
  rule: RuleName;
  label: string;
  message: string;
  default: string;
  pinned: boolean;
};

// SSB's packages/form-validation/src/required-message.ts: punctuation and case don't make a fieldless message useful.
const fieldless = new Set([
  "this field is required",
  "select an option",
  "select an answer",
  "select yes or no",
  "select at least one option",
]);

export function isFieldless(message: string) {
  const wording = message.trim().toLowerCase();
  let end = wording.length;

  while (end > 0 && (wording[end - 1] === "." || wording[end - 1] === "!")) end--;

  return fieldless.has(wording.slice(0, end));
}
