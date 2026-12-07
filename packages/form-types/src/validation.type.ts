import { z } from "zod";
import { durationTransformSchema } from "./behavior.type";
import { kebabIdSchema } from "./id-pattern";

// Optional scaling for the numeric bound rules (`min`/`max`/`gt`/`lt`, #3636).
// The field's number is multiplied by `factors[<referenced answer>]` before the
// bound is checked — e.g. an amount paid weekly × 4 against a monthly limit.
// The reference resolves like a rule's own `referenceFieldId`/`targetStepId`,
// but separately from them: those set the bound, this scales the value. An
// empty answer skips the rule; an answer with no factor fails it.
export const scaleBySchema = z.object({
  referenceFieldId: kebabIdSchema,
  targetStepId: kebabIdSchema.optional(),
  factors: z.record(z.string(), z.number().positive()),
});

export const validationConfigSchema = z.object({
  error: z.string().optional(),
  value: z.any().optional(),
  targetStepId: z.string().optional(),
  referenceFieldId: z.string().optional(),
  referenceStepId: z.string().optional(),
  // Optional date→number derivation (#1020). When set on a numeric rule
  // (`min`/`max`/`gt`/`lt`), the field's date value is passed through
  // `durationSince` before the bound is checked — e.g. `min: 16` +
  // `transform: "yearsSince"` on a date-of-birth field enforces a minimum age.
  // Invalid/empty date → NaN → the bound fails (validation-fail).
  transform: durationTransformSchema.optional(),
  scaleBy: scaleBySchema.optional(),
  // When true on a `minYear`/`maxYear` rule, the bound resolves to the current
  // year at validation time instead of a literal `value` — e.g. a "Year" field
  // that must not be in the future. Resolved fresh on every run, so it never
  // goes stale the way a hardcoded year would.
  currentYear: z.boolean().optional(),
  // Shifts the resolved reference date forward by N calendar months on the
  // cross-field date rules (`after`/`before`/`onOrAfter`/`onOrBefore`), so the
  // bound becomes "reference + N months" — e.g. an end date that must be on or
  // before the start date plus 6 months. Day-of-month clamps to the target
  // month's last day (31 Aug + 6 → 28/29 Feb). Ignored by non-date rules.
  offsetMonths: z.number().optional(),
});
export type ValidationConfig = z.infer<typeof validationConfigSchema>;

export const validationTypeSchema = z.enum([
  "required",
  "minLength",
  "maxLength",
  "pattern",
  "min",
  "max",
  "conditionalOn",
  "past",
  "pastOrToday",
  "future",
  "futureOrToday",
  "after",
  "before",
  "onOrAfter",
  "onOrBefore",
  "minYear",
  "maxYear",
  "minItems",
  "maxItems",
  "radio",
  "minSelection",
  "maxSelection",
  "email",
  "phone",
  "fileTypes",
  "itemMaxSize",
  "maxSize",
  "equal",
  "notEqual",
  "gt",
  "lt",
  "contains",
  "strictEquality",
]);
export type ValidationType = z.infer<typeof validationTypeSchema>;

export const validationRuleSchema = z.partialRecord(
  validationTypeSchema,
  validationConfigSchema,
);
export type ValidationRule = z.infer<typeof validationRuleSchema>;

// Per-rule `value` contracts (#2384). `validationConfigSchema.value` is
// `z.any()` because one config shape is shared by every rule type, so nothing
// stopped a builder-authored comma string from landing in `fileTypes.value`
// and crashing the forms renderer at `rawFileTypes.map(...)`. These pin the
// shapes the rule runners in @govtech-bb/form-validation actually consume.
// Rules absent from this map keep the loose `any`: their runners compare
// against arbitrary scalars (`equal`, `contains`), or the rule is a marker
// whose presence alone is the rule (`email`, `phone`).
const ruleValueSchemas = {
  required: z.boolean(),
  minLength: z.number(),
  maxLength: z.number(),
  minItems: z.number(),
  maxItems: z.number(),
  minSelection: z.number(),
  maxSelection: z.number(),
  min: z.number(),
  max: z.number(),
  gt: z.number(),
  lt: z.number(),
  minYear: z.number(),
  maxYear: z.number(),
  itemMaxSize: z.number(),
  maxSize: z.number(),
  fileTypes: z.array(z.string()),
  pattern: z.string(),
} satisfies Partial<Record<ValidationType, z.ZodType>>;

/**
 * Report every rule whose `value` does not match the shape its runner consumes.
 *
 * Deliberately NOT enforced by `validationRuleSchema` itself: that leaf is
 * shared by the served-contract schema, and `apps/forms` hard-parses every API
 * response with `serviceContractSchema.parse(...)`. Rejecting there would turn
 * one bad value into a blank "Something went wrong" for the WHOLE form — a
 * worse version of the #2384 crash — and it would break the moment a new
 * frontend met an API still serving an older recipe. So the strict gate is
 * applied to recipes only (authored artifacts, gated by CI `validate-recipes`
 * and the API recipe loader), while the runtime read path stays tolerant and
 * normalises bad values at the point of use.
 */
export function ruleValueIssues(validations: ValidationRule): string[] {
  const issues: string[] = [];
  for (const [type, config] of Object.entries(validations)) {
    const valueSchema = ruleValueSchemas[type as keyof typeof ruleValueSchemas];
    // A rule may legitimately carry no `value`: `gt`/`lt` bound by
    // `referenceFieldId`, `minYear`/`maxYear` bound by `currentYear`, or a
    // rule reduced to just its `error` copy.
    if (!valueSchema || config?.value === undefined) continue;
    const result = valueSchema.safeParse(config.value);
    if (!result.success) {
      issues.push(
        `${type}.value: ${result.error.issues.map((i) => i.message).join("; ")}`,
      );
    }
  }
  return issues;
}

// Date parts are migrating from numbers to the literal digit-string the user
// typed (so "09" no longer collapses to "9" and "00" stays distinct from "0").
// Because the forms frontend and the API deploy separately, the shape is
// tolerated as EITHER during the migration window: the validation boundary in
// `@govtech-bb/form-validation` coerces both to a number where arithmetic is
// needed (ADR 0068 / 0076). The frontend flips to emitting strings in a later
// deploy. See issue #815.
export const dateValueInputSchema = z.object({
  day: z.union([z.number(), z.string()]).optional(),
  month: z.union([z.number(), z.string()]).optional(),
  year: z.union([z.number(), z.string()]).optional(),
});

export type DateValueInput = z.infer<typeof dateValueInputSchema>;

export interface DateValue {
  day: string | number;
  month: string | number;
  year: string | number;
}

export const fieldValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.union([z.string(), z.number(), z.boolean()])),
  dateValueInputSchema,
]);

export type FieldValue = z.infer<typeof fieldValueSchema>;
