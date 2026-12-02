import type {
  ClientFormStep,
  ClientServiceContract,
  ClientPrimitive,
  FieldValidationProperties,
  FormValidation,
} from "@forms/types";
import type { AnyFieldApi, AnyFormApi } from "@tanstack/react-form";
import { valueIsEmpty } from "./validation-methods";
import { getVisibleFields } from "./helpers/behavior-helper";
import { buildStepScopedValues } from "./helpers/value-tree";
import { placeBeingLocated, ROUTING_COORDINATE } from "../api/geocode";
import { uploadBlock, uploadBlockCode } from "../api/files";
import {
  validateDateField,
  validateField,
  validateFieldEntries,
} from "@govtech-bb/form-validation";
import type { StepScopedValues } from "@govtech-bb/form-validation";
import { evaluateCondition } from "@govtech-bb/form-conditions";
import type {
  FieldValue,
  OptionalIfBehaviour,
  Primitive,
} from "@govtech-bb/form-types";

export const buildValidation = (
  contract: ClientServiceContract,
): FormValidation => {
  const fieldValidationProperties: Record<string, FieldValidationProperties> =
    {};
  const defaults: Record<string, FieldValue> = {};

  for (const step of contract.steps) {
    for (const field of step.fields) {
      fieldValidationProperties[field.id] =
        buildFieldValidationProperties(field);
      if (field.htmlType !== "content" && field.defaultValue) {
        defaults[field.id] = field.defaultValue;
      }
    }
  }

  return {
    properties: fieldValidationProperties,
    defaults,
  };
};

const clientPrimitiveToPrimitive = (field: ClientPrimitive): Primitive => {
  return {
    // The shared validator keys everything by the bare `fieldId` and resolves
    // cross-field references via `referenceFieldId`, so the primitive must carry
    // the real `fieldId` (not the display `name`) for references to resolve.
    fieldId: field.fieldId,
    label: field.label,
    htmlType: field.htmlType,
    validations: field.validations,
    ...(field.options && { options: field.options }),
  } as Primitive;
};

// optionalIf: when a field's condition matches, its `required` rule is relaxed
// (the field becomes optional) without affecting visibility — the field always
// renders. Clone the primitive without its `required` validation; all other
// (format) rules are preserved so they still fire when it is filled.
const stripRequired = (primitive: Primitive): Primitive => {
  if (!primitive.validations?.required) return primitive;
  const validations = { ...primitive.validations };
  delete validations.required;
  return { ...primitive, validations };
};

// The field is optional when it carries at least one `optionalIf` behaviour and
// *every* one matches (AND semantics, consistent with `fieldConditionalOn`).
// Conditions are evaluated with the shared `@govtech-bb/form-conditions`
// evaluator — the same one `apps/api` uses — so the client's optional verdict
// matches the server's for the same values. A behaviour with no explicit
// `targetStepId` resolves against the field's own step (the historical
// fallback). Conditions inside a repeatable step resolve instance-locally
// because `handleMissingTargetStepIds` has already rewritten their
// `targetStepId` to the synthetic instance step.
const isOptionalNow = (
  behaviours: ClientPrimitive["behaviours"],
  fieldStepId: string,
  allValues: StepScopedValues,
): boolean => {
  const optionalIfs = (behaviours ?? []).filter(
    (b): b is OptionalIfBehaviour => b.type === "optionalIf",
  );
  if (optionalIfs.length === 0) return false;
  return optionalIfs.every((b) => {
    const behaviour = b.targetStepId ? b : { ...b, targetStepId: fieldStepId };
    // Always has a target step, so the flat, step-less lookup is never read.
    return evaluateCondition(behaviour, allValues, {});
  });
};

// The primitive to validate the field against: without its `required` rule
// while its optionalIf conditions match.
const primitiveForValues = (
  field: ClientPrimitive,
  primitive: Primitive,
  allValues: StepScopedValues,
): Primitive =>
  isOptionalNow(field.behaviours, field.stepId, allValues)
    ? stripRequired(primitive)
    : primitive;

// Mirror of the shared validator's per-htmlType notion of "empty". When the app
// considers the current value empty (via `valueIsEmpty`), substitute the empty
// shape the shared `validateField` recognises so its required-first /
// empty-skip orchestration fires on exactly the values the local path treated
// as empty (e.g. a boolean-`false` checkbox, an incomplete date, a blank
// number). Keep this aligned with `EMPTY_BY_TYPE` in
// `packages/form-validation/src/validate-field.ts`.
const SHARED_EMPTY_BY_TYPE: Record<string, unknown> = {
  number: undefined,
  checkbox: [],
  select: [],
  file: [],
};
const emptyForType = (htmlType: string): unknown =>
  htmlType in SHARED_EMPTY_BY_TYPE ? SHARED_EMPTY_BY_TYPE[htmlType] : "";

// Adapt the live current-field value for the shared validator: collapse
// "empty" values to the shared empty shape.
const adaptCurrentValue = (field: ClientPrimitive, value: unknown): unknown => {
  if (valueIsEmpty(value as FieldValue)) return emptyForType(field.htmlType);
  return value;
};

// Build the `stepValues` (current step, keyed by bare fieldId) and `allValues`
// (`StepScopedValues`, keyed by stepId) trees the shared validator needs, from
// the form's full value map. The current field's entry is taken from the live
// `value` (which may not yet be in form state) rather than from the snapshot.
const buildValueTrees = (
  field: ClientPrimitive,
  formValues: Record<string, unknown>,
  currentValue: unknown,
): { stepValues: Record<string, unknown>; allValues: StepScopedValues } => {
  const tree = buildStepScopedValues(formValues) as Record<
    string,
    Record<string, unknown>
  >;

  (tree[field.stepId] ??= {})[field.fieldId] = adaptCurrentValue(
    field,
    currentValue,
  );

  return {
    stepValues: tree[field.stepId] ?? {},
    allValues: tree as StepScopedValues,
  };
};

// Reproduce the local error formatting the app relied on: de-duplicate
// messages, and strip the field name out of every error after the first (the
// first error keeps the full message). The shared runners emit the configured
// `error` strings verbatim, so user-facing wording is preserved.
const formatErrors = (errors: string[], fieldName: string): string[] => {
  const out: string[] = [];
  errors.forEach((msg, index) => {
    const formatted = index === 0 ? msg : msg.replace(fieldName, "");
    if (!out.includes(formatted)) out.push(formatted);
  });
  return out;
};

// An address that routes the application must be located — picked from the
// suggestions or placed on the map, which writes its coordinate — not just
// typed: a typed address the lookup cannot find may not exist. Shared by the
// field's validator and collectStepErrorCodes, so the screen and analytics
// judge it the same way (#3400).
const addressNotLocated = (
  field: ClientPrimitive,
  value: unknown,
  values: Record<string, unknown> | undefined,
): boolean => {
  const coordinatesFieldId = field.geocodeTargets?.coordinatesFieldId;
  if (field.htmlType !== "address-lookup" || !coordinatesFieldId) return false;
  if (typeof value !== "string" || !value.trim()) return false;
  const coordinatesId = `${field.id.slice(0, field.id.length - field.fieldId.length)}${coordinatesFieldId}`;
  const coordinate = values?.[coordinatesId];
  return !(
    typeof coordinate === "string" && ROUTING_COORDINATE.test(coordinate)
  );
};

// This allows us to recalculate the methods after restoring from cache.
export const buildFieldValidationProperties = (
  field: ClientPrimitive,
): FieldValidationProperties => {
  const properties = buildRuleValidationProperties(field);
  if (field.htmlType === "file") {
    // A file still uploading, or refused, isn't a value yet: say why Continue
    // has to wait before judging the value itself (#2940).
    return {
      ...properties,
      onDynamic(input) {
        const blocked = uploadBlock(field.id);
        return blocked ? [blocked] : properties.onDynamic?.(input);
      },
    };
  }
  if (
    field.htmlType !== "address-lookup" ||
    !field.geocodeTargets?.coordinatesFieldId
  ) {
    return properties;
  }

  const notLocated = (
    input: Parameters<NonNullable<FieldValidationProperties["onDynamic"]>>[0],
  ) =>
    addressNotLocated(
      field,
      input.value,
      input.fieldApi?.form?.state?.values as Record<string, unknown>,
    )
      ? ["Choose the address from the list, or find it on the map"]
      : undefined;
  return {
    ...properties,
    onDynamic(input) {
      const errors = properties.onDynamic?.(input);
      if (errors) return errors;
      // A pick whose coordinate is on its way is judged once it arrives.
      if (placeBeingLocated(field.id)) return undefined;
      return notLocated(input);
    },
    async onDynamicAsync(input) {
      const pending = placeBeingLocated(field.id);
      if (!pending) return undefined;
      await pending;
      return notLocated(input);
    },
  };
};

const buildRuleValidationProperties = (
  field: ClientPrimitive,
): FieldValidationProperties => {
  // A parish filled from a located address is read-only: the address field
  // already refuses an address that is not located, so it has nothing to check.
  if (field.filledByAddressLookup) {
    return {
      onDynamic(_input) {
        return undefined;
      },
    };
  }

  // The show-hide toggle stores a boolean (open/closed state) and never has its
  // own validation rules; a content element carries no submission value at
  // all; fields without validations have nothing to check. Either way, return
  // a pass-through handler so the pipeline ignores them.
  if (
    field.htmlType === "show-hide" ||
    field.htmlType === "content" ||
    !field.validations
  ) {
    return {
      onDynamic(_input) {
        return undefined;
      },
    };
  }

  const primitive = clientPrimitiveToPrimitive(field);

  const valueTreesFor = (fieldApi: AnyFieldApi | undefined, value: unknown) => {
    const formValues = (fieldApi?.form?.state?.values ?? {}) as Record<
      string,
      unknown
    >;
    return buildValueTrees(field, formValues, value);
  };

  return {
    onDynamic({ value, fieldApi }) {
      // Date fields go through the GOV.UK date validator, which needs the raw
      // (possibly incomplete) { day, month, year } value and returns a single
      // { message, parts } error so the renderer can highlight failing parts.
      if (field.htmlType === "date") {
        const { stepValues, allValues } = valueTreesFor(fieldApi, value);
        // optionalIf applies here too: relax `required` when its condition
        // matches, exactly as the general path below does.
        const dateError = validateDateField(
          primitiveForValues(field, primitive, allValues),
          value,
          allValues,
          stepValues,
        );
        return dateError ? [dateError] : undefined;
      }
      // Defensive: an unrecognised value shape (neither empty, nor a known
      // primitive/array/date) used to short-circuit as "unknownState" with no
      // error. Preserve that by skipping validation entirely.
      if (valueIsEmpty(value as FieldValue) === undefined) return undefined;

      const { stepValues, allValues } = valueTreesFor(fieldApi, value);

      // `optionalIf` relaxes `required` when its condition matches; the field
      // is never hidden, so only the required rule is dropped before validating.
      const errors = validateField(
        primitiveForValues(field, primitive, allValues),
        stepValues[field.fieldId],
        allValues,
        stepValues,
      );
      if (errors.length === 0) return undefined;
      return formatErrors(errors, field.name);
    },
  };
};

// Collect the stable reason codes for every field that fails on the current
// step, for the `form-validation-error` analytics event. Reuses the exact
// value-tree / optionalIf / date orchestration the display validators use (via
// the shared `validateFieldEntries`), so the codes match what the user saw —
// but returns codes instead of the user-facing message strings. Fields with no
// failures are omitted. `formValues` is the live form state, keyed by the
// composite field id (`stepId_fieldId`), as `form.state.values`.
export const collectStepErrorCodes = (
  fields: ClientPrimitive[],
  formValues: Record<string, unknown>,
): { fieldId: string; codes: string[] }[] => {
  const out: { fieldId: string; codes: string[] }[] = [];
  for (const field of fields) {
    // An upload that stopped Continue is the reason, as on screen — even on a
    // file field with no rules of its own (#2940).
    const blocked = field.htmlType === "file" && uploadBlockCode(field.id);
    if (blocked) {
      out.push({ fieldId: field.fieldId, codes: [blocked] });
      continue;
    }
    if (field.htmlType === "show-hide" || field.htmlType === "content")
      continue;
    const codes = field.validations ? ruleCodes(field, formValues) : [];
    // The address gate, judged as on screen: after the field's own rules, and
    // not while a picked place is still being located (#3400).
    if (
      codes.length === 0 &&
      !placeBeingLocated(field.id) &&
      addressNotLocated(field, formValues[field.id], formValues)
    ) {
      codes.push("addressNotLocated");
    }
    if (codes.length > 0) out.push({ fieldId: field.fieldId, codes });
  }
  return out;
};

// The codes of the recipe rules a field fails, from the same value-tree /
// optionalIf / date orchestration the display validators use.
const ruleCodes = (
  field: ClientPrimitive,
  formValues: Record<string, unknown>,
): string[] => {
  const { stepValues, allValues } = buildValueTrees(
    field,
    formValues,
    formValues[field.id],
  );
  return validateFieldEntries(
    primitiveForValues(field, clientPrimitiveToPrimitive(field), allValues),
    stepValues[field.fieldId],
    allValues,
    stepValues,
  ).map((e) => e.code);
};

// Whether a step the applicant is NOT on still passes validation, for the
// return from a Change on check-your-answers (#2812, ADR 0130).
// form.validateField only runs validators on mounted fields, so this judges
// the step's visible fields directly — the visibility filter matters: a hidden
// required field must not count. Repeatable steps are still trusted on
// completion alone (#2932).
export const stepPassesValidation = (
  step: ClientFormStep,
  formApi: AnyFormApi,
): boolean => {
  if (step.behaviours?.some((b) => b.type === "repeatable")) return true;
  return (
    collectStepErrorCodes(
      getVisibleFields(step, formApi),
      formApi.state.values as Record<string, unknown>,
    ).length === 0
  );
};
