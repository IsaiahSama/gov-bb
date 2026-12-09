import type { JSX } from "react";
import { FormGroup, Hint, Label, Select } from "@govtech-bb/react";
import ErrorMessage from "../error-message";
import type { FieldRenderContext } from "./render-context";

export function renderSelectField(ctx: FieldRenderContext): JSX.Element {
  const {
    field,
    f,
    sharedProps,
    requiredProps,
    invalid,
    hintId,
    errorId,
    errorMessage,
    labelSuffix,
    commitChange,
    insetsByOption,
  } = ctx;

  const selectValue = f.state.value as string | undefined;

  // Conditional reveal (#863): inset fields keyed to the selected
  // option. Unlike radio there is no per-option DOM position, so
  // the reveal renders below the whole control.
  const selectInsets =
    typeof selectValue === "string"
      ? insetsByOption?.get(selectValue)
      : undefined;

  return (
    <FormGroup data-field-width={field.width}>
      <Label
        className={field.hideLabel ? "govbb-visually-hidden" : undefined}
        htmlFor={field.id}
        optional={labelSuffix !== null}
      >
        {field.label}
      </Label>
      {field.hint && <Hint id={hintId}>{field.hint}</Hint>}
      <ErrorMessage id={errorId} message={errorMessage} />
      <Select
        {...sharedProps}
        {...requiredProps}
        value={selectValue ?? ""}
        aria-invalid={invalid}
        onChange={(e) => commitChange(e.target.value)}
      >
        <option value=""></option>
        {field.options?.map((option) => (
          <option key={option.id} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
      {selectInsets && (
        <div className="govbb-select__conditional">{selectInsets}</div>
      )}
    </FormGroup>
  );
}
