import { v2, type Primitive } from "@govtech-bb/form-types";
import { refuse, requiredMessage, type Path } from "./question";

/*
 * A ref to a named component (#262), as form-types' v2/questions.ts element
 * and overrides tables say (#8). The ref carries the smallest overrides that
 * turn the v2 component into the question its v1 field converts to inline:
 * each property the question doesn't share with the component is written,
 * whole where #8 replaces or merges it (#143: v1 replaced a restated rule,
 * v2 merges it), and nothing the two share. The ref's `id` is written only
 * where it isn't the component's name. If the merge doesn't give that
 * question, the ref is refused, so a ref never converts to a different one.
 */

type Loose = Record<string, unknown>;

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, sorted((value as Loose)[key])]),
        )
      : value;

/** Deep equality of JSON values, whatever their key order. */
const same = (a: unknown, b: unknown) =>
  JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

// What a question means, for comparing two: `required: { value: false }`
// asks for nothing, as no `required` does; a file's `multiple: false` and a
// bound's `inclusive: true` are defaults. convertField leaves them out; the
// registry writes the last two.
const meaning = (question: Loose | undefined): Loose | undefined => {
  if (!question) return question;
  const { required, config, validation, ...rest } = question as {
    required?: { value: boolean };
    config?: Loose;
    validation?: Loose[];
  };
  const { multiple, ...others } = config ?? {};
  const kept = question.kind === "file" && multiple === false ? others : config;
  return {
    ...rest,
    ...(required?.value !== false && { required }),
    ...(kept && Object.keys(kept).length && { config: kept }),
    ...(validation && {
      validation: validation.map(({ inclusive, ...rule }) =>
        inclusive === false ? { ...rule, inclusive } : rule,
      ),
    }),
  };
};

// Each entry of `want` that `base` doesn't hold the same.
const changed = (base: Loose = {}, want: Loose = {}) =>
  Object.fromEntries(
    Object.entries(want).filter(([key, value]) => !same(base[key], value)),
  );

const nonEmpty = (object: Loose) =>
  Object.keys(object).length ? object : undefined;

const byId = <T extends { id: string }>(list: T[] = []) =>
  Object.fromEntries(list.map(({ id, ...rest }) => [id, rest]));

function overridesFor(component: Loose, want: Loose, field: Primitive) {
  const base = component as Loose & {
    validation?: v2.ValidationRule[];
    options?: v2.Option[];
  };
  const { validation, options } = want as typeof base;
  const overrides: Loose = changed(base, {
    label: want.label,
    hint: want.hint,
    disabled: want.disabled,
    default: want.default,
    repeat: want.repeat,
    submit: want.submit,
    review: want.review,
  });
  if (!same(base.required, want.required))
    overrides.required = want.required ?? {
      value: false,
      message: requiredMessage(field),
    };
  // Restated rules are written whole (#143); the component's other rules
  // are removed with null.
  const rules = changed(byId(base.validation), byId(validation));
  for (const { id } of base.validation ?? [])
    if (!validation?.some((rule) => rule.id === id)) rules[id] = null;
  overrides.validation = nonEmpty(rules);
  if (options && !same(base.options, options)) {
    const kept = base.options ?? [];
    // Patched by option id when the component's options keep their places
    // and new ones follow (relabels, `other` added); else replaced (#8).
    overrides.options = kept.every((o, i) => options[i]?.id === o.id)
      ? Object.fromEntries(
          options.flatMap(({ id, ...option }, i) => {
            const patch = changed(kept[i] && byId([kept[i]])[id], option);
            return Object.keys(patch).length ? [[id, patch]] : [];
          }),
        )
      : options;
  }
  overrides.config = nonEmpty(
    changed(base.config as Loose, want.config as Loose),
  );
  overrides.parts = nonEmpty(changed(base.parts as Loose, want.parts as Loose));
  return nonEmpty(
    Object.fromEntries(
      Object.entries(overrides).filter(([, value]) => value !== undefined),
    ),
  ) as v2.Overrides | undefined;
}

/**
 * The ref to `component` that places `question`: the inline question `field`,
 * v1's hydrated field, converts to. `at` is where the ref's overrides sit.
 */
export function componentRef(
  ref: string,
  component: v2.Component,
  question: v2.Question,
  field: Primitive,
  at: Path,
): v2.ComponentRef {
  // Parsed into schema key order, so a rule written whole keeps that order.
  const { type, id, key, visible, layout, ...want } = v2.questionSchema.parse(
    question,
  ) as Loose;
  if (layout) refuse("layout", at);
  const overrides = overridesFor(meaning(component)!, meaning(want)!, field);
  const result: v2.ComponentRef = {
    type: "question",
    ref,
    ...(id !== ref.slice("components/".length) && { id: id as string }),
    ...(key !== undefined && { key: key as string }),
    ...(visible !== undefined && { visible: visible as boolean }),
    ...(overrides && { overrides }),
  };
  let placed: v2.Question | undefined;
  try {
    placed = v2.applyOverrides(component, result);
  } catch {
    // Checked below.
  }
  if (!same(meaning(placed), meaning(question as Loose)))
    refuse("an override v2 can't express", at);
  return result;
}
