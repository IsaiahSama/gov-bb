/**
 * behavior-helper.spec.ts
 *
 * Unit tests for the behavior helper functions.
 *
 * Coverage:
 *  - getVisibleSteps: no behaviours, step visible, step hidden
 *  - getVisibleFields: field conditions, fieldStep fallback, repeat instances
 *  - answers the applicant can't see (#3948)
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { resolveConditionalMarkdown } from "@govtech-bb/form-conditions";
import {
  getVisibleSteps,
  getVisibleFields,
  getVisibleValues,
} from "./behavior-helper";
import type { ClientFormStep, ClientPrimitive } from "@forms/types";
import type {
  FieldConditionalOnBehaviour,
  FormStep,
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
    const visible = getVisibleFields(step, makeFormApi(), [step]);
    expect(visible.map((f) => f.fieldId)).toEqual(["name"]);
  });

  it("excludes a field with hidden: true", () => {
    const step = makeStep("step1");
    step.fields = [makeField("step1", "secret", { hidden: true })];
    const visible = getVisibleFields(step, makeFormApi(), [step]);
    expect(visible).toHaveLength(0);
  });

  it("includes a conditional field when its 'equal' condition passes", () => {
    const step = makeStep("step1");
    step.fields = [
      makeField("step1", "hasJob"),
      makeField("step1", "employer", { behaviours: [conditionalOn()] }),
    ];
    const formApi = makeFormApi({ step1_hasJob: "yes" });
    const visible = getVisibleFields(step, formApi, [step]);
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
    const visible = getVisibleFields(step, formApi, [step]);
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
      [step],
    );
    const visibleWhenNo = getVisibleFields(
      step,
      makeFormApi({ step1_hasJob: "no" }),
      [step],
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
      getVisibleFields(step, makeFormApi({ step1_hasJob: "none" }), [step]),
    ).toHaveLength(0);
    expect(
      getVisibleFields(step, makeFormApi({ step1_hasJob: "part-time" }), [
        step,
      ]),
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
      getVisibleFields(step, makeFormApi({ step1_hasJob: "part-time" }), [
        step,
      ]),
    ).toHaveLength(1);
    expect(
      getVisibleFields(step, makeFormApi({ step1_hasJob: "retired" }), [step]),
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
      getVisibleFields(step, makeFormApi({ step1_hasJob: "anything" }), [step]),
    ).toHaveLength(1);
    expect(getVisibleFields(step, makeFormApi({}), [step])).toHaveLength(0);
  });

  it("keeps a field visible when its condition passes but the field itself is empty", () => {
    const step = makeStep("step1");
    step.fields = [
      makeField("step1", "employer", { behaviours: [conditionalOn()] }),
    ];
    // hasJob = yes reveals employer; the user hasn't typed anything yet,
    // and the field is still visible.
    const formApi = makeFormApi({ step1_hasJob: "yes" });
    expect(getVisibleFields(step, formApi, [step])).toHaveLength(1);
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
        [step],
      ),
    ).toHaveLength(1);
    // Only one passes → hidden (this is the case that flipped).
    expect(
      getVisibleFields(
        step,
        makeFormApi({ step1_hasJob: "no", step1_hadJobBefore: "yes" }),
        [step],
      ),
    ).toHaveLength(0);
    // Neither passes → hidden.
    expect(
      getVisibleFields(
        step,
        makeFormApi({ step1_hasJob: "no", step1_hadJobBefore: "no" }),
        [step],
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
      getVisibleFields(step, makeFormApi({ step1_days: String(days) }), [step])
        .length;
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
    expect(getVisibleFields(step, makeFormApi(), [step])).toHaveLength(1);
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
    const steps = [instance("step1"), instance("step1~1")];
    expect(
      getVisibleFields(steps[0], formApi, steps).map((f) => f.fieldId),
    ).toEqual(["hasJob", "employer"]);
    expect(
      getVisibleFields(steps[1], formApi, steps).map((f) => f.fieldId),
    ).toEqual(["hasJob"]);
  });

  it("does NOT match a mixed-case value against a lowercase condition (cross-path agreement with the API)", () => {
    // Regression for #668: the retired local evaluator's `equal` was
    // case-insensitive, so "No" matched `value: "no"` and the field was treated
    // as required — but the case-sensitive API then 422'd the accepted input.
    const step = makeStep("step1");
    step.fields = [
      makeField("step1", "employer", {
        behaviours: [conditionalOn({ value: "no" })],
      }),
    ];
    expect(
      getVisibleFields(step, makeFormApi({ step1_hasJob: "No" }), [step]),
    ).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Answers the applicant can't see (#3948)
// ---------------------------------------------------------------------------

describe("answers on a hidden step or field (#3948)", () => {
  const showIf = (
    targetStepId: string,
    targetFieldId: string,
    operator: StepConditionalOnBehaviour["operator"],
    value: string,
  ): StepConditionalOnBehaviour => ({
    type: "stepConditionalOn",
    targetStepId,
    targetFieldId,
    operator,
    value,
  });

  // A hides B, and B's answer would otherwise hide C.
  const steps = [
    makeStep("a"),
    makeStep("b", [showIf("a", "answer", "equal", "yes")]),
    makeStep("c", [showIf("b", "answer", "notEqual", "yes")]),
  ];
  const visibleIds = (values: Record<string, unknown>) =>
    getVisibleSteps(steps, makeFormApi(values)).map((s) => s.stepId);

  it("judges a condition on a field of a hidden step as if it were empty", () => {
    expect(visibleIds({ a_answer: "no", b_answer: "yes" })).toEqual(["a", "c"]);
  });

  it("brings the answer back when its step shows again", () => {
    // The stale "yes" stays in form state while B is hidden...
    const values = { a_answer: "no", b_answer: "yes" };
    expect(visibleIds(values)).toEqual(["a", "c"]);

    // ...so flipping A back shows B with it, and it hides C again.
    values.a_answer = "yes";
    expect(visibleIds(values)).toEqual(["a", "b"]);
    expect(values.b_answer).toBe("yes");
  });

  it("judges a condition on a hidden field of a shown step as if it were empty", () => {
    const about = makeStep("about");
    about.fields = [
      makeField("about", "age-band"),
      makeField("about", "eligible", {
        behaviours: [
          {
            type: "fieldConditionalOn",
            targetStepId: "about",
            targetFieldId: "age-band",
            operator: "equal",
            value: "25-plus",
          },
        ],
      }),
    ];
    const support = makeStep("support", [
      showIf("about", "eligible", "notEqual", "yes"),
    ]);

    const formApi = makeFormApi({
      "about_age-band": "under-25",
      about_eligible: "yes",
    });

    expect(getVisibleFields(about, formApi, [about, support])).toHaveLength(1);
    expect(
      getVisibleSteps([about, support], formApi).map((s) => s.stepId),
    ).toEqual(["about", "support"]);
  });

  it("leaves hidden answers out of the values titles and passages read", () => {
    expect(
      getVisibleValues(steps, { a_answer: "no", b_answer: "yes" }),
    ).toEqual({ a: { answer: "no" } });
  });

  // A real recipe's steps with the conditions on them, so these break if
  // the recipe's conditions change. Fields come from each element's overrides.
  type RecipeStep = Pick<FormStep, "stepId" | "behaviours"> &
    Partial<Pick<FormStep, "markdownContent" | "conditionalMarkdown">> & {
      elements: Array<{ overrides?: Partial<ClientPrimitive> }>;
    };
  const readRecipe = (formId: string): RecipeStep[] =>
    (
      JSON.parse(
        fs.readFileSync(
          path.resolve(
            __dirname,
            `../../../../../api/src/forms/form-definitions/recipes/${formId}.json`,
          ),
          "utf8",
        ),
      ) as { steps: RecipeStep[] }
    ).steps;
  const toClientSteps = (recipe: RecipeStep[]): ClientFormStep[] =>
    recipe.map((step) => ({
      ...makeStep(step.stepId, step.behaviours),
      fields: step.elements
        .filter((element) => element.overrides?.fieldId)
        .map(({ overrides }) =>
          makeField(step.stepId, overrides!.fieldId!, {
            behaviours: overrides!.behaviours,
            hidden: overrides!.hidden ?? false,
          }),
        ),
    }));

  it("asks for an emergency contact once a corrected BYAC date of birth hides the parent step", () => {
    const byacSteps = toClientSteps(
      readRecipe("apply-to-the-barbados-youthadvance-corps"),
    );
    const nineteenYearsAgo = String(new Date().getFullYear() - 19);

    const visible = getVisibleSteps(
      byacSteps,
      makeFormApi({
        "applicant-details_applicant-dob": {
          day: "1",
          month: "1",
          year: nineteenYearsAgo,
        },
        "parent-or-guardian_parent-is-emergency-contact": ["yes"],
      }),
    ).map((s) => s.stepId);

    expect(visible).not.toContain("parent-or-guardian");
    expect(visible).toContain("emergency-contact");
  });

  it("textbook grant: one parent-or-guardian answer drives guardian-details and every child's relationship question", () => {
    const steps = toClientSteps(
      readRecipe("get-a-primary-school-textbook-grant"),
    );
    const child = steps.find((s) => s.stepId === "child-details")!;
    const seen = (answer: string) => {
      const api = makeFormApi({
        "parent-or-guardian_is-parent-or-guardian": answer,
      });
      return {
        guardian: getVisibleSteps(steps, api).some(
          (s) => s.stepId === "guardian-details",
        ),
        relationship: getVisibleFields(child, api, steps).some(
          (f) => f.fieldId === "relationship-description",
        ),
      };
    };
    expect(seen("no")).toEqual({ guardian: true, relationship: true });
    expect(seen("yes")).toEqual({ guardian: false, relationship: false });
  });

  it("drops the organiser-only confirmation passage once the organiser question hides", () => {
    const recipe = readRecipe("apply-for-temporary-restaurant-permit");
    const steps = toClientSteps(recipe);
    const confirmation = recipe.find(
      (step) => step.stepId === "submission-confirmation",
    )!;
    const officerRequestFor = (isForEvent: string) =>
      (
        resolveConditionalMarkdown(
          confirmation,
          getVisibleValues(steps, {
            "event-organiser_is-for-event": isForEvent,
            "event-organiser_is-organiser": "yes",
          }),
        ) ?? ""
      ).includes("we have requested an Environmental Health Officer");

    expect(officerRequestFor("yes")).toBe(true);
    // "Not for an event" hides the organiser question; its "yes" stays in
    // form state but no longer counts.
    expect(officerRequestFor("no")).toBe(false);
  });
});
