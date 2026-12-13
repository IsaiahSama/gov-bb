import { afterEach, describe, expect, it, beforeAll, vi } from "vitest";
import { Logger } from "@nestjs/common";
import { POLYCLINIC_CONTACTS } from "@govtech-bb/form-conditions";
import { placeRefs, type PlacedForm } from "@govtech-bb/form-runtime";
import {
  serviceContractRecipeSchema,
  v2,
  type ServiceContractRecipe,
} from "@govtech-bb/form-types";
import {
  convertProcessors,
  convertRecipe,
  questionId,
} from "@govtech-bb/recipe-converter";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import { hydrateForm } from "@/registry/hydrate-form";
import {
  readRecipeFolder,
  type RecipeFile,
  type RecipeFolder,
} from "@/forms/form-definitions/__fixtures__/recipe-folder";
import { writeAnswer } from "@/forms/submissions/answers";
import {
  catchmentRoutingOf,
  programmeCodeFromProcessors,
  readPath,
} from "@/forms/submissions/processors/webhook-mapping";
import { CatchmentRoutingService } from "./catchment-routing.service";
import { CatchmentGeometryService } from "./catchment-geometry.service";
import {
  CATCHMENT_CONTACT,
  CATCHMENT_SUFFIX,
  PARISH_DEFAULTS,
  SERVING_CATCHMENT,
} from "./polyclinic-routing";

const PERMIT_FORM = "apply-for-temporary-restaurant-permit";
const PERMIT_CODE = "TEMP_RESTAURANT_PERMIT";
const OFFICER_FORM = "request-an-environmental-health-officer";
const OFFICER_CODE = "ENV_HEALTH_OFFICER";

describe("CatchmentRoutingService", () => {
  let svc: CatchmentRoutingService;
  beforeAll(() => {
    svc = new CatchmentRoutingService(new CatchmentGeometryService());
    svc.onModuleInit();
  });

  it("resolves a coordinate inside the Sir Winston Scott catchment", () => {
    // "lat,lon" — centroid of the Sir Winston Scott outer ring, confirmed
    // in-polygon (and not in any other catchment) via a throwaway script.
    const r = svc.resolve({
      formId: PERMIT_FORM,
      programmeCode: PERMIT_CODE,
      coordinates: "13.0901,-59.5861",
    });
    expect(r?.polyclinic).toBe("Sir Winston Scott Polyclinic");
    expect(r?.programmeCode).toBe("TEMP_RESTAURANT_PERMIT_WINSTON_SCOTT");
  });

  it("resolves a coordinate inside the MultiPolygon (Maurice Byer) catchment", () => {
    // Centroid of the larger Maurice Byer outer ring (the second polygon in
    // the MultiPolygon), confirmed in-polygon via a throwaway script.
    const r = svc.resolve({
      formId: PERMIT_FORM,
      programmeCode: PERMIT_CODE,
      coordinates: "13.2716,-59.6044",
    });
    expect(r?.polyclinic).toBe("Maurice Byer Polyclinic");
  });

  it("falls back to parish when coordinates are absent", () => {
    const r = svc.resolve({
      formId: PERMIT_FORM,
      programmeCode: PERMIT_CODE,
      parish: "christ-church",
    });
    expect(r?.polyclinic).toBe("Randal Phillips Polyclinic");
  });

  it("falls back to parish when coordinates land outside every catchment (sea)", () => {
    const r = svc.resolve({
      formId: PERMIT_FORM,
      programmeCode: PERMIT_CODE,
      coordinates: "13.5,-60.5",
      parish: "st-michael",
    });
    expect(r?.polyclinic).toBe("Sir Winston Scott Polyclinic");
  });

  it("treats a lon,lat mix-up as offshore and uses the parish", () => {
    // Correct order for the WSS point is 13.0901,-59.5861; reversed lands in the sea.
    const r = svc.resolve({
      formId: PERMIT_FORM,
      programmeCode: PERMIT_CODE,
      coordinates: "-59.5861,13.0901",
      parish: "st-thomas",
    });
    expect(r?.polyclinic).toBe("Eunice Gibson Polyclinic");
  });

  it("returns null when neither coordinates nor a known parish resolve", () => {
    expect(
      svc.resolve({ formId: PERMIT_FORM, programmeCode: PERMIT_CODE }),
    ).toBeNull();
    expect(
      svc.resolve({
        formId: PERMIT_FORM,
        programmeCode: PERMIT_CODE,
        parish: "not-a-parish",
      }),
    ).toBeNull();
  });

  it("names St. Philip, not Frederick Miller, for a coordinate in the Frederick Miller catchment", () => {
    // Centroid of the Frederick Miller outer ring, confirmed in-polygon via a
    // throwaway script. Frederick Miller has no Environmental Health
    // Department of its own, so the whole resolution — the name the
    // confirmation page and email show, the code, and the inbox — is
    // St. Philip's.
    const r = svc.resolve({
      formId: PERMIT_FORM,
      programmeCode: PERMIT_CODE,
      coordinates: "13.1323,-59.5626",
    });
    expect(r?.polyclinic).toBe("St. Philip Polyclinic");
    expect(r?.programmeCode).toBe("TEMP_RESTAURANT_PERMIT_ST_PHILIP");
  });

  it("falls back to parish when the coordinate string is malformed (wrong part count)", () => {
    expect(
      svc.resolve({
        formId: PERMIT_FORM,
        programmeCode: PERMIT_CODE,
        coordinates: "13.1",
        parish: "st-michael",
      })?.polyclinic,
    ).toBe("Sir Winston Scott Polyclinic");
    expect(
      svc.resolve({
        formId: PERMIT_FORM,
        programmeCode: PERMIT_CODE,
        coordinates: "1,2,3",
        parish: "st-michael",
      })?.polyclinic,
    ).toBe("Sir Winston Scott Polyclinic");
  });

  it("falls back to parish when the coordinate string is non-numeric", () => {
    const r = svc.resolve({
      formId: PERMIT_FORM,
      programmeCode: PERMIT_CODE,
      coordinates: "north,west",
      parish: "st-thomas",
    });
    expect(r?.polyclinic).toBe("Eunice Gibson Polyclinic");
  });

  it("resolves the officer-request formId to its matching ENV_HEALTH_OFFICER_* code for the same coordinate (regression: permit routing unchanged, per-form codes differ)", () => {
    const permit = svc.resolve({
      formId: PERMIT_FORM,
      programmeCode: PERMIT_CODE,
      coordinates: "13.0901,-59.5861",
    });
    const officer = svc.resolve({
      formId: OFFICER_FORM,
      programmeCode: OFFICER_CODE,
      coordinates: "13.0901,-59.5861",
    });
    expect(permit?.polyclinic).toBe("Sir Winston Scott Polyclinic");
    expect(permit?.programmeCode).toBe("TEMP_RESTAURANT_PERMIT_WINSTON_SCOTT");
    expect(officer?.polyclinic).toBe("Sir Winston Scott Polyclinic");
    expect(officer?.programmeCode).toBe("ENV_HEALTH_OFFICER_WINSTON_SCOTT");
  });

  it("resolves Frederick Miller to each form's own St. Philip code — no per-form asymmetry", () => {
    // Same coordinate as the Frederick Miller test above, confirmed in-polygon
    // there. Frederick Miller has no Environmental Health Department of its
    // own, so both forms fall to their own St. Philip queue.
    const officer = svc.resolve({
      formId: OFFICER_FORM,
      programmeCode: OFFICER_CODE,
      coordinates: "13.1323,-59.5626",
    });
    expect(officer?.polyclinic).toBe("St. Philip Polyclinic");
    expect(officer?.programmeCode).toBe("ENV_HEALTH_OFFICER_ST_PHILIP");

    const permit = svc.resolve({
      formId: PERMIT_FORM,
      programmeCode: PERMIT_CODE,
      coordinates: "13.1323,-59.5626",
    });
    expect(permit?.polyclinic).toBe("St. Philip Polyclinic");
    expect(permit?.programmeCode).toBe("TEMP_RESTAURANT_PERMIT_ST_PHILIP");

    // The parish fallback for st-philip lands on the same resolution, so a
    // geocode outage and a coordinate hit cannot name different polyclinics.
    const byParish = svc.resolve({
      formId: PERMIT_FORM,
      programmeCode: PERMIT_CODE,
      parish: "st-philip",
    });
    expect(byParish).toEqual(permit);
  });

  it("returns null and logs an error when the recipe supplies no programme code", () => {
    // A recipe with `catchmentRouting` but no mapped webhook. The loader
    // refuses such a recipe at boot, so this is the guard behind that.
    const errorSpy = vi
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);
    const r = svc.resolve({
      formId: "not-a-real-form",
      coordinates: "13.0901,-59.5861",
    });
    expect(r).toBeNull();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("not-a-real-form"),
    );
    errorSpy.mockRestore();
  });

  it("composes a code for an unlisted form from its own programme code — a new catchment-routed form costs nothing here", () => {
    const r = svc.resolve({
      formId: "some-future-form",
      programmeCode: "FUTURE_THING",
      coordinates: "13.0901,-59.5861",
    });
    expect(r?.programmeCode).toBe("FUTURE_THING_WINSTON_SCOTT");
  });

  // One coordinate inside each serving catchment and inside no other.
  const POINT_IN: Record<string, string> = {
    "Branford Taitt Polyclinic": "13.1377,-59.6259",
    "David Thompson Health & Social Services Complex": "13.1855,-59.5038",
    "Eunice Gibson Polyclinic": "13.1781,-59.5924",
    "Maurice Byer Polyclinic": "13.2716,-59.6044",
    "Randal Phillips Polyclinic": "13.0658,-59.5282",
    "Sir Winston Scott Polyclinic": "13.0901,-59.5861",
    "St. Philip Polyclinic": "13.1478,-59.4424",
  };

  describe("servingPolyclinicAt", () => {
    it("names the polyclinic a point is routed to", () => {
      expect(svc.servingPolyclinicAt(13.0901, -59.5861)).toBe(
        "Sir Winston Scott Polyclinic",
      );
    });

    it("names the serving polyclinic, not the catchment's own name", () => {
      // Frederick Miller's catchment is served by St. Philip.
      expect(svc.servingPolyclinicAt(13.1323, -59.5626)).toBe(
        "St. Philip Polyclinic",
      );
    });

    it("returns null for a point in no catchment (the sea)", () => {
      expect(svc.servingPolyclinicAt(13.1, -59.8)).toBeNull();
    });
  });

  it("resolves a {polyclinicContact} line for every serving catchment", () => {
    // Every clinic the router can name must have a contact line, and that line
    // must *name that same clinic* — the confirmation body must never pair one
    // clinic's name with another's contact details (#254). The line is taken
    // from the shared `POLYCLINIC_CONTACTS`, which also derives the
    // all-clinics fallback, so the two can't carry different digits; what this
    // pins is that the key the router resolves by agrees with the row's text.
    for (const clinic of Object.keys(POINT_IN)) {
      const r = svc.resolve({
        formId: PERMIT_FORM,
        programmeCode: PERMIT_CODE,
        coordinates: POINT_IN[clinic],
      });
      expect(r?.polyclinic, clinic).toBe(clinic);
      expect(r?.polyclinicContact, clinic).toBe(POLYCLINIC_CONTACTS[clinic]);
      expect(r?.polyclinicContact, clinic).toMatch(
        new RegExp(`^${clinic.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} - `),
      );
    }

    // And POINT_IN covers the whole table — a new serving catchment must be
    // added here rather than silently skipping this check.
    expect(Object.keys(POINT_IN).sort()).toEqual(
      Object.keys(POLYCLINIC_CONTACTS).sort(),
    );
  });

  it("resolves the contact line for the clinic a coordinate actually hits", () => {
    const r = svc.resolve({
      formId: PERMIT_FORM,
      programmeCode: PERMIT_CODE,
      coordinates: POINT_IN["Maurice Byer Polyclinic"],
    });
    expect(r?.polyclinic).toBe("Maurice Byer Polyclinic");
    expect(r?.polyclinicContact).toBe(
      "Maurice Byer Polyclinic - [(246) 536-3214](tel:+12465363214), [MBPC.apps@health.gov.bb](mailto:MBPC.apps@health.gov.bb)",
    );
  });

  it("uses St. Philip's contact line for a Frederick Miller coordinate (redirect applied to contact too)", () => {
    // Frederick Miller has no Environmental Health Department; the whole
    // resolution — name, code, inbox and now the contact line — is St. Philip's.
    const r = svc.resolve({
      formId: PERMIT_FORM,
      programmeCode: PERMIT_CODE,
      coordinates: "13.1323,-59.5626",
    });
    expect(r?.polyclinic).toBe("St. Philip Polyclinic");
    expect(r?.polyclinicContact).toBe(
      "St. Philip Polyclinic - [(246) 536-4240](tel:+12465364240), [StPhilipEHD@health.gov.bb](mailto:StPhilipEHD@health.gov.bb)",
    );
  });
});

// The refactor's non-negotiable guard (#2329): every programme code the
// 28-entry `PROGRAMME_CODES_BY_FORM` table used to hold, byte-identical, now
// produced by composing each recipe's own webhook `mapping.programmeCode` with
// the shared catchment suffix. These route real cases to real CMS queues — a
// diff here is a misrouted submission, not a failing test.
//
// The recipe programme codes are read from the real recipe files rather than
// restated, so editing a recipe's `mapping.programmeCode` without a
// corresponding CMS rename fails here too.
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

describe("programme codes are unchanged by composition (golden)", () => {
  // v1 recipes and v2 definitions alike (#97).
  const folder = readRecipeFolder();
  const fileOf = (formId: string) =>
    [...folder.v1, ...folder.v2].find((file) => file.formId === formId)!;

  // One coordinate inside each serving catchment and inside no other,
  // confirmed against the GeoJSON via a throwaway script. Branford Taitt has
  // no parish default, so a coordinate is the only way to reach it.
  const POINT_IN: Record<string, string> = {
    "Branford Taitt Polyclinic": "13.1377,-59.6259",
    "David Thompson Health & Social Services Complex": "13.1855,-59.5038",
    "Eunice Gibson Polyclinic": "13.1781,-59.5924",
    "Maurice Byer Polyclinic": "13.2716,-59.6044",
    "Randal Phillips Polyclinic": "13.0658,-59.5282",
    "Sir Winston Scott Polyclinic": "13.0901,-59.5861",
    "St. Philip Polyclinic": "13.1478,-59.4424",
  };

  const EXPECTED: Record<string, Record<string, string>> = {
    "apply-for-temporary-restaurant-permit": {
      "Branford Taitt Polyclinic": "TEMP_RESTAURANT_PERMIT_BRANFORD_TAITT",
      "David Thompson Health & Social Services Complex":
        "TEMP_RESTAURANT_PERMIT_DAVID_THOMPSON",
      "Eunice Gibson Polyclinic": "TEMP_RESTAURANT_PERMIT_EUNICE_GIBSON",
      "Maurice Byer Polyclinic": "TEMP_RESTAURANT_PERMIT_MAURICE_BYER",
      "Randal Phillips Polyclinic": "TEMP_RESTAURANT_PERMIT_RANDAL_PHILLIPS",
      "Sir Winston Scott Polyclinic": "TEMP_RESTAURANT_PERMIT_WINSTON_SCOTT",
      "St. Philip Polyclinic": "TEMP_RESTAURANT_PERMIT_ST_PHILIP",
    },
    "apply-for-restaurant-licence": {
      "Branford Taitt Polyclinic": "RESTAURANT_LICENCE_BRANFORD_TAITT",
      "David Thompson Health & Social Services Complex":
        "RESTAURANT_LICENCE_DAVID_THOMPSON",
      "Eunice Gibson Polyclinic": "RESTAURANT_LICENCE_EUNICE_GIBSON",
      "Maurice Byer Polyclinic": "RESTAURANT_LICENCE_MAURICE_BYER",
      "Randal Phillips Polyclinic": "RESTAURANT_LICENCE_RANDAL_PHILLIPS",
      "Sir Winston Scott Polyclinic": "RESTAURANT_LICENCE_WINSTON_SCOTT",
      "St. Philip Polyclinic": "RESTAURANT_LICENCE_ST_PHILIP",
    },
    "request-an-environmental-health-officer": {
      "Branford Taitt Polyclinic": "ENV_HEALTH_OFFICER_BRANFORD_TAITT",
      "David Thompson Health & Social Services Complex":
        "ENV_HEALTH_OFFICER_DAVID_THOMPSON",
      "Eunice Gibson Polyclinic": "ENV_HEALTH_OFFICER_EUNICE_GIBSON",
      "Maurice Byer Polyclinic": "ENV_HEALTH_OFFICER_MAURICE_BYER",
      "Randal Phillips Polyclinic": "ENV_HEALTH_OFFICER_RANDAL_PHILLIPS",
      "Sir Winston Scott Polyclinic": "ENV_HEALTH_OFFICER_WINSTON_SCOTT",
      "St. Philip Polyclinic": "ENV_HEALTH_OFFICER_ST_PHILIP",
    },
    "apply-for-food-business-licence": {
      "Branford Taitt Polyclinic": "FOOD_BUSINESS_LICENCE_BRANFORD_TAITT",
      "David Thompson Health & Social Services Complex":
        "FOOD_BUSINESS_LICENCE_DAVID_THOMPSON",
      "Eunice Gibson Polyclinic": "FOOD_BUSINESS_LICENCE_EUNICE_GIBSON",
      "Maurice Byer Polyclinic": "FOOD_BUSINESS_LICENCE_MAURICE_BYER",
      "Randal Phillips Polyclinic": "FOOD_BUSINESS_LICENCE_RANDAL_PHILLIPS",
      "Sir Winston Scott Polyclinic": "FOOD_BUSINESS_LICENCE_WINSTON_SCOTT",
      "St. Philip Polyclinic": "FOOD_BUSINESS_LICENCE_ST_PHILIP",
    },
    "apply-for-hotel-licence": {
      "Branford Taitt Polyclinic": "HOTEL_LICENCE_BRANFORD_TAITT",
      "David Thompson Health & Social Services Complex":
        "HOTEL_LICENCE_DAVID_THOMPSON",
      "Eunice Gibson Polyclinic": "HOTEL_LICENCE_EUNICE_GIBSON",
      "Maurice Byer Polyclinic": "HOTEL_LICENCE_MAURICE_BYER",
      "Randal Phillips Polyclinic": "HOTEL_LICENCE_RANDAL_PHILLIPS",
      "Sir Winston Scott Polyclinic": "HOTEL_LICENCE_WINSTON_SCOTT",
      "St. Philip Polyclinic": "HOTEL_LICENCE_ST_PHILIP",
    },
    "apply-for-hair-salon-licence": {
      "Branford Taitt Polyclinic": "HAIR_SALON_LICENCE_BRANFORD_TAITT",
      "David Thompson Health & Social Services Complex":
        "HAIR_SALON_LICENCE_DAVID_THOMPSON",
      "Eunice Gibson Polyclinic": "HAIR_SALON_LICENCE_EUNICE_GIBSON",
      "Maurice Byer Polyclinic": "HAIR_SALON_LICENCE_MAURICE_BYER",
      "Randal Phillips Polyclinic": "HAIR_SALON_LICENCE_RANDAL_PHILLIPS",
      "Sir Winston Scott Polyclinic": "HAIR_SALON_LICENCE_WINSTON_SCOTT",
      "St. Philip Polyclinic": "HAIR_SALON_LICENCE_ST_PHILIP",
    },
    "apply-for-hairdresser-licence": {
      "Branford Taitt Polyclinic": "HAIRDRESSER_LICENCE_BRANFORD_TAITT",
      "David Thompson Health & Social Services Complex":
        "HAIRDRESSER_LICENCE_DAVID_THOMPSON",
      "Eunice Gibson Polyclinic": "HAIRDRESSER_LICENCE_EUNICE_GIBSON",
      "Maurice Byer Polyclinic": "HAIRDRESSER_LICENCE_MAURICE_BYER",
      "Randal Phillips Polyclinic": "HAIRDRESSER_LICENCE_RANDAL_PHILLIPS",
      "Sir Winston Scott Polyclinic": "HAIRDRESSER_LICENCE_WINSTON_SCOTT",
      "St. Philip Polyclinic": "HAIRDRESSER_LICENCE_ST_PHILIP",
    },
    "apply-for-swimming-pool-licence": {
      "Branford Taitt Polyclinic": "SWIMMING_POOL_LICENCE_BRANFORD_TAITT",
      "David Thompson Health & Social Services Complex":
        "SWIMMING_POOL_LICENCE_DAVID_THOMPSON",
      "Eunice Gibson Polyclinic": "SWIMMING_POOL_LICENCE_EUNICE_GIBSON",
      "Maurice Byer Polyclinic": "SWIMMING_POOL_LICENCE_MAURICE_BYER",
      "Randal Phillips Polyclinic": "SWIMMING_POOL_LICENCE_RANDAL_PHILLIPS",
      "Sir Winston Scott Polyclinic": "SWIMMING_POOL_LICENCE_WINSTON_SCOTT",
      "St. Philip Polyclinic": "SWIMMING_POOL_LICENCE_ST_PHILIP",
    },
    "apply-for-funeral-establishment-licence": {
      "Branford Taitt Polyclinic":
        "FUNERAL_ESTABLISHMENT_LICENCE_BRANFORD_TAITT",
      "David Thompson Health & Social Services Complex":
        "FUNERAL_ESTABLISHMENT_LICENCE_DAVID_THOMPSON",
      "Eunice Gibson Polyclinic": "FUNERAL_ESTABLISHMENT_LICENCE_EUNICE_GIBSON",
      "Maurice Byer Polyclinic": "FUNERAL_ESTABLISHMENT_LICENCE_MAURICE_BYER",
      "Randal Phillips Polyclinic":
        "FUNERAL_ESTABLISHMENT_LICENCE_RANDAL_PHILLIPS",
      "Sir Winston Scott Polyclinic":
        "FUNERAL_ESTABLISHMENT_LICENCE_WINSTON_SCOTT",
      "St. Philip Polyclinic": "FUNERAL_ESTABLISHMENT_LICENCE_ST_PHILIP",
    },
    "apply-for-funeral-director-licence": {
      "Branford Taitt Polyclinic": "FUNERAL_DIRECTOR_LICENCE_BRANFORD_TAITT",
      "David Thompson Health & Social Services Complex":
        "FUNERAL_DIRECTOR_LICENCE_DAVID_THOMPSON",
      "Eunice Gibson Polyclinic": "FUNERAL_DIRECTOR_LICENCE_EUNICE_GIBSON",
      "Maurice Byer Polyclinic": "FUNERAL_DIRECTOR_LICENCE_MAURICE_BYER",
      "Randal Phillips Polyclinic": "FUNERAL_DIRECTOR_LICENCE_RANDAL_PHILLIPS",
      "Sir Winston Scott Polyclinic": "FUNERAL_DIRECTOR_LICENCE_WINSTON_SCOTT",
      "St. Philip Polyclinic": "FUNERAL_DIRECTOR_LICENCE_ST_PHILIP",
    },
    "apply-for-funeral-embalmer-licence": {
      "Branford Taitt Polyclinic": "FUNERAL_EMBALMER_LICENCE_BRANFORD_TAITT",
      "David Thompson Health & Social Services Complex":
        "FUNERAL_EMBALMER_LICENCE_DAVID_THOMPSON",
      "Eunice Gibson Polyclinic": "FUNERAL_EMBALMER_LICENCE_EUNICE_GIBSON",
      "Maurice Byer Polyclinic": "FUNERAL_EMBALMER_LICENCE_MAURICE_BYER",
      "Randal Phillips Polyclinic": "FUNERAL_EMBALMER_LICENCE_RANDAL_PHILLIPS",
      "Sir Winston Scott Polyclinic": "FUNERAL_EMBALMER_LICENCE_WINSTON_SCOTT",
      "St. Philip Polyclinic": "FUNERAL_EMBALMER_LICENCE_ST_PHILIP",
    },
    "apply-for-offensive-matter-licence": {
      "Branford Taitt Polyclinic": "OFFENSIVE_MATTER_LICENCE_BRANFORD_TAITT",
      "David Thompson Health & Social Services Complex":
        "OFFENSIVE_MATTER_LICENCE_DAVID_THOMPSON",
      "Eunice Gibson Polyclinic": "OFFENSIVE_MATTER_LICENCE_EUNICE_GIBSON",
      "Maurice Byer Polyclinic": "OFFENSIVE_MATTER_LICENCE_MAURICE_BYER",
      "Randal Phillips Polyclinic": "OFFENSIVE_MATTER_LICENCE_RANDAL_PHILLIPS",
      "Sir Winston Scott Polyclinic": "OFFENSIVE_MATTER_LICENCE_WINSTON_SCOTT",
      "St. Philip Polyclinic": "OFFENSIVE_MATTER_LICENCE_ST_PHILIP",
    },
    "apply-for-offensive-waste-licence": {
      "Branford Taitt Polyclinic": "OFFENSIVE_WASTE_LICENCE_BRANFORD_TAITT",
      "David Thompson Health & Social Services Complex":
        "OFFENSIVE_WASTE_LICENCE_DAVID_THOMPSON",
      "Eunice Gibson Polyclinic": "OFFENSIVE_WASTE_LICENCE_EUNICE_GIBSON",
      "Maurice Byer Polyclinic": "OFFENSIVE_WASTE_LICENCE_MAURICE_BYER",
      "Randal Phillips Polyclinic": "OFFENSIVE_WASTE_LICENCE_RANDAL_PHILLIPS",
      "Sir Winston Scott Polyclinic": "OFFENSIVE_WASTE_LICENCE_WINSTON_SCOTT",
      "St. Philip Polyclinic": "OFFENSIVE_WASTE_LICENCE_ST_PHILIP",
    },
    "apply-for-lodging-barracks-licence": {
      "Branford Taitt Polyclinic": "LODGING_BARRACKS_LICENCE_BRANFORD_TAITT",
      "David Thompson Health & Social Services Complex":
        "LODGING_BARRACKS_LICENCE_DAVID_THOMPSON",
      "Eunice Gibson Polyclinic": "LODGING_BARRACKS_LICENCE_EUNICE_GIBSON",
      "Maurice Byer Polyclinic": "LODGING_BARRACKS_LICENCE_MAURICE_BYER",
      "Randal Phillips Polyclinic": "LODGING_BARRACKS_LICENCE_RANDAL_PHILLIPS",
      "Sir Winston Scott Polyclinic": "LODGING_BARRACKS_LICENCE_WINSTON_SCOTT",
      "St. Philip Polyclinic": "LODGING_BARRACKS_LICENCE_ST_PHILIP",
    },
  };

  type Raw = {
    catchmentRouting?: unknown;
    processors?: { type: string; config?: { catchmentRouting?: unknown } }[];
  };

  /**
   * The form's own programme code, read off the real file: a v1 recipe's
   * webhook `mapping.programmeCode`, a v2 definition's CaMS connector's.
   */
  function recipeProgrammeCode({ formId, raw }: RecipeFile): string {
    const code = programmeCodeFromProcessors((raw as Raw).processors ?? []);
    if (!code) throw new Error(`${formId} has no programme code`);
    return code;
  }

  /** A v2 definition's refs placed, or a v1 recipe converted to v2 (#82). */
  function placedForm({ raw }: RecipeFile): PlacedForm {
    return v2.formSchemaVersion(raw) === 2
      ? placeRefs(v2.formDefinitionSchema.parse(raw), REGISTRY_COMPONENTS_V2)
      : convertCams(serviceContractRecipeSchema.parse(raw));
  }

  /** The forms that route by catchment, v1 or v2. */
  const routedFormIds = ({ v1, v2: definitions }: RecipeFolder) => [
    ...v1
      .filter(({ raw }) => (raw as Raw).catchmentRouting !== undefined)
      .map(({ formId }) => formId),
    ...definitions
      .filter(({ raw }) =>
        (raw as Raw).processors?.some(
          (p) => p.type === "cams" && p.config?.catchmentRouting,
        ),
      )
      .map(({ formId }) => formId),
  ];

  const svc = new CatchmentRoutingService(new CatchmentGeometryService());
  svc.onModuleInit();

  const resolveFromFile = (file: RecipeFile, catchment: string) =>
    svc.resolve({
      formId: file.formId,
      programmeCode: recipeProgrammeCode(file),
      coordinates: POINT_IN[catchment],
    });

  // Through the v2 CAMS connector's base code and routing, as submit runs it.
  function resolvePlaced(file: RecipeFile, catchment: string) {
    const definition = placedForm(file);
    const routing = catchmentRoutingOf(definition);
    if (!routing) throw new Error(`${file.formId} converts with no routing`);
    const values = writeAnswer(
      {},
      routing.coordinatesField,
      POINT_IN[catchment],
    );
    return svc.resolve({
      formId: file.formId,
      programmeCode: programmeCodeFromProcessors(definition.processors ?? []),
      coordinates: readPath(values, routing.coordinatesField) ?? undefined,
    });
  }

  for (const [formId, byCatchment] of Object.entries(EXPECTED)) {
    for (const [catchment, expected] of Object.entries(byCatchment)) {
      it(`${formId} / ${catchment} → ${expected}`, () => {
        const r = resolveFromFile(fileOf(formId), catchment);
        expect(r?.polyclinic).toBe(catchment);
        expect(r?.programmeCode).toBe(expected);
      });
    }
  }

  // The same table for each form as v2 (#82): each CAMS connector's base
  // code and routing compose the same codes. A v1 recipe is converted first.
  // Submit's wiring is submissions.service.v2.spec.ts's.
  for (const [formId, byCatchment] of Object.entries(EXPECTED)) {
    for (const [catchment, expected] of Object.entries(byCatchment)) {
      it(`v2: ${formId} / ${catchment} → ${expected}`, () => {
        const r = resolvePlaced(fileOf(formId), catchment);
        expect(r?.polyclinic).toBe(catchment);
        expect(r?.programmeCode).toBe(expected);
      });
    }
  }

  it("every catchment-routed recipe is covered by the table above", () => {
    expect(routedFormIds(folder).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  // Each rule fails when broken, on a real recipe and on its v2 definition
  // from the recipe converter (#31): no recipe file is v2 yet.
  describe("each rule fails when broken, on a v1 recipe and a v2 definition", () => {
    const FIXTURE = "apply-for-funeral-embalmer-licence";
    const CATCHMENT = "St. Philip Polyclinic";
    const v1Fixture = fileOf(FIXTURE);
    const v2Fixture: RecipeFile = {
      ...v1Fixture,
      raw: convertRecipe(serviceContractRecipeSchema.parse(v1Fixture.raw))
        .definition,
    };
    type Processors = {
      processors: {
        type: string;
        config: {
          programmeCode?: string;
          mapping?: { programmeCode: string };
          catchmentRouting?: unknown;
        };
      }[];
      catchmentRouting?: unknown;
    };
    const broken = (fixture: RecipeFile, change: (raw: Processors) => void) => {
      const raw = structuredClone(fixture.raw) as Processors;
      change(raw);
      return { ...fixture, raw };
    };
    const renameCode = (raw: Processors) => {
      for (const { config } of raw.processors) {
        if (config.mapping) config.mapping.programmeCode = "RENAMED";
        if (config.programmeCode) config.programmeCode = "RENAMED";
      }
    };
    const dropRouting = (raw: Processors) => {
      delete raw.catchmentRouting;
      for (const { config } of raw.processors) delete config.catchmentRouting;
    };
    const expected = EXPECTED[FIXTURE][CATCHMENT];

    it("the composed code follows the form's own programme code", () => {
      expect(resolveFromFile(v1Fixture, CATCHMENT)?.programmeCode).toBe(
        expected,
      );
      expect(resolveFromFile(v2Fixture, CATCHMENT)?.programmeCode).toBe(
        expected,
      );
      expect(resolvePlaced(v2Fixture, CATCHMENT)?.programmeCode).toBe(expected);
      for (const renamed of [
        broken(v1Fixture, renameCode),
        broken(v2Fixture, renameCode),
      ]) {
        expect(resolveFromFile(renamed, CATCHMENT)?.programmeCode).not.toBe(
          expected,
        );
        expect(resolvePlaced(renamed, CATCHMENT)?.programmeCode).not.toBe(
          expected,
        );
      }
    });

    it("finds a routed form, and misses it once it stops routing", () => {
      expect(routedFormIds({ v1: [v1Fixture], v2: [v2Fixture] })).toEqual([
        FIXTURE,
        FIXTURE,
      ]);
      expect(
        routedFormIds({
          v1: [broken(v1Fixture, dropRouting)],
          v2: [broken(v2Fixture, dropRouting)],
        }),
      ).toEqual([]);
    });
  });
});

describe("CatchmentRoutingService boot validation (mocked data)", () => {
  afterEach(() => {
    vi.doUnmock("./polyclinic-routing");
    vi.resetModules();
  });

  it("throws when a GeoJSON serving catchment has no suffix", async () => {
    const { "Sir Winston Scott Polyclinic": _omit, ...rest } = CATCHMENT_SUFFIX;
    vi.doMock("./polyclinic-routing", () => ({
      CATCHMENT_SUFFIX: rest,
      CATCHMENT_CONTACT,
      PARISH_DEFAULTS,
      SERVING_CATCHMENT,
    }));
    vi.resetModules();
    const { CatchmentRoutingService: Svc } =
      await import("./catchment-routing.service");
    const svc = new Svc(new CatchmentGeometryService());
    expect(() => svc.onModuleInit()).toThrow(/Sir Winston Scott Polyclinic/);
  });

  it("throws when CATCHMENT_SUFFIX has a key that is not a GeoJSON catchment name", async () => {
    vi.doMock("./polyclinic-routing", () => ({
      CATCHMENT_SUFFIX: {
        ...CATCHMENT_SUFFIX,
        "Not A Real Polyclinic": "BOGUS",
      },
      CATCHMENT_CONTACT,
      PARISH_DEFAULTS,
      SERVING_CATCHMENT,
    }));
    vi.resetModules();
    const { CatchmentRoutingService: Svc } =
      await import("./catchment-routing.service");
    const svc = new Svc(new CatchmentGeometryService());
    expect(() => svc.onModuleInit()).toThrow(/Not A Real Polyclinic/);
  });

  it("throws when CATCHMENT_SUFFIX keeps a suffix for a redirected catchment", async () => {
    // Regression guard for the bug this redirect fixed: a leftover
    // Frederick Miller key is a code nothing can reach, and its existence is
    // what let the name and the routing drift apart.
    vi.doMock("./polyclinic-routing", () => ({
      CATCHMENT_SUFFIX: {
        ...CATCHMENT_SUFFIX,
        "Frederick Miller Polyclinic": "FREDERICK_MILLER",
      },
      CATCHMENT_CONTACT,
      PARISH_DEFAULTS,
      SERVING_CATCHMENT,
    }));
    vi.resetModules();
    const { CatchmentRoutingService: Svc } =
      await import("./catchment-routing.service");
    const svc = new Svc(new CatchmentGeometryService());
    expect(() => svc.onModuleInit()).toThrow(/Frederick Miller Polyclinic/);
  });

  it("throws when a PARISH_DEFAULTS value names an unknown catchment", async () => {
    vi.doMock("./polyclinic-routing", () => ({
      CATCHMENT_SUFFIX,
      CATCHMENT_CONTACT,
      PARISH_DEFAULTS: {
        ...PARISH_DEFAULTS,
        "st-lucy": "Not A Real Polyclinic",
      },
      SERVING_CATCHMENT,
    }));
    vi.resetModules();
    const { CatchmentRoutingService: Svc } =
      await import("./catchment-routing.service");
    const svc = new Svc(new CatchmentGeometryService());
    expect(() => svc.onModuleInit()).toThrow(/PARISH_DEFAULTS/);
  });

  it("throws when SERVING_CATCHMENT redirects a catchment that is not in the GeoJSON", async () => {
    vi.doMock("./polyclinic-routing", () => ({
      CATCHMENT_SUFFIX,
      CATCHMENT_CONTACT,
      PARISH_DEFAULTS,
      SERVING_CATCHMENT: {
        ...SERVING_CATCHMENT,
        "Not A Real Polyclinic": "St. Philip Polyclinic",
      },
    }));
    vi.resetModules();
    const { CatchmentRoutingService: Svc } =
      await import("./catchment-routing.service");
    const svc = new Svc(new CatchmentGeometryService());
    expect(() => svc.onModuleInit()).toThrow(/Not A Real Polyclinic/);
  });

  it("throws when SERVING_CATCHMENT points at a catchment that is not in the GeoJSON", async () => {
    vi.doMock("./polyclinic-routing", () => ({
      CATCHMENT_SUFFIX,
      CATCHMENT_CONTACT,
      PARISH_DEFAULTS,
      SERVING_CATCHMENT: {
        "Frederick Miller Polyclinic": "Not A Real Polyclinic",
      },
    }));
    vi.resetModules();
    const { CatchmentRoutingService: Svc } =
      await import("./catchment-routing.service");
    const svc = new Svc(new CatchmentGeometryService());
    expect(() => svc.onModuleInit()).toThrow(/Not A Real Polyclinic/);
  });

  it("throws when a SERVING_CATCHMENT target is itself redirected (chain)", async () => {
    vi.doMock("./polyclinic-routing", () => ({
      CATCHMENT_SUFFIX,
      CATCHMENT_CONTACT,
      PARISH_DEFAULTS,
      SERVING_CATCHMENT: {
        "Frederick Miller Polyclinic": "St. Philip Polyclinic",
        "St. Philip Polyclinic": "Randal Phillips Polyclinic",
      },
    }));
    vi.resetModules();
    const { CatchmentRoutingService: Svc } =
      await import("./catchment-routing.service");
    const svc = new Svc(new CatchmentGeometryService());
    expect(() => svc.onModuleInit()).toThrow(/chains are not followed/);
  });

  it("throws when a GeoJSON serving catchment has no contact line", async () => {
    const { "Sir Winston Scott Polyclinic": _omit, ...rest } =
      CATCHMENT_CONTACT;
    vi.doMock("./polyclinic-routing", () => ({
      CATCHMENT_SUFFIX,
      CATCHMENT_CONTACT: rest,
      PARISH_DEFAULTS,
      SERVING_CATCHMENT,
    }));
    vi.resetModules();
    const { CatchmentRoutingService: Svc } =
      await import("./catchment-routing.service");
    const svc = new Svc(new CatchmentGeometryService());
    expect(() => svc.onModuleInit()).toThrow(/Sir Winston Scott Polyclinic/);
  });

  it("throws when CATCHMENT_CONTACT has a row for a catchment that is not serving", async () => {
    vi.doMock("./polyclinic-routing", () => ({
      CATCHMENT_SUFFIX,
      CATCHMENT_CONTACT: {
        ...CATCHMENT_CONTACT,
        "Not A Serving Catchment": "Bogus - [x](tel:1)",
      },
      PARISH_DEFAULTS,
      SERVING_CATCHMENT,
    }));
    vi.resetModules();
    const { CatchmentRoutingService: Svc } =
      await import("./catchment-routing.service");
    const svc = new Svc(new CatchmentGeometryService());
    expect(() => svc.onModuleInit()).toThrow(/Not A Serving Catchment/);
  });
});
