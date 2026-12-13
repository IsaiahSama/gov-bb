import { serviceContractRecipeSchema, v2 } from "@govtech-bb/form-types";
import { convertRecipe } from "@govtech-bb/recipe-converter";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import { hydrateForm } from "@/registry/hydrate-form";
import {
  readRecipeFolder,
  v2Pages,
  type RecipeFile,
  type RecipeFolder,
} from "./__fixtures__/recipe-folder";

// `webhook-recipe-guards.ts` checks that a mapping's applicant paths are
// well-formed and name a real *step*, but says so explicitly: field-level
// existence needs registry-ref expansion, which the lint does not do. So a
// typo in the field half of a path — or a bare `components/email` whose
// registry fieldId is not what the recipe assumed — passes every existing gate
// and then sends the case system a blank name, email or phone. The applicant
// path is also dropped from `form_data`, so the answer reaches CaMS nowhere at
// all; nothing goes red. Hydrate every mapped recipe and resolve the paths.
//
// A v2 definition (#97) is mapped by its CaMS processor, which names question
// ids; each is read here as `"pageId.questionId"`, the path its answer has.

interface MappedRecipe {
  formId: string;
  applicantPaths: string[];
  /** `catchmentRouting`'s two paths, when the recipe routes by catchment. */
  routingPaths: string[];
  /** `"stepId.fieldId"` of every coordinate field an address lookup writes. */
  geocodedCoordinateFields: string[];
  /** The `catchmentRouting` parish field, when the recipe routes. */
  parish?: { gated: boolean; required: boolean };
  fieldIdsByStep: Map<string, Set<string>>;
}

function mappedV1Recipe({ raw }: RecipeFile): MappedRecipe | undefined {
  const recipe = serviceContractRecipeSchema.parse(raw);
  const webhook = recipe.processors?.find((p) => p.type === "webhook");
  const mapping =
    webhook?.type === "webhook" ? webhook.config.mapping : undefined;
  if (!mapping) return undefined;

  const { name, email, phone } = mapping.applicant;
  const routing = recipe.catchmentRouting;
  const hydrated = hydrateForm(recipe);
  const parishElement = routing
    ? (hydrated.steps
        .find(
          (step) =>
            step.stepId ===
            routing.parishField.slice(0, routing.parishField.indexOf(".")),
        )
        ?.elements.find(
          (e) =>
            (e as { fieldId?: string }).fieldId ===
            routing.parishField.slice(routing.parishField.indexOf(".") + 1),
        ) as
        | {
            behaviours?: { type: string }[];
            validations?: { required?: { value?: boolean } };
          }
        | undefined)
    : undefined;
  return {
    formId: recipe.formId,
    applicantPaths: [...(Array.isArray(name) ? name : [name]), email, phone],
    routingPaths: routing
      ? [routing.coordinatesField, routing.parishField]
      : [],
    geocodedCoordinateFields: hydrated.steps.flatMap((step) =>
      step.elements
        .map(
          (e) =>
            (e as { geocodeTargets?: { coordinatesFieldId?: string } })
              .geocodeTargets?.coordinatesFieldId,
        )
        .filter((id): id is string => Boolean(id))
        .map((id) => `${step.stepId}.${id}`),
    ),
    parish: routing
      ? {
          gated: (parishElement?.behaviours ?? []).some(
            (b) => b.type === "fieldConditionalOn",
          ),
          required: parishElement?.validations?.required?.value !== false,
        }
      : undefined,
    fieldIdsByStep: new Map(
      hydrated.steps.map((step) => [
        step.stepId,
        new Set(
          step.elements
            .map((e) => (e as { fieldId?: string }).fieldId)
            .filter((id): id is string => Boolean(id)),
        ),
      ]),
    ),
  };
}

function mappedV2Definition({
  formId,
  raw,
}: RecipeFile): MappedRecipe | undefined {
  const definition = v2.formDefinitionSchema.parse(raw);
  const cams = definition.processors?.find((p) => p.type === "cams");
  if (cams?.type !== "cams") return undefined;

  const pages = v2Pages(raw);
  const pageOf = (id: string) =>
    pages.find((page) => page.elements.some((q) => q.fieldId === id));
  const pathOf = (id: string) => `${pageOf(id)?.stepId ?? "(no page)"}.${id}`;
  const { name, email, phone } = cams.config.applicant;
  const routing = cams.config.catchmentRouting;
  const parishPage = routing && pageOf(routing.parish);
  const parish = parishPage?.elements.find(
    (q) => q.fieldId === routing?.parish,
  );
  return {
    formId,
    applicantPaths: [...name, email, phone].map(pathOf),
    routingPaths: routing
      ? [routing.coordinates, routing.parish].map(pathOf)
      : [],
    geocodedCoordinateFields: pages.flatMap((page) =>
      page.elements.flatMap(({ targets }) =>
        targets?.coordinates ? [`${page.stepId}.${targets.coordinates}`] : [],
      ),
    ),
    // A page or question that starts hidden shows only when a rule says.
    parish: routing
      ? {
          gated: !parishPage?.visible || !parish?.visible,
          // No `required` is optional in v2, unlike v1.
          required: parish?.validations.required?.value === true,
        }
      : undefined,
    fieldIdsByStep: new Map(
      pages.map((page) => [
        page.stepId,
        new Set(page.elements.map((q) => q.fieldId)),
      ]),
    ),
  };
}

function mappedRecipes({ v1, v2: definitions }: RecipeFolder): MappedRecipe[] {
  return [
    ...v1.map(mappedV1Recipe),
    ...definitions.map(mappedV2Definition),
  ].filter((recipe): recipe is MappedRecipe => recipe !== undefined);
}

function unresolvedIn(
  recipes: MappedRecipe[],
  pick: (recipe: MappedRecipe) => string[],
): string[] {
  return recipes.flatMap((recipe) =>
    pick(recipe)
      .filter((p) => {
        const dot = p.indexOf(".");
        const fieldIds = recipe.fieldIdsByStep.get(p.slice(0, dot));
        return !fieldIds?.has(p.slice(dot + 1));
      })
      .map((p) => `${recipe.formId}: ${p}`),
  );
}

const routedOf = (recipes: MappedRecipe[]) =>
  recipes.filter((r) => r.routingPaths.length > 0);

const unresolvedApplicants = (recipes: MappedRecipe[]) =>
  unresolvedIn(recipes, (r) => r.applicantPaths);

const unresolvedRouting = (recipes: MappedRecipe[]) =>
  unresolvedIn(routedOf(recipes), (r) => r.routingPaths);

const orphanedCoordinates = (recipes: MappedRecipe[]) =>
  routedOf(recipes)
    .filter((r) => !r.geocodedCoordinateFields.includes(r.routingPaths[0]))
    .map(
      (r) =>
        `${r.formId}: ${r.routingPaths[0]} is written by no address lookup ` +
        `(lookups write: ${r.geocodedCoordinateFields.join(", ") || "nothing"})`,
    );

const gatedParishes = (recipes: MappedRecipe[]) =>
  routedOf(recipes)
    .filter((r) => r.parish?.gated || !r.parish?.required)
    .map((r) => `${r.formId}: ${r.routingPaths[1]}`);

const recipes = mappedRecipes(readRecipeFolder());

it("resolves every mapped webhook's applicant paths to real hydrated fields", () => {
  // A rename that drops the last mapped webhook would otherwise pass vacuously.
  expect(recipes.length).toBeGreaterThan(0);

  expect(unresolvedApplicants(recipes)).toEqual([]);
});

// The same silent failure one step further along: a `catchmentRouting` path
// naming no real field resolves no polyclinic, so the composed per-polyclinic
// programme code falls back to the bare one — a queue the CMS does not have.
// It is runtime-only, and a bare
// registry ref makes it easy to get wrong: `components/parish` with no override
// hydrates to fieldId "parish", not the name the step's siblings suggest.
it("resolves every catchmentRouting path to a real hydrated field", () => {
  expect(routedOf(recipes).length).toBeGreaterThan(0);

  expect(unresolvedRouting(recipes)).toEqual([]);
});

// The coordinate only ever gets written by an address lookup's `geocodeTargets`,
// so the two halves have to name the same field. They are declared in different
// places — a step element and a top-level block — and a mismatch is invisible:
// the routing reads a field nothing populates, falls back to parish, and the
// coordinate precision the block exists for is silently gone. Same coupling
// `apply-for-food-business-licence.spec.ts` guards for its one form.
it("has an address lookup writing each catchmentRouting coordinate field", () => {
  expect(orphanedCoordinates(recipes)).toEqual([]);
});

// The polyclinic name, the CMS programme code and the MDA inbox all come from
// the resolved catchment, and the parish is the only field the citizen is
// guaranteed to be able to answer — the coordinate is written by an address
// lookup, which a free-typed address or a /geocode outage skips. So a routed
// recipe whose parish field is gated behind an answer has a branch that routes
// nowhere: `apply-for-hair-salon-licence` hid it behind the "building" branch,
// and every vehicle-based application landed on "your local polyclinic" with no
// polyclinic to send the MDA copy to.
it("keeps every catchmentRouting parish field unconditional and required", () => {
  expect(routedOf(recipes).length).toBeGreaterThan(0);

  expect(gatedParishes(recipes)).toEqual([]);
});

// Each rule fails when broken, on a real recipe and on its v2 definition from
// the recipe converter (#31): no recipe file is v2 yet.
describe("each rule fails when broken, on a v1 recipe and a v2 definition", () => {
  const v1Fixture = readRecipeFolder().v1.find(
    ({ formId }) => formId === "apply-for-funeral-embalmer-licence",
  )!;
  const v2Fixture: RecipeFile = {
    ...v1Fixture,
    raw: convertRecipe(serviceContractRecipeSchema.parse(v1Fixture.raw))
      .definition,
  };

  type V1 = {
    catchmentRouting: { parishField: string };
    processors: { config: { mapping?: { applicant: { email: string } } } }[];
    steps: {
      stepId: string;
      elements: {
        overrides?: {
          fieldId?: string;
          geocodeTargets?: object;
          validations?: object;
        };
      }[];
    }[];
  };
  type V2 = {
    processors: {
      type: string;
      config: {
        applicant: { email: string };
        catchmentRouting: { parish: string };
      };
    }[];
    steps: {
      id: string;
      elements: {
        id?: string;
        visible?: boolean;
        overrides?: { config?: { targets?: object } };
      }[];
    }[];
  };
  const v1Field = (r: V1, fieldId: string) =>
    r.steps
      .flatMap((s) => s.elements)
      .find((e) => e.overrides?.fieldId === fieldId)!.overrides!;
  const v2Element = (d: V2, id: string) =>
    d.steps.flatMap((p) => p.elements).find((e) => e.id === id)!;
  const cams = (d: V2) => d.processors.find((p) => p.type === "cams")!.config;

  const cases: {
    rule: string;
    problems: (recipes: MappedRecipe[]) => string[];
    // None where v1 has no counterpart.
    v1?: (r: V1) => void;
    v2: (d: V2) => void;
  }[] = [
    {
      rule: "applicant paths resolve",
      problems: unresolvedApplicants,
      v1: (r) => {
        r.processors.find(
          (p) => p.config.mapping,
        )!.config.mapping!.applicant.email = "contact-details.nowhere";
      },
      v2: (d) => {
        cams(d).applicant.email = "nowhere";
      },
    },
    {
      rule: "catchmentRouting paths resolve",
      problems: unresolvedRouting,
      v1: (r) => {
        r.catchmentRouting.parishField = "personal-details.nowhere";
      },
      v2: (d) => {
        cams(d).catchmentRouting.parish = "nowhere";
      },
    },
    {
      rule: "an address lookup writes the coordinate",
      problems: orphanedCoordinates,
      v1: (r) => {
        delete v1Field(r, "address-line-1").geocodeTargets;
      },
      v2: (d) => {
        delete v2Element(d, "address-line-1").overrides!.config;
      },
    },
    {
      rule: "the parish is unconditional",
      problems: gatedParishes,
      v1: (r) => {
        Object.assign(v1Field(r, "home-parish"), {
          behaviours: [
            {
              type: "fieldConditionalOn",
              targetFieldId: "first-name",
              operator: "equal",
              value: "x",
            },
          ],
        });
      },
      v2: (d) => {
        v2Element(d, "home-parish").visible = false;
      },
    },
    {
      rule: "the parish is required",
      problems: gatedParishes,
      v1: (r) => {
        v1Field(r, "home-parish").validations = {
          required: { value: false, error: "Select your parish" },
        };
      },
      v2: (d) => {
        Object.assign(v2Element(d, "home-parish").overrides!, {
          required: { value: false, message: "Select your parish" },
        });
      },
    },
    {
      // A v2 question with no `required` is optional (evaluate-logic.ts).
      // A v1 field without one keeps its component's, so v1 has no case.
      rule: "the parish is required, where none given means optional",
      problems: gatedParishes,
      v2: (d) => {
        const { elements } = d.steps.find((p) =>
          p.elements.some((e) => e.id === "home-parish"),
        )!;
        const parish: Record<string, unknown> = {
          ...REGISTRY_COMPONENTS_V2["components/parish"],
          type: "question",
          id: "home-parish",
        };
        delete parish.required;
        elements.splice(
          elements.findIndex((e) => e.id === "home-parish"),
          1,
          parish as (typeof elements)[number],
        );
      },
    },
  ];

  const broken = <T>(fixture: RecipeFile, change: (raw: T) => void) => {
    const raw = structuredClone(fixture.raw) as T;
    change(raw);
    return { ...fixture, raw };
  };

  it.each(cases)("$rule", ({ problems, v1, v2: change }) => {
    const mapped = (folder: RecipeFolder) => problems(mappedRecipes(folder));
    expect(mapped({ v1: [v1Fixture], v2: [v2Fixture] })).toEqual([]);
    if (v1)
      expect(mapped({ v1: [broken(v1Fixture, v1)], v2: [] })).not.toEqual([]);
    expect(mapped({ v1: [], v2: [broken(v2Fixture, change)] })).not.toEqual([]);
  });
});
