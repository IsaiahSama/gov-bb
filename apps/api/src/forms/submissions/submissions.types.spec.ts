import {
  formSchemaVersionOf,
  isRepeatableStepErrors,
} from "./submissions.types";
import type {
  RepeatableStepErrors,
  FieldErrorMap,
  SubmissionAuditTrail,
  SubmissionAuditTrailV2,
} from "./submissions.types";

describe("formSchemaVersionOf (#47)", () => {
  const trail: SubmissionAuditTrailV2 = {
    schemaVersion: 2,
    pinnedFormVersion: null,
    draftId: null,
    activeStepIds: [],
    hiddenStepIds: [],
    activeFieldIds: {},
    hiddenFieldIds: {},
    visitedPages: [],
    submittedAt: "2026-12-09T00:00:00.000Z",
  };

  it.each([1, 2] as const)("reads a stamped %i", (version) => {
    expect(formSchemaVersionOf({ ...trail, formSchemaVersion: version })).toBe(
      version,
    );
  });

  it("reads a row or message from before the stamp as v1", () => {
    expect(formSchemaVersionOf(trail)).toBe(1);
  });

  it("reads a row with no meta as v1", () => {
    expect(formSchemaVersionOf(null)).toBe(1);
  });

  it("reads a legacy v1 audit trail as v1", () => {
    const legacy: SubmissionAuditTrail = {
      ...trail,
      schemaVersion: 1,
      pinnedFormVersion: "1.0.0",
      activeFieldIds: {},
      hiddenFieldIds: {},
    };
    expect(formSchemaVersionOf(legacy)).toBe(1);
  });
});

describe("isRepeatableStepErrors", () => {
  it("returns true when the bundle has an instances property", () => {
    const bundle: RepeatableStepErrors = { instances: [] };
    expect(isRepeatableStepErrors(bundle)).toBe(true);
  });

  it("returns true when the bundle has _step and instances", () => {
    const bundle: RepeatableStepErrors = {
      _step: ["At least one entry required"],
      instances: [{ field: ["Required"] }],
    };
    expect(isRepeatableStepErrors(bundle)).toBe(true);
  });

  it("returns false for a flat FieldErrorMap (no instances key)", () => {
    const bundle: FieldErrorMap = { field: ["Required"] };
    expect(isRepeatableStepErrors(bundle)).toBe(false);
  });

  it("returns false for an empty FieldErrorMap", () => {
    expect(isRepeatableStepErrors({})).toBe(false);
  });
});
