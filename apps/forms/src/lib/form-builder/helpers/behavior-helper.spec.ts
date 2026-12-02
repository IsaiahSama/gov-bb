/**
 * behavior-helper.spec.ts
 *
 * Unit tests for the behavior helper functions.
 *
 * Coverage:
 *  - checkConditionalOn: condition holds / fails, fieldStep fallback
 *  - getVisibleSteps: no behaviours, step visible, step hidden
 */

import {
  checkConditionalOn,
  getVisibleSteps,
  getVisibleFields,
} from "./behavior-helper";
import type { ClientFormStep, ClientPrimitive } from "@forms/types";
import type {
  FieldConditionalOnBehaviour,
  StepConditionalOnBehaviour,
} from "@govtech-bb/form-types";
import type { AnyFormApi } from "@tanstack/react-form";

// ---------------------------------------------------------------------------
// Minimal stubs
// ---------------------------------------------------------------------------

function makeFormApi(fieldValues: Record<string, unknown> = {}): AnyFormApi {
  return {
    // checkConditionalOn now reads the full composite-keyed value map from
    // `state.values` and builds the shared evaluator's step-scoped tree from it.
    state: { values: fieldValues },
    getFieldValue: (fieldId: string) => fieldValues[fieldId],
  } as unknown as AnyFormApi;
}

function makeStep(
  stepId: string,
  behaviours?: ClientFormStep["behaviours"],
): ClientFormStep {
  return {
    stepId,
    title: `Step ${stepId}`,
    fields: [],
    behaviours,
  };
}

// ---------------------------------------------------------------------------
// checkConditionalOn
// ---------------------------------------------------------------------------

describe("checkConditionalOn", () => {
  const colourIsRed: FieldConditionalOnBehaviour = {
    type: "fieldConditionalOn",
    targetStepId: "step1",
    targetFieldId: "colour",
    operator: "equal",
    value: "red",
  };

  it("is false when the condition does not hold", () => {
    const formApi = makeFormApi({ step1_colour: "blue" });
    expect(checkConditionalOn([colourIsRed], formApi)).toBe(false);
  });

  it("is true when the condition holds", () => {
    const formApi = makeFormApi({ step1_colour: "red" });
    expect(checkConditionalOn([colourIsRed], formApi)).toBe(true);
  });

  it("uses fieldStep as targetStepId when condition.targetStepId is absent", () => {
    // The condition has no targetStepId; fieldStep is passed as fallback
    const formApi = makeFormApi({ step1_colour: "red" });
    const condition = {
      type: "fieldConditionalOn" as const,
      targetFieldId: "colour",
      operator: "equal" as const,
      value: "red",
    };
    expect(checkConditionalOn([condition], formApi, "step1")).toBe(true);
  });

  it("does NOT match a mixed-case value against a lowercase condition (cross-path agreement with the API)", () => {
    // Regression for #668: the retired local evaluator's `equal` was
    // case-insensitive, so "No" matched `value: "no"` and the field was treated
    // as required — but the case-sensitive API then 422'd the accepted input.
    // The shared evaluator is case-sensitive, so the condition does NOT pass and
    // the client now agrees with the API.
    const formApi = makeFormApi({ step1_hasJob: "No" });
    const condition: FieldConditionalOnBehaviour = {
      type: "fieldConditionalOn",
      targetStepId: "step1",
      targetFieldId: "hasJob",
      operator: "equal",
      value: "no",
    };
    expect(checkConditionalOn([condition], formApi)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// getVisibleSteps
// ---------------------------------------------------------------------------

describe("getVisibleSteps", () => {
  it("includes a step that has no behaviours", () => {
    const steps = [makeStep("step1")];
    const formApi = makeFormApi();
    const visible = getVisibleSteps(steps, formApi);
    expect(visible).toHaveLength(1);
    expect(visible[0].stepId).toBe("step1");
  });

  it("includes a step that has behaviours but none of type stepConditionalOn", () => {
    const steps = [
      makeStep("step1", [
        {
          type: "repeatable",
          min: 1,
          max: 3,
        },
      ]),
    ];
    const formApi = makeFormApi();
    const visible = getVisibleSteps(steps, formApi);
    expect(visible).toHaveLength(1);
  });

  it("shows a step when the stepConditionalOn condition is met", () => {
    const stepBehaviour: StepConditionalOnBehaviour = {
      type: "stepConditionalOn",
      targetStepId: "step0",
      targetFieldId: "hasVisit",
      operator: "equal",
      value: "yes",
    };
    const steps = [makeStep("step1", [stepBehaviour])];
    const formApi = makeFormApi({ step0_hasVisit: "yes" });
    const visible = getVisibleSteps(steps, formApi);
    expect(visible).toHaveLength(1);
  });

  it("hides a step when the stepConditionalOn condition is NOT met", () => {
    const stepBehaviour: StepConditionalOnBehaviour = {
      type: "stepConditionalOn",
      targetStepId: "step0",
      targetFieldId: "hasVisit",
      operator: "equal",
      value: "yes",
    };
    const steps = [makeStep("step1", [stepBehaviour])];
    const formApi = makeFormApi({ step0_hasVisit: "no" });
    const visible = getVisibleSteps(steps, formApi);
    expect(visible).toHaveLength(0);
  });

  it("filters correctly across multiple steps", () => {
    const behaviour: StepConditionalOnBehaviour = {
      type: "stepConditionalOn",
      targetStepId: "step0",
      targetFieldId: "hasVisit",
      operator: "equal",
      value: "yes",
    };
    const steps = [
      makeStep("step0"),
      makeStep("step1", [behaviour]),
      makeStep("step2"),
    ];
    const formApi = makeFormApi({ step0_hasVisit: "no" });
    const visible = getVisibleSteps(steps, formApi);
    // step0 and step2 visible; step1 hidden
    expect(visible.map((s) => s.stepId)).toEqual(["step0", "step2"]);
  });
});

// ---------------------------------------------------------------------------
// getVisibleFields
// ---------------------------------------------------------------------------

function makeField(
  stepId: string,
  fieldId: string,
  overrides: Partial<ClientPrimitive> = {},
): ClientPrimitive {
  return {
    id: `${stepId}_${fieldId}`,
    fieldId,
    stepId,
    name: fieldId,
    label: `Field ${fieldId}`,
    htmlType: "text",
    disabled: false,
    hidden: false,
    ...overrides,
  };
}

describe("getVisibleFields", () => {
  const conditionalOn = (
    overrides: Partial<FieldConditionalOnBehaviour> = {},
  ): FieldConditionalOnBehaviour => ({
    type: "fieldConditionalOn",
    targetStepId: "step1",
    targetFieldId: "hasJob",
    operator: "equal",
    value: "yes",
    ...overrides,
  });

  it("includes a field with no behaviours", () => {
    const step = makeStep("step1");
    step.fields = [makeField("step1", "name")];
    const visible = getVisibleFields(step, makeFormApi());
    expect(visible.map((f) => f.fieldId)).toEqual(["name"]);
  });

  it("excludes a field with hidden: true", () => {
    const step = makeStep("step1");
    step.fields = [makeField("step1", "secret", { hidden: true })];
    const visible = getVisibleFields(step, makeFormApi());
    expect(visible).toHaveLength(0);
  });

  it("includes a conditional field when its 'equal' condition passes", () => {
    const step = makeStep("step1");
    step.fields = [
      makeField("step1", "hasJob"),
      makeField("step1", "employer", { behaviours: [conditionalOn()] }),
    ];
    const formApi = makeFormApi({ step1_hasJob: "yes" });
    const visible = getVisibleFields(step, formApi);
    expect(visible.map((f) => f.fieldId)).toEqual(["hasJob", "employer"]);
  });

  it("excludes a conditional field when its 'equal' condition fails, keeping its answer in state (#737)", () => {
    const step = makeStep("step1");
    const employer = makeField("step1", "employer", {
      behaviours: [conditionalOn()],
    });
    step.fields = [makeField("step1", "hasJob"), employer];
    const formApi = makeFormApi({
      step1_hasJob: "no",
      step1_employer: "Acme Ltd", // stale answer kept in state (keep-but-hide)
    });
    const visible = getVisibleFields(step, formApi);
    expect(visible.map((f) => f.fieldId)).toEqual(["hasJob"]);
  });

  it("defaults targetStepId to the field's own step when absent", () => {
    const step = makeStep("step1");
    step.fields = [
      makeField("step1", "employer", {
        behaviours: [conditionalOn({ targetStepId: undefined })],
      }),
    ];
    const visibleWhenYes = getVisibleFields(
      step,
      makeFormApi({ step1_hasJob: "yes" }),
    );
    const visibleWhenNo = getVisibleFields(
      step,
      makeFormApi({ step1_hasJob: "no" }),
    );
    expect(visibleWhenYes).toHaveLength(1);
    expect(visibleWhenNo).toHaveLength(0);
  });

  it("evaluates 'notEqual' conditions", () => {
    const step = makeStep("step1");
    step.fields = [
      makeField("step1", "details", {
        behaviours: [conditionalOn({ operator: "notEqual", value: "none" })],
      }),
    ];
    expect(
      getVisibleFields(step, makeFormApi({ step1_hasJob: "none" })),
    ).toHaveLength(0);
    expect(
      getVisibleFields(step, makeFormApi({ step1_hasJob: "part-time" })),
    ).toHaveLength(1);
  });

  it("evaluates 'in' conditions", () => {
    const step = makeStep("step1");
    step.fields = [
      makeField("step1", "details", {
        behaviours: [
          conditionalOn({ operator: "in", value: ["full-time", "part-time"] }),
        ],
      }),
    ];
    expect(
      getVisibleFields(step, makeFormApi({ step1_hasJob: "part-time" })),
    ).toHaveLength(1);
    expect(
      getVisibleFields(step, makeFormApi({ step1_hasJob: "retired" })),
    ).toHaveLength(0);
  });

  it("evaluates 'exists' conditions", () => {
    const step = makeStep("step1");
    step.fields = [
      makeField("step1", "details", {
        behaviours: [conditionalOn({ operator: "exists", value: "" })],
      }),
    ];
    expect(
      getVisibleFields(step, makeFormApi({ step1_hasJob: "anything" })),
    ).toHaveLength(1);
    expect(getVisibleFields(step, makeFormApi({}))).toHaveLength(0);
  });

  it("keeps a field visible when its condition passes but the field itself is empty", () => {
    const step = makeStep("step1");
    step.fields = [
      makeField("step1", "employer", { behaviours: [conditionalOn()] }),
    ];
    // hasJob = yes reveals employer; the user hasn't typed anything yet,
    // and the field is still visible.
    const formApi = makeFormApi({ step1_hasJob: "yes" });
    expect(getVisibleFields(step, formApi)).toHaveLength(1);
  });

  // AND, not OR. This used to return on the first matching condition, which
  // disagreed with `applyConditions` in @govtech-bb/form-conditions (`.every()`)
  // — the evaluator the API runs — so the same contract resolved one way in the
  // browser and another on the server. AND is also what the Form Builder system
  // prompt documents: stacking two conditions on one field expresses a range.
  it("treats multiple fieldConditionalOn behaviours as AND — visible only when every one passes", () => {
    const step = makeStep("step1");
    step.fields = [
      makeField("step1", "details", {
        behaviours: [
          conditionalOn({ targetFieldId: "hasJob", value: "yes" }),
          conditionalOn({ targetFieldId: "hadJobBefore", value: "yes" }),
        ],
      }),
    ];
    // Both pass → visible.
    expect(
      getVisibleFields(
        step,
        makeFormApi({ step1_hasJob: "yes", step1_hadJobBefore: "yes" }),
      ),
    ).toHaveLength(1);
    // Only one passes → hidden (this is the case that flipped).
    expect(
      getVisibleFields(
        step,
        makeFormApi({ step1_hasJob: "no", step1_hadJobBefore: "yes" }),
      ),
    ).toHaveLength(0);
    // Neither passes → hidden.
    expect(
      getVisibleFields(
        step,
        makeFormApi({ step1_hasJob: "no", step1_hadJobBefore: "no" }),
      ),
    ).toHaveLength(0);
  });

  // The shape the event forms use: a half-open window expressed as two bounds
  // on one field. Under the old OR this matched everything OUTSIDE the window.
  it("ANDs a stacked numeric range into the window between the bounds", () => {
    const step = makeStep("step1");
    step.fields = [
      makeField("step1", "lead-time-warning", {
        behaviours: [
          conditionalOn({ targetFieldId: "days", operator: "gte", value: 0 }),
          conditionalOn({ targetFieldId: "days", operator: "lt", value: 14 }),
        ],
      }),
    ];
    const visibleAt = (days: number) =>
      getVisibleFields(step, makeFormApi({ step1_days: String(days) })).length;
    expect(visibleAt(0)).toBe(1);
    expect(visibleAt(13)).toBe(1);
    expect(visibleAt(14)).toBe(0);
    expect(visibleAt(-1)).toBe(0);
  });

  it("ignores non-conditional behaviours (e.g. fieldArray)", () => {
    const step = makeStep("step1");
    step.fields = [
      makeField("step1", "items", {
        behaviours: [{ type: "fieldArray", addAnotherLabel: "Add" } as never],
      }),
    ];
    expect(getVisibleFields(step, makeFormApi())).toHaveLength(1);
  });

  it("judges a repeat instance on its own answers", () => {
    // setupRepeatSteps points an instance's conditions at the instance itself.
    const instance = (stepId: string) => {
      const step = makeStep(stepId, [{ type: "repeatable", min: 1, max: 3 }]);
      step.fields = [
        makeField(stepId, "hasJob"),
        makeField(stepId, "employer", {
          behaviours: [conditionalOn({ targetStepId: stepId })],
        }),
        makeField(stepId, "secret", { hidden: true }),
      ];
      return step;
    };
    const formApi = makeFormApi({
      step1_hasJob: "yes",
      step1_employer: "Acme Ltd",
      "step1~1_hasJob": "no",
      "step1~1_employer": "Old answer", // kept in state, now hidden
    });
    expect(
      getVisibleFields(instance("step1"), formApi).map((f) => f.fieldId),
    ).toEqual(["hasJob", "employer"]);
    expect(
      getVisibleFields(instance("step1~1"), formApi).map((f) => f.fieldId),
    ).toEqual(["hasJob"]);
  });
});
