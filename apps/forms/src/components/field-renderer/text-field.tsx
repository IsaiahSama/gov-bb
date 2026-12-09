import type { JSX } from "react";
import { FormGroup, Hint, Label, NumberInput } from "@govtech-bb/react";
import ErrorMessage from "../error-message";
import { MaskedInput } from "../masked-input";
import { renderRepeatableOrSingle, rowInputProps } from "./repeatable-field";
import type { FieldRenderContext } from "./render-context";

/** Renders the `text` / `number` / `tel` / `email` field types. */
export function renderTextField(ctx: FieldRenderContext): JSX.Element {
  const {
    field,
    sharedProps,
    requiredProps,
    autoComplete,
    invalid,
    hintId,
    errorId,
    errorMessage,
    labelSuffix,
  } = ctx;

  const isNumber = field.type === "number";
  const prefix = field.prefix;
  // A fractional `step` (e.g. 0.01 for money) means the field takes decimals,
  // so mobile offers a keyboard with a decimal point.
  const inputMode = Number.isInteger(field.step ?? 1) ? "numeric" : "decimal";

  // Repeated rows omit requiredProps; the array validator checks the group.
  const renderControl = (
    value: string,
    onChange: (next: string) => void,
    withRequired: boolean,
    index?: number,
  ): JSX.Element => {
    const props = rowInputProps(sharedProps, field, index);
    return isNumber && !prefix ? (
      <NumberInput
        {...props}
        {...(withRequired ? requiredProps : {})}
        labelId={`${field.id}-label`}
        min={0}
        inputMode={inputMode}
        value={value}
        aria-invalid={invalid}
        onInput={(event) => onChange(event.currentTarget.value)}
      />
    ) : (
      <MaskedInput
        key={props.id}
        mask={field.mask}
        {...props}
        {...(withRequired ? requiredProps : {})}
        // The design system's number input has no prefix slot, so a prefixed
        // number is a text input with a numeric keyboard (the GOV.UK pattern).
        // The browser no longer blocks letters, so the field's validations
        // must (components/money-bds ships a pattern for it).
        {...(isNumber
          ? { type: "text", inputMode, spellCheck: false, step: undefined }
          : {})}
        prefix={prefix}
        autoComplete={autoComplete}
        value={value}
        aria-invalid={invalid}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  };

  const inputElement = renderRepeatableOrSingle(ctx, renderControl);

  return (
    <FormGroup data-field-width={field.width}>
      <Label
        id={`${field.id}-label`}
        className={field.hideLabel ? "govbb-visually-hidden" : undefined}
        htmlFor={field.id}
        optional={labelSuffix !== null}
      >
        {field.label}
      </Label>
      {field.hint && <Hint id={hintId}>{field.hint}</Hint>}
      <ErrorMessage id={errorId} message={errorMessage} />
      {inputElement}
    </FormGroup>
  );
}
