import { serviceContractRecipeSchema, type v2 } from "@govtech-bb/form-types";
import { convertRecipe } from "@govtech-bb/recipe-converter";
import {
  readRecipeFolder,
  v2Pages,
  type RecipeFile,
} from "./__fixtures__/recipe-folder";

// Every form ends on the standard declaration agreed on #2920 and recorded on
// #2957. Before that, 45 recipes carried a long sentence that bundled consent
// to verification and a false-information warning into every form by default,
// and ~30 more drifted into their own wording. A service with a genuine need
// for something extra keeps it in a SEPARATE element on the declaration step
// (see request-an-environmental-health-officer), never inside this checkbox —
// so the checkbox itself can be checked exactly.
//
// A v2 definition (#97) is read as its pages with refs placed: the
// declaration page is the one with the declaration role, and a question's id
// is its field id.

const STANDARD = {
  title: "Confirm and submit your application",
  option:
    "I confirm that the information I have provided is true and correct to the best of my knowledge.",
  error: "You must confirm the declaration to continue.",
};

/** Forms that do not use the standard declaration, each with its reason. */
const EXEMPT: Record<string, string> = {
  "chat-feedback":
    "Feedback survey. The chat confirms the declaration automatically (ADR 0084).",
  "apply-for-swimming-pool-licence":
    "Environmental Health's content review asked for a 'Your agreement' step with full name and date (#2856 B12), pending a decision on the standard EH agreement.",
  "national-id-application":
    "Not moved yet: uses the shared blocks/applicant-declaration block, see #2992.",
};

/**
 * Service-specific acknowledgements kept beside the standard checkbox when
 * #2957 moved each form to it. Pinned so a builder or AI edit can't drop them
 * quietly; remove an entry only when the service no longer needs the clause.
 */
const ACKNOWLEDGEMENTS: Record<string, string[]> = {
  "apply-for-food-business-licence": ["authority-confirmed"],
  "apply-for-national-summer-camp-programme": ["parent-guardian-confirmed"],
  "apply-for-national-summer-camp-programme-tropical-trails-and-tales-science-camp-2026":
    ["parent-guardian-confirmed"],
  "apply-for-temporary-restaurant-permit": [
    "regulations-acknowledged",
    "overtime-costs-acknowledged",
  ],
  "bssee-form-b-defer-examination": ["one-opportunity-acknowledged"],
  "camp-director-application": ["suitability-check-consent"],
  "national-summer-camp-2025-registration": ["camp-rules-agreed"],
  "request-a-presidential-visit-for-a-centenarian": ["request-terms-confirmed"],
  "request-an-environmental-health-officer": [
    "regulations-acknowledged",
    "overtime-costs-acknowledged",
  ],
  "youth-leadership-workshop-registration-2026": ["responses-use-consent"],
};

/** Forms with no declaration step at all, each with its reason. */
const NO_DECLARATION: Record<string, string> = {
  "driver-licence-renewal":
    "Stub recipe with no processors, not a live application.",
  "exit-survey": "Feedback survey, not an application.",
};

type Element = { ref?: string; fieldId?: string; overrides?: Element } & {
  options?: { label?: string }[];
  validations?: { required?: { error?: string } };
};
type Step = {
  stepId: string;
  role?: v2.Page["role"];
  title?: string;
  elements?: Element[];
};
type Form = { formId: string; steps: Step[] };

// A v2 page is the declaration page by its role, a v1 step by its id.
const isDeclaration = (step: Step) =>
  step.role ? step.role === "declaration" : step.stepId === "declaration";

const v1Form = ({ raw }: RecipeFile) => raw as Form;
const v2Form = ({ formId, raw }: RecipeFile): Form => ({
  formId,
  steps: v2Pages(raw),
});

const folder = readRecipeFolder();
const recipes = [...folder.v1.map(v1Form), ...folder.v2.map(v2Form)];

const declarationStepsOf = (recipe: Form) =>
  recipe.steps.filter(isDeclaration).map((step) => ({
    formId: recipe.formId,
    step,
  }));
const declarationSteps = recipes
  .filter(({ formId }) => !(formId in EXEMPT))
  .flatMap(declarationStepsOf);

const fieldsOf = (step: Step) =>
  (step.elements ?? []).map((el) => ({ el, field: el.overrides ?? el }));

// Each check below asserts one rule on one form, so the cases at the end can
// break each rule on a v1 recipe and a v2 definition.
function hasOneDeclarationStep(recipe: Form) {
  expect(recipe.steps.filter(isDeclaration).length).toBe(
    recipe.formId in NO_DECLARATION ? 0 : 1,
  );
}

const declarationConfirmedOffStep = (recipe: Form) =>
  recipe.steps
    .filter((step) => !isDeclaration(step))
    .filter((step) =>
      fieldsOf(step).some(
        ({ field }) => field.fieldId === "declaration-confirmed",
      ),
    )
    .map((step) => `${recipe.formId}/${step.stepId}`);

function usesStandardWording(step: Step) {
  const el = fieldsOf(step).find(
    ({ field }) => field.fieldId === "declaration-confirmed",
  )?.field;
  expect(el).toBeDefined(); // fails for an empty step or a different fieldId
  expect({
    title: step.title,
    option: el?.options?.map((o) => o.label),
    error: el?.validations?.required?.error,
  }).toEqual({
    title: STANDARD.title,
    option: [STANDARD.option],
    error: STANDARD.error,
  });
}

function holdsNothingElse(formId: string, step: Step) {
  expect(
    fieldsOf(step)
      .map(({ field }) => field.fieldId)
      .sort(),
  ).toEqual(
    ["declaration-confirmed", ...(ACKNOWLEDGEMENTS[formId] ?? [])].sort(),
  );
}

function keepsAcknowledgement(step: Step | undefined, fieldId: string) {
  const ack =
    step && fieldsOf(step).find(({ field }) => field.fieldId === fieldId);
  expect(ack?.el.ref).toBe("components/confirmation");
  expect(ack?.field.validations?.required).toBeDefined();
}

describe("standard declaration wording (#2957)", () => {
  it("finds declarations to check", () => {
    expect(declarationSteps.length).toBeGreaterThan(80);
  });

  it.each(Object.keys({ ...EXEMPT, ...NO_DECLARATION }))(
    "%s is still a recipe, so its exemption isn't stale",
    (formId) => {
      expect(recipes.map((r) => r.formId)).toContain(formId);
    },
  );

  it.each(
    recipes
      .filter(({ formId }) => !(formId in EXEMPT))
      .map((r) => [r.formId, r] as const),
  )("%s has exactly one declaration step", (_formId, recipe) => {
    hasOneDeclarationStep(recipe);
  });

  it("keeps declaration-confirmed on the declaration step", () => {
    expect(recipes.flatMap(declarationConfirmedOffStep)).toEqual([]);
  });

  it.each(declarationSteps.map((d) => [d.formId, d] as const))(
    "%s uses the standard heading, checkbox and error",
    (_formId, { step }) => {
      usesStandardWording(step);
    },
  );

  it.each(declarationSteps.map((d) => [d.formId, d] as const))(
    "%s has nothing else on the declaration step unless listed",
    (formId, { step }) => {
      holdsNothingElse(formId, step);
    },
  );

  it.each(
    Object.entries(ACKNOWLEDGEMENTS).flatMap(([formId, ids]) =>
      ids.map((fieldId) => [formId, fieldId] as const),
    ),
  )(
    "%s keeps its %s acknowledgement on the declaration step",
    (formId, fieldId) => {
      keepsAcknowledgement(
        declarationSteps.find((d) => d.formId === formId)?.step,
        fieldId,
      );
    },
  );
});

// Each rule fails when broken, on a real recipe and on its v2 definition from
// the recipe converter (#31): no recipe file is v2 yet.
describe("each rule fails when broken, on a v1 recipe and a v2 definition", () => {
  const FIXTURE = "apply-for-food-business-licence";
  const v1Fixture = folder.v1.find(({ formId }) => formId === FIXTURE)!;
  const v2Fixture = {
    ...v1Fixture,
    raw: convertRecipe(serviceContractRecipeSchema.parse(v1Fixture.raw))
      .definition,
  };
  const declarationOf = (recipe: Form) => recipe.steps.find(isDeclaration);

  type V1 = { steps: (Step & { elements: Element[] })[] };
  type Change<T> = (raw: T) => void;
  const cases: {
    rule: string;
    check: (recipe: Form) => void;
    v1: Change<V1>;
    v2: Change<v2.FormDefinition>;
  }[] = [
    {
      rule: "exactly one declaration step",
      check: hasOneDeclarationStep,
      v1: (r) => {
        r.steps = r.steps.filter((s) => s.stepId !== "declaration");
      },
      v2: (d) => {
        d.steps = d.steps.filter((p) => p.role !== "declaration");
      },
    },
    {
      rule: "declaration-confirmed on the declaration step",
      check: (recipe) =>
        expect(declarationConfirmedOffStep(recipe)).toEqual([]),
      v1: (r) => {
        const [declaration] = r.steps.filter((s) => s.stepId === "declaration");
        r.steps[0].elements.push(declaration.elements.shift()!);
      },
      v2: (d) => {
        const declaration = d.steps.find((p) => p.role === "declaration")!;
        (d.steps[0].elements as v2.Element[]).push(
          declaration.elements.shift()!,
        );
      },
    },
    {
      rule: "the standard heading, checkbox and error",
      check: (recipe) => usesStandardWording(declarationOf(recipe)!),
      v1: (r) => {
        r.steps.find((s) => s.stepId === "declaration")!.title = "Declaration";
      },
      v2: (d) => {
        d.steps.find((p) => p.role === "declaration")!.title = "Declaration";
      },
    },
    {
      rule: "nothing else on the declaration step",
      check: (recipe) =>
        holdsNothingElse(recipe.formId, declarationOf(recipe)!),
      v1: (r) =>
        r.steps
          .find((s) => s.stepId === "declaration")!
          .elements.push({
            ref: "components/confirmation",
            overrides: { fieldId: "terms-confirmed" },
          }),
      v2: (d) =>
        d.steps
          .find((p) => p.role === "declaration")!
          .elements.push({
            type: "question",
            ref: "components/confirmation",
            id: "terms-confirmed",
          }),
    },
    {
      rule: "the listed acknowledgement",
      check: (recipe) =>
        keepsAcknowledgement(declarationOf(recipe), "authority-confirmed"),
      v1: (r) => {
        r.steps.find((s) => s.stepId === "declaration")!.elements.pop();
      },
      v2: (d) => {
        d.steps.find((p) => p.role === "declaration")!.elements.pop();
      },
    },
  ];

  const broken = <T>(fixture: RecipeFile, change: Change<T>) => {
    const raw = structuredClone(fixture.raw) as T;
    change(raw);
    return { ...fixture, raw };
  };

  it.each(cases)("$rule", ({ check, v1, v2: change }) => {
    check(v1Form(v1Fixture));
    check(v2Form(v2Fixture));
    expect(() => check(v1Form(broken(v1Fixture, v1)))).toThrow();
    expect(() => check(v2Form(broken(v2Fixture, change)))).toThrow();
  });
});
