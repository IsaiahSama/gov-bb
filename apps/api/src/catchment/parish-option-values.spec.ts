import { readFileSync } from "node:fs";
import path from "node:path";
import type { SelectPrimitive } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS } from "@govtech-bb/registry";
import { PARISH_VALUE_BY_NORMALIZED } from "@/geocode/geocode-result";
import { PARISH_ROUTING_POINTS } from "./parish-routing-point";
import { PARISH_DEFAULTS } from "./polyclinic-routing";

// The `components/parish` option values are a contract with these maps: the
// geocoder writes them into the parish field (from a provider's parish name,
// or from `parishAt`'s `parish-boundaries.geojson` when the provider names
// none), and catchment routing keys its routing points and polyclinic
// defaults by them. Rename one and those break silently, so pin both
// directions here.
const optionValues = (
  REGISTRY_COMPONENTS["components/parish"] as SelectPrimitive
).options.map((o) => o.value);

const boundaryParishes = (
  JSON.parse(
    readFileSync(path.resolve(__dirname, "parish-boundaries.geojson"), "utf8"),
  ) as { features: { properties: { parish: string } }[] }
).features.map((f) => f.properties.parish);

describe.each([
  ["the geocoder's parish values", Object.values(PARISH_VALUE_BY_NORMALIZED)],
  ["parish-boundaries.geojson (parishAt)", boundaryParishes],
  ["PARISH_ROUTING_POINTS", Object.keys(PARISH_ROUTING_POINTS)],
  ["PARISH_DEFAULTS", Object.keys(PARISH_DEFAULTS)],
])("%s", (_, mapValues) => {
  it("include every components/parish option value", () => {
    expect(optionValues.filter((v) => !mapValues.includes(v))).toEqual([]);
  });

  it("hold only components/parish option values", () => {
    expect(mapValues.filter((v) => !optionValues.includes(v))).toEqual([]);
  });
});
