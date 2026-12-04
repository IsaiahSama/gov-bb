import type {
  ClientFormStep,
  ClientPrimitive,
  FieldValidationErrors,
  FieldValidationProperties,
  FormRendererProps,
  FormValues,
} from "@forms/types";
import type { InsetFieldEntry } from "./field-renderer";
import FieldRenderer from "./field-renderer";
import React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import ErrorSummary from "./error-summary";
import { useStore } from "@tanstack/react-form";
import { shallow } from "@tanstack/react-store";
import { isDateValidationError } from "@govtech-bb/form-validation";
import type { Behaviour } from "@govtech-bb/form-types";
import { useStepGuard } from "../hooks/use-step-guard";
import { unmarkStepsCompleted } from "../lib/session-storage";
import Review from "./review";
import SubmissionConfirmation from "./submission-confirmation";
import ApplicantNameDisplay from "./applicant-name-display";
import {
  getFullFieldId,
  addRepeatableStep,
  removeRepeatableStep,
  stepFieldIdConcactenator,
  repeatStepConcactenator,
  getRepeatStepCount,
  getInstanceMarker,
  getVisibleValues,
  buildFieldValidationProperties,
  collectStepErrorCodes,
  stepPassesValidation,
} from "@forms/lib";
import { trackEvent } from "../lib/analytics";
import { formCategory } from "../lib/form-category";
import {
  confirmationOutcome,
  paymentReturnOutcome,
} from "../lib/confirmation-analytics";
import { reviewDwellSeconds } from "./review-dwell";
import { buildValidationErrorPayload } from "./validation-error-event";
import { stepCompleteEventName } from "./step-events";
import {
  Button,
  ButtonGroup,
  Hint,
  ServiceHeading,
  StatusBanner,
} from "@govtech-bb/react";
import {
  resolveConditionalMarkdown,
  resolveFieldHint,
  resolveFieldLabel,
  resolveStepTitle,
} from "@govtech-bb/form-conditions";

// The feedback form citizens are sent to from a confirmation page, and its
// first step. A root-relative path (not the absolute sandbox URL) so the link
// resolves to whichever environment is serving the form — sandbox, prod, or
// local. The originating form id is appended as `?source=` at render time.
const EXIT_SURVEY_FORM_ID = "exit-survey";
const EXIT_SURVEY_FIRST_STEP = "difficulty-rating";

/** Stable empty map for steps with no `conditionalLabel` fields (#2521), so
 * the label selector returns an unchanging reference for them. */
const EMPTY_LABELS: Record<string, string> = {};
/** Stable empty map for steps with no `conditionalHint` fields (#3637). */
const EMPTY_HINTS: Record<string, string | undefined> = {};

// ---------------------------------------------------------------------------
// Field grouping (show-hide + radio/select conditional reveal)
// ---------------------------------------------------------------------------

type PlainFieldGroup = { type: "plain"; field: ClientPrimitive };
type ShowHideFieldGroup = {
  type: "show-hide";
  toggle: ClientPrimitive;
  controlled: ClientPrimitive[];
};
/**
 * A radio, single-value select or checkbox field that has one or more sibling
 * fields that should be revealed inline (inset) when a specific option is
 * selected. Each entry in the map keys on the option value and holds the
 * ordered groups to reveal — groups, not bare fields, so a revealed field that
 * is itself an option host carries its own reveals and nests a level deeper
 * (e.g. "are you organising this event?" revealed by "is this for an event?",
 * with the organiser's details revealed in turn under its own "no").
 */
type OptionConditionalFieldGroup = {
  type: "option-conditional";
  field: ClientPrimitive;
  conditionalsByOption: Map<string, FieldGroup[]>;
};
type FieldGroup =
  | PlainFieldGroup
  | ShowHideFieldGroup
  | OptionConditionalFieldGroup;

/**
 * A field hosts inset conditional reveals when its options each have a DOM
 * position to nest under: radios, selects, and multi-option
 * checkboxes. A single-option checkbox is a confirmation, not an option list,
 * so its reveals stay page-level.
 */
function supportsOptionConditionals(field: ClientPrimitive): boolean {
  return (
    field.htmlType === "radio" ||
    field.htmlType === "select" ||
    (field.htmlType === "checkbox" && (field.options?.length ?? 0) > 1)
  );
}

/**
 * The single option value a reveal behaviour hangs off, or null when it does
 * not name exactly one. A checkbox holds an array, so its reveals are authored
 * as `in` with a one-entry list; `equal` covers radio/select. A behaviour
 * naming several options (`in: ["employed", "self-employed"]`) has no single
 * option to nest under, so it keeps the page-level fallback.
 */
function revealedOptionValue(behaviour: Behaviour): string | null {
  if (behaviour.type !== "fieldConditionalOn" || !("value" in behaviour)) {
    return null;
  }
  if (behaviour.operator === "equal" && !Array.isArray(behaviour.value)) {
    return String(behaviour.value);
  }
  if (
    behaviour.operator === "in" &&
    Array.isArray(behaviour.value) &&
    behaviour.value.length === 1
  ) {
    return String(behaviour.value[0]);
  }
  return null;
}

/**
 * Groups fields into rendering units:
 * - show-hide: toggle + its controlled siblings share a bordered container.
 * - option-conditional: a radio/select whose options have inset reveal fields.
 * - plain: everything else.
 */
function buildFieldGroups(fields: ClientPrimitive[]): FieldGroup[] {
  const groups: FieldGroup[] = [];
  const controlledIds = new Set<string>();

  for (const field of fields) {
    if (controlledIds.has(field.id)) continue;

    if (field.htmlType === "show-hide") {
      const controlled = fields.filter((f) =>
        f.behaviours?.some(
          (b) =>
            b.type === "fieldConditionalOn" &&
            "targetFieldId" in b &&
            b.targetFieldId === field.fieldId,
        ),
      );
      controlled.forEach((f) => controlledIds.add(f.id));
      groups.push({ type: "show-hide", toggle: field, controlled });
    } else if (supportsOptionConditionals(field)) {
      // Collect sibling fields that are revealed by a specific option value
      // on this radio/select/checkbox (see `revealedOptionValue`).
      const conditionalsByOption = new Map<string, ClientPrimitive[]>();

      for (const other of fields) {
        if (controlledIds.has(other.id) || other.id === field.id) continue;

        const optionValue = other.behaviours
          ?.filter(
            (b) =>
              b.type === "fieldConditionalOn" &&
              "targetFieldId" in b &&
              b.targetFieldId === field.fieldId,
          )
          .map(revealedOptionValue)
          .find((v) => v !== null);

        if (optionValue != null) {
          if (!conditionalsByOption.has(optionValue)) {
            conditionalsByOption.set(optionValue, []);
          }
          conditionalsByOption.get(optionValue)!.push(other);
          controlledIds.add(other.id);
        }
      }

      if (conditionalsByOption.size > 0) {
        groups.push({
          type: "option-conditional",
          field,
          // Group each option's reveals among themselves, so a revealed option
          // host keeps its own reveals instead of them landing beside it. The
          // recursion always runs on a strictly smaller set (the host is never
          // in its own reveal list), so it terminates.
          conditionalsByOption: new Map(
            [...conditionalsByOption.entries()].map(([optVal, revealed]) => [
              optVal,
              buildFieldGroups(revealed),
            ]),
          ),
        });
      } else {
        groups.push({ type: "plain", field });
      }
    } else {
      groups.push({ type: "plain", field });
    }
  }

  return groups;
}

/**
 * Flatten grouped reveals into the entries a radio/select/checkbox renders
 * under one option. An option-conditional group keeps its own reveal map, so
 * the nesting carries as deep as the conditions go. A show-hide group inside a
 * reveal keeps its pre-existing flat rendering — its bordered wrapper is a
 * page-level affordance.
 */
function insetEntriesFromGroups(
  groups: FieldGroup[],
  resolveValidators: (field: ClientPrimitive) => FieldValidationProperties,
): InsetFieldEntry[] {
  return groups.flatMap((group) => {
    if (group.type === "option-conditional") {
      return [
        {
          field: group.field,
          validationProperties: resolveValidators(group.field),
          insetFieldsByOption: insetFieldsByOptionFromGroups(
            group.conditionalsByOption,
            resolveValidators,
          ),
        },
      ];
    }
    if (group.type === "show-hide") {
      return [group.toggle, ...group.controlled].map((field) => ({
        field,
        validationProperties: resolveValidators(field),
      }));
    }
    return [
      {
        field: group.field,
        validationProperties: resolveValidators(group.field),
      },
    ];
  });
}

/** The option → inset entries map a host field is rendered with. */
function insetFieldsByOptionFromGroups(
  conditionalsByOption: Map<string, FieldGroup[]>,
  resolveValidators: (field: ClientPrimitive) => FieldValidationProperties,
): Map<string, InsetFieldEntry[]> {
  return new Map(
    [...conditionalsByOption.entries()].map(([optVal, groups]) => [
      optVal,
      insetEntriesFromGroups(groups, resolveValidators),
    ]),
  );
}

export default function FormRenderer({
  form,
  formMeta,
  stepId,
  visibleSteps,
  repeatableStepSettingsRef,
  submissionState,
  isDraft = false,
  previewToken,
  draftToken,
  returnToReview,
}: FormRendererProps) {
  // Judges steps the applicant isn't on, for the return from a Change (#2812).
  const isStepValid = React.useCallback(
    (step: ClientFormStep) => stepPassesValidation(step, form, formMeta.steps),
    [form, formMeta],
  );

  const { navigateToStep, completeAndContinue, currentIndex } = useStepGuard({
    formId: formMeta.formId,
    activeSteps: visibleSteps,
    currentStepId: stepId,
    returnToReview,
    isStepValid,
  });

  // currentIndex is -1 for the brief moment the guard effect is redirecting
  // away from a step that was just hidden by a condition change.
  const stepIndex = Math.max(0, currentIndex);
  const hidePrevious = currentIndex <= 0;

  const currentStep = visibleSteps[stepIndex] ?? visibleSteps[0];

  React.useEffect(() => {
    if (!currentStep) return;
    trackEvent("form-step-view", {
      form: formMeta.formId,
      category: formCategory(formMeta.formId),
      step: currentStep.stepId,
    });
  }, [currentStep?.stepId, formMeta.formId, stepIndex, visibleSteps.length]);

  // submissionState is rehydrated from session storage, so a refresh on the
  // confirmation step normally keeps the committed outcome. If it is still
  // absent (e.g. the step was reached without a submission), there is nothing
  // genuine to confirm — bounce back to check-your-answers (the same target as
  // "Try again") rather than render an empty confirmation.
  React.useEffect(() => {
    if (currentStep?.stepId === "submission-confirmation" && !submissionState) {
      navigateToStep("check-your-answers");
    }
  }, [currentStep?.stepId, submissionState, navigateToStep]);

  // Confirmation-page analytics (#1955): the true end of the journey. Fired
  // once per confirmation view — `form-confirmation-view` always, plus
  // `payment-returned` when the citizen has come back from EzPay. Guarded by a
  // ref so a submissionState identity change (persist effect) doesn't re-fire.
  const confirmationTracked = React.useRef(false);
  React.useEffect(() => {
    if (currentStep?.stepId !== "submission-confirmation" || !submissionState) {
      confirmationTracked.current = false;
      return;
    }
    if (confirmationTracked.current) return;
    confirmationTracked.current = true;

    const category = formCategory(formMeta.formId);
    trackEvent("form-confirmation-view", {
      form: formMeta.formId,
      category,
      outcome: confirmationOutcome(submissionState),
      hasPayment: submissionState.hasPayment,
    });
    const returned = paymentReturnOutcome(submissionState);
    if (returned) {
      trackEvent("payment-returned", {
        form: formMeta.formId,
        category,
        outcome: returned,
      });
    }
  }, [currentStep?.stepId, submissionState, formMeta.formId]);

  const reviewEnteredAt = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (currentStep?.stepId === "check-your-answers") {
      reviewEnteredAt.current = Date.now();
      return () => {
        // Fires when the user leaves the review step (advance or back).
        trackEvent("form-review", {
          form: formMeta.formId,
          category: formCategory(formMeta.formId),
          duration_seconds: reviewDwellSeconds(reviewEnteredAt.current),
        });
        reviewEnteredAt.current = null;
      };
    }
  }, [currentStep?.stepId, formMeta.formId]);

  if (!currentStep) return null;

  // The step body (and all its hooks) lives in a child that only mounts once we
  // have a step, so those hooks are never called conditionally — mirrors the
  // RouteComponent → FormView split in routes/forms/$formId (#1981).
  return (
    <ActiveStep
      form={form}
      formMeta={formMeta}
      stepId={stepId}
      currentStep={currentStep}
      stepIndex={stepIndex}
      hidePrevious={hidePrevious}
      visibleSteps={visibleSteps}
      repeatableStepSettingsRef={repeatableStepSettingsRef}
      submissionState={submissionState}
      isDraft={isDraft}
      previewToken={previewToken}
      draftToken={draftToken}
      navigateToStep={navigateToStep}
      completeAndContinue={completeAndContinue}
    />
  );
}

type StepGuard = ReturnType<typeof useStepGuard>;

interface ActiveStepProps extends FormRendererProps {
  currentStep: FormRendererProps["visibleSteps"][number];
  stepIndex: number;
  hidePrevious: boolean;
  navigateToStep: StepGuard["navigateToStep"];
  completeAndContinue: StepGuard["completeAndContinue"];
}

/**
 * Renders the active step. Split out of FormRenderer so every hook here runs
 * unconditionally — FormRenderer's `if (!currentStep) return null` guard sits
 * above this component, so `currentStep` is always present by the time we're
 * here (#1981).
 */
function ActiveStep({
  form,
  formMeta,
  stepId,
  currentStep,
  stepIndex,
  hidePrevious,
  visibleSteps,
  repeatableStepSettingsRef,
  submissionState,
  isDraft = false,
  previewToken,
  draftToken,
  navigateToStep,
  completeAndContinue,
}: ActiveStepProps) {
  // A field may carry `conditionalLabel` overrides (#2521) that reword it off
  // an earlier answer, so its label — like the step title below — has to
  // recompute when the watched value changes. Only fields that actually carry
  // overrides are resolved; every other step keeps the stable empty map and
  // re-renders exactly as before.
  const hasConditionalLabels = React.useMemo(
    () => currentStep.fields.some((field) => field.conditionalLabel?.length),
    [currentStep],
  );
  const resolvedLabels = useStore(
    form.store,
    (state) => {
      if (!hasConditionalLabels) return EMPTY_LABELS;
      const values = getVisibleValues(
        formMeta.steps,
        state.values as Record<string, unknown>,
      );
      const labels: Record<string, string> = {};
      for (const field of currentStep.fields) {
        if (field.conditionalLabel?.length) {
          labels[field.id] = resolveFieldLabel(field, values);
        }
      }
      return labels;
    },
    shallow,
  );
  // `conditionalHint` (#3637) is the hint counterpart, resolved the same way.
  // A resolved hint may be `undefined` (no static hint and no match), so the
  // field's own key — not a truthy value — marks it as resolved.
  const hasConditionalHints = React.useMemo(
    () => currentStep.fields.some((field) => field.conditionalHint?.length),
    [currentStep],
  );
  const resolvedHints = useStore(
    form.store,
    (state) => {
      if (!hasConditionalHints) return EMPTY_HINTS;
      const values = getVisibleValues(
        formMeta.steps,
        state.values as Record<string, unknown>,
      );
      const hints: Record<string, string | undefined> = {};
      for (const field of currentStep.fields) {
        if (field.conditionalHint?.length) {
          hints[field.id] = resolveFieldHint(field, values);
        }
      }
      return hints;
    },
    shallow,
  );
  const currentFields = React.useMemo(
    () =>
      currentStep.fields.map((field) => {
        let resolved = field;
        if (resolvedLabels[field.id])
          resolved = { ...resolved, label: resolvedLabels[field.id] };
        if (field.id in resolvedHints)
          resolved = { ...resolved, hint: resolvedHints[field.id] };
        return resolved;
      }),
    [currentStep, resolvedLabels, resolvedHints],
  );

  // #801: distinguish repeat instances beyond the first. undefined for base
  // steps / first instances (renders exactly as before).
  const instanceMarker = getInstanceMarker(currentStep);

  // Resolve the validators for a field. Pre-built validators live in
  // formMeta.validationProperties (keyed by field id), but repeat-instance
  // fields (`step~N_*`) are created after buildValidation runs, so they have no
  // entry. Fall back to building them from the field's own `validations` so
  // every repeat instance is validated like the first. (See #432.)
  const resolveValidators = (field: ClientPrimitive) =>
    formMeta.validationProperties[field.id] ??
    buildFieldValidationProperties(field);

  const handlePrevious = () => {
    const prevStep = visibleSteps[stepIndex - 1];
    if (prevStep) {
      trackEvent("form-step-back", {
        form: formMeta.formId,
        category: formCategory(formMeta.formId),
        step: currentStep.stepId,
      });
      navigateToStep(prevStep.stepId);
    }
  };

  // shallow so this only re-renders (and re-runs the effect below) when a
  // repeatable-step value actually changes, not on every store update (#1991).
  const repeatableStepValues = useStore(
    form.store,
    (state) =>
      Object.fromEntries(
        Object.entries(state.values).filter(([key]) =>
          key.startsWith(`${stepId}${stepFieldIdConcactenator}`),
        ),
      ) as FormValues,
    shallow,
  );

  React.useEffect(() => {
    if (!repeatableStepValues) return;
    const [baseStepId, stepRepeatId] = [
      currentStep.stepId.split(repeatStepConcactenator)[0],
      getRepeatStepCount(currentStep.stepId),
    ];
    const repeatableStepSettings =
      repeatableStepSettingsRef.current[baseStepId];
    if (repeatableStepSettings === undefined || stepRepeatId === undefined)
      return;

    repeatableStepSettings.stepData[currentStep.stepId] = repeatableStepValues;

    // If this is the source step (that contains shared fields)
    if (repeatableStepSettings.sharedData && stepRepeatId === 0) {
      // Then set those shared fields
      for (const [stepFieldId, fieldValue] of Object.entries(
        repeatableStepValues,
      )) {
        const fieldId = stepFieldId.split(stepFieldIdConcactenator)[1];
        if (!fieldId) continue;
        if (repeatableStepSettings.sharedData[fieldId] !== undefined)
          repeatableStepSettings.sharedData[fieldId] = fieldValue;
      }
    }
  }, [repeatableStepValues]);

  const repeatableStepSettings = repeatableStepSettingsRef.current;

  // The step's form-validation-error event, from Continue and from Submit. It
  // names only the fields that failed validation on screen. A hidden field is
  // not mounted, so it never fails, but collectStepErrorCodes would still
  // give it a code (#3902, #3929).
  const trackStepValidationError = (failedFields: ClientPrimitive[]) =>
    trackEvent(
      "form-validation-error",
      buildValidationErrorPayload(
        formMeta.formId,
        formCategory(formMeta.formId),
        currentStep.stepId,
        collectStepErrorCodes(
          failedFields,
          form.state.values as Record<string, unknown>,
        ),
      ),
    );

  const handleContinue = async () => {
    // Validate current step fields
    const results = await Promise.all(
      currentFields.map((field) => form.validateField(field.id, "submit")),
    );

    const scrollToTop = () => {
      window.scrollTo({
        top: 0,
        behavior: "smooth", // Smooth animation
      });
    };

    const failedFields = currentFields.filter(
      (_, index) => results[index].length > 0,
    );
    if (failedFields.length > 0) {
      trackStepValidationError(failedFields);
      scrollToTop();
      return;
    }

    // Handle navigation to repeatable step.
    const repeatableBehaviour = currentStep.behaviours?.filter(
      (b) => b.type === "repeatable",
    )[0];
    const sharedFieldsBehaviour = currentStep.behaviours?.filter(
      (b) => b.type === "sharedFields",
    )[0];

    if (repeatableBehaviour) {
      const anotherFieldId = getFullFieldId(currentStep.stepId, "addAnother");

      const anotherFieldValue = form.getFieldValue(anotherFieldId);
      // Per-step completion events (<formId>:form-step-<word>) are not fired for
      // repeatable add/remove transitions — out of v1 analytics scope. The next
      // form-step-view still fires.
      if (anotherFieldValue === "yes") {
        const updatedSteps = addRepeatableStep({
          currentStep,
          repeatableBehaviour,
          sharedFieldsBehaviour,
          visibleSteps,
          formMeta,
          repeatableStepSettings,
        });
        completeAndContinue(currentStep.stepId, updatedSteps);
        return;
      } else if (anotherFieldValue === "no") {
        const updatedSteps = removeRepeatableStep({
          currentStep,
          visibleSteps,
          formMeta,
          repeatableStepSettings: repeatableStepSettings,
        });

        // removeRepeatableStep prunes the step list but leaves the removed
        // instances' values in the form store. storeFormData would re-persist
        // them and restoreRepeatableStepsFromStorage would resurrect the steps
        // on refresh — sending the user back to a "step" they declined. Purge
        // the removed instances' field values so they stay gone. (#432)
        const remainingStepIds = new Set(updatedSteps.map((s) => s.stepId));
        const removedStepIds: string[] = [];
        for (const step of visibleSteps) {
          if (remainingStepIds.has(step.stepId)) continue;
          removedStepIds.push(step.stepId);
          for (const field of step.fields) {
            form.deleteField(field.id);
          }
        }
        // Their completion goes too: instance ids are reused when the
        // applicant adds another again, and a stale record would let the
        // return from a Change skip the new, empty instance (#2812).
        unmarkStepsCompleted(formMeta.formId, removedStepIds);

        completeAndContinue(currentStep.stepId, updatedSteps);
        return;
      }
    }
    const nextStep = visibleSteps[stepIndex + 1];
    if (nextStep) {
      // Pre-qualified name (contains ":") so trackEvent forwards it as-is.
      trackEvent(stepCompleteEventName(formMeta.formId, stepIndex), {
        form: formMeta.formId,
        category: formCategory(formMeta.formId),
        step: currentStep.stepId,
      });
    }
    completeAndContinue(currentStep.stepId);
  };

  const handleSubmit = async () => {
    await form.handleSubmit();
    // Report only an attempt that the browser stopped. isSubmitted is true
    // when the attempt reached the API, even if a field changed while the
    // request was pending, and form-submit-error reports a 422 (#3902).
    if (!form.state.isSubmitted) {
      // This step's own fields, judged by the client rules as handleContinue
      // does. The form-wide isValid below also covers other steps' fields.
      // Skip onServer: after a 422, the form's onSubmit (in the route) puts
      // the API's message there, and it breaks no client rule.
      const failedFields = currentFields.filter((field) =>
        Object.entries(form.state.fieldMeta[field.id]?.errorMap ?? {}).some(
          ([source, error]) => source !== "onServer" && error !== undefined,
        ),
      );
      if (failedFields.length > 0) trackStepValidationError(failedFields);
    }
    // handleSubmit resolves even when validation fails, so only advance when the
    // form is valid — otherwise the user would be moved past their own errors.
    if (form.state.isValid) {
      completeAndContinue(currentStep.stepId);
    }
  };

  const errors = useStore(
    form.store,
    (state) => {
      const fieldValidationErrors: FieldValidationErrors = {};
      for (const field of currentStep.fields) {
        const fieldErrors = state.fieldMeta[field.id]?.errors ?? [];
        if (fieldErrors.length === 0) continue;
        // Date fields emit structured { message, parts } errors; the summary
        // only needs the message text.
        fieldValidationErrors[field.id] = fieldErrors.map((e: unknown) =>
          isDateValidationError(e) ? e.message : String(e),
        );
      }
      return fieldValidationErrors;
    },
    shallow,
  );

  const isSubmitting = useStore(form.store, (state) => state.isSubmitting);

  const isSubmissionConfirmation =
    currentStep.stepId === "submission-confirmation";
  // The form is submitted from whichever step sits immediately before the
  // submission-confirmation step. For standard recipes that is `declaration`;
  // surveys with no declaration (e.g. the exit survey) submit from the
  // build-form-injected check-your-answers step instead. Matching `declaration`
  // explicitly as well keeps every existing recipe identical — across all
  // recipes that carry one, declaration is always the step before confirmation,
  // so the two clauses never disagree (and never yield two submit steps).
  const isLastFormStep =
    currentStep.stepId === "declaration" ||
    visibleSteps[stepIndex + 1]?.stepId === "submission-confirmation";
  // Build show-hide groups so the left-border content wrapper spans the toggle
  // hint AND all conditionally-controlled sibling fields.
  const fieldGroups = React.useMemo(
    () => buildFieldGroups(currentFields),
    [currentFields],
  );

  // Resolve the step's effective title reactively: a step may carry
  // `conditionalTitle` overrides (#871) that depend on an earlier answer, so the
  // heading must recompute when the watched value changes. `resolveStepTitle`
  // returns the static title unchanged for steps without overrides.
  const resolvedStepTitle = useStore(form.store, (state) =>
    resolveStepTitle(
      currentStep,
      getVisibleValues(formMeta.steps, state.values as Record<string, unknown>),
    ),
  );

  // A content-only step carries `markdownContent` and no fields (e.g. an intro
  // page). Its markdown supplies its own headings, so we suppress the default
  // step `<h1>` to avoid a duplicate heading.
  const isContentStep =
    !!currentStep.markdownContent && currentStep.fields.length === 0;

  // The submission confirmation owns its own full-width layout (a full-bleed
  // banner plus inner containers), so it renders outside the page container.
  if (isSubmissionConfirmation) {
    // Link to the exit survey, tagging the originating form id so the survey
    // submission records which service the feedback is about. Suppressed on the
    // exit survey itself so it never invites feedback on the feedback form.
    const feedbackUrl =
      formMeta.formId === EXIT_SURVEY_FORM_ID
        ? undefined
        : `/forms/${EXIT_SURVEY_FORM_ID}?step=${EXIT_SURVEY_FIRST_STEP}&source=${encodeURIComponent(
            formMeta.formId,
          )}`;
    return (
      <div>
        <SubmissionConfirmation
          key={"submission-confirmation"}
          serviceTitle={formMeta.formTitle}
          stepTitle={resolvedStepTitle}
          processingMessage={currentStep.description}
          // The branch resolved at submit, when the answers were still live
          // (#2068). Falling back to a defaults-only resolution rather than the
          // raw `markdownContent` matters: a state persisted before this shipped
          // — or the error paths, which commit no resolution — would otherwise
          // render a literal `{token}`. For a step with no conditional passages
          // this is `markdownContent` unchanged.
          markdownContent={
            submissionState?.resolvedMarkdown ??
            resolveConditionalMarkdown(currentStep, {})
          }
          hideReferenceNumber={currentStep.hideReferenceNumber}
          contactDetails={formMeta.contactDetails}
          onTryAgain={() => navigateToStep("check-your-answers")}
          onPaymentInitiated={() =>
            trackEvent("payment-initiated", {
              form: formMeta.formId,
              category: formCategory(formMeta.formId),
              amount: submissionState?.amount ?? "",
            })
          }
          onPrint={() =>
            trackEvent("form-print", {
              form: formMeta.formId,
              category: formCategory(formMeta.formId),
            })
          }
          submissionState={submissionState}
          feedbackUrl={feedbackUrl}
        />
      </div>
    );
  }

  return (
    <div className="govbb-width-container govbb-main-wrapper govbb-grid-row">
      <div className="form-page govbb-grid-column-two-thirds-from-desktop">
        {isDraft && (
          <StatusBanner
            variant="service"
            data-testid="draft-banner"
            className="mb-8"
            rounded
          >
            Draft mode — this is an unpublished draft and cannot be submitted.
          </StatusBanner>
        )}
        {isContentStep ? (
          <div className="govbb-service-heading mb-8">
            <p className="govbb-service-heading__service">
              {formMeta.formTitle}
            </p>
            {currentStep.description && (
              <p className="govbb-service-heading__description">
                {currentStep.description}
              </p>
            )}
          </div>
        ) : (
          <ServiceHeading
            service={formMeta.formTitle}
            description={currentStep.description || undefined}
            className="mb-8"
          >
            {/* GOV.UK caption-in-heading pattern: the caption sits inside the
                h1 so the accessible name distinguishes repeat instances for
                screen-reader heading navigation. */}
            {instanceMarker?.hasLabel && (
              <span
                data-testid="repeat-instance-marker"
                className="block text-body-sm text-muted"
              >
                {instanceMarker.text}
              </span>
            )}
            {instanceMarker && !instanceMarker.hasLabel
              ? `${resolvedStepTitle} — ${instanceMarker.text}`
              : resolvedStepTitle}
          </ServiceHeading>
        )}
        <ErrorSummary errors={errors} />

        <div className="form-page__step">
          {currentStep.markdownContent && (
            <div className="form-page__markdown-content govbb-prose wrap-anywhere">
              {/* Recipe-authored step copy (e.g. an intro page). react-markdown
                  escapes raw HTML by default and we omit rehype-raw, so recipe
                  content cannot inject markup. */}
              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                {currentStep.markdownContent}
              </ReactMarkdown>
            </div>
          )}

          {currentStep.stepId === "check-your-answers" && (
            <Review
              key={"review-step"}
              formMeta={formMeta}
              form={form}
              visibleSteps={visibleSteps}
              previewToken={previewToken}
              draftToken={draftToken}
            />
          )}

          {currentStep.stepId === "declaration" && (
            <ApplicantNameDisplay form={form} />
          )}

          {fieldGroups.map((group) => {
            if (group.type === "show-hide") {
              return (
                <FieldRenderer
                  key={group.toggle.id}
                  form={form}
                  field={group.toggle}
                  steps={formMeta.steps}
                  validationProperties={resolveValidators(group.toggle)}
                  formId={formMeta.formId}
                  previewToken={previewToken}
                  draftToken={draftToken}
                >
                  {group.controlled.map((field) => (
                    <FieldRenderer
                      key={field.id}
                      form={form}
                      field={field}
                      steps={formMeta.steps}
                      validationProperties={resolveValidators(field)}
                      formId={formMeta.formId}
                      previewToken={previewToken}
                      draftToken={draftToken}
                    />
                  ))}
                </FieldRenderer>
              );
            }

            if (group.type === "option-conditional") {
              // Build a map of option value → inset entries so the
              // radio/select FieldRenderer can render inset fields per option.
              // An entry that is itself an option host carries its own map, so
              // the reveal nests as deep as the conditions do.
              const insetFieldsByOption = insetFieldsByOptionFromGroups(
                group.conditionalsByOption,
                resolveValidators,
              );

              return (
                <FieldRenderer
                  key={group.field.id}
                  form={form}
                  field={group.field}
                  steps={formMeta.steps}
                  validationProperties={resolveValidators(group.field)}
                  insetFieldsByOption={insetFieldsByOption}
                  formId={formMeta.formId}
                  previewToken={previewToken}
                />
              );
            }

            return (
              <FieldRenderer
                key={group.field.id}
                form={form}
                field={group.field}
                steps={formMeta.steps}
                validationProperties={resolveValidators(group.field)}
                formId={formMeta.formId}
                previewToken={previewToken}
              />
            );
          })}

          {currentStep.stepId !== "submission-confirmation" && (
            <ButtonGroup>
              {!hidePrevious && (
                <Button variant="secondary" onClick={handlePrevious}>
                  Previous
                </Button>
              )}
              <Button
                disabled={
                  (isLastFormStep && isSubmitting) ||
                  (isLastFormStep && isDraft)
                }
                onClick={isLastFormStep ? handleSubmit : handleContinue}
              >
                {isLastFormStep && isSubmitting
                  ? "Submitting…"
                  : isLastFormStep && isDraft
                    ? "Submit (draft)"
                    : isLastFormStep
                      ? "Submit"
                      : "Continue"}
              </Button>
            </ButtonGroup>
          )}
          {currentStep.stepId !== "submission-confirmation" &&
            isLastFormStep &&
            isDraft && (
              <Hint data-testid="draft-submit-hint">
                Submitting is disabled for an unpublished draft. Set the
                form&apos;s visibility to Preview or Public and publish it to
                enable submission.
              </Hint>
            )}
        </div>
      </div>
    </div>
  );
}
