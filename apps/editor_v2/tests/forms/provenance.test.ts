import { expect, test } from "vitest";
import { presetProvenance } from "../../src/forms/model/provenance";

// The block menu's "Based on" row reads this (#432)
test("a question with an old ref and no saved preset is based on the frozen import record", () => {
  expect(presetProvenance({ ref: "components/opening-hours" })).toEqual({
    kind: "opening-hours",
    name: "Opening hours",
    fieldId: "opening-hours",
    label: "Opening hours",
    ref: "components/opening-hours",
  });
  expect(presetProvenance({ ref: "components/unknown" })).toBeUndefined();
  expect(presetProvenance({})).toBeUndefined();
});

test("a saved preset wins over the frozen record", () => {
  expect(
    presetProvenance({
      ref: "components/opening-hours",
      sourcePreset: {
        kind: "text",
        label: "Trading name",
        ref: "components/trading-name",
      },
      sourceLabel: "Business name",
    }),
  ).toEqual({
    kind: "text",
    name: "Trading name",
    ref: "components/trading-name",
    label: "Business name",
    fieldId: undefined,
  });
});
