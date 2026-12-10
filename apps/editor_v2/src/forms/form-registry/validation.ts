import type { FormEditorDefinition } from "../definition";
import {
  nativeBlocks,
  nativeFormFromBlocks,
  nativePlacedForm,
  nativeSteps,
  validateFormDefinition,
  type AnyFormDefinition,
  type AnyPlacedForm,
} from "../formats/native/schema";
import type { FormRegistryEntry } from "./definition";

/**
 * The native envelope supplies only semantic scope; fragment lowering never creates editor pages. A fragment's logic
 * and calculated values stay on its page, where the canvas inserts them (#43).
 */
export function registryDocument(entry: FormRegistryEntry): AnyPlacedForm {
  if (entry.scope === "form") return nativePlacedForm(structuredClone(entry.form));

  const ids = new Set<string>(),
    pending = [...entry.blocks];

  while (pending.length) {
    const block = pending.pop()!;

    if (ids.has(block.id)) continue;
    ids.add(block.id);

    if (block.type === "question" && Array.isArray(block.hint))
      pending.push(
        ...block.hint.flatMap((item) =>
          typeof item === "object" && "type" in item && item.type === "content" ? [item] : [],
        ),
      );

    if (block.type === "content" && block.kind === "expandable") {
      const config = block.config;

      if (
        config &&
        typeof config === "object" &&
        "blocks" in config &&
        Array.isArray(config.blocks)
      )
        pending.push(...config.blocks);
    }
  }

  let envelopeId = "registry-envelope";

  while (ids.has(envelopeId)) envelopeId += "-page";

  return {
    schemaVersion: 2,
    id: "registry-template",
    title: entry.title,
    mode: "application",
    locale: "en-BB",
    timeZone: "America/Barbados",
    settings: { visibility: "draft", hiddenAnswers: "retain" },
    steps: nativeSteps([
      ...(entry.scope === "fragment"
        ? [
            {
              id: envelopeId,
              type: "page" as const,
              role: "questions" as const,
              title: "Registry fragment",
            },
          ]
        : []),
      ...structuredClone(entry.blocks),
    ]),
  };
}

/**
 * An application with the review page and confirmation page it lacks: the contract checks a whole form (#65), and a
 * registry entry, or the unfinished draft one is inserted into, is part of one.
 */
export function closedForm(form: AnyFormDefinition): AnyFormDefinition {
  if (form.mode !== "application") return form;

  const taken = new Set(nativeBlocks(form).map(({ id }) => id)),
    roles = new Set(form.steps.map(({ role }) => role)),
    end = form.steps.findIndex(({ role }) => role !== "questions");

  const page = <R extends "review" | "confirmation">(role: R, id: string, title: string) => {
    while (taken.has(id)) id += "-page";
    taken.add(id);

    return roles.has(role) ? [] : [{ id, role, title, elements: [] }];
  };

  const steps = end < 0 ? form.steps : form.steps.slice(0, end);

  return {
    ...form,
    steps: [
      ...steps,
      ...page("review", "check-your-answers", "Check your answers"),
      ...form.steps.slice(steps.length),
      ...page("confirmation", "submission-confirmation", "Submitted"),
    ],
  };
}

export function validateRegistryEntry(
  entry: FormRegistryEntry,
  definition: FormEditorDefinition,
): void {
  const form = registryDocument(entry),
    external = [...(entry.externalReferences ?? [])],
    closed = closedForm(nativeFormFromBlocks(form, nativeBlocks(form))),
    result = validateFormDefinition(closed, definition.nativeCapabilities);

  // What a diagnostic's path holds: an id, or the reference or target that names one
  const named = (path: readonly (string | number)[]): unknown[] => {
    const value = path.reduce<unknown>(
      (at, part) =>
        at && typeof at === "object"
          ? Object.entries(at).find(([key]) => key === String(part))?.[1]
          : undefined,
      closed,
    );

    return value && typeof value === "object" ? Object.values(value) : [value];
  };

  // A reference to the destination's own question, an option or a list item resolves once inserted
  const issues = result.diagnostics.filter(
    (issue) =>
      !(
        ["unknown-reference", "unknown-option", "unknown-item"].includes(issue.code) &&
        named(issue.path).some((id) => typeof id === "string" && external.includes(id))
      ),
  );

  if (issues.length)
    throw new Error(`Registry ${entry.key}: ${issues[0]!.message} at ${issues[0]!.path.join(".")}`);
}
