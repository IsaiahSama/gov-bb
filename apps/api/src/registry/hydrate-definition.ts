import type { v2 } from "@govtech-bb/form-types";
import { type PlacedForm, placeRefs } from "@govtech-bb/form-runtime";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import { UnknownRefError, type UnknownRef } from "./hydrate-form";

/**
 * A v2 definition with each component ref replaced by the question it places
 * (#53): its component from the v2 registry with the ref's overrides applied
 * (`applyOverrides`, #8). Inline questions and content blocks pass through.
 * Refs resolve against REGISTRY_COMPONENTS_V2 only, never a DB-backed custom
 * component (G6). Throws `UnknownRefError` listing every ref the registry
 * lacks. `applyOverrides` parses, which builds new objects, so the result
 * shares none with the registry. The runtime's `placeRefs` places them (#115).
 */
export function hydrateDefinition(definition: v2.FormDefinition): PlacedForm {
  const unknownRefs: UnknownRef[] = definition.steps.flatMap((page) =>
    page.elements.flatMap((element, index) =>
      "ref" in element &&
      !REGISTRY_COMPONENTS_V2[element.ref as `components/${string}`]
        ? [
            {
              ref: element.ref,
              path: `steps[${page.id}].elements[${index}].ref`,
            },
          ]
        : [],
    ),
  );
  if (unknownRefs.length > 0) {
    throw new UnknownRefError(unknownRefs);
  }
  return placeRefs(definition, REGISTRY_COMPONENTS_V2);
}
