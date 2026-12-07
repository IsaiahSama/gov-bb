import { z } from "zod";
import {
  formStepSchema,
  recipeFormStepSchema,
  type RecipeFormStep,
} from "./form-step.type";
import type { FieldOverrides } from "./primitive.type";
import { ruleValueIssues } from "./validation.type";
import { processorSchema } from "./processor.type";
import { KEBAB_ID_PATTERN, KEBAB_ID_ERROR } from "./id-pattern";
import { semverSchema } from "./version-pattern";

// Form ID and Title identify a form before deploy, so neither may be empty and
// the Form ID must be a well-formed kebab-case identifier (same rule as
// field/step ids). Shared by both the recipe and deployed-contract schemas.
const formIdSchema = z
  .string()
  .min(1, "Form ID is required")
  .regex(KEBAB_ID_PATTERN, KEBAB_ID_ERROR);
const titleSchema = z.string().min(1, "Title is required");

// ISO 8601 datetime — accepts optional milliseconds and timezone offset/Z
// e.g. "2026-01-01T00:00:00", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00+05:30"
export const dateTimeFormatSchema = z.string().datetime({ offset: true });
export type DateTimeFormat = z.infer<typeof dateTimeFormatSchema>;

// Per-environment MDA contacts (issue #607) carry the public contact fields,
// but a contact may legitimately have only some of them (e.g. an email-only
// MDA, or a directory entry awaiting a phone number). So `title`,
// `telephoneNumber` and `email` are all optional — when present they must still
// be well-formed (non-empty / a valid email). `address` was already optional.
// Consumers must treat every field as possibly-absent: the citizen-facing
// confirmation hides a missing line, and the email processor's
// `contactDetails.email` recipient resolves to undefined, failing that entry
// loudly (surfaced via SQS retry/DLQ, not silently dropped).
export const contactDetailsSchema = z.object({
  title: z.string().min(1).optional(),
  telephoneNumber: z.string().min(1).optional(),
  email: z.string().email().optional(),
  address: z
    .object({
      line1: z.string().min(1),
      line2: z.string().optional(),
      city: z.string().min(1),
      country: z.string().optional(),
    })
    .optional(),
});
export type ContactDetails = z.infer<typeof contactDetailsSchema>;

/**
 * Coordinate-based catchment routing (#temp-restaurant). Names the submitted
 * fields the server reads to route a submission to the polyclinic serving the
 * event location: `coordinatesField` holds a "lat,lon" string, `parishField`
 * the parish fallback. Both are "stepId.fieldId" paths. Server-side only —
 * inert if leaked, but stripped from the public contract.
 */
export const catchmentRoutingSchema = z.object({
  coordinatesField: z.string().min(1),
  parishField: z.string().min(1),
});
export type CatchmentRouting = z.infer<typeof catchmentRoutingSchema>;

export const serviceContractSchema = z.object({
  formId: formIdSchema,
  title: titleSchema,
  description: z.string().optional(),
  contactDetails: contactDetailsSchema.optional(),
  steps: z.array(formStepSchema),
  processors: z.array(processorSchema).optional(),
  // Safe public flag derived from `processors` server-side. Exposed on the
  // public contract (which strips `processors`) so the chat handoff check can
  // tell whether a form needs payment without leaking processor internals.
  // See issue #965.
  requiresPayment: z.boolean().optional(),
  // Category slug of the service page that links this form, added by the
  // api's public GET from its services index. The forms app tags analytics
  // events with it (#3250). Absent when no page links the form.
  category: z.string().optional(),
  createdAt: dateTimeFormatSchema,
  updatedAt: dateTimeFormatSchema,
  // Version is retired (#1196): canonical recipes carry no version. Kept
  // optional so legacy versioned files still parse during the two-phase retire.
  version: semverSchema.optional(),
  // Optional application deadline (#1936). When set and past, citizens see an
  // "Applications have closed" page instead of the form. ISO-8601 with offset;
  // comparison uses the absolute instant, display formats in AST. Rides as a
  // top-level field on the served contract (which has no `meta`).
  closingDateTime: dateTimeFormatSchema.optional(),
  catchmentRouting: catchmentRoutingSchema.optional(),
});
export type ServiceContract = z.infer<typeof serviceContractSchema>;

// Service launch gate (#1646). `visibility` decides whether the public can
// reach a form: `public` is served normally; `preview`/`draft`/`maintenance`
// are hidden (404) from the public and only resolve when a valid recipe-preview
// token is supplied. Mirrors apps/landing's page-level visibility levels.
//
// `maintenance` (#1694) behaves like `preview` for gating — non-public, so the
// form is unlisted and its "Start now" button is hidden — but it is also
// surfaced publicly (see the /form-definitions/maintenance endpoint) so the
// landing page can render an "under maintenance" notice for the form.
export const recipeVisibilitySchema = z.enum([
  "public",
  "preview",
  "draft",
  "maintenance",
]);
export type RecipeVisibility = z.infer<typeof recipeVisibilitySchema>;

// `meta` is an extensible container for recipe-level metadata. Optional during
// the #1646 rollout so existing recipes (which carry no `meta`) still validate;
// an absent `meta` or `visibility` is treated as `preview` (see
// getRecipeVisibility) — recipes are private by default and must opt in to
// `public` to launch to citizens.
export const recipeMetaSchema = z.object({
  visibility: recipeVisibilitySchema.default("preview"),
  // Optional application deadline (#1936). Authored here; hydrateForm lifts it
  // onto the served contract. Absent → the form has no deadline.
  closingDateTime: dateTimeFormatSchema.optional(),
});

const serviceContractRecipeBaseSchema = z.object({
  formId: formIdSchema,
  title: titleSchema,
  description: z.string().optional(),
  contactDetails: contactDetailsSchema.optional(),
  steps: z.array(recipeFormStepSchema),
  processors: z.array(processorSchema).optional(),
  createdAt: dateTimeFormatSchema,
  updatedAt: dateTimeFormatSchema,
  // See serviceContractSchema.version — optional during the #1196 two-phase retire.
  version: semverSchema.optional(),
  meta: recipeMetaSchema.optional(),
  catchmentRouting: catchmentRoutingSchema.optional(),
});

/**
 * Reject a rule whose `value` is not the shape its runner consumes — e.g.
 * `fileTypes` authored as the comma string `"application/pdf,image/png"`
 * instead of `["application/pdf", "image/png"]`, which crashed the forms
 * file-upload renderer on `.map` (#2384).
 *
 * A recipe is an AUTHORED artifact, so it can fail loudly: this runs in CI
 * (`pnpm validate-recipes`) and in the API recipe loader, both before a
 * citizen sees anything. The served-contract schema
 * deliberately does NOT carry this check — see `ruleValueIssues`.
 */
const checkRecipeRuleValues = (
  recipe: { steps: RecipeFormStep[] },
  ctx: z.RefinementCtx,
): void => {
  recipe.steps.forEach((step, stepIndex) => {
    step.elements.forEach((element, elementIndex) => {
      if (!element.overrides) return;
      // A component element carries one FieldOverrides; a block element
      // carries a fieldId → FieldOverrides map.
      const overrideEntries = element.ref.startsWith("blocks/")
        ? Object.entries(element.overrides as Record<string, FieldOverrides>)
        : [["", element.overrides as FieldOverrides] as const];

      for (const [fieldId, overrides] of overrideEntries) {
        if (!overrides?.validations) continue;
        for (const message of ruleValueIssues(overrides.validations)) {
          ctx.addIssue({
            code: "custom",
            path: [
              "steps",
              stepIndex,
              "elements",
              elementIndex,
              "overrides",
              ...(fieldId ? [fieldId] : []),
              "validations",
            ],
            message,
          });
        }
      }
    });
  });
};

export const serviceContractRecipeSchema =
  serviceContractRecipeBaseSchema.superRefine(checkRecipeRuleValues);
export type ServiceContractRecipe = z.infer<typeof serviceContractRecipeSchema>;

// Lenient draft-save gate (#1499). It relaxes only `createdAt`/`updatedAt` to
// optional — a mid-edit draft may not yet carry stamped timestamps. Everything
// else (formId, title, steps, version, meta) stays exactly as strict as the
// recipe schema.
export const draftRecipeSchema = serviceContractRecipeBaseSchema
  .extend({
    createdAt: dateTimeFormatSchema.optional(),
    updatedAt: dateTimeFormatSchema.optional(),
  })
  .superRefine(checkRecipeRuleValues);
export type DraftRecipe = z.infer<typeof draftRecipeSchema>;

/**
 * Resolve a recipe's effective visibility. An absent `meta` or absent
 * `visibility` defaults to `preview` — recipes are private by default and must
 * explicitly set `visibility: "public"` to be served to citizens.
 */
export function getRecipeVisibility(
  recipe: Pick<ServiceContractRecipe, "meta">,
): RecipeVisibility {
  return recipe.meta?.visibility ?? "preview";
}
