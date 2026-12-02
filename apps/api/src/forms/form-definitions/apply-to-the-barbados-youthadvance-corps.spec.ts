import * as fs from "node:fs/promises";
import * as path from "node:path";
import { evaluateFormConditions } from "@govtech-bb/form-conditions";
import {
  serviceContractRecipeSchema,
  type ServiceContract,
} from "@govtech-bb/form-types";
import { getCatalog, hydrateForm } from "@govtech-bb/form-builder";

// Hidden answers are never cleared from form state, only judged as empty while
// hidden (#3948), so the routes below must hold for any answer left behind.
// validate-recipes and recipe-invariants.spec.ts cannot see conditions, so this
// hydrates the real recipe and evaluates them.
const RECIPE_PATH = path.resolve(
  __dirname,
  "recipes/apply-to-the-barbados-youthadvance-corps.json",
);

async function hydratedContract(): Promise<ServiceContract> {
  const raw = JSON.parse(await fs.readFile(RECIPE_PATH, "utf8"));
  const recipe = serviceContractRecipeSchema.parse(raw);
  // Every ref in this recipe is a builtin, so a miss is a bug in the recipe.
  return hydrateForm(recipe, getCatalog()) as unknown as ServiceContract;
}

function isoYearsAgo(years: number): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() - years);
  d.setDate(d.getDate() - 7);
  return d.toISOString().slice(0, 10);
}

async function activeApplicantFields(
  values: Record<string, string>,
): Promise<Set<string> | undefined> {
  const cond = evaluateFormConditions(await hydratedContract(), {
    "applicant-details": values,
  });
  return cond.activeFieldsByInstance.get("applicant-details")?.[0];
}

// Citizen "No" → residency "Other" → citizen "Yes" left the free-text box
// showing and required, because it only checked the residency answer.
it("asks for other residency status only from non-citizens", async () => {
  const citizen = await activeApplicantFields({
    "barbados-citizen": "yes",
    "residency-status": "other",
  });
  expect(citizen?.has("residency-status-other")).toBe(false);

  const nonCitizen = await activeApplicantFields({
    "barbados-citizen": "no",
    "residency-status": "other",
  });
  expect(nonCitizen?.has("residency-status-other")).toBe(true);
});

it("shows the residency proof note unless permission to study is granted", async () => {
  const noteFor = async (permission: string) =>
    (
      await activeApplicantFields({
        "barbados-citizen": "no",
        "permission-to-study": permission,
      })
    )?.has("residency-proof-note");

  expect(await noteFor("no")).toBe(true);
  expect(await noteFor("application-pending")).toBe(true);
  expect(await noteFor("yes")).toBe(false);
});

it("asks for a parent or guardian only from applicants under 18", async () => {
  const contract = await hydratedContract();
  const activeFor = (age: number) =>
    evaluateFormConditions(contract, {
      "applicant-details": { "applicant-dob": isoYearsAgo(age) },
    }).activeStepIds.has("parent-or-guardian");

  expect(activeFor(16)).toBe(true);
  expect(activeFor(19)).toBe(false);
});

it("skips the emergency contact step when the parent is the emergency contact", async () => {
  const contract = await hydratedContract();
  const activeFor = (answer: string) =>
    evaluateFormConditions(contract, {
      "applicant-details": { "applicant-dob": isoYearsAgo(16) },
      "parent-or-guardian": { "parent-is-emergency-contact": answer },
    }).activeStepIds.has("emergency-contact");

  expect(activeFor("yes")).toBe(false);
  expect(activeFor("no")).toBe(true);
});

// Under 18, tick "also my emergency contact", then correct the date of birth to
// 18 or over: the parent step hides, so its tick can't skip the emergency
// contact and leave the application with neither.
it("asks for an emergency contact once a corrected date of birth hides the parent step", async () => {
  const cond = evaluateFormConditions(await hydratedContract(), {
    "applicant-details": { "applicant-dob": isoYearsAgo(19) },
    "parent-or-guardian": { "parent-is-emergency-contact": "yes" },
  });

  expect(cond.hiddenStepIds.has("parent-or-guardian")).toBe(true);
  expect(cond.activeStepIds.has("emergency-contact")).toBe(true);
});
