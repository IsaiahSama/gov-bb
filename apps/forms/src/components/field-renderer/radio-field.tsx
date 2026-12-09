import type { JSX } from "react";
import { Fieldset, Hint, Radio } from "@govtech-bb/react";
import ErrorMessage from "../error-message";
import type { FieldRenderContext } from "./render-context";

export function renderRadioField(ctx: FieldRenderContext): JSX.Element {
  const {
    field,
    f,
    sharedProps,
    requiredProps,
    invalid,
    hintId,
    errorId,
    errorMessage,
    labelClass,
    labelSuffix,
    commitChange,
    insetsByOption,
  } = ctx;

  // Keep the field ID on the fieldset; let the package generate option IDs.
  const { id: _fieldId, ...inputProps } = sharedProps;

  const value: string = (f.state.value as string | undefined) ?? "";
  return (
    <Fieldset id={field.id}>
      <legend className={labelClass("govbb-fieldset__legend")}>
        {field.label}
        {labelSuffix}
      </legend>
      {field.hint && <Hint id={hintId}>{field.hint}</Hint>}
      <ErrorMessage id={errorId} message={errorMessage} />
      {field.options?.map((option) => {
        const insets = insetsByOption?.get(option.value);
        const isSelected = option.value === value;
        return (
          <Radio
            key={option.value}
            {...inputProps}
            {...requiredProps}
            label={option.label}
            value={option.value}
            checked={isSelected}
            aria-invalid={invalid}
            onChange={() => commitChange(option.value)}
            conditional={isSelected ? insets : undefined}
          />
        );
      })}
    </Fieldset>
  );
}
