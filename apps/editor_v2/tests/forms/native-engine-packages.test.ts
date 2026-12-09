import { expect, test } from "vitest";
import {
  primitiveSchema,
  REGISTRY_COMPONENTS,
  type Primitive,
  type RegistryEntry,
} from "../../src/forms/formats/native/schema/engine";

test("the native schema layer runs form-types and the registry from workspace source", () => {
  const entry: RegistryEntry | undefined = REGISTRY_COMPONENTS["components/first-name"];
  const primitive: Primitive = primitiveSchema.parse(entry);

  expect(primitive.fieldId).toBe("first-name");
});
