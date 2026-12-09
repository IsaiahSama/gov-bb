import type { ClientPrimitive } from "@forms/types";
import { fieldViewModelFromV1 } from ".";

const v1Field = (overrides: Partial<ClientPrimitive>): ClientPrimitive => ({
  id: "home_address",
  fieldId: "address",
  stepId: "home",
  name: "address",
  label: "Address",
  htmlType: "text",
  disabled: false,
  hidden: false,
  ...overrides,
});

describe("fieldViewModelFromV1", () => {
  it("maps a v1 field's settings onto the view model", () => {
    expect(
      fieldViewModelFromV1(
        v1Field({
          hint: "Street and number",
          placeholder: "1 Bay Street",
          step: 1,
          ui: { width: "long", hideLabel: true, prefix: "#", indent: true },
          validations: { required: { value: true } },
          behaviours: [{ type: "fieldArray", min: 1, max: 3 }],
          defaultValue: "",
        }),
      ),
    ).toEqual({
      id: "home_address",
      name: "address",
      stepId: "home",
      fieldId: "address",
      type: "text",
      label: "Address",
      labelText: "Address",
      hint: "Street and number",
      hideLabel: true,
      required: true,
      disabled: false,
      placeholder: "1 Bay Street",
      mask: undefined,
      prefix: "#",
      step: 1,
      width: "long",
      indented: true,
      options: undefined,
      groups: undefined,
      repeat: { min: 1, max: 3, addLabel: undefined },
      defaultValue: "",
      addressTargets: undefined,
      file: undefined,
      content: undefined,
      variant: undefined,
      summary: undefined,
    });
  });

  it("resolves an address lookup's targets to state ids on its step", () => {
    expect(
      fieldViewModelFromV1(
        v1Field({
          htmlType: "address-lookup",
          geocodeTargets: {
            parishFieldId: "parish",
            coordinatesFieldId: "coordinates",
          },
        }),
      ).addressTargets,
    ).toEqual({
      line2: undefined,
      parish: "home_parish",
      coordinates: "home_coordinates",
    });
  });
});

// Every field component reads the view model; only the v1 adapter (index.tsx)
// reads the v1 field shape.
it("leaves the v1 field shape to the adapter", () => {
  const sources = {
    ...import.meta.glob(["./*.{ts,tsx}", "!./index.tsx", "!./*.spec.*"], {
      query: "?raw",
      import: "default",
      eager: true,
    }),
    ...import.meta.glob("../file-upload.tsx", {
      query: "?raw",
      import: "default",
      eager: true,
    }),
  } as Record<string, string>;

  expect(Object.keys(sources)).toContain("./text-field.tsx");
  for (const [file, source] of Object.entries(sources)) {
    expect({ file, reads: source.match(/ClientPrimitive/g) }).toEqual({
      file,
      reads: null,
    });
    expect({
      file,
      reads: source.match(
        /\.(htmlType|ui|validations|behaviours|geocodeTargets)\b/g,
      ),
    }).toEqual({ file, reads: null });
  }
});
