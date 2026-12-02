import type { AnyFormApi } from "@tanstack/react-form";
import type { ClientFormStep, ClientPrimitive } from "@forms/types";
import type { SubmissionValues } from "@govtech-bb/form-types";
import {
  evaluateFormConditions,
  type ConditionResult,
  type ConditionStep,
} from "@govtech-bb/form-conditions";
import { buildStepScopedValues } from "./value-tree";

// The client's steps in the shape the shared walk reads. A field condition
// with no target step reads the field's own step, as the client always has.
// Repeat instances are already steps of their own (`step~N`) whose conditions
// point at that instance, so none is walked as repeatable.
const toConditionSteps = (steps: ClientFormStep[]): ConditionStep[] =>
  steps.map((step) => ({
    stepId: step.stepId,
    behaviours: step.behaviours?.filter((b) => b.type !== "repeatable"),
    elements: step.fields.map((field) => ({
      fieldId: field.fieldId,
      isHidden: field.hidden,
      behaviours: field.behaviours?.map((b) =>
        (b.type === "fieldConditionalOn" || b.type === "optionalIf") &&
        !b.targetStepId
          ? { ...b, targetStepId: field.stepId }
          : b,
      ),
    })),
  }));

// #737, #3948: visibility is evaluated from the current answers by the same
// walk the API runs, so the screen, check-your-answers and the payload agree
// with the server. An answer on a hidden step or field counts as empty for
// everything after it, but form state is never cleared, so showing it again
// restores what the user typed (keep-but-hide).
const evaluateConditions = (
  steps: ClientFormStep[],
  formValues: Record<string, unknown>,
): ConditionResult =>
  evaluateFormConditions(
    { steps: toConditionSteps(steps) },
    buildStepScopedValues(formValues),
  );

const formValuesOf = (formApi: AnyFormApi) =>
  (formApi.state?.values ?? {}) as Record<string, unknown>;

const visibleIn = (result: ConditionResult, field: ClientPrimitive) =>
  result.activeFieldsByInstance.get(field.stepId)?.[0]?.has(field.fieldId) ??
  false;

export const isFieldVisible = (
  field: ClientPrimitive,
  formApi: AnyFormApi,
  steps: ClientFormStep[],
): boolean =>
  visibleIn(evaluateConditions(steps, formValuesOf(formApi)), field);

export const getVisibleFields = (
  step: ClientFormStep,
  formApi: AnyFormApi,
  steps: ClientFormStep[],
): ClientPrimitive[] => {
  const result = evaluateConditions(steps, formValuesOf(formApi));
  return step.fields.filter((field) => visibleIn(result, field));
};

export const getVisibleSteps = (
  formSteps: ClientFormStep[],
  formApi: AnyFormApi,
): ClientFormStep[] => {
  const { hiddenStepIds } = evaluateConditions(
    formSteps,
    formValuesOf(formApi),
  );
  return formSteps.filter((step) => !hiddenStepIds.has(step.stepId));
};

// The answers without any the applicant can't see: what per-answer titles,
// labels, hints and passages resolve from, as the API's do from the payload.
export const getVisibleValues = (
  steps: ClientFormStep[],
  formValues: Record<string, unknown>,
): SubmissionValues => evaluateConditions(steps, formValues).visibleValues;
