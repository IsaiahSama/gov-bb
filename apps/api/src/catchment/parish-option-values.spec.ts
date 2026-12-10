import { readFileSync } from "node:fs";
import path from "node:path";
import type { SelectPrimitive, v2 } from "@govtech-bb/form-types";
import {
  REGISTRY_COMPONENTS,
  REGISTRY_COMPONENTS_V2,
} from "@govtech-bb/registry";
import { PARISH_VALUE_BY_NORMALIZED } from "@/geocode/geocode-result";
import { PARISH_ROUTING_POINTS } from "./parish-routing-point";
import { PARISH_DEFAULTS } from "./polyclinic-routing";

// The `components/parish` option values are a contract with these maps: the
// geocoder writes them into the parish field (from a provider's parish name,
// or from `parishAt`'s `parish-boundaries.geojson` when the provider names
// none), and catchment routing keys its routing points and polyclinic
// defaults by them. Rename one and those break silently, so pin both
// directions here, for the v1 and the v2 component (#71).
const optionValues = (
  REGISTRY_COMPONENTS["components/parish"] as SelectPrimitive
).options.map((o) => o.value);
const v2OptionValues = (
  REGISTRY_COMPONENTS_V2["components/parish"] as Extract<
    v2.Component,
    { kind: "choice" }
  >
).options.map((o) => o.value);
const optionLists: [string, unknown[]][] = [
  ["v1", optionValues],
  ["v2", v2OptionValues],
];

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
])("%s", (_, mapValues: unknown[]) => {
  it.each(optionLists)(
    "include every %s components/parish option value",
    (_, values) => {
      expect(values.filter((v) => !mapValues.includes(v))).toEqual([]);
    },
  );

  it.each(optionLists)(
    "hold only %s components/parish option values",
    (_, values) => {
      expect(mapValues.filter((v) => !values.includes(v))).toEqual([]);
    },
  );
});
