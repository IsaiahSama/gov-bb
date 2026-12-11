import { REGISTRY_COMPONENTS_V2, v2 } from "./engine";
import { nativeSemanticEqual } from "./semantics";
import type { AnyFormDefinition, QuestionBase } from "./types";

/*
 * Component refs in the canvas (#74). Import shows a ref as the question it places, hydrated with the contract's
 * merge, and keeps the ref and its overrides in the question's `component`. Export writes the ref back with the
 * overrides the question now needs: what differs from the component, each rule and option patched by id, and `null`
 * for one removed (#8). An override written on import that still means the same is kept as written, so an unedited
 * form round-trips and a redundant override still pins its value against a registry change.
 */

const registry: Readonly<Record<string, v2.Component>> = REGISTRY_COMPONENTS_V2;

type Fields = Record<string, unknown>;

// The overrides merged into the component's value, or patched by id, rather than replacing it
const byField = ["required", "config", "parts", "validation", "options"];

// Compared as a question's property, so rich text compares by meaning, not by how its runs are split
const differs = (key: string, left: unknown, right: unknown) =>
  !nativeSemanticEqual({ type: "question", [key]: left }, { type: "question", [key]: right });

// The fields of `next` that differ from `base`'s
const changed = (next: Fields = {}, base: Fields = {}) =>
  Object.fromEntries(Object.entries(next).filter(([key, value]) => differs(key, value, base[key])));

// A patch by id: an item changed or added, and null for one removed
function patchById(next: { id: string }[] = [], base: { id: string }[] = []) {
  const patch: Record<string, Fields | null> = {};

  for (const { id, ...item } of next) {
    const prior = base.find((entry) => entry.id === id);
    const fields = prior ? changed(item, prior) : item;

    if (Object.keys(fields).length) patch[id] = fields;
  }

  for (const { id } of base) if (!next.some((item) => item.id === id)) patch[id] = null;

  return Object.keys(patch).length ? patch : undefined;
}

/** The question a ref places, as the canvas shows and edits it. The contract has checked the ref and its merge. */
export function nativeRefQuestion(ref: v2.ComponentRef): QuestionBase {
  const component = registry[ref.ref];

  if (!component) throw Error(`The registry has no "${ref.ref}"`);
  const { overrides } = ref;

  // SAFETY: the canvas refuses, where they are, the parts of a question it can't edit (validateFormDefinition).
  return {
    ...v2.applyOverrides(component, ref),
    component: {
      ref: ref.ref,
      ...(overrides && { overrides: structuredClone(overrides) }),
      ...(ref.id !== undefined && { writesId: true }),
      ...(ref.key !== undefined && { writesKey: true }),
    },
  } as QuestionBase;
}

function refElement(question: QuestionBase, overrides: Fields): v2.ComponentRef {
  const { component, id, key, visible, layout } = question;
  const { ref, writesId, writesKey } = component!;

  // SAFETY: the overrides are what the question changes in its component; the contract checks them on export.
  return {
    type: "question",
    ref,
    // An id or key is left out where it is the default (#8), unless the ref wrote it
    ...((writesId || id !== ref.slice("components/".length)) && { id }),
    ...(writesKey ? { key: key ?? id } : key !== undefined && key !== id && { key }),
    ...(visible !== undefined && { visible }),
    ...(layout !== undefined && { layout }),
    ...(Object.keys(overrides).length > 0 && { overrides }),
  } as v2.ComponentRef;
}

// Whether a ref places this question, as the canvas holds it
function places(question: QuestionBase, overrides: Fields) {
  const { component: _component, key: _key, ...rest } = question;
  const element = refElement(question, overrides);

  return nativeSemanticEqual(
    v2.mergeOverrides(registry[element.ref]!, element),
    element.key === undefined ? rest : { ...rest, key: element.key },
  );
}

function overridesFor(question: QuestionBase): Fields {
  const { ref, overrides: written = {} } = question.component!;
  const base: Fields = registry[ref] ?? {};
  const own: Fields = question;
  const overrides: Fields = {};

  for (const key of ["label", "hint", "disabled", "default", "repeat", "submit", "review"])
    if (own[key] !== undefined && differs(key, own[key], base[key])) overrides[key] = own[key];

  for (const key of ["required", "config", "parts"]) {
    // SAFETY: these are objects in a question and a component.
    const fields = changed(own[key] as Fields | undefined, base[key] as Fields | undefined);

    if (Object.keys(fields).length) overrides[key] = fields;
  }

  for (const key of ["validation", "options"]) {
    // SAFETY: rules and options are lists of items with ids.
    const patch = patchById(own[key] as { id: string }[], base[key] as { id: string }[]);

    if (patch) overrides[key] = patch;
  }

  // A patch can't move an option: then the list replaces the component's
  if (
    question.options &&
    differs(
      "options",
      v2.mergeOverrides(registry[ref]!, refElement(question, overrides)).options,
      question.options,
    )
  )
    overrides.options = question.options;

  // What was written on import and still means the same is kept as written: a merged override field by field, and a
  // patched rule or option field by field too, so editing a message keeps a `value` or `type` written beside it
  const keep = (key: string, value: unknown) => {
    if (places(question, { ...overrides, [key]: value })) overrides[key] = value;
  };

  for (const [key, value] of Object.entries(written)) {
    if (!byField.includes(key) || Array.isArray(value)) {
      keep(key, value);
      continue;
    }

    // SAFETY: a merged or patched override is a record, and a patched one's entries are records or null.
    for (const [field, entry] of Object.entries(value as Fields)) {
      // SAFETY: as above; the override so far is the same record, and its entry the same item.
      const prior = () => overrides[key] as Fields | undefined;
      const at = (next: unknown) => keep(key, { ...prior(), [field]: next });

      if ((key === "validation" || key === "options") && entry)
        // SAFETY: as above.
        for (const [name, part] of Object.entries(entry as Fields))
          // SAFETY: as above.
          at({ ...(prior()?.[field] as Fields | undefined), [name]: part });
      else at(entry);
    }
  }

  return overrides;
}

/** Whether the registry has this component: a Markdown draft or saved state may name one it doesn't. */
export const nativeRefKnown = (ref: string): boolean => Object.hasOwn(registry, ref);

/** Whether a ref places a question: the contract reports one that doesn't at its overrides (`invalid-override`). */
export const nativeRefParses = (ref: v2.ComponentRef): boolean =>
  nativeRefKnown(ref.ref) &&
  v2.questionSchema.safeParse(v2.mergeOverrides(registry[ref.ref]!, ref)).success;

/** The ref export writes for a question that places a component: the ref, and its overrides. */
export const nativeRefElement = (question: QuestionBase): v2.ComponentRef =>
  refElement(question, overridesFor(question));

/** Whether overrides can say everything the question changes in its component: removing its hint can't, say. */
export const nativeRefFits = (question: QuestionBase): boolean =>
  places(question, overridesFor(question));

/** A definition with each ref as the question it places, for the canvas's own checks. */
export const nativeHydrated = (form: AnyFormDefinition): AnyFormDefinition => ({
  ...form,
  steps: form.steps.map((step) => ({
    ...step,
    elements: step.elements.map((element) =>
      // SAFETY: the canvas checks a placed question as it does an inline one, where it may lack a message.
      "ref" in element
        ? (v2.applyOverrides(registry[element.ref]!, element) as QuestionBase)
        : element,
    ),
  })),
});
