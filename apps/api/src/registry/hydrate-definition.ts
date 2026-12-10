import { v2 } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import { UnknownRefError, type UnknownRef } from "./hydrate-form";

/**
 * A v2 definition with each component ref replaced by the question it places
 * (#53): its component from the v2 registry with the ref's overrides applied
 * (`applyOverrides`, #8). Inline questions and content blocks pass through.
 * Refs resolve against REGISTRY_COMPONENTS_V2 only, never a DB-backed custom
 * component (G6). Throws `UnknownRefError` listing every ref the registry
 * lacks. `applyOverrides` parses, which builds new objects, so the result
 * shares none with the registry.
 */
export function hydrateDefinition(
  definition: v2.FormDefinition,
): v2.FormDefinition {
  const unknownRefs: UnknownRef[] = [];
  // A cast: TS can't see that a page whose role holds content only maps its
  // elements to content only, as content blocks pass through.
  const steps = definition.steps.map((page) => ({
    ...page,
    elements: page.elements.map((element, index) => {
      if (!("ref" in element)) return element;
      const component =
        REGISTRY_COMPONENTS_V2[element.ref as `components/${string}`];
      if (component) return v2.applyOverrides(component, element);
      unknownRefs.push({
        ref: element.ref,
        path: `steps[${page.id}].elements[${index}].ref`,
      });
      return element;
    }),
  })) as v2.Page[];

  if (unknownRefs.length > 0) {
    throw new UnknownRefError(unknownRefs);
  }
  return { ...definition, steps };
}
