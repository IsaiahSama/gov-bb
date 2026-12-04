import type {
  SubmissionValues,
  ValidationConfig,
} from "@govtech-bb/form-types";
import type { RuleRunner } from "../types";
import { resolveReference, MISSING } from "./resolve-reference";

// For cross-field rules (config.reference set), pre-resolves the reference using
// stepValues as a fallback for the current step. Patches config so the runner
// treats it as a literal-value rule. stepValues is passed on for the numeric
// runners' `scaleBy` lookup (#3636).
export function runRule(
  runner: RuleRunner,
  value: unknown,
  config: ValidationConfig,
  allValues: SubmissionValues,
  stepValues: Record<string, unknown>,
): string | null {
  if (config.referenceFieldId === undefined) {
    return runner(value, config, allValues, stepValues);
  }

  const resolved = resolveReference(config, allValues, stepValues);

  // Reference not found anywhere (field hidden or not submitted) — skip rule
  if (resolved === MISSING) return null;

  // Patch: replace reference lookup with resolved literal so runner uses the right value
  const patched: ValidationConfig = {
    ...config,
    value: resolved,
    referenceFieldId: undefined,
    referenceStepId: undefined,
    targetStepId: undefined,
  };
  return runner(value, patched, allValues, stepValues);
}
