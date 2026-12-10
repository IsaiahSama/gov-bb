import type { PlacedForm } from "@govtech-bb/form-runtime";
import type { ServiceContract, SubmissionValues } from "@govtech-bb/form-types";
import {
  deriveHigherRiskSelection,
  deriveHigherRiskSelectionV2,
} from "./derive-higher-risk";

const contractWithAccordion = {
  steps: [
    {
      stepId: "food",
      elements: [
        {
          fieldId: "food-served",
          htmlType: "checkbox-accordion",
          groups: [
            {
              label: "Meat",
              higherRisk: true,
              options: [
                { value: "chicken", label: "Chicken" },
                { value: "beef", label: "Beef" },
              ],
            },
            {
              label: "Snacks",
              options: [{ value: "popcorn", label: "Popcorn" }],
            },
          ],
        },
      ],
    },
  ],
} as unknown as ServiceContract;

const vals = (selected: string[]): SubmissionValues => ({
  food: { "food-served": selected },
});

describe("deriveHigherRiskSelection", () => {
  it("returns true when a higher-risk item is selected", () => {
    expect(
      deriveHigherRiskSelection(contractWithAccordion, vals(["chicken"])),
    ).toBe(true);
  });

  it("returns false when only lower-risk items are selected", () => {
    expect(
      deriveHigherRiskSelection(contractWithAccordion, vals(["popcorn"])),
    ).toBe(false);
  });

  it("returns false when nothing is selected", () => {
    expect(deriveHigherRiskSelection(contractWithAccordion, vals([]))).toBe(
      false,
    );
  });

  it("returns false when the accordion field is absent from the submitted values", () => {
    expect(deriveHigherRiskSelection(contractWithAccordion, { food: {} })).toBe(
      false,
    );
  });

  it("scans across repeatable-step instances (array-valued step)", () => {
    const values: SubmissionValues = {
      food: [{ "food-served": ["popcorn"] }, { "food-served": ["beef"] }],
    };
    expect(deriveHigherRiskSelection(contractWithAccordion, values)).toBe(true);
  });

  it("returns null when the form has no checkbox-accordion field", () => {
    const contract = {
      steps: [
        {
          stepId: "food",
          elements: [{ fieldId: "notes", htmlType: "text", groups: undefined }],
        },
      ],
    } as unknown as ServiceContract;
    expect(deriveHigherRiskSelection(contract, vals(["chicken"]))).toBeNull();
  });
});

describe("deriveHigherRiskSelectionV2 (#67)", () => {
  const definition = (config: object) =>
    ({
      steps: [
        {
          id: "stalls",
          repeat: { min: 1 },
          elements: [
            {
              type: "question",
              id: "food-served",
              kind: "choice",
              options: ["chicken", "bread"].map((value) => ({
                id: `${value}-id`,
                label: value,
                value,
              })),
              config,
            },
          ],
        },
      ],
    }) as unknown as PlacedForm;
  const accordion = definition({
    selection: "multiple",
    presentation: "accordion",
    groups: [
      {
        id: "meat",
        label: "Meat",
        higherRisk: true,
        optionIds: ["chicken-id"],
      },
      { id: "baked", label: "Baked", optionIds: ["bread-id"] },
    ],
  });
  const stalls = (...served: string[][]) =>
    ({
      stalls: served.map((s) => ({ "food-served": s })),
    }) as SubmissionValues;

  it("is true when any entry selects an option of a higher-risk group", () => {
    expect(
      deriveHigherRiskSelectionV2(accordion, stalls(["bread"], ["chicken"])),
    ).toBe(true);
  });

  it("is false when none does", () => {
    expect(deriveHigherRiskSelectionV2(accordion, stalls(["bread"]))).toBe(
      false,
    );
    expect(deriveHigherRiskSelectionV2(accordion, {})).toBe(false);
  });

  it("is null for a form with no accordion", () => {
    const radios = definition({ selection: "single", presentation: "radio" });
    expect(deriveHigherRiskSelectionV2(radios, stalls(["chicken"]))).toBeNull();
  });
});
