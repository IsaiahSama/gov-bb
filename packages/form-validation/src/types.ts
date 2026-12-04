import type {
  SubmissionValues,
  ValidationConfig,
} from "@govtech-bb/form-types";

export type FieldErrors = Record<string, string[]>;

/**
 * A single field validation failure with both its stable reason `code` (the
 * rule type that failed, e.g. `required`/`pattern`, or a synthetic date code)
 * and the human-readable `message`. The `message` drives on-screen display;
 * the `code` is what analytics records so reasons group stably regardless of
 * wording.
 */
export interface FieldErrorEntry {
  code: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: FieldErrors;
}

// `stepValues` is the current step (or repeatable instance), which a reference
// on the same step resolves from first. Only the numeric runners read it, for
// `scaleBy` (#3636); `runRule` pre-resolves the other cross-field references.
export type RuleRunner = (
  value: unknown,
  config: ValidationConfig,
  allValues: SubmissionValues,
  stepValues?: Record<string, unknown>,
) => string | null;
