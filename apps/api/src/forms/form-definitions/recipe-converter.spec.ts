import * as fs from "node:fs";
import * as path from "node:path";
import type { ServiceContractRecipe } from "@govtech-bb/form-types";
import {
  convertRecipe,
  UnsupportedConstructError,
} from "@govtech-bb/recipe-converter";

// The recipe converter (#31) over the real recipe files. As slices land
// (#262-#267), more recipes convert whole, and more steps convert alone.
const RECIPES_ROOT = path.resolve(__dirname, "recipes");
const recipes = fs
  .readdirSync(RECIPES_ROOT)
  .filter((f) => f.endsWith(".json"))
  .map(
    (file) =>
      JSON.parse(
        fs.readFileSync(path.join(RECIPES_ROOT, file), "utf8"),
      ) as ServiceContractRecipe,
  );

const CONFIRMATION = {
  stepId: "submission-confirmation",
  title: "Application submitted",
  elements: [],
};

const converts = (recipe: ServiceContractRecipe) => {
  try {
    convertRecipe(recipe);
    return true;
  } catch (error) {
    if (error instanceof UnsupportedConstructError) return false;
    throw error;
  }
};

// The recipe with no processors or catchment routing, only its steps that
// convert on their own, and a bare confirmation page.
function convertibleSteps({ steps, ...recipe }: ServiceContractRecipe) {
  delete recipe.processors;
  delete recipe.catchmentRouting;
  const withSteps = (some: ServiceContractRecipe["steps"]) => ({
    ...recipe,
    steps: [...some, CONFIRMATION],
  });
  return withSteps(
    steps.filter(
      (step) =>
        step.stepId !== CONFIRMATION.stepId && converts(withSteps([step])),
    ),
  );
}

describe("recipe converter over the recipe files", () => {
  it("converts each recipe or refuses it at an unsupported construct", () => {
    // Every recipe uses a construct after slice S1 (#261).
    expect(recipes.filter(converts).map(({ formId }) => formId)).toEqual([]);
  });

  it("converts each recipe's steps that convert on their own, together", () => {
    const parts = recipes
      .map(convertibleSteps)
      .filter(({ steps }) => steps.length > 1);
    expect(parts.map(({ formId }) => formId)).toEqual([
      "apply-to-the-barbados-youthadvance-corps",
      "exit-survey",
      "national-summer-camp-2025-registration",
      "nhc-rental-application",
      "pathways-employability-programme-application-2026",
      "referral-student-support-services",
      "request-a-fire-service-inspection",
      "youth-leadership-workshop-registration-2026",
    ]);
    // A question whose id is its page's id is renamed (#31).
    const renamed = parts.flatMap((part) =>
      convertRecipe(part)
        .renames.filter(({ what }) => what === "question")
        .map(({ id }) => `${part.formId}: ${id}`),
    );
    expect(renamed).toEqual([
      "exit-survey: difficulty-rating-question",
      "exit-survey: clarity-rating-question",
      "nhc-rental-application: application-type-question",
      "nhc-rental-application: applying-with-question",
    ]);
  });
});
