import { getCatalog, hydrateForm } from "@govtech-bb/form-builder";
import { serviceContractRecipeSchema } from "@govtech-bb/form-types";
import permitRecipe from "../../api/src/forms/form-definitions/recipes/apply-for-temporary-restaurant-permit.json" with { type: "json" };

const { formId, title, createdAt, updatedAt, steps } = hydrateForm(
  serviceContractRecipeSchema.parse(permitRecipe),
  getCatalog(),
);

// Keep the served wording rules, but don't ask for the rest of the permit in a two-question test.
export const permitWordingContract = {
  formId,
  title,
  createdAt,
  updatedAt,
  steps: steps
    .filter(({ stepId }) =>
      ["event-organiser", "event-details", "submission-confirmation"].includes(
        stepId,
      ),
    )
    .map((step) => ({
      ...step,
      elements: step.elements.filter(({ fieldId }) =>
        ["is-for-event", "event-name"].includes(fieldId),
      ),
    })),
};
