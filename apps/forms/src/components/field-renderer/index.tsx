import type { AnyFieldApi } from "@tanstack/react-form";
import type { ReactNode } from "react";
import type {
  ClientFormStep,
  ClientPrimitive,
  FieldValidationProperties,
  FieldViewModel,
  FieldViewOption,
  UploadedFile,
} from "@forms/types";
import { isFieldVisible } from "@forms/lib";
import type {
  FieldArrayBehaviour,
  Option,
  PrimitiveUI,
  ValidationRule,
} from "@govtech-bb/form-types";
import FileUpload from "../file-upload";
import { buildFieldRenderContext } from "./render-context";
import { renderDateField } from "./date-field";
import { renderTextField } from "./text-field";
import { renderTextareaField } from "./textarea-field";
import { renderSelectField } from "./select-field";
import { renderCheckboxField } from "./checkbox-field";
import { renderCheckboxAccordionField } from "./checkbox-accordion-field";
import { renderRadioField } from "./radio-field";
import { renderShowHideField } from "./show-hide-field";
import { AddressLookupField } from "./address-lookup-field";
import { OpeningHoursField } from "./opening-hours-field";
import { renderContentElement } from "./content-field";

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
    // A `ui.hidden` field is submitted but not shown, unlike `isHidden`.
    type: ui.hidden ? "hidden" : field.htmlType,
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

  let fieldArray: FieldArrayBehaviour;

  const fieldConditionalOns = field.behaviours?.filter(
    (b) => b.type === "fieldConditionalOn",
  );

  const fieldArrays = field.behaviours?.filter((b) => b.type === "fieldArray");
  if (fieldArrays && fieldArrays.length >= 1) {
    fieldArray = fieldArrays[0];
  }

  if (
    fieldConditionalOns &&
    fieldConditionalOns.length > 0 &&
    !isFieldVisible(field, form, steps)
  ) {
    return null;
  }

  // Each option's reveals, rendered by this component in turn, so they nest as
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

  // Content elements carry no value — render outside the form-field wrapper so
  // they never enter form state, validation, or the submission. They still
  // respect fieldConditionalOn: the visibility check above already returned
  // null when the condition is unmet.
  if (field.htmlType === "content") {
    return renderContentElement(field);
  }

  return (
    <form.Field name={field.id} validators={validationProperties}>
      {(f: AnyFieldApi) => {
        const ctx = buildFieldRenderContext({
          field,
          form,
          f,
          fieldArray,
          insetsByOption,
        });

        // A `ui.hidden` field carries a value (e.g. geocoded coordinates set by
        // an address-lookup field) into the payload without any visible UI. It
        // stays in the submission because it is not `isHidden`.
        if (field.ui?.hidden) {
          return (
            <input
              type="hidden"
              id={field.id}
              name={field.name}
              value={typeof f.state.value === "string" ? f.state.value : ""}
              readOnly
            />
          );
        }

        const renderByType = () => {
          switch (field.htmlType) {
            case "date":
              return renderDateField(ctx);
            case "textarea":
              return renderTextareaField(ctx);
            case "text":
            case "number":
            case "time":
            case "tel":
            case "email":
              return renderTextField(ctx);
            case "select":
              return renderSelectField(ctx);
            case "checkbox":
              return renderCheckboxField(ctx);
            case "checkbox-accordion":
              return renderCheckboxAccordionField(ctx);
            case "radio":
              return renderRadioField(ctx);
            case "file":
              return (
                <FileUpload
                  field={field}
                  sharedProps={ctx.sharedProps}
                  value={f.state.value as UploadedFile[] | null | undefined}
                  onFileChange={(files) => ctx.commitChange(files)}
                  // Same re-judge as commitChange: only once an error shows.
                  onUploadsChange={() => {
                    if (!f.state.meta.isValid) void f.validate("submit");
                  }}
                  errorMessage={ctx.errorMessage}
                  errorId={ctx.errorId}
                  formId={formId}
                  previewToken={previewToken}
                />
              );
            case "show-hide":
              return renderShowHideField(ctx, children);
            case "address-lookup":
              return <AddressLookupField ctx={ctx} />;
            case "opening-hours":
              return <OpeningHoursField ctx={ctx} />;
            default:
              return (
                <div style={{ color: "red" }}>
                  No field for {field.htmlType} designed
                </div>
              );
          }
        };

        // `ui.indent` puts the field behind the same inset rail the radio /
        // select option-reveals use (#863), so a field revealed by an earlier
        // answer reads as belonging to it. Adjacent indented fields each draw
        // their own rail segment, and those butt together into one line.
        return field.ui?.indent ? (
          <div className="govbb-field--indented">{renderByType()}</div>
        ) : (
          renderByType()
        );
      }}
    </form.Field>
  );
}
