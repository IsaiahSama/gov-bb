import type {
  FieldConditionalOnBehaviour,
  StepConditionalOnBehaviour,
} from "@govtech-bb/form-types";
import type { AnyFormApi } from "@tanstack/react-form";
import type { ClientFormStep, ClientPrimitive } from "@forms/types";
import { evaluateCondition } from "@govtech-bb/form-conditions";
import { buildStepScopedValues } from "./value-tree";

// Whether every condition holds for the current answers, so the field or step
// they guard is shown.
export const checkConditionalOn = (
  conditionalOns: FieldConditionalOnBehaviour[] | StepConditionalOnBehaviour[],
  formApi: AnyFormApi,
  fieldStep?: string,
): boolean => {
  // Build the stepId → { fieldId: value } tree the shared evaluator consumes,
  // from the form's composite-keyed state. This is the same evaluator
  // `apps/api` uses, so a condition's verdict here matches the server's for
  // the same values.
  const formValues = (formApi.state?.values ?? {}) as Record<string, unknown>;
  const values = buildStepScopedValues(formValues);

  // AND semantics: the field is active only when EVERY condition matches. This
  // loop used to return on the FIRST match, which silently OR'd them — the
  // opposite of `applyConditions` in @govtech-bb/form-conditions (`.every()`),
  // which is what the API applies. A stacked range like `gte 0` + `lt 14` is
  // the documented way to express a window, and under OR it matched everything
  // outside the window instead of the intersection inside it.
  return conditionalOns.every((condition) => {
    // Preserve the client's historical `targetStepId ?? fieldStep` resolution:
    // a condition with no explicit target step resolves against the field's own
    // step. The shared evaluator reads `values[targetStepId][targetFieldId]`
    // (falling back to `flatValues[targetFieldId]` when there is no
    // `targetStepId`), so default the behaviour's `targetStepId` to `fieldStep`.
    const behaviour =
      condition.targetStepId || !fieldStep
        ? condition
        : { ...condition, targetStepId: fieldStep };

    // Every behaviour now names its target step (a step condition must), so
    // the evaluator never falls back to its flat, step-less lookup.
    return evaluateCondition(behaviour, values, {});
  });
};

const isStepVisible = (step: ClientFormStep, formApi: AnyFormApi) => {
  if (!step.behaviours || step.behaviours.length === 0) return true;
  const stepBehaviours: StepConditionalOnBehaviour[] = step.behaviours.filter(
    (b) => b.type === "stepConditionalOn",
  );
  return checkConditionalOn(stepBehaviours, formApi);
};

const isFieldVisible = (
  field: ClientPrimitive,
  formApi: AnyFormApi,
): boolean => {
  if (field.hidden) return false;

  const fieldConditionalOns = field.behaviours?.filter(
    (b) => b.type === "fieldConditionalOn",
  );
  if (!fieldConditionalOns || fieldConditionalOns.length === 0) return true;

  // The same check field-renderer makes when it renders the field.
  return checkConditionalOn(fieldConditionalOns, formApi, field.stepId);
};

// #737: visibility as an evaluated fact, not a render artifact, so
// check-your-answers and the submission payload see the truth whatever last
// rendered. A repeat instance is a step of its own (`step~N`) whose conditions
// point at that instance, so it is judged on its own answers. Form state is
// never cleared, so flipping the answer back restores what the user typed
// (keep-but-hide).
export const getVisibleFields = (
  step: ClientFormStep,
  formApi: AnyFormApi,
): ClientPrimitive[] =>
  step.fields.filter((field) => isFieldVisible(field, formApi));

export const getVisibleSteps = (
  formSteps: ClientFormStep[],
  formApi: AnyFormApi,
): ClientFormStep[] => {
  return formSteps.filter((step) => isStepVisible(step, formApi));
};
