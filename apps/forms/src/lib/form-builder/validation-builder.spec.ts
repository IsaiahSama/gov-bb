/**
 * validation-builder.spec.ts
 *
 * Unit tests for the validation builder.
 *
 * Field rule-checking is delegated to `@govtech-bb/form-validation` (the single
 * source of truth, also used by `apps/api`). These tests cover the builder's
 * own responsibilities:
 *  - buildValidation: defaults + per-field validation properties
 *  - buildFieldValidationProperties: show-hide / no-validation pass-through,
 *    onDynamic delegating to the shared validator (structured date errors),
 *    and cross-field rule resolution.
 *  - stepPassesValidation: off-screen step check for the return from a Change
 */

import {
  buildValidation,
  buildFieldValidationProperties,
  collectStepErrorCodes,
  stepPassesValidation,
} from "./validation-builder";
import { locatingPlace, placeBeingLocated } from "../api/geocode";
import {
  setUploadBlock,
  UPLOAD_IN_PROGRESS_MESSAGE,
  UPLOAD_NOT_ADDED_MESSAGE,
  UPLOAD_REFUSED_MESSAGE,
} from "../api/files";
import type {
  ClientFormStep,
  ClientServiceContract,
  ClientPrimitive,
  UploadedFile,
} from "@forms/types";
import type { AnyFieldApi, AnyFormApi } from "@tanstack/react-form";

// ---------------------------------------------------------------------------
// Minimal fixture helpers
// ---------------------------------------------------------------------------

function makeField(
  fieldId: string,
  stepId: string,
  overrides: Partial<ClientPrimitive> = {},
): ClientPrimitive {
  return {
    id: `${stepId}_${fieldId}`,
    fieldId,
    stepId,
    name: fieldId,
    label: fieldId,
    htmlType: "text",
    disabled: false,
    hidden: false,
    ...overrides,
  };
}

function makeContract(
  steps: ClientServiceContract["steps"],
): ClientServiceContract {
  return {
    formId: "test-form",
    title: "Test Form",
    version: "1.0.0",
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z",
    steps,
  };
}

// The live form keys its value map by the composite `field.id`
// (`stepId_fieldId`); `form.state.values` is what the onDynamic handler reads to
// assemble the cross-field value tree.
function makeFieldApi(
  fieldValues: Record<string, unknown> = {},
  name = "step1_field",
): AnyFieldApi {
  return {
    name,
    form: {
      state: { values: fieldValues },
      getFieldValue: (id: string) => fieldValues[id],
    },
    handleChange: vi.fn(),
  } as unknown as AnyFieldApi;
}

// ---------------------------------------------------------------------------
// buildValidation
// ---------------------------------------------------------------------------

describe("buildValidation", () => {
  it("populates defaults for fields with defaultValue", () => {
    const contract = makeContract([
      {
        stepId: "step1",
        title: "Step 1",
        fields: [
          makeField("country", "step1", { defaultValue: "Barbados" }),
          makeField("city", "step1"),
        ],
      },
    ]);

    const { defaults } = buildValidation(contract);

    expect(defaults["step1_country"]).toBe("Barbados");
    expect(defaults["step1_city"]).toBeUndefined();
  });

  it("does not populate defaults for fields without defaultValue", () => {
    const contract = makeContract([
      {
        stepId: "step1",
        title: "Step 1",
        fields: [makeField("name", "step1")],
      },
    ]);

    const { defaults } = buildValidation(contract);
    expect(Object.keys(defaults)).toHaveLength(0);
  });

  it("returns a properties map with a key for each field", () => {
    const contract = makeContract([
      {
        stepId: "step1",
        title: "Step 1",
        fields: [makeField("name", "step1"), makeField("email", "step1")],
      },
      {
        stepId: "step2",
        title: "Step 2",
        fields: [makeField("phone", "step2")],
      },
    ]);

    const { properties } = buildValidation(contract);
    expect(properties["step1_name"]).toBeDefined();
    expect(properties["step1_email"]).toBeDefined();
    expect(properties["step2_phone"]).toBeDefined();
    expect(typeof properties["step1_name"].onDynamic).toBe("function");
  });

  it("handles an empty contract with no steps", () => {
    const { defaults, properties } = buildValidation(makeContract([]));
    expect(Object.keys(defaults)).toHaveLength(0);
    expect(Object.keys(properties)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// buildFieldValidationProperties
// ---------------------------------------------------------------------------

describe("buildFieldValidationProperties", () => {
  // --- show-hide pass-through ---

  describe("show-hide field", () => {
    it("returns a no-op onDynamic", () => {
      const field = makeField("toggle", "step1", {
        htmlType: "show-hide",
        validations: { required: { value: true, error: "Required." } },
      });
      const { onDynamic } = buildFieldValidationProperties(field);

      expect(typeof onDynamic).toBe("function");
      const fieldApi = makeFieldApi();
      expect(onDynamic!({ value: true, fieldApi })).toBeUndefined();
    });
  });

  // --- No validations ---

  describe("when field has no validations", () => {
    it("returns a no-op onDynamic", () => {
      const field = makeField("name", "step1");
      const { onDynamic } = buildFieldValidationProperties(field);

      expect(typeof onDynamic).toBe("function");

      const fieldApi = makeFieldApi();
      expect(onDynamic!({ value: "any", fieldApi })).toBeUndefined();
    });
  });

  // --- date field onDynamic ---

  describe("date field onDynamic", () => {
    const dateField = makeField("dob", "step1", {
      htmlType: "date",
      validations: { required: { value: true, error: "Required." } },
    });

    it("returns a structured error when date is undefined and field is required", () => {
      const { onDynamic } = buildFieldValidationProperties(dateField);
      const fieldApi = makeFieldApi();
      const result = onDynamic!({ value: undefined, fieldApi });
      // undefined is treated as empty → required field returns errors
      expect(result).toEqual([
        {
          message: "Required.",
          parts: ["day", "month", "year"],
          code: "required",
        },
      ]);
    });

    it("returns errors when value is empty and field is required", () => {
      const { onDynamic } = buildFieldValidationProperties(dateField);
      const fieldApi = makeFieldApi();
      const result = onDynamic!({ value: "", fieldApi });
      expect(Array.isArray(result)).toBe(true);
    });

    it("flags an incomplete date with the missing part highlighted", () => {
      const { onDynamic } = buildFieldValidationProperties(dateField);
      const fieldApi = makeFieldApi();
      const result = onDynamic!({ value: { day: "15", month: "6" }, fieldApi });
      expect(result).toEqual([
        {
          message: "dob must include a year",
          parts: ["year"],
          code: "incomplete_date",
        },
      ]);
    });

    it("returns undefined when onDynamic is called with a complete DateValue and no constraints", () => {
      const { onDynamic } = buildFieldValidationProperties(dateField);
      const fieldApi = makeFieldApi();
      const result = onDynamic!({
        value: { day: "15", month: "6", year: "2024" },
        fieldApi,
      });
      expect(result).toBeUndefined();
    });

    it("returns errors when date is in the future and field has past constraint", () => {
      const field = makeField("eventDate", "step1", {
        htmlType: "date",
        validations: {
          required: { value: true, error: "Required." },
          past: { value: true, error: "Date must be in the past." },
        },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi();
      // Compute a future date dynamically so the test does not become a
      // time bomb (e.g. a hardcoded year that ages out into the past).
      const future = new Date();
      future.setFullYear(future.getFullYear() + 1);
      const result = onDynamic!({
        value: {
          day: String(future.getDate()),
          month: String(future.getMonth() + 1),
          year: String(future.getFullYear()),
        },
        fieldApi,
      });
      expect(result).toEqual([
        {
          message: "Date must be in the past.",
          parts: ["day", "month", "year"],
          code: "past",
        },
      ]);
    });
  });

  // --- checkbox field onDynamic ---

  describe("checkbox field onDynamic", () => {
    const checkboxField = makeField("tags", "step1", {
      htmlType: "checkbox",
      validations: {
        required: { value: true, error: "Required." },
        minSelection: { value: 2, error: "Pick at least 2." },
      },
    });

    it("returns errors when an array value has fewer than minSelection", () => {
      const { onDynamic } = buildFieldValidationProperties(checkboxField);
      const fieldApi = makeFieldApi();
      const result = onDynamic!({ value: ["a"], fieldApi });
      expect(result).toEqual(["Pick at least 2."]);
    });

    it("returns undefined when selection meets minSelection", () => {
      const { onDynamic } = buildFieldValidationProperties(checkboxField);
      const fieldApi = makeFieldApi();
      const result = onDynamic!({ value: ["a", "b"], fieldApi });
      expect(result).toBeUndefined();
    });

    it("treats a boolean-false checkbox as empty (required fires)", () => {
      const field = makeField("consent", "step1", {
        htmlType: "checkbox",
        validations: { required: { value: true, error: "You must consent." } },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi();
      expect(onDynamic!({ value: false, fieldApi })).toEqual([
        "You must consent.",
      ]);
      expect(onDynamic!({ value: true, fieldApi })).toBeUndefined();
    });

    it("returns undefined when value is not a boolean or array", () => {
      const { onDynamic } = buildFieldValidationProperties(checkboxField);
      const fieldApi = makeFieldApi();
      // Non-array, non-boolean value short-circuits as "unknown" → no error.
      const result = onDynamic!({ value: { some: "object" }, fieldApi });
      expect(result).toBeUndefined();
    });
  });

  // --- string field onDynamic ---

  describe("string field onDynamic", () => {
    it("returns errors when required string field is empty", () => {
      const field = makeField("name", "step1", {
        validations: { required: { value: true, error: "Name is required." } },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi();
      const result = onDynamic!({ value: "", fieldApi });
      expect(Array.isArray(result)).toBe(true);
      expect(
        (result as string[]).some((e) => e.includes("Name is required.")),
      ).toBe(true);
    });

    it("returns undefined when optional string field is empty", () => {
      const field = makeField("name", "step1", { validations: {} });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi();
      const result = onDynamic!({ value: "", fieldApi });
      expect(result).toBeUndefined();
    });

    it("returns errors when string fails maxLength validation", () => {
      const field = makeField("bio", "step1", {
        validations: {
          required: { value: false },
          maxLength: { value: 5, error: "Too long." },
        },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi();
      const result = onDynamic!({ value: "hello world", fieldApi });
      expect(result).toEqual(["Too long."]);
    });

    it("preserves the configured error message verbatim", () => {
      const field = makeField("postcode", "step1", {
        validations: {
          required: { value: true, error: "Required." },
          pattern: { value: "^BB\\d{5}$", error: "Enter a valid postcode." },
        },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi();
      const result = onDynamic!({ value: "nope", fieldApi });
      expect(result).toEqual(["Enter a valid postcode."]);
    });

    it("returns undefined when string passes all validations", () => {
      const field = makeField("bio", "step1", {
        validations: {
          required: { value: true, error: "Required." },
          maxLength: { value: 100 },
        },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi();
      const result = onDynamic!({ value: "Hello", fieldApi });
      expect(result).toBeUndefined();
    });
  });

  // --- file field onDynamic ---

  describe("file field onDynamic", () => {
    // Form state holds the references of uploaded files.
    function makeFile(
      name: string,
      sizeBytes: number,
      type = "text/plain",
    ): UploadedFile {
      return { key: `uploads/${name}`, name, size: sizeBytes, type };
    }

    it("returns errors when file exceeds maxSize", () => {
      const field = makeField("upload", "step1", {
        htmlType: "file",
        validations: {
          required: { value: true, error: "Required." },
          maxSize: { value: 100, error: "File too large." },
        },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi();
      const files = [makeFile("big.pdf", 500)];
      const result = onDynamic!({ value: files, fieldApi });
      expect(result).toEqual(["File too large."]);
    });

    it("returns errors when required file field has no files", () => {
      const field = makeField("upload", "step1", {
        htmlType: "file",
        validations: { required: { value: true, error: "Upload a file." } },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi();
      const result = onDynamic!({ value: [], fieldApi });
      expect(result).toEqual(["Upload a file."]);
    });

    it("treats a null file value (cleared input) as empty", () => {
      const field = makeField("upload", "step1", {
        htmlType: "file",
        validations: { required: { value: true, error: "Upload a file." } },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi();
      const result = onDynamic!({ value: null, fieldApi });
      expect(result).toEqual(["Upload a file."]);
    });

    it("returns undefined for a valid file within size limits", () => {
      const field = makeField("upload", "step1", {
        htmlType: "file",
        validations: {
          required: { value: true, error: "Required." },
          maxSize: { value: 10000 },
        },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi();
      const files = [makeFile("small.pdf", 100)];
      const result = onDynamic!({ value: files, fieldApi });
      expect(result).toBeUndefined();
    });
  });

  // --- cross-field rule resolution (regression: these did not resolve on the
  // client before this migration) ---

  describe("cross-field rule resolution", () => {
    it("resolves a gt rule against another field in the same step", () => {
      const field = makeField("quantity", "step1", {
        htmlType: "number",
        validations: {
          gt: {
            value: 0,
            referenceFieldId: "minQty",
            error: "Must be greater than the minimum.",
          },
        },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi({ step1_minQty: 5 }, "step1_quantity");

      expect(onDynamic!({ value: 3, fieldApi })).toEqual([
        "Must be greater than the minimum.",
      ]);
      expect(onDynamic!({ value: 9, fieldApi })).toBeUndefined();
    });

    it("resolves a strictEquality rule against another field", () => {
      const field = makeField("confirmEmail", "step1", {
        htmlType: "text",
        validations: {
          strictEquality: {
            value: "",
            referenceFieldId: "email",
            error: "Emails must match.",
          },
        },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi(
        { step1_email: "me@example.com" },
        "step1_confirmEmail",
      );

      expect(onDynamic!({ value: "other@example.com", fieldApi })).toEqual([
        "Emails must match.",
      ]);
      expect(onDynamic!({ value: "me@example.com", fieldApi })).toBeUndefined();
    });

    it("resolves a date 'after' rule against another field", () => {
      const field = makeField("endDate", "step1", {
        htmlType: "date",
        validations: {
          after: {
            value: "",
            referenceFieldId: "startDate",
            error: "End date must be after the start date.",
          },
        },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi(
        { step1_startDate: { day: "10", month: "6", year: "2024" } },
        "step1_endDate",
      );

      expect(
        onDynamic!({ value: { day: "1", month: "6", year: "2024" }, fieldApi }),
      ).toEqual([
        {
          message: "End date must be after the start date.",
          parts: ["day", "month", "year"],
          code: "after",
        },
      ]);
      expect(
        onDynamic!({
          value: { day: "20", month: "6", year: "2024" },
          fieldApi,
        }),
      ).toBeUndefined();
    });

    it("tolerates a separator-less key in form state", () => {
      // Defensive: a stray value keyed without the step separator must not
      // break tree assembly for the field being validated.
      const field = makeField("quantity", "step1", {
        htmlType: "number",
        validations: {
          gt: {
            value: 0,
            referenceFieldId: "minQty",
            error: "Too small.",
          },
        },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi(
        { step1_minQty: 5, loose: "stray" },
        "step1_quantity",
      );
      expect(onDynamic!({ value: 3, fieldApi })).toEqual(["Too small."]);
    });

    it("resolves a reference to a field in another step via allValues", () => {
      const field = makeField("quantity", "step2", {
        htmlType: "number",
        validations: {
          gt: {
            value: 0,
            referenceFieldId: "minQty",
            referenceStepId: "step1",
            targetStepId: "step1",
            error: "Must exceed the step 1 minimum.",
          },
        },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi({ step1_minQty: 100 }, "step2_quantity");

      expect(onDynamic!({ value: 50, fieldApi })).toEqual([
        "Must exceed the step 1 minimum.",
      ]);
      expect(onDynamic!({ value: 150, fieldApi })).toBeUndefined();
    });
  });

  // --- array of strings onDynamic ---

  describe("array of strings onDynamic", () => {
    it("validates each element and errors when one violates a rule", () => {
      const field = makeField("tags", "step1", {
        validations: {
          required: { value: true, error: "Required." },
          maxLength: { value: 3, error: "Too long." },
        },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi();
      // "toolong" (7) exceeds maxLength 3 while "ok" (2) is fine — per-element.
      expect(onDynamic!({ value: ["ok", "toolong"], fieldApi })).toEqual([
        "Too long.",
      ]);
    });

    it("passes when every element satisfies the rule (per-element, not joined)", () => {
      const field = makeField("tags", "step1", {
        validations: {
          required: { value: true, error: "Required." },
          maxLength: { value: 3, error: "Too long." },
        },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi();
      // Joining would make "ab,cd" (len 5) and fail; per-element each is len 2.
      expect(onDynamic!({ value: ["ab", "cd"], fieldApi })).toBeUndefined();
    });

    it("returns undefined when an array of empty strings passes", () => {
      const field = makeField("tags", "step1", {
        validations: {
          required: { value: false },
          maxLength: { value: 3, error: "Too long." },
        },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi();
      const result = onDynamic!({ value: ["", ""], fieldApi });
      expect(result).toBeUndefined();
    });
  });

  // --- error formatting (preserves the app's local wording behaviour) ---

  describe("error formatting", () => {
    it("strips the field name from errors after the first", () => {
      const field = makeField("email", "step1", {
        name: "Email",
        validations: {
          minLength: { value: 5, error: "Email too short" },
          pattern: { value: "^[0-9]+$", error: "Email format wrong" },
        },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi();
      // "ab": fails minLength (<5) and pattern (non-numeric). The first error
      // is verbatim; the field name is stripped from subsequent ones.
      expect(onDynamic!({ value: "ab", fieldApi })).toEqual([
        "Email too short",
        " format wrong",
      ]);
    });

    it("de-duplicates identical messages", () => {
      const field = makeField("code", "step1", {
        validations: {
          pattern: { value: "^X$", error: "Bad" },
          contains: { value: "ZZZ", error: "Bad" },
        },
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi();
      expect(onDynamic!({ value: "ab", fieldApi })).toEqual(["Bad"]);
    });
  });

  // --- optionalIf: relax required without hiding the field ---

  describe("optionalIf field onDynamic", () => {
    const optionalIfField = (
      extraValidations: Record<string, unknown> = {},
    ): ClientPrimitive =>
      makeField("middle-name", "step1", {
        validations: {
          required: { value: true, error: "Middle name is required." },
          ...extraValidations,
        },
        behaviours: [
          {
            type: "optionalIf",
            targetStepId: "step1",
            targetFieldId: "has-middle-name",
            operator: "equal",
            value: "no",
          },
        ],
      });

    it("skips required when the optionalIf condition matches and the field is empty", () => {
      const { onDynamic } = buildFieldValidationProperties(optionalIfField());
      const fieldApi = makeFieldApi(
        { "step1_has-middle-name": "no" },
        "step1_middle-name",
      );
      expect(onDynamic!({ value: "", fieldApi })).toBeUndefined();
    });

    it("still enforces required when the optionalIf condition does not match", () => {
      const { onDynamic } = buildFieldValidationProperties(optionalIfField());
      const fieldApi = makeFieldApi(
        { "step1_has-middle-name": "yes" },
        "step1_middle-name",
      );
      expect(onDynamic!({ value: "", fieldApi })).toEqual([
        "Middle name is required.",
      ]);
    });

    it("still applies format rules when filled even though optionalIf matches", () => {
      const { onDynamic } = buildFieldValidationProperties(
        optionalIfField({ minLength: { value: 3, error: "Too short." } }),
      );
      const fieldApi = makeFieldApi(
        { "step1_has-middle-name": "no" }, // optional → required relaxed
        "step1_middle-name",
      );
      // filled but too short → minLength still fires
      expect(onDynamic!({ value: "ab", fieldApi })).toEqual(["Too short."]);
    });

    it("resolves a same-step target when targetStepId is omitted", () => {
      const field = makeField("middle-name", "step1", {
        validations: {
          required: { value: true, error: "Middle name is required." },
        },
        behaviours: [
          {
            type: "optionalIf",
            // no targetStepId → resolves against the field's own step
            targetFieldId: "has-middle-name",
            operator: "equal",
            value: "no",
          },
        ],
      });
      const { onDynamic } = buildFieldValidationProperties(field);
      const fieldApi = makeFieldApi(
        { "step1_has-middle-name": "no" },
        "step1_middle-name",
      );
      expect(onDynamic!({ value: "", fieldApi })).toBeUndefined();
    });

    // --- repeatable instance-local resolution (#668) ---
    // Inside a repeatable step, `handleMissingTargetStepIds` rewrites each
    // optionalIf's `targetStepId` to the synthetic instance step
    // (`reason~1`, `reason~2`, …). The field on instance N must therefore relax
    // `required` based on instance N's OWN controlling value — not instance 1's.
    const repeatableOptionalIfField = (
      instanceStepId: string,
    ): ClientPrimitive =>
      makeField("reason", instanceStepId, {
        validations: {
          required: { value: true, error: "Reason is required." },
        },
        behaviours: [
          {
            type: "optionalIf",
            // rewritten to the instance step by handleMissingTargetStepIds
            targetStepId: instanceStepId,
            targetFieldId: "skip",
            operator: "equal",
            value: "yes",
          },
        ],
      });

    // Form state: instance 1 NOT skipped, instance 2 skipped.
    const repeatableState = {
      reason_skip: "no",
      "reason~1_skip": "yes",
    };

    it("enforces required on instance 1 when only instance 2 is skipped", () => {
      const { onDynamic } = buildFieldValidationProperties(
        repeatableOptionalIfField("reason"),
      );
      const fieldApi = makeFieldApi(repeatableState, "reason_reason");
      // instance 1's `skip` is "no" → condition fails → required still enforced.
      expect(onDynamic!({ value: "", fieldApi })).toEqual([
        "Reason is required.",
      ]);
    });

    it("relaxes required on instance 2 because it resolves against its OWN skip value", () => {
      const { onDynamic } = buildFieldValidationProperties(
        repeatableOptionalIfField("reason~1"),
      );
      const fieldApi = makeFieldApi(repeatableState, "reason~1_reason");
      // instance 2's `skip` is "yes" → condition matches → required relaxed,
      // independently of instance 1's value.
      expect(onDynamic!({ value: "", fieldApi })).toBeUndefined();
    });
  });
});

// A routing address (one that writes a coordinate) must be located — picked
// from the suggestions or placed on the map — not just typed.
describe("address-lookup field that writes a routing coordinate", () => {
  const addressField = (
    geocodeTargets: ClientPrimitive["geocodeTargets"] = {
      coordinatesFieldId: "event-coordinates",
    },
  ) =>
    makeField("event-address", "event", {
      htmlType: "address-lookup",
      geocodeTargets,
      validations: { required: { value: true, error: "Enter the address" } },
    });

  it("refuses an address that was typed but not located", () => {
    const { onDynamic } = buildFieldValidationProperties(addressField());
    const fieldApi = makeFieldApi({
      "event_event-address": "Water Hall Tenantry Road",
      "event_event-coordinates": "",
    });
    expect(onDynamic!({ value: "Water Hall Tenantry Road", fieldApi })).toEqual(
      ["Choose the address from the list, or find it on the map"],
    );
  });

  it("accepts a located address", () => {
    const { onDynamic } = buildFieldValidationProperties(addressField());
    const fieldApi = makeFieldApi({
      "event_event-coordinates": "13.104995,-59.622524",
    });
    expect(onDynamic!({ value: "Kensington Oval", fieldApi })).toBeUndefined();
  });

  // Continue pressed while a picked place's coordinate is still on its way
  // waits for it, rather than refusing the pick as not located.
  it("judges a pick once its coordinate arrives", async () => {
    const { onDynamic, onDynamicAsync } =
      buildFieldValidationProperties(addressField());
    const values: Record<string, unknown> = { "event_event-coordinates": "" };
    const fieldApi = makeFieldApi(values);
    let arrive: () => void = () => {};
    locatingPlace(
      "event_event-address",
      new Promise<void>((resolve) => (arrive = resolve)),
    );

    expect(onDynamic!({ value: "Kensington Oval", fieldApi })).toBeUndefined();
    const verdict = onDynamicAsync!({ value: "Kensington Oval", fieldApi });
    values["event_event-coordinates"] = "13.104995,-59.622524";
    arrive();
    expect(await verdict).toBeUndefined();
  });

  it("refuses a pick whose coordinate could not be found", async () => {
    const { onDynamicAsync } = buildFieldValidationProperties(addressField());
    const fieldApi = makeFieldApi({ "event_event-coordinates": "" });
    locatingPlace("event_event-address", Promise.reject(new Error("503")));

    expect(
      await onDynamicAsync!({ value: "Kensington Oval", fieldApi }),
    ).toEqual(["Choose the address from the list, or find it on the map"]);
  });

  it("keeps the required message for an empty address", () => {
    const { onDynamic } = buildFieldValidationProperties(addressField());
    expect(onDynamic!({ value: "", fieldApi: makeFieldApi() })).toEqual([
      "Enter the address",
    ]);
  });

  it("lets a typed address through when the field writes no coordinate", () => {
    const { onDynamic } = buildFieldValidationProperties(
      addressField({ line2FieldId: "event-line-2" }),
    );
    expect(
      onDynamic!({
        value: "Water Hall Tenantry Road",
        fieldApi: makeFieldApi(),
      }),
    ).toBeUndefined();
  });
});

// The address gate's refusal reaches analytics and the return from a Change
// through the same rule the field shows (#3400).
describe("collectStepErrorCodes for an address that writes a routing coordinate", () => {
  const address = (validations?: ClientPrimitive["validations"]) =>
    makeField("event-address", "event", {
      htmlType: "address-lookup",
      geocodeTargets: { coordinatesFieldId: "event-coordinates" },
      validations,
    });
  const required = { required: { value: true, error: "Enter the address" } };
  const typed = {
    "event_event-address": "Water Hall Tenantry Road",
    "event_event-coordinates": "",
  };

  it("reports an address that was typed but not located", () => {
    expect(collectStepErrorCodes([address(required)], typed)).toEqual([
      { fieldId: "event-address", codes: ["addressNotLocated"] },
    ]);
  });

  it("reports it on an address field with no rules of its own", () => {
    expect(collectStepErrorCodes([address()], typed)).toEqual([
      { fieldId: "event-address", codes: ["addressNotLocated"] },
    ]);
  });

  it("reports nothing for a located address", () => {
    expect(
      collectStepErrorCodes([address(required)], {
        "event_event-address": "Kensington Oval",
        "event_event-coordinates": "13.104995,-59.622524",
      }),
    ).toEqual([]);
  });

  it("reports the field's own rule first, as on screen", () => {
    expect(
      collectStepErrorCodes([address(required)], {
        "event_event-address": "",
      }),
    ).toEqual([{ fieldId: "event-address", codes: ["required"] }]);
  });

  it("reports nothing while a picked place is still being located", async () => {
    let arrive: () => void = () => {};
    const lookup = new Promise<void>((resolve) => (arrive = resolve));
    locatingPlace("event_event-address", lookup);

    expect(collectStepErrorCodes([address(required)], typed)).toEqual([]);
    arrive();
    // Await the registry's own promise, not `lookup`: it settles only after
    // the entry is removed, so the next test starts with nothing pending.
    await placeBeingLocated("event_event-address");
    expect(placeBeingLocated("event_event-address")).toBeUndefined();
  });

  it("fails the step on the return from a Change", () => {
    const step: ClientFormStep = {
      stepId: "event",
      title: "Event",
      fields: [address(required)],
    };
    const formApi = {
      state: { values: typed },
      getFieldValue: (id: string) => (typed as Record<string, unknown>)[id],
    } as unknown as AnyFormApi;
    expect(stepPassesValidation(step, formApi, [step])).toBe(false);
  });
});

describe("parish filled by a located address", () => {
  it("is not validated on its own", () => {
    const { onDynamic } = buildFieldValidationProperties(
      makeField("event-parish", "event", {
        htmlType: "select",
        filledByAddressLookup: true,
        validations: { required: { value: true, error: "Select the parish" } },
      }),
    );
    expect(onDynamic!({ value: "", fieldApi: makeFieldApi() })).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// stepPassesValidation (#2812) — real visibility + validation, no mocks
// ---------------------------------------------------------------------------

describe("stepPassesValidation", () => {
  const required = { required: { value: true, error: "This is required" } };
  const shownWhenStep1HasJob = {
    type: "fieldConditionalOn" as const,
    targetStepId: "step1",
    targetFieldId: "hasJob",
    operator: "equal" as const,
    value: "yes",
  };

  function makeFormApi(values: Record<string, unknown>): AnyFormApi {
    return {
      state: { values },
      getFieldValue: (id: string) => values[id],
    } as unknown as AnyFormApi;
  }

  function step2(
    behaviours: ClientFormStep["behaviours"] = [],
  ): ClientFormStep {
    return {
      stepId: "step2",
      title: "Step 2",
      behaviours,
      fields: [
        makeField("employer", "step2", {
          validations: required,
          behaviours: [shownWhenStep1HasJob],
        }),
      ],
    };
  }

  it("passes when a visible required field is answered", () => {
    const step = step2();
    expect(
      stepPassesValidation(
        step,
        makeFormApi({ step1_hasJob: "yes", step2_employer: "Acme" }),
        [step],
      ),
    ).toBe(true);
  });

  it("fails when a cross-step condition makes an empty field required", () => {
    // The case completion records can't see: step2 was completed while
    // hasJob was "no", then a Change on step1 switched it to "yes".
    const step = step2();
    expect(
      stepPassesValidation(step, makeFormApi({ step1_hasJob: "yes" }), [step]),
    ).toBe(false);
  });

  it("ignores a required field its condition hides", () => {
    const step = step2();
    expect(
      stepPassesValidation(step, makeFormApi({ step1_hasJob: "no" }), [step]),
    ).toBe(true);
  });

  it("trusts a repeatable step without judging it", () => {
    // Repeat steps are trusted on completion alone — see #2932.
    const repeatable = step2([{ type: "repeatable" } as never]);
    expect(
      stepPassesValidation(repeatable, makeFormApi({ step1_hasJob: "yes" }), [
        repeatable,
      ]),
    ).toBe(true);
  });
});

// A file not yet added — still uploading, or refused — stops Continue with a
// reason, instead of being lost or slipping past on an optional field (#2940).
describe("file field with an upload that is not added yet", () => {
  const fileField = (validations: ClientPrimitive["validations"] = {}) =>
    makeField("proof", "docs", { htmlType: "file", validations });

  const noRules = makeField("proof", "docs", {
    htmlType: "file",
    validations: undefined,
  });

  afterEach(() => setUploadBlock("docs_proof", undefined));

  // The widget records a code; the field shows that code's message.
  const blocks = [
    ["uploadInProgress", UPLOAD_IN_PROGRESS_MESSAGE],
    ["uploadNotAdded", UPLOAD_NOT_ADDED_MESSAGE],
    ["uploadRefused", UPLOAD_REFUSED_MESSAGE],
  ] as const;

  it.each(blocks)("fails an optional field for %s with %j", (code, message) => {
    const { onDynamic } = buildFieldValidationProperties(fileField());
    setUploadBlock("docs_proof", code);

    expect(onDynamic!({ value: null, fieldApi: makeFieldApi() })).toEqual([
      message,
    ]);
  });

  // "Wait for it" is more useful than "this field is required" while the file
  // the person picked is still on its way.
  it("puts the upload reason before the field's own rules", () => {
    const { onDynamic } = buildFieldValidationProperties(
      fileField({ required: { value: true, error: "Upload the proof" } }),
    );
    setUploadBlock("docs_proof", "uploadInProgress");

    expect(onDynamic!({ value: null, fieldApi: makeFieldApi() })).toEqual([
      UPLOAD_IN_PROGRESS_MESSAGE,
    ]);
  });

  // The `form-validation-error` event reports why Continue was refused; an
  // upload block is a reason too, even on a field with no rules of its own.
  // The code is the one the widget recorded, not read back from the message.
  it.each(blocks)("reports %s to analytics", (code) => {
    setUploadBlock("docs_proof", code);

    expect(collectStepErrorCodes([noRules], {})).toEqual([
      { fieldId: "proof", codes: [code] },
    ]);
  });

  it("reports nothing to analytics once nothing is blocking", () => {
    expect(collectStepErrorCodes([noRules], {})).toEqual([]);
  });

  it("falls back to the field's own rules once nothing is blocking", () => {
    const { onDynamic } = buildFieldValidationProperties(
      fileField({ required: { value: true, error: "Upload the proof" } }),
    );
    setUploadBlock("docs_proof", "uploadInProgress");
    setUploadBlock("docs_proof", undefined);

    expect(onDynamic!({ value: null, fieldApi: makeFieldApi() })).toEqual([
      "Upload the proof",
    ]);
  });
});
