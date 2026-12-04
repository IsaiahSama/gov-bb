import type { AnyFieldApi } from "@tanstack/react-form";
import type { ReactNode } from "react";
import type {
  ClientFormStep,
  ClientPrimitive,
  FieldValidationProperties,
  UploadedFile,
} from "@forms/types";
import { isFieldVisible } from "@forms/lib";
import type { FieldArrayBehaviour } from "@govtech-bb/form-types";
import FileUpload from "../file-upload";
import type { InsetFieldEntry } from "./render-context";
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

export type { InsetFieldEntry };

export default function FieldRenderer({
  form,
  field,
  steps,
  validationProperties,
  insetFieldsByOption,
  formId,
  previewToken,
  draftToken,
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
  /** `?draft=` token, forwarded to FileUpload so DB-scratch file fields resolve
   *  during draft review (#1682). */
  draftToken?: string;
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
          insetFieldsByOption,
          steps,
          formId,
          previewToken,
          draftToken,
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
                  draftToken={draftToken}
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
