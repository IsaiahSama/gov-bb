import type { ReactNode } from "react";

/** One answer a choice field offers. `value` is stored and is the DOM `value`. */
export interface FieldViewOption {
  id: string;
  label: string;
  value: string;
}

/**
 * What the field components (`components/field-renderer/` and
 * `components/file-upload.tsx`) read to render one field. The v1 adapter in
 * `components/field-renderer/index.tsx` builds it from a `ClientPrimitive`, so
 * the components don't depend on the v1 field shape.
 */
export interface FieldViewModel {
  /** Form-state key, DOM id and error-summary anchor. */
  id: string;
  /** The input's `name`. */
  name: string;
  /** The step and field ids the API knows the field by (uploads send them). */
  stepId: string;
  fieldId: string;
  /** Picks the component, and is the DOM `type` of the text-like inputs. */
  type:
    | "text"
    | "textarea"
    | "number"
    | "date"
    | "time"
    | "tel"
    | "email"
    | "checkbox"
    | "checkbox-accordion"
    | "radio"
    | "file"
    | "select"
    | "show-hide"
    | "address-lookup"
    | "opening-hours"
    | "content"
    /** No visible UI; the value is still submitted. */
    | "hidden";
  label: ReactNode;
  /** The label as plain text, for accessible names that must be a string. */
  labelText: string;
  hint?: ReactNode;
  /** Keep the label for assistive tech but hide it visually. */
  hideLabel: boolean;
  required: boolean;
  disabled: boolean;
  placeholder?: string;
  mask?: string;
  /** Shown before the input, e.g. "$". */
  prefix?: string;
  /** Native `step` for number and time inputs (time is in seconds). */
  step?: number;
  width?: "short" | "medium" | "long";
  /** Drawn behind the inset rail, as if an earlier answer revealed it. */
  indented: boolean;
  options?: FieldViewOption[];
  /** The categories of a `checkbox-accordion`. */
  groups?: {
    label: string;
    higherRisk?: boolean;
    options: FieldViewOption[];
  }[];
  /** Repeats a text or textarea input with Add another and Remove. */
  repeat?: { min: number; max: number; addLabel?: string };
  /** The first row of a repeat that has no answer yet. */
  defaultValue?: string;
  /** The state ids an `address-lookup` fills from the address it locates. */
  addressTargets?: { line2?: string; parish?: string; coordinates?: string };
  /** A `file` field's picker settings and the checks run before upload. */
  file?: {
    multiple: boolean;
    /** MIME types or extensions. Empty means no restriction is configured. */
    types: string[];
    typesError?: string;
    /** Bytes. Shown as the limit; a larger file is refused before upload. */
    maxSize?: number;
    /** Bytes. A larger file is refused before upload with `error`. */
    itemMaxSize?: { value: number; error?: string };
  };
  /** A `content` block's markdown, presentation and disclosure text. */
  content?: string;
  variant?: "inset" | "text" | "details" | "warning";
  summary?: string;
}
