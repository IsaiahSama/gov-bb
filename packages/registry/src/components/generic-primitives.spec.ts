import { primitiveSchema } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS } from "./index";

const EXPECTED_GENERIC_FIELD_IDS = [
  "generic-text",
  "generic-textarea",
  "generic-number",
  "generic-date",
  "generic-time",
  "generic-tel",
  "generic-email",
  "generic-checkbox",
  "generic-checkbox-accordion",
  "generic-radio",
  "generic-file",
  "generic-select",
] as const;

describe("generic primitives", () => {
  it.each(EXPECTED_GENERIC_FIELD_IDS)(
    "registers components/%s in REGISTRY_COMPONENTS",
    (fieldId) => {
      expect(REGISTRY_COMPONENTS[`components/${fieldId}`]).toBeDefined();
    },
  );

  it("each generic primitive parses cleanly under the Primitive discriminated union", () => {
    for (const fieldId of EXPECTED_GENERIC_FIELD_IDS) {
      const parsed = primitiveSchema.safeParse(
        REGISTRY_COMPONENTS[`components/${fieldId}`],
      );
      expect(parsed.success).toBe(true);
    }
  });
});
