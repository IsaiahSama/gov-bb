import type { JSX } from "react";
import type { FieldViewModel } from "@forms/types";

/**
 * The muted "(optional)" appended inside a field's label/legend. Required
 * fields carry no mark (GOV.UK convention — never asterisks).
 *
 * Reads the static `required` flag on purpose — conditionally-optional fields
 * (optionalIf) are statically required, so they never carry the mark and
 * label text never rewrites itself while the user toggles the answer that
 * relaxes them.
 */
export function optionalSuffix(field: FieldViewModel): JSX.Element | null {
  if (field.required) return null;
  return (
    <>
      {" "}
      <span className="govbb-label__optional">(optional)</span>
    </>
  );
}
