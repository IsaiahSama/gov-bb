import { v2 } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";

/**
 * The checks validate-recipes runs on a v2 definition file (#93), as the API
 * runs them before it loads one (`parseV2Definition`): the v2 schema, whose
 * refinements reject an id used twice in the form (ADR 0020), an `id` equal
 * to the file name, and the definition validator against the v2 registry
 * (#90). All but `checkServable`: what the API serves changes as the v2 work
 * lands, and a stored definition may get ahead of it. Pure, so editor_v2's
 * save can run the same checks (ADR 0142). The v2 field and processor guards
 * (#94, #95) each join the returned list.
 *
 * Canonical serialization is the script's, shared with v1: `serializeRecipe`
 * picks the v2 schema's key order.
 *
 * Returns human-readable error strings (empty when clean).
 */
export function checkV2Definition(
  parsed: unknown,
  fileFormId: string,
  where: string,
): string[] {
  const result = v2.formDefinitionSchema.safeParse(parsed);
  if (!result.success) {
    return [`${where}: schema validation failed — ${result.error.message}`];
  }
  const { id } = result.data;
  if (id !== fileFormId) {
    return [
      `${where}: filename "${fileFormId}" does not match definition.id "${id}"`,
    ];
  }
  return v2
    .validateDefinition(parsed, REGISTRY_COMPONENTS_V2)
    .map(
      ({ code, path, message }) =>
        `${where}: ${code} at ${path.join(".")}: ${message}`,
    );
}
