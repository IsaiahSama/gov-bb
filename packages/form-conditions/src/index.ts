import type {
  ConditionalHint,
  ConditionalLabel,
  FieldConditionalOnBehaviour,
  FormStep,
  OptionalIfBehaviour,
  StepConditionalOnBehaviour,
  RepeatableBehaviour,
  ServiceContract,
  SubmissionValues,
} from "@govtech-bb/form-types";
import { evaluateCondition, firstMatch, flattenStepValues } from "./internals";

// Re-export the low-level condition primitives so clients (e.g. apps/forms)
// can evaluate a single condition against a value tree without going through
// the full `evaluateFormConditions` contract walk.
export { evaluateCondition, flattenStepValues } from "./internals";

// Shared confirmation-markdown token interpolation, consumed by both the
// confirmation page (apps/forms) and the applicant email (apps/api) so the two
// surfaces can't drift (#2201).
export {
  ALL_POLYCLINIC_CONTACTS_MARKDOWN,
  POLYCLINIC_CONTACTS,
  interpolateConfirmationMarkdown,
  resolveConditionalMarkdown,
} from "./confirmation-markdown";
export type { ConfirmationTokens } from "./confirmation-markdown";

/**
 * Resolve a step's effective title for a given set of submitted values.
 *
 * A step may carry `conditionalTitle` entries (#871) — per-answer title
 * overrides that let the heading adapt to an earlier answer (e.g. "Provide your
 * birth details" when applying for yourself vs "Provide the person's birth
 * details" otherwise). The first entry whose condition matches wins; the
 * static `title` is the fallback when there are no entries or none match.
 *
 * This is the single source of truth used by both the forms client (live
 * heading + check-your-answers) and the API (confirmation-email section
 * headers), so the title an applicant sees while filling in the form matches
 * the title in their email.
 */
export function resolveStepTitle(
  step: Pick<FormStep, "title" | "conditionalTitle">,
  values: SubmissionValues,
): string {
  return firstMatch(step.conditionalTitle, values)?.title ?? step.title;
}

/**
 * Resolve a field's effective label for a given set of submitted values.
 *
 * The field-level counterpart of {@link resolveStepTitle}: a field may carry
 * `conditionalLabel` entries (#2521) so one question can reword itself off an
 * earlier answer — "Name of event" when the permit is for an event, "Name of
 * location" when it is not — while keeping ONE fieldId, and so one key in the
 * submitted payload, the webhook mapping and the reviewer's columns.
 *
 * The first entry whose condition matches wins; the static `label` is the
 * fallback when there are no entries or none match. Shared by the forms client
 * (live field + check-your-answers) and the API (email bodies), so the label an
 * applicant answered under is the label every downstream surface shows.
 */
export function resolveFieldLabel(
  field: { label: string; conditionalLabel?: ConditionalLabel[] },
  values: SubmissionValues,
): string {
  return firstMatch(field.conditionalLabel, values)?.label ?? field.label;
}

/**
 * Resolve a field's effective hint for a given set of submitted values.
 *
 * The hint counterpart of {@link resolveFieldLabel}: a field may carry
 * `conditionalHint` entries (#3637) so its hint can change with an earlier
 * answer. The first entry whose condition matches wins; the static `hint` is
 * the fallback when there are no entries or none match, and `undefined` (no
 * hint) when the field has no static hint either.
 */
export function resolveFieldHint(
  field: { hint?: string; conditionalHint?: ConditionalHint[] },
  values: SubmissionValues,
): string | undefined {
  return firstMatch(field.conditionalHint, values)?.hint ?? field.hint;
}

export interface ConditionResult {
  activeStepIds: Set<string>;
  hiddenStepIds: Set<string>;
  /** Every field of each hidden step. An active step's hidden fields are in
   * `hiddenFieldsByInstance`. */
  hiddenFieldIds: Map<string, Set<string>>;
  activeFieldsByInstance: Map<string, Array<Set<string>>>;
  hiddenFieldsByInstance: Map<string, Array<Set<string>>>;
  /** Per-instance set of active fields whose `optionalIf` condition currently
   * matches. These fields stay active/visible; the set only flags them as
   * not-required so callers can relax the `required` rule. */
  optionalFieldsByInstance: Map<string, Array<Set<string>>>;
}

function isRepeatable(
  step: ServiceContract["steps"][number],
): RepeatableBehaviour | undefined {
  return step.behaviours?.find(
    (b): b is RepeatableBehaviour => b.type === "repeatable",
  );
}

function getInstances(
  step: ServiceContract["steps"][number],
  values: SubmissionValues,
): Array<Record<string, unknown>> | null {
  const raw = values[step.stepId];
  if (raw === undefined) return null; // step not submitted — no instances
  if (Array.isArray(raw)) return raw.length > 0 ? raw : [];
  return [raw];
}

export function evaluateFormConditions(
  contract: ServiceContract,
  values: SubmissionValues,
): ConditionResult {
  const flatValues = flattenStepValues(values);

  const result: ConditionResult = {
    activeStepIds: new Set(),
    hiddenStepIds: new Set(),
    hiddenFieldIds: new Map(),
    activeFieldsByInstance: new Map(),
    hiddenFieldsByInstance: new Map(),
    optionalFieldsByInstance: new Map(),
  };

  for (const step of contract.steps) {
    const stepConditions = (step.behaviours ?? []).filter(
      (b): b is StepConditionalOnBehaviour => b.type === "stepConditionalOn",
    );
    const stepActive =
      stepConditions.length === 0 ||
      stepConditions.every((b) => evaluateCondition(b, values, flatValues));

    if (!stepActive) {
      result.hiddenStepIds.add(step.stepId);
      const hidden = new Set(step.elements.map((p) => p.fieldId));
      result.hiddenFieldIds.set(step.stepId, hidden);
      continue;
    }

    result.activeStepIds.add(step.stepId);

    const repeatable = isRepeatable(step);
    let instances: Array<Record<string, unknown>>;
    if (repeatable) {
      const got = getInstances(step, values);
      if (got === null) continue;
      instances = got;
    } else {
      instances = [(values[step.stepId] as Record<string, unknown>) ?? {}];
    }

    const activeByInstance: Array<Set<string>> = [];
    const hiddenByInstance: Array<Set<string>> = [];
    const optionalByInstance: Array<Set<string>> = [];

    for (const instanceValues of instances) {
      const activeInStep = new Set<string>();
      const hiddenInStep = new Set<string>();
      const optionalInStep = new Set<string>();

      for (const primitive of step.elements) {
        if (primitive.isHidden === true) {
          hiddenInStep.add(primitive.fieldId);
          continue;
        }
        const fieldConditions = (primitive.behaviours ?? []).filter(
          (b): b is FieldConditionalOnBehaviour =>
            b.type === "fieldConditionalOn",
        );
        const fieldActive =
          fieldConditions.length === 0 ||
          fieldConditions.every((b) =>
            evaluateCondition(b, values, flatValues, instanceValues),
          );
        if (fieldActive) activeInStep.add(primitive.fieldId);
        else hiddenInStep.add(primitive.fieldId);

        // `optionalIf` relaxes `required` without affecting visibility, so it is
        // evaluated independently of the active/hidden decision above. AND
        // semantics: the field is optional only when every `optionalIf` matches.
        const optionalConditions = (primitive.behaviours ?? []).filter(
          (b): b is OptionalIfBehaviour => b.type === "optionalIf",
        );
        if (
          optionalConditions.length > 0 &&
          optionalConditions.every((b) =>
            evaluateCondition(b, values, flatValues, instanceValues),
          )
        ) {
          optionalInStep.add(primitive.fieldId);
        }
      }

      activeByInstance.push(activeInStep);
      hiddenByInstance.push(hiddenInStep);
      optionalByInstance.push(optionalInStep);
    }

    result.activeFieldsByInstance.set(step.stepId, activeByInstance);
    result.hiddenFieldsByInstance.set(step.stepId, hiddenByInstance);
    result.optionalFieldsByInstance.set(step.stepId, optionalByInstance);
  }

  return result;
}
