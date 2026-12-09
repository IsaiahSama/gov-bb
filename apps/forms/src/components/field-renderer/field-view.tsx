import type { AnyFieldApi } from "@tanstack/react-form";
import type { ReactNode } from "react";
import type {
  FieldValidationProperties,
  FieldViewModel,
  UploadedFile,
} from "@forms/types";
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

/**
 * Renders one field from its view model. Whether the field shows at all is the
 * caller's to decide.
 */
export function FieldView({
  form,
  field,
  validationProperties,
  insetsByOption,
  formId,
  previewToken,
  children,
}: {
  // Needs the React `.Field` component from useForm()'s ReactFormExtendedApi,
  // which AnyFormApi (form-core) doesn't expose and which has no ergonomic
  // non-generic type — so `any` here, unlike the .store-only call sites.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  form: any;
  field: FieldViewModel;
  validationProperties: FieldValidationProperties;
  /** Option value → the fields that option reveals when chosen. */
  insetsByOption?: Map<string, ReactNode>;
  /** Form ID, forwarded to FileUpload for analytics + presigned uploads. */
  formId?: string;
  /** `?preview=` token, forwarded to FileUpload so non-public published file
   *  fields resolve. */
  previewToken?: string;
  /** Fields inside a show/hide disclosure. */
  children?: ReactNode;
}) {
  // Content elements carry no value — render outside the form-field wrapper so
  // they never enter form state, validation, or the submission.
  if (field.type === "content") {
    return renderContentElement(field);
  }

  return (
    <form.Field name={field.id} validators={validationProperties}>
      {(f: AnyFieldApi) => {
        const ctx = buildFieldRenderContext({
          field,
          form,
          f,
          insetsByOption,
        });

        // A hidden field carries a value (e.g. geocoded coordinates set by an
        // address-lookup field) into the payload without any visible UI.
        if (field.type === "hidden") {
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
          switch (field.type) {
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
                  No field for {field.type} designed
                </div>
              );
          }
        };

        // `indented` puts the field behind the same inset rail the radio /
        // select option-reveals use (#863), so a field revealed by an earlier
        // answer reads as belonging to it. Adjacent indented fields each draw
        // their own rail segment, and those butt together into one line.
        return field.indented ? (
          <div className="govbb-field--indented">{renderByType()}</div>
        ) : (
          renderByType()
        );
      }}
    </form.Field>
  );
}
