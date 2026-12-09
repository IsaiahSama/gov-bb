import * as fs from "node:fs/promises";
import * as path from "node:path";
import { evaluateFormConditions } from "@govtech-bb/form-conditions";
import {
  serviceContractRecipeSchema,
  type ServiceContract,
} from "@govtech-bb/form-types";
import { ExpressionsService } from "@/expressions/expressions.service";
import { hydrateForm } from "@/registry/hydrate-form";

// Each child on the repeatable `child-details` step must answer its own
// follow-ups (same bug class as #2856). The passport condition used to carry
// `"targetStepId": "child-details"`, which pins it to the FIRST child: the
// server's evaluator reads `values["child-details"][0]`.
//
// The answers every child shares are asked once, on non-repeating steps
// (#33): the school and principal on `school-details`, and whether the
// applicant is the parent or guardian on `parent-or-guardian`. Nothing reads
// INTO the repeat, so `guardian-details` no longer follows the first child.
// This hydrates the real recipe and evaluates the conditions the submission
// pipeline validates against.
const RECIPE_PATH = path.resolve(
  __dirname,
  "recipes/get-a-primary-school-textbook-grant.json",
);

async function raw() {
  return JSON.parse(await fs.readFile(RECIPE_PATH, "utf8"));
}

async function contract(): Promise<ServiceContract> {
  const recipe = serviceContractRecipeSchema.parse(await raw());
  return hydrateForm(recipe) as unknown as ServiceContract;
}

async function step(stepId: string) {
  return (await contract()).steps.find((s) => s.stepId === stepId)!;
}

async function evaluate(
  children: Record<string, unknown>[],
  isParentOrGuardian?: "yes" | "no",
) {
  return evaluateFormConditions(await contract(), {
    "parent-or-guardian": { "is-parent-or-guardian": isParentOrGuardian },
    "child-details": children,
  });
}

/** Per child: which follow-ups are shown and whether the ID is optional. */
async function perChild(
  children: Record<string, unknown>[],
  isParentOrGuardian?: "yes" | "no",
) {
  const cond = await evaluate(children, isParentOrGuardian);
  const active = cond.activeFieldsByInstance.get("child-details");
  const optional = cond.optionalFieldsByInstance.get("child-details");
  expect(active, "child-details has no per-instance result").toBeDefined();
  return active!.map((fields, i) => ({
    passportAsked: fields.has("child-passport-number"),
    idOptional: optional![i].has("child-id-number"),
    relationshipAsked: fields.has("relationship-description"),
  }));
}

const fieldIds = async (stepId: string) =>
  (await step(stepId)).elements.map((e) => e.fieldId);

const isRepeatable = async (stepId: string) =>
  ((await step(stepId)).behaviours ?? []).some((b) => b.type === "repeatable");

it("asks the school and principal once, on a non-repeating step", async () => {
  const steps = (await raw()).steps as { behaviours?: { type: string }[] }[];
  expect(
    steps.flatMap((s) => s.behaviours ?? []).map((b) => b.type),
  ).not.toContain("sharedFields");

  expect(await isRepeatable("school-details")).toBe(false);
  expect(await fieldIds("school-details")).toEqual([
    "child-school",
    "child-principal-name",
  ]);
  expect(await fieldIds("child-details")).not.toContain("child-school");
  expect(await fieldIds("child-details")).not.toContain("child-principal-name");
});

it("keeps the school required and unconditional, so the school email always has an address", async () => {
  const school = (await step("school-details")).elements.find(
    (e) => e.fieldId === "child-school",
  )!;
  expect(school.validations?.required?.value).toBe(true);
  expect(school.behaviours ?? []).toEqual([]);
  expect((await step("school-details")).behaviours ?? []).toEqual([]);
});

it("asks whether the applicant is the parent or guardian once, on a non-repeating step", async () => {
  expect(await isRepeatable("parent-or-guardian")).toBe(false);
  expect(await fieldIds("parent-or-guardian")).toEqual([
    "is-parent-or-guardian",
  ]);
  expect(await fieldIds("child-details")).not.toContain(
    "is-parent-or-guardian",
  );
});

it("reads no condition into the child-details repeat", async () => {
  const c = await contract();
  const childFields = new Set(await fieldIds("child-details"));
  type Read = { targetFieldId: string; targetStepId?: string };
  const reads = c.steps.flatMap((s) =>
    [...(s.behaviours ?? []), ...s.elements.flatMap((e) => e.behaviours ?? [])]
      .filter((b) => "targetFieldId" in b)
      .map((b) => ({ owner: s.stepId, ...(b as Read) })),
  );
  // An explicit pin reads the first child; a bare id from another step can't
  // see into the repeat either. Only a child's own fields read its own copy.
  expect(reads.filter((r) => r.targetStepId === "child-details")).toEqual([]);
  expect(
    reads.filter(
      (r) =>
        r.owner !== "child-details" &&
        r.targetStepId === undefined &&
        childFields.has(r.targetFieldId),
    ),
  ).toEqual([]);
});

it.each([1, 3, 5])(
  "shows guardian-details exactly when the applicant is not the parent or guardian, with %i children",
  async (count) => {
    const children = Array.from({ length: count }, () => ({}));
    expect(
      (await evaluate(children, "no")).activeStepIds.has("guardian-details"),
    ).toBe(true);
    expect(
      (await evaluate(children, "yes")).activeStepIds.has("guardian-details"),
    ).toBe(false);
  },
);

it("asks every child for the relationship when the applicant is not the parent or guardian", async () => {
  const relationship = async (answer: "yes" | "no") =>
    (await perChild([{}, {}, {}], answer)).map((c) => c.relationshipAsked);
  expect(await relationship("no")).toEqual([true, true, true]);
  expect(await relationship("yes")).toEqual([false, false, false]);
});

it("follows each child's own passport toggle", async () => {
  expect(
    await perChild(
      [{ "child-passport-toggle": false }, { "child-passport-toggle": true }],
      "yes",
    ),
  ).toEqual([
    { passportAsked: false, idOptional: false, relationshipAsked: false },
    { passportAsked: true, idOptional: true, relationshipAsked: false },
  ]);
});

it("sends the school email to the chosen school's address", async () => {
  const resolved = new ExpressionsService().resolveProcessors(
    (await raw()).processors,
    {
      values: {
        "school-details": { "child-school": "all-saints-primary" },
        "child-details": [{}, {}],
      },
    },
  );
  const school = resolved.find(
    (p): p is Extract<typeof p, { type: "email" }> =>
      p.type === "email" && p.config.label === "School Email",
  )!;
  expect(school.config.recipientField).toBe("AllSaintsPrimary@mes.gov.bb");
});
