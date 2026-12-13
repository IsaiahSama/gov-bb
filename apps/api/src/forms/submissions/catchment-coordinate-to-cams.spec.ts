import { placeRefs, type PlacedForm } from "@govtech-bb/form-runtime";
import {
  serviceContractRecipeSchema,
  v2,
  type ServiceContractRecipe,
  type WebhookMapping,
} from "@govtech-bb/form-types";
import {
  convertProcessors,
  convertRecipe,
  questionId,
} from "@govtech-bb/recipe-converter";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import {
  readRecipeFolder,
  type RecipeFile,
  type RecipeFolder,
} from "@/forms/form-definitions/__fixtures__/recipe-folder";
import {
  PARISH_ROUTING_POINTS,
  fillParishRoutingCoordinate,
} from "@/catchment/parish-routing-point";
import { hydrateForm } from "@/registry/hydrate-form";
import {
  buildMappedCasePayload,
  camsMapping,
  catchmentRoutingOf,
} from "./processors/webhook-mapping";
import type { SubmissionValues } from "./submissions.types";

/**
 * Every catchment-routed form must send the case-management system a coordinate,
 * whatever the applicant did with the address field. This enumerates the routed
 * recipes off disk rather than listing them, so a new routed form is covered the
 * moment it lands — no per-form test to remember to write.
 *
 * The coordinate reaches the CMS inside `form_data` — there is no dedicated geo
 * field on the payload — so "did the coordinate get sent?" is only answerable at
 * the payload boundary, not at the router. Everything between the fill and the
 * wire can drop it silently:
 *
 *  - the coordinate's step named in the webhook's `mapping.excludeSteps`,
 *  - the coordinate field renamed on one side of `catchmentRouting` only,
 *  - a `groupByStep` change moving where it lands.
 *
 * None of those make routing fail, so nothing else goes red: the polyclinic is
 * still named on the confirmation page and the MDA still gets its email, while
 * the CMS quietly receives an application with no location.
 *
 * The ADDRESS conditions below are every way the coordinate field can arrive.
 * What each one leaves in the submitted values is fixed by
 * `address-lookup-field.tsx` and pinned by its own spec — this spec starts from
 * those shapes and carries them the rest of the way to the wire. A new routed
 * form is held to all of them automatically; adding one here holds every
 * existing form to it.
 *
 * A v2 definition (#97) is held to the same: its routing and case mapping are
 * its CAMS connector's, as paths by key, and a page that repeats or starts
 * hidden is v2's `repeatable` and `stepConditionalOn`.
 */
const folder = readRecipeFolder();

const GEOCODED = "13.0975,-59.6167";
const PARISH = "st-michael";
const PARISH_POINT = PARISH_ROUTING_POINTS[PARISH];

/**
 * What the applicant did with the address field, and what that leaves in the
 * submitted values. Keyed on behaviour, not on implementation, so the table
 * reads as the product requirement it is.
 */
const ADDRESS_CONDITIONS: {
  what: string;
  /** The coordinate field's submitted value; `undefined` = never written. */
  coordinate: string | undefined;
  expected: string;
}[] = [
  {
    // The happy path: `geocodeTargets` wrote both the coordinate and the parish.
    what: "picked a suggestion",
    coordinate: GEOCODED,
    expected: GEOCODED,
  },
  {
    // Picked a suggestion, then edited the address text. The lookup clears the
    // coordinate it wrote (it belongs to an address no longer on screen), so the
    // server fills from the parish — the coordinate must not survive as the old
    // address's, and must not go missing either.
    what: "overwrote the suggestion",
    coordinate: "",
    expected: PARISH_POINT,
  },
  {
    // Typed the address and never picked a suggestion — no match, a /geocode
    // outage, or just typing. Nothing geocoded, so the field was never written.
    // This is the condition that reached the CMS with no coordinate at all.
    what: "typed the address, never picked a suggestion",
    coordinate: undefined,
    expected: PARISH_POINT,
  },
  {
    // Defensive on the shape check in the fill: a whitespace-only value is not a
    // coordinate and must not block the parish fill.
    what: "left a blank coordinate behind",
    coordinate: "   ",
    expected: PARISH_POINT,
  },
  {
    // Same, for a value that is non-empty but unusable to the point-in-polygon.
    // Nothing an applicant can type reaches this field, so a malformed value is
    // a stray — it must be replaced, not forwarded to the CMS as a location.
    what: "left a malformed coordinate behind",
    coordinate: "not-a-coordinate",
    expected: PARISH_POINT,
  },
];

interface RoutedRecipe {
  formId: string;
  mapping: WebhookMapping;
  coordinatesField: string;
  parishField: string;
  /** The parish field the address lookup writing this coordinate populates. */
  lookupParishField?: string;
  /** Step-level behaviours on either routing field's step, by step id. */
  routingStepBehaviours: { stepId: string; types: string[] }[];
}

function routedRecipes({ v1, v2: definitions }: RecipeFolder): RoutedRecipe[] {
  const routed = [
    ...v1.flatMap(routedV1Recipe),
    ...definitions.flatMap(routedV2Definition),
  ];
  // A rename that drops the last routed recipe must fail, not pass vacuously.
  if (routed.length === 0) throw new Error("no catchment-routed recipes found");
  return routed;
}

function routedV1Recipe({ raw }: RecipeFile): RoutedRecipe[] {
  const recipe = serviceContractRecipeSchema.parse(raw);
  const routing = recipe.catchmentRouting;
  if (!routing) return [];

  const webhook = recipe.processors?.find((p) => p.type === "webhook");
  const mapping =
    webhook?.type === "webhook" ? webhook.config.mapping : undefined;
  // The recipe loader refuses to boot a routed recipe with no mapped webhook,
  // so this is unreachable — but skipping silently would make the suite pass
  // vacuously if that ever changed.
  if (!mapping) throw new Error(`${recipe.formId}: routed with no mapping`);

  const hydrated = hydrateForm(recipe);
  const coordinateStepId = routing.coordinatesField.split(".")[0];

  // The address lookup whose `geocodeTargets` writes the routing coordinate —
  // the only thing that ever populates it, so its parish target is the parish
  // the applicant will have answered on the non-geocoded conditions.
  let lookupParishField: string | undefined;
  for (const step of hydrated.steps) {
    for (const element of step.elements) {
      const targets = (
        element as {
          geocodeTargets?: {
            coordinatesFieldId?: string;
            parishFieldId?: string;
          };
        }
      ).geocodeTargets;
      if (!targets?.coordinatesFieldId) continue;
      if (
        `${step.stepId}.${targets.coordinatesFieldId}` !==
        routing.coordinatesField
      ) {
        continue;
      }
      lookupParishField = targets.parishFieldId
        ? `${step.stepId}.${targets.parishFieldId}`
        : undefined;
    }
  }

  const parishStepId = routing.parishField.split(".")[0];
  return [
    {
      formId: recipe.formId,
      mapping,
      coordinatesField: routing.coordinatesField,
      parishField: routing.parishField,
      lookupParishField,
      routingStepBehaviours: [...new Set([coordinateStepId, parishStepId])].map(
        (stepId) => ({
          stepId,
          types: (
            hydrated.steps.find((s) => s.stepId === stepId)?.behaviours ?? []
          ).map((b) => b.type),
        }),
      ),
    },
  ];
}

function routedV2Definition({ formId, raw }: RecipeFile): RoutedRecipe[] {
  const definition = placeRefs(
    v2.formDefinitionSchema.parse(raw),
    REGISTRY_COMPONENTS_V2,
  );
  const routing = catchmentRoutingOf(definition);
  if (!routing) return [];
  const connector = definition.processors?.find((p) => p.type === "cams");
  if (connector?.type !== "cams")
    throw new Error(`${formId}: routed with no CAMS connector`);

  // Each question id's "pageKey.questionKey", the path its answer has.
  const pathOf = new Map(
    definition.steps.flatMap((page) =>
      page.elements.flatMap((q) =>
        q.type === "question"
          ? [[q.id, `${v2.effectiveKey(page)}.${v2.effectiveKey(q)}`] as const]
          : [],
      ),
    ),
  );
  // The address lookup whose targets fill the routing coordinate.
  const lookup = definition.steps
    .flatMap((page) => page.elements)
    .map(
      (q) =>
        (
          q as {
            config?: { targets?: { coordinates?: string; parish?: string } };
          }
        ).config?.targets,
    )
    .find(
      (targets) =>
        targets?.coordinates &&
        pathOf.get(targets.coordinates) === routing.coordinatesField,
    );
  const pageKeyOf = (path: string) => path.split(".")[0];
  return [
    {
      formId,
      mapping: camsMapping(connector.config, definition),
      coordinatesField: routing.coordinatesField,
      parishField: routing.parishField,
      lookupParishField: lookup?.parish && pathOf.get(lookup.parish),
      routingStepBehaviours: definition.steps
        .filter((page) =>
          [routing.coordinatesField, routing.parishField]
            .map(pageKeyOf)
            .includes(v2.effectiveKey(page)),
        )
        .map((page) => ({
          stepId: v2.effectiveKey(page),
          types: [
            ...("repeat" in page && page.repeat ? ["repeatable"] : []),
            ...("visible" in page && page.visible === false
              ? ["stepConditionalOn"]
              : []),
          ],
        })),
    },
  ];
}

/** Where the coordinate should land on the payload, given `groupByStep`. */
function coordinateOnPayload(
  formData: Record<string, unknown>,
  coordinatesField: string,
  groupByStep: boolean,
): unknown {
  const dot = coordinatesField.indexOf(".");
  const stepId = coordinatesField.slice(0, dot);
  const fieldId = coordinatesField.slice(dot + 1);
  if (!groupByStep) return formData[fieldId];
  const group = formData[stepId];
  return group && typeof group === "object"
    ? (group as Record<string, unknown>)[fieldId]
    : undefined;
}

/** `stepId.fieldId` → the step-nested values shape the payload builder reads. */
function valuesWith(entries: Record<string, string>): SubmissionValues {
  const values: SubmissionValues = {};
  for (const [pathStr, value] of Object.entries(entries)) {
    const dot = pathStr.indexOf(".");
    const stepId = pathStr.slice(0, dot);
    const step = (values[stepId] ?? {}) as Record<string, unknown>;
    values[stepId] = { ...step, [pathStr.slice(dot + 1)]: value };
  }
  return values;
}

/** The coordinate one recipe would send the CMS for one address condition. */
function coordinateSentFor(
  recipe: RoutedRecipe,
  coordinate: string | undefined,
): unknown {
  const values = valuesWith({
    [recipe.parishField]: PARISH,
    ...(coordinate !== undefined && { [recipe.coordinatesField]: coordinate }),
  });
  const payload = buildMappedCasePayload({
    mapping: recipe.mapping,
    values: fillParishRoutingCoordinate(values, {
      coordinatesField: recipe.coordinatesField,
      parishField: recipe.parishField,
    }),
    referenceCode: "REF-1",
    submittedAt: "2026-08-28T00:00:00.000Z",
  });
  return coordinateOnPayload(
    payload.form_data,
    recipe.coordinatesField,
    recipe.mapping.groupByStep ?? false,
  );
}

/** Each routed form that sends the wrong coordinate for one condition. */
function wrongCoordinates(
  recipes: RoutedRecipe[],
  { coordinate, expected }: (typeof ADDRESS_CONDITIONS)[number],
): string[] {
  const wrong: string[] = [];
  for (const recipe of recipes) {
    const sent = coordinateSentFor(recipe, coordinate);
    if (sent !== expected) {
      wrong.push(
        `${recipe.formId}: expected ${recipe.coordinatesField} on form_data ` +
          `to be ${JSON.stringify(expected)}, got ${JSON.stringify(sent)}`,
      );
    }
  }
  return wrong;
}

const mismatchedLookups = (recipes: RoutedRecipe[]) =>
  recipes
    .filter((r) => r.lookupParishField !== r.parishField)
    .map(
      (r) =>
        `${r.formId}: lookup writes ${r.lookupParishField ?? "no parish"}, ` +
        `routing reads ${r.parishField}`,
    );

// Neither routing field may sit on a step the citizen can miss or repeat:
//
//  - `repeatable` — both paths are read with a two-level `stepId.fieldId`
//    lookup that refuses an array, so nothing resolves, the fill has nothing
//    to write to, and the coordinate guard rejects EVERY submission.
//  - `stepConditionalOn` — a step the citizen's earlier answer skipped lands
//    in `hiddenStepIds`, and `normalizeForStorage` drops it whole. That branch
//    of the form then has no parish to fill from and is rejected, while the
//    other branch works — the same one-branch-routes-nowhere shape that hid in
//    `apply-for-hair-salon-licence` until #2569, one level up from the field.
//
// Cheaper to catch here than in a live outage.
const FORBIDDEN_STEP_BEHAVIOURS = ["repeatable", "stepConditionalOn"];

const offendingSteps = (recipes: RoutedRecipe[]) =>
  recipes.flatMap((r) =>
    r.routingStepBehaviours.flatMap((step) =>
      step.types
        .filter((type) => FORBIDDEN_STEP_BEHAVIOURS.includes(type))
        .map((type) => `${r.formId}: routing step "${step.stepId}" is ${type}`),
    ),
  );

describe("every catchment-routed form sends the CMS a coordinate", () => {
  it.each(ADDRESS_CONDITIONS)("when the applicant $what", (condition) => {
    expect(wrongCoordinates(routedRecipes(folder), condition)).toEqual([]);
  });

  // Both non-geocoded conditions fill from the parish the ADDRESS LOOKUP writes,
  // because that is the parish the applicant will have on screen. If the lookup
  // populates a different field from the one `catchmentRouting` reads, those two
  // conditions send no coordinate at all — and the geocoded condition still
  // works, so this drifts silently.
  it("points the address lookup's parish target at the field the routing reads", () => {
    expect(mismatchedLookups(routedRecipes(folder))).toEqual([]);
  });

  it("keeps the routing fields on a step every applicant reaches exactly once", () => {
    expect(offendingSteps(routedRecipes(folder))).toEqual([]);
  });
});

// Each rule fails when broken, on a real recipe and on its v2 definition from
// the recipe converter (#31): no recipe file is v2 yet.
describe("each rule fails when broken, on a v1 recipe and a v2 definition", () => {
  const v1Fixture = folder.v1.find(
    ({ formId }) => formId === "apply-for-funeral-embalmer-licence",
  )!;
  const v2Fixture: RecipeFile = {
    ...v1Fixture,
    raw: convertRecipe(serviceContractRecipeSchema.parse(v1Fixture.raw))
      .definition,
  };
  // The routing fields' step or page, on both.
  const ROUTING_STEP = "personal-details";
  // The address lookup's step element or question.
  type Lookup = {
    overrides: {
      geocodeTargets?: { parishFieldId?: string };
      config?: { targets?: { parish?: string } };
    };
  };
  type Raw = {
    processors: {
      type: string;
      config: { mapping?: object; excludeSteps?: string[] };
    }[];
    steps: {
      stepId?: string;
      id?: string;
      visible?: boolean;
      behaviours?: object[];
      elements: Lookup[];
    }[];
  };
  const routingStep = (raw: Raw) =>
    raw.steps.find((s) => (s.stepId ?? s.id) === ROUTING_STEP)!;
  const lookupOf = (raw: Raw) =>
    routingStep(raw).elements.find(
      (e) => e.overrides?.geocodeTargets ?? e.overrides?.config?.targets,
    )!;

  const cases: {
    rule: string;
    problems: (recipes: RoutedRecipe[]) => string[];
    v1: (r: Raw) => void;
    v2: (d: Raw) => void;
  }[] = [
    {
      rule: "the coordinate reaches form_data",
      problems: (recipes) => wrongCoordinates(recipes, ADDRESS_CONDITIONS[0]),
      v1: (r) => {
        const { config } = r.processors.find((p) => p.config.mapping)!;
        Object.assign(config.mapping!, { excludeSteps: [ROUTING_STEP] });
      },
      v2: (d) => {
        d.processors.find((p) => p.type === "cams")!.config.excludeSteps = [
          ROUTING_STEP,
        ];
      },
    },
    {
      rule: "the lookup fills the routing parish",
      problems: mismatchedLookups,
      v1: (r) => {
        lookupOf(r).overrides.geocodeTargets!.parishFieldId = "address-line-2";
      },
      v2: (d) => {
        lookupOf(d).overrides.config!.targets!.parish = "address-line-2";
      },
    },
    {
      rule: "the routing step is reached exactly once",
      problems: offendingSteps,
      v1: (r) => {
        routingStep(r).behaviours = [{ type: "repeatable", min: 1, max: 5 }];
      },
      v2: (d) => {
        routingStep(d).visible = false;
      },
    },
  ];

  const broken = (fixture: RecipeFile, change: (raw: Raw) => void) => {
    const raw = structuredClone(fixture.raw) as Raw;
    change(raw);
    return { ...fixture, raw };
  };

  it.each(cases)("$rule", ({ problems, v1, v2: change }) => {
    const routed = (folder: RecipeFolder) => problems(routedRecipes(folder));
    expect(routed({ v1: [v1Fixture], v2: [v2Fixture] })).toEqual([]);
    expect(routed({ v1: [broken(v1Fixture, v1)], v2: [] })).not.toEqual([]);
    expect(routed({ v1: [], v2: [broken(v2Fixture, change)] })).not.toEqual([]);
  });
});

// A routed recipe's processors as the recipe converter writes them (#263),
// on its pages and questions. Not every routed recipe converts whole yet
// (#264-#266), so the questions are the v1 form's, with the converter's ids.
function convertCams(recipe: ServiceContractRecipe): PlacedForm {
  const ids = hydrateForm(recipe).steps.flatMap(({ stepId, elements }) =>
    elements.map(({ fieldId }) => ({
      stepId,
      fieldId,
      id: questionId(stepId, fieldId),
      key: fieldId,
    })),
  );
  return {
    schemaVersion: 2,
    steps: recipe.steps.map(({ stepId }) => ({
      id: stepId,
      elements: ids
        .filter((entry) => entry.stepId === stepId)
        .map(({ id, key }) => ({ type: "question", id, key })),
    })),
    processors: convertProcessors(recipe, ids),
  } as unknown as PlacedForm;
}

// The address conditions above, for each routed v1 recipe converted to v2
// (#82): the routing is its CAMS connector's, read by question id, and the
// case is built from the connector's mapping. A v2 definition goes through
// the conditions above as it is.
describe("every catchment-routed form sends the CMS a coordinate, v2", () => {
  function routedDefinitions() {
    const routed = [];
    for (const { raw } of folder.v1) {
      const recipe = serviceContractRecipeSchema.parse(raw);
      if (recipe.catchmentRouting)
        routed.push({ formId: recipe.formId, definition: convertCams(recipe) });
    }
    if (routed.length === 0)
      throw new Error("no catchment-routed recipes found");
    return routed;
  }

  it.each(ADDRESS_CONDITIONS)(
    "when the applicant $what",
    ({ coordinate, expected }) => {
      const wrong: string[] = [];

      for (const { formId, definition } of routedDefinitions()) {
        const routing = catchmentRoutingOf(definition);
        const connector = definition.processors?.find((p) => p.type === "cams");
        if (!routing || connector?.type !== "cams")
          throw new Error(`${formId}: converts with no routed connector`);
        const values = valuesWith({
          [routing.parishField]: PARISH,
          ...(coordinate !== undefined && {
            [routing.coordinatesField]: coordinate,
          }),
        });
        const payload = buildMappedCasePayload({
          mapping: camsMapping(connector.config, definition),
          values: fillParishRoutingCoordinate(values, routing),
          referenceCode: "REF-1",
          submittedAt: "2026-08-28T00:00:00.000Z",
        });
        const sent = coordinateOnPayload(
          payload.form_data,
          routing.coordinatesField,
          connector.config.groupByStep ?? false,
        );
        if (sent !== expected)
          wrong.push(
            `${formId}: expected ${routing.coordinatesField} on form_data ` +
              `to be ${JSON.stringify(expected)}, got ${JSON.stringify(sent)}`,
          );
      }

      expect(wrong).toEqual([]);
    },
  );
});
