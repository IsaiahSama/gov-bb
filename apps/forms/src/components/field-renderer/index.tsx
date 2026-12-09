import type { ReactNode } from "react";
import type {
  ClientFormStep,
  ClientPrimitive,
  FieldValidationProperties,
  FieldViewModel,
  FieldViewOption,
} from "@forms/types";
import { isFieldVisible } from "@forms/lib";
import type {
  FieldArrayBehaviour,
  Option,
  PrimitiveUI,
  ValidationRule,
} from "@govtech-bb/form-types";
import { FieldView } from "./field-view";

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

const toOption = (option: Option): FieldViewOption => ({
  id: option.value,
  label: option.label,
  value: option.value,
});

/**
 * The v1 adapter: builds the field components' view model from a v1 field. It
 * is the only field-renderer code that reads the v1 `htmlType`, `ui`,
 * `validations`, `behaviours` and `geocodeTargets`.
 */
export function fieldViewModelFromV1(field: ClientPrimitive): FieldViewModel {
  const ui: PrimitiveUI = field.ui ?? {};
  const rules: ValidationRule = field.validations ?? {};
  const fieldArray = field.behaviours?.find(
    (b): b is FieldArrayBehaviour => b.type === "fieldArray",
  );
  // Sibling field ids share this field's step prefix (id = `<prefix><fieldId>`).
  const stepPrefix = field.id.slice(0, field.id.length - field.fieldId.length);
  const siblingId = (fieldId?: string) =>
    fieldId ? `${stepPrefix}${fieldId}` : undefined;
  const targets = field.geocodeTargets;

  // #2384: `fileTypes` is declared `string[]`, but a builder-authored recipe
  // reached production carrying a comma-separated string, so `.map` threw and
  // the error boundary replaced the whole step with "Something went wrong".
  // The recipe schema now rejects that shape; normalise here too.
  const fileTypes: unknown = rules.fileTypes?.value;
  const itemMaxSize = rules.itemMaxSize;

  return {
    id: field.id,
    name: field.name,
    stepId: field.stepId,
    fieldId: field.fieldId,
    // A `ui.hidden` field is submitted but not shown, unlike `isHidden`. A
    // content block holds no value, so it stays content.
    type: ui.hidden && field.htmlType !== "content" ? "hidden" : field.htmlType,
    label: field.label,
    labelText: field.label,
    hint: field.hint,
    hideLabel: ui.hideLabel === true,
    // The validator's check: a rule that is absent or `value: false` is
    // optional; a bare rule or `value: true` is required.
    required: rules.required !== undefined && rules.required.value !== false,
    // A parish an address lookup fills is decided by the location, so it is
    // shown but can't be changed. Its value is still submitted.
    disabled:
      field.disabled ||
      (field.htmlType === "select" && field.filledByAddressLookup === true),
    placeholder: field.placeholder,
    mask: field.mask,
    prefix: ui.prefix,
    step: field.step,
    width: ui.width,
    indented: ui.indent === true,
    options: field.options?.map(toOption),
    groups: field.groups?.map((group) => ({
      ...group,
      options: group.options.map(toOption),
    })),
    repeat: fieldArray && {
      min: fieldArray.min,
      max: fieldArray.max,
      addLabel: fieldArray.addAnotherLabel,
    },
    defaultValue: field.defaultValue as string | undefined,
    addressTargets: targets && {
      line2: siblingId(targets.line2FieldId),
      parish: siblingId(targets.parishFieldId),
      coordinates: siblingId(targets.coordinatesFieldId),
    },
    file:
      field.htmlType === "file"
        ? {
            multiple: field.multiple ?? false,
            types: Array.isArray(fileTypes)
              ? fileTypes
              : typeof fileTypes === "string"
                ? fileTypes
                    .split(",")
                    .map((type) => type.trim())
                    .filter(Boolean)
                : [],
            typesError: rules.fileTypes?.error,
            maxSize: rules.maxSize?.value as number | undefined,
            itemMaxSize:
              typeof itemMaxSize?.value === "number" && itemMaxSize.value > 0
                ? { value: itemMaxSize.value, error: itemMaxSize.error }
                : undefined,
          }
        : undefined,
    content: field.content,
    variant: field.variant,
    summary: field.summary,
  };
}

/** Renders a v1 field, if it shows, through the shared field components. */
export default function FieldRenderer({
  form,
  field,
  steps,
  validationProperties,
  insetFieldsByOption,
  formId,
  previewToken,
  children,
}: {
  // Needs the React `.Field` component from useForm()'s ReactFormExtendedApi,
  // which AnyFormApi (form-core) doesn't expose and which has no ergonomic
  // non-generic type — so `any` here, unlike the .store-only call sites.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  form: any;
  field: ClientPrimitive;
  /** Every step of the form: whether this field shows can rest on answers
   *  anywhere before it. */
  steps: ClientFormStep[];
  validationProperties: FieldValidationProperties;
  /** Option-value → inset fields that reveal when that option is selected. */
  insetFieldsByOption?: Map<string, InsetFieldEntry[]>;
  /** Form ID, forwarded to FileUpload for analytics + presigned uploads. */
  formId?: string;
  /** `?preview=` token, forwarded to FileUpload so non-public published file
   *  fields resolve. */
  previewToken?: string;
  /** Fields inside a show/hide disclosure. */
  children?: ReactNode;
}) {
  if (field.hidden) return null;

  // Content elements respect fieldConditionalOn too.
  if (
    field.behaviours?.some((b) => b.type === "fieldConditionalOn") &&
    !isFieldVisible(field, form, steps)
  ) {
    return null;
  }

  // Each option's reveals, rendered by this adapter in turn, so they nest as
  // deep as the conditions go.
  const insetsByOption =
    insetFieldsByOption &&
    new Map(
      [...insetFieldsByOption].map(([optionValue, entries]) => [
        optionValue,
        entries.map((entry) => (
          <FieldRenderer
            key={entry.field.id}
            form={form}
            field={entry.field}
            steps={steps}
            validationProperties={entry.validationProperties}
            insetFieldsByOption={entry.insetFieldsByOption}
            formId={formId}
            previewToken={previewToken}
          />
        )),
      ]),
    );

  return (
    <FieldView
      form={form}
      field={fieldViewModelFromV1(field)}
      validationProperties={validationProperties}
      insetsByOption={insetsByOption}
      formId={formId}
      previewToken={previewToken}
    >
      {children}
    </FieldView>
  );
}
