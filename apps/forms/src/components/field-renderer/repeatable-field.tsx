import type { JSX } from "react";
import { AddAnother, AddAnotherItem } from "@govtech-bb/react";
import type { FieldRenderContext } from "./render-context";

/**
 * Per-row input props for the "Add another" array paths. Each repeated input
 * needs a unique `id` — without it the DOM carries duplicate ids and, for
 * number fields, every stepper's `aria-controls` points at row 0 (#1024). Row 0
 * keeps `field.id` so the error-summary anchor (`#field.id`) and the group
 * `<label htmlFor={field.id}>` still resolve to a real, focusable input; later
 * rows are index-suffixed and get a numbered `aria-label` (the group label only
 * names row 0). `index === undefined` is the single-field path: props unchanged.
 */
export function rowInputProps<P extends { id: string }>(
  sharedProps: P,
  field: { id: string; labelText: string },
  index?: number,
): P & { "aria-label"?: string } {
  if (index === undefined) return sharedProps;
  const id = index === 0 ? field.id : `${field.id}-${index}`;
  return index > 0
    ? { ...sharedProps, id, "aria-label": `${field.labelText} ${index + 1}` }
    : { ...sharedProps, id };
}

/**
 * Render a single control, or a repeating field-array (Add another / Remove)
 * when the field has `repeat` settings. `renderControl` produces one
 * instance from a value + change handler; `withRequired` mirrors the original
 * behaviour where the repeating-array path omits requiredProps so a half-filled
 * repeat isn't flagged. `index` is the row index on the array path (undefined
 * for the single-field path) so the control can derive per-row ids/labels via
 * {@link rowInputProps}.
 *
 * Shared verbatim by the text-like (text/number/tel/email) and textarea field
 * renderers, which differ only in the control they hand back.
 */
export function renderRepeatableOrSingle(
  ctx: FieldRenderContext,
  renderControl: (
    value: string,
    onChange: (next: string) => void,
    withRequired: boolean,
    index?: number,
  ) => JSX.Element,
): JSX.Element {
  const { field, commitChange, f } = ctx;
  const repeat = field.repeat;

  if (!repeat) {
    const value = f.state.value as string | undefined;
    return renderControl(value ?? "", (next) => commitChange(next), true);
  }

  // Immutable updates: TanStack's store dedupes by reference, so a
  // mutated-in-place array passed back to handleChange can be
  // dropped as "unchanged". Always commit a fresh array.
  const addAnotherField = (values: string[]) => {
    commitChange([...values, ""]);
  };

  const removeField = (values: string[]) => {
    commitChange(values.slice(0, -1));
  };

  const updateField = (values: string[], index: number, value: string) => {
    const next = [...values];
    next[index] = value;
    commitChange(next);
  };

  const values = (f.state.value as string[] | undefined) ?? [
    field.defaultValue ?? "",
  ];
  // Clamp degenerate legacy configs (#2317): recipes authored before the
  // builder seeded sane defaults can carry {min: 0, max: 0}, which rendered
  // ZERO inputs — the field silently vanished. Floor at one input.
  const min = Math.max(repeat.min, 1);
  const max = Math.max(repeat.max, min);

  const fieldCount =
    values && values.length > 0 ? Math.min(values.length, max) : min;

  return (
    <AddAnother
      itemLabel={field.labelText}
      onAdd={() => addAnotherField(values)}
      canAdd={fieldCount < max}
      className={field.hideLabel ? "[&_legend]:sr-only" : undefined}
      addLabel={
        repeat.addLabel ?? (
          <>
            Add Another{" "}
            <span className="govbb-visually-hidden">{field.label}</span>
          </>
        )
      }
    >
      {Array.from({ length: fieldCount }).map((_, i) => (
        <AddAnotherItem
          key={`${field.id}-${i}`}
          index={i}
          onRemove={() => removeField(values)}
          removable={i === fieldCount - 1 && i !== 0}
          removeLabel={
            <>
              Remove{" "}
              <span className="govbb-visually-hidden">{field.label}</span>
            </>
          }
        >
          {renderControl(
            values && values.length > 0 ? values[i] : "",
            (next) => updateField(values, i, next),
            false,
            i,
          )}
        </AddAnotherItem>
      ))}
    </AddAnother>
  );
}
