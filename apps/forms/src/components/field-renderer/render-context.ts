import type { AnyFieldApi } from "@tanstack/react-form";
import { type AnyFormApi } from "@tanstack/react-form";
import type {
  ClientFormStep,
  ClientPrimitive,
  FieldValidationProperties,
} from "@forms/types";
import type { FieldArrayBehaviour } from "@govtech-bb/form-types";
import { isDateValidationError } from "@govtech-bb/form-validation";
import type {
  DatePart,
  DateValidationError,
} from "@govtech-bb/form-validation";
import { optionalSuffix } from "./optional-suffix";

/** An inset field entry passed from the parent radio/select group. */
export interface InsetFieldEntry {
  field: ClientPrimitive;
  validationProperties: FieldValidationProperties;
  /**
   * Set when this inset field is itself an option host: its own reveals, so a
   * revealed radio/select nests its answers a level deeper rather than
   * dropping them beside itself.
   */
  insetFieldsByOption?: Map<string, InsetFieldEntry[]>;
}

/**
 * The per-render values each field module needs. Computed once inside the
 * `<form.Field>` render prop by {@link buildFieldRenderContext} and passed to
 * the matching field renderer, so every field type derives its error state,
 * change handler, shared input props and label/hint/error ids the same way.
 */
export function buildFieldRenderContext(args: {
  field: ClientPrimitive;
  form: AnyFormApi;
  f: AnyFieldApi;
  fieldArray?: FieldArrayBehaviour;
  insetFieldsByOption?: Map<string, InsetFieldEntry[]>;
  steps: ClientFormStep[];
  formId?: string;
  previewToken?: string;
  draftToken?: string;
}) {
  const {
    field,
    form,
    f,
    fieldArray,
    insetFieldsByOption,
    steps,
    formId,
    previewToken,
    draftToken,
  } = args;

  let errorMessage = "";
  // Date fields surface a structured { message, parts } error so the
  // failing day/month/year inputs can be highlighted individually.
  let dateError: DateValidationError | undefined;
  if (!f.state.meta.isValid) {
    const rawError: unknown = f.state.meta.errors[0];
    if (isDateValidationError(rawError)) {
      dateError = rawError;
      errorMessage = rawError.message;
    } else if (typeof rawError === "string") {
      errorMessage = rawError;
    }
  }
  const invalid = errorMessage ? true : undefined;
  // A plain string error carries no part information — highlight all.
  const partInvalid = (part: DatePart) =>
    invalid && (dateError?.parts.includes(part) ?? true) ? true : undefined;

  // revalidateLogic holds validation until a submit attempt, so typing in
  // a fresh field never nags. But once a field is showing an error (after
  // Continue/Submit), re-run validation on every change so the message
  // clears the moment the value becomes valid.
  const commitChange = (next: unknown) => {
    f.handleChange(next as never);
    if (!f.state.meta.isValid) void f.validate("submit");
  };

  const hintId = field.hint ? `${field.id}-hint` : undefined;
  const errorId = errorMessage ? `${field.id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;

  // When ui.hideLabel is set, keep the label/legend in the DOM (so the
  // accessible name is preserved) but hide it visually.
  const labelClass = (base: string) =>
    field.ui?.hideLabel ? `${base} govbb-visually-hidden` : base;

  // Muted "(optional)" rendered inside the label/legend (null when required).
  // JSX on purpose: field.label doubles as the check-your-answers key, the
  // repeatable-row aria-label and the error-message name, so the suffix must
  // never be appended to the string.
  const labelSuffix = optionalSuffix(field);

  const sharedProps = {
    type: field.htmlType,
    name: field.name,
    id: field.id,
    disabled: field.disabled,
    placeholder: field.placeholder,
    onBlur: f.handleBlur,
    "aria-describedby": describedBy,
    // Native `step` for time/number inputs — e.g. 30-minute time increments.
    // Ignored by input types that don't support it; React omits the attribute
    // entirely when the value is undefined.
    step: field.step,
  };

  // Surface required state to assistive tech. Not spread onto multi-option
  // checkbox inputs — there it would force every box to be checked.
  const isRequired = field.validations?.required?.value === true;
  const requiredProps = isRequired
    ? { required: true, "aria-required": true }
    : {};

  // GOV.UK telephone pattern: phone inputs carry autocomplete="tel" so
  // the browser can autofill a saved number (WCAG 2.2 SC 1.3.5).
  const autoComplete = field.htmlType === "tel" ? "tel" : undefined;

  return {
    field,
    form,
    f,
    fieldArray,
    errorMessage,
    invalid,
    partInvalid,
    commitChange,
    hintId,
    errorId,
    describedBy,
    labelClass,
    labelSuffix,
    sharedProps,
    requiredProps,
    autoComplete,
    insetFieldsByOption,
    steps,
    formId,
    previewToken,
    draftToken,
  };
}

export type FieldRenderContext = ReturnType<typeof buildFieldRenderContext>;
