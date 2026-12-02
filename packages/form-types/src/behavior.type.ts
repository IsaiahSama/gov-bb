import { z } from "zod";
import { kebabIdSchema } from "./id-pattern";

const operationValues = [
  "equal",
  "notEqual",
  "in",
  "exists",
  // Numeric comparison operators (#1020). Both sides are coerced to Number;
  // NaN on either side never matches. Ranges compose through the implicit AND
  // across stacked conditions (gte 16 + lte 24 → "16–24"), so no fused range
  // operator is needed.
  "gte",
  "lte",
  "gt",
  "lt",
] as const;

export const equalityOperationsSchema = z.enum(operationValues);
export type EqualityOperations = z.infer<typeof equalityOperationsSchema>;

// Optional date→number derivation (#1020), shared by the branch (conditional)
// and block (validation) engines. When set, the date value is passed through
// `durationSince`/`durationUntil` (Barbados tz, truncated whole integer) before
// the operator / numeric rule runs — so a form can gate on an age derived from
// a date-of-birth field, or a lead time until a future event date. Invalid/empty
// date → NaN → no match / validation-fail. The `*Since` transforms count
// backwards from today; `daysUntil` counts forwards to a future date (e.g.
// `min: 14, transform: "daysUntil"` enforces a 14-day lead time).
export const durationTransformSchema = z.enum([
  "yearsSince",
  "monthsSince",
  "daysSince",
  "daysUntil",
]);
export type DurationTransform = z.infer<typeof durationTransformSchema>;

// The condition every behaviour and per-answer override shares: compare the
// answer at `targetFieldId` (on `targetStepId`'s step when set) with `value` by
// `operator`, after deriving a number from a date answer when `transform` is
// set. `evaluateCondition` in form-conditions reads exactly these keys.
const conditionSchema = z.object({
  // Targets name a fieldId/stepId, so they inherit the kebab-case id rule.
  targetFieldId: kebabIdSchema,
  targetStepId: kebabIdSchema.optional(),
  operator: equalityOperationsSchema,
  transform: durationTransformSchema.optional(),
  value: z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(z.string()),
    z.array(z.number()),
  ]),
});
export type Condition = z.infer<typeof conditionSchema>;

// The behaviours spread the condition's shape after `type` rather than
// `.extend` it, so `type` stays the first key of the canonical recipe order.
export const fieldConditionalOnBehaviourSchema = z.object({
  type: z.literal("fieldConditionalOn"),
  ...conditionSchema.shape,
});
export type FieldConditionalOnBehaviour = z.infer<
  typeof fieldConditionalOnBehaviourSchema
>;

// Like `fieldConditionalOn`, but relaxes `required` instead of toggling
// visibility: when the condition matches, the field becomes optional; the
// field is never hidden. Format rules still apply whenever it is filled.
export const optionalIfBehaviourSchema = z.object({
  type: z.literal("optionalIf"),
  ...conditionSchema.shape,
});
export type OptionalIfBehaviour = z.infer<typeof optionalIfBehaviourSchema>;

// A conditional step title (#871): when its condition matches the submitted
// values, the step renders this `title` in place of its static
// `FormStep.title`. It reuses the same condition vocabulary as the
// `*ConditionalOn` behaviours (targetFieldId, optional targetStepId, operator,
// optional transform, value) so the shared `evaluateCondition` engine resolves
// it identically on the client and the server. Steps carry an ARRAY of these;
// the first entry whose condition matches wins, and the static title is the
// fallback when none match.
export const conditionalTitleSchema = conditionSchema.extend({
  title: z.string(),
});
export type ConditionalTitle = z.infer<typeof conditionalTitleSchema>;

// A conditional field label (#2521): the field-level counterpart of
// `conditionalTitle`. When its condition matches the submitted values, the
// field renders this `label` in place of its static `Primitive.label` — so one
// field can ask for "Name of event" or "Name of location" off an earlier
// answer WITHOUT splitting into two fieldIds (which would fork the submitted
// payload, the webhook mapping and the reviewer's columns). Fields carry an
// ARRAY; the first entry whose condition matches wins, and the static label is
// the fallback when none do.
export const conditionalLabelSchema = conditionSchema.extend({
  label: z.string(),
});
export type ConditionalLabel = z.infer<typeof conditionalLabelSchema>;

// A conditional field hint (#3637): the hint counterpart of `conditionalLabel`.
// When its condition matches the submitted values, the field renders this
// `hint` in place of its static `Primitive.hint`. Fields carry an ARRAY; the
// first entry whose condition matches wins, and the static hint (if any) is the
// fallback when none do.
export const conditionalHintSchema = conditionSchema.extend({
  hint: z.string(),
});
export type ConditionalHint = z.infer<typeof conditionalHintSchema>;

// One conditionally-authored passage of confirmation markdown (#2068). Unlike
// `conditionalTitle`/`conditionalLabel` — which swap a whole short string — a
// confirmation body needs SEVERAL independent passages to vary at once (the
// inspection wording off one answer, an officer-request paragraph off another).
// First-match-wins over the whole body would force one full copy of the ~30-line
// body per combination, so a segment instead names a `{token}` that the step's
// `markdownContent` carries inline, and only that token's text varies.
//
// The first variant whose condition matches supplies the token's text;
// `default` is the fallback when none do. An empty-string `default` drops the
// passage entirely (markdown collapses the blank lines), which is how a
// paragraph is shown to one cohort and omitted for another.
export const conditionalMarkdownVariantSchema = conditionSchema.extend({
  content: z.string(),
});
export type ConditionalMarkdownVariant = z.infer<
  typeof conditionalMarkdownVariantSchema
>;

export const conditionalMarkdownSchema = z.object({
  // The placeholder this segment fills, written `{token}` in `markdownContent`.
  // camelCase to match the substitution tokens the confirmation interpolator
  // already owns (`{polyclinic}`, `{landingUrl}`). Segments are substituted
  // BEFORE those, so a segment must not reuse one of their names — it would
  // shadow the built-in silently. Segment text may itself contain them.
  token: z.string().regex(/^[a-z][a-zA-Z0-9]*$/),
  default: z.string(),
  variants: z.array(conditionalMarkdownVariantSchema).min(1),
});
export type ConditionalMarkdown = z.infer<typeof conditionalMarkdownSchema>;

export const stepConditionalOnBehaviourSchema = z.object({
  type: z.literal("stepConditionalOn"),
  ...conditionSchema.shape,
  // Required here: a step condition always names the step it reads.
  targetStepId: kebabIdSchema,
});
export type StepConditionalOnBehaviour = z.infer<
  typeof stepConditionalOnBehaviourSchema
>;

export const repeatableBehaviourSchema = z.object({
  type: z.literal("repeatable"),
  min: z.number(),
  max: z.number(),
  // Optional override for the auto-generated "Add another?" radio label, so a
  // recipe can phrase it per step (e.g. "Do you want to add another
  // qualification?"). Falls back to "Add another?" when omitted.
  addAnotherLabel: z.string().min(1).optional(),
  // Optional noun used to mark repeat instances beyond the first (e.g.
  // "Dependent" renders instance 2 as "Dependent 2"). When omitted, instances
  // beyond the first are auto-numbered against the step title.
  instanceLabel: z.string().min(1).optional(),
});
export type RepeatableBehaviour = z.infer<typeof repeatableBehaviourSchema>;

export const fieldArrayBehaviourSchema = z.object({
  type: z.literal("fieldArray"),
  min: z.number(),
  max: z.number(),
  // Optional override for the auto-generated "Add another?" button label, so a
  // recipe can phrase it per field (e.g. "Add another middle name"). Falls
  // back to "Add Another" when omitted.
  addAnotherLabel: z.string().min(1).optional(),
});
export type FieldArrayBehaviour = z.infer<typeof fieldArrayBehaviourSchema>;

export const sharedFieldsBehaviourSchema = z.object({
  type: z.literal("sharedFields"),
  fieldIds: z.array(kebabIdSchema),
});
export type SharedFieldsBehaviour = z.infer<typeof sharedFieldsBehaviourSchema>;

export const behaviourSchema = z.discriminatedUnion("type", [
  fieldConditionalOnBehaviourSchema,
  optionalIfBehaviourSchema,
  stepConditionalOnBehaviourSchema,
  repeatableBehaviourSchema,
  fieldArrayBehaviourSchema,
  sharedFieldsBehaviourSchema,
]);
export type Behaviour = z.infer<typeof behaviourSchema>;
