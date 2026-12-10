// #8 proof: every named-component ref (and every block child, each a registry
// component) in the 95 recipes, hydrated as apps/api/src/registry/
// hydrate-form.ts does. For each: convert the v1 component to a v2 Component
// and its v1 overrides to a v2 ref + overrides, run v2.applyOverrides, and
// check the result equals the v1 hydrated field converted by #84's table
// (questions.ts) and #76's (validation.ts). Starts from convert-84.mts.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
const ROOT = process.argv[2]!;
const { hydrateForm } = await import(
  join(ROOT, "apps/api/src/registry/hydrate-form.ts")
);
const { REGISTRY_COMPONENTS, REGISTRY_BLOCKS } = await import(
  join(ROOT, "packages/registry/src/index.ts")
);
const { v2 } = await import(join(ROOT, "packages/form-types/src/index.ts"));

const KEBAB = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const kebab = (s: string) =>
  KEBAB.test(s)
    ? s
    : s
        .replace(/([a-z])([A-Z])/g, "$1-$2")
        .replace(/_/g, "-")
        .toLowerCase()
        .replace(/^(\d+)-(.*)$/, "$2-$1");

const counts = new Map<string, { n: number; recipes: Set<string> }>();
const count = (k: string, file: string) => {
  const e = counts.get(k) ?? { n: 0, recipes: new Set<string>() };
  e.n++;
  e.recipes.add(file);
  counts.set(k, e);
};
const failures: string[] = [];

// ---- #84's field conversion (convert-84.mts), validations added per #76 ----
const revealOption = (b: any): string | null =>
  b.type !== "fieldConditionalOn" || !("value" in b)
    ? null
    : b.operator === "equal" && !Array.isArray(b.value)
      ? String(b.value)
      : b.operator === "in" && Array.isArray(b.value) && b.value.length === 1
        ? String(b.value[0])
        : null;
const hostsOptions = (f: any) =>
  f.htmlType === "radio" ||
  f.htmlType === "select" ||
  (f.htmlType === "checkbox" && (f.options?.length ?? 0) > 1);
function level(f: any, step: any[]): string | null {
  const conds = (f.behaviours ?? []).filter(
    (b: any) => b.type === "fieldConditionalOn",
  );
  const toggle = conds
    .map((b: any) => step.find((h) => h.fieldId === b.targetFieldId))
    .find((h: any) => h?.htmlType === "show-hide");
  if (toggle) return `sh:${toggle.fieldId}`;
  const named = new Set(
    conds.map((b: any) => `${b.targetFieldId}:${revealOption(b)}`),
  );
  let best: string | null = null;
  for (const b of conds) {
    const host = step.find((h) => h.fieldId === b.targetFieldId);
    const value = revealOption(b);
    if (!host || !hostsOptions(host) || value === null) continue;
    const hostLevel = level(host, step);
    if (hostLevel === null) best ??= `opt:${host.fieldId}:${value}`;
    else if (hostLevel.startsWith("opt:") && named.has(hostLevel.slice(4)))
      best = `opt:${host.fieldId}:${value}`;
  }
  return best;
}

// v1's fallback sentence, symbolically: the real converter writes the
// sentence v1 shows (validation.ts note 1). Equal inputs give equal text.
const DEF = (code: string, value: unknown, label: unknown) =>
  `DEFAULT ${code} ${JSON.stringify(value)} ${JSON.stringify(label)}`;
const today = { context: "today" };
const msg = (k: string, r: any, f: any) => r.error ?? DEF(k, r.value, f.label);

// One v1 rule to its v2 rules, by validation.ts's table. Throws on a row the
// named components don't use.
function convertRule(k: string, r: any, f: any): any[] {
  const ht = f.htmlType;
  const m = msg(k, r, f);
  const bound = r.referenceFieldId ? { answer: r.referenceFieldId } : r.value;
  switch (k) {
    case "minLength":
    case "maxLength":
      return ht === "select" ? [] : [{ id: k, type: k, value: r.value, message: m }];
    case "pattern":
      if (ht === "number" && r.value === "^-?\\d+(\\.\\d{1,2})?$")
        return [{ id: k, type: "maxDecimalPlaces", value: 2, message: m }];
      if (ht === "number") throw new Error(`pattern ${r.value} on a number`);
      if (ht === "radio") throw new Error("pattern on a radio");
      return [{ id: k, type: "pattern", pattern: r.value, flags: "u", message: m }];
    case "email":
    case "phone":
      return [{ id: k, type: k, message: m }];
    case "radio":
      return [];
    case "min":
    case "max":
    case "gt":
    case "lt": {
      if (r.transform === "yearsSince") {
        const n = r.value + (k === "gt" ? 1 : k === "lt" ? -1 : 0);
        return [{ id: k, type: k === "min" || k === "gt" ? "minAge" : "maxAge", value: n, message: m }];
      }
      if (r.transform) throw new Error(`transform ${r.transform}`);
      const value = r.scaleBy
        ? {
            op: "divide",
            args: [
              r.value,
              {
                op: "lookup",
                args: [{ answer: r.scaleBy.referenceFieldId }],
                entries: Object.entries(r.scaleBy.factors).map(([key, v]) => ({ key, value: v })),
                fallback: 0,
              },
            ],
          }
        : bound;
      return [
        {
          id: k,
          type: k === "min" || k === "gt" ? "minimum" : "maximum",
          value,
          ...(k === "gt" || k === "lt" ? { inclusive: false } : {}),
          message: m,
        },
      ];
    }
    case "past":
      return [{ id: k, type: "dateBefore", value: today, inclusive: false, message: m }];
    case "pastOrToday":
      return [{ id: k, type: "dateBefore", value: today, message: m }];
    case "futureOrToday":
      return [{ id: k, type: "dateAfter", value: today, message: m }];
    case "minYear":
    case "maxYear":
      if (ht !== "date") throw new Error(`${k} on ${ht}`);
      return k === "minYear"
        ? [{ id: k, type: "dateAfter", value: `${r.value}-01-01`, message: m }]
        : [{ id: k, type: "dateBefore", value: `${r.value}-12-31`, message: m }];
    case "minItems":
    case "maxItems":
      return [{ id: k, type: k === "minItems" ? "minFiles" : "maxFiles", value: r.value, message: m }];
    case "fileTypes":
      return [{ id: k, type: k, value: r.value, message: m }];
    case "itemMaxSize":
    case "maxSize":
      return [
        {
          id: k,
          type: k === "itemMaxSize" ? "maxFileSize" : "maxTotalFileSize",
          value: r.value / 1048576,
          unit: "MB",
          message: m,
        },
      ];
  }
  throw new Error(`no row for rule ${k}`);
}
const convertRequired = (r: any, f: any) => ({
  value: r.value,
  message: msg("required", r, f),
});

function convert(f: any, step: any[]): any {
  const ht = f.htmlType;
  const ui = f.ui ?? {};
  const q: any = { type: "question", id: f.fieldId, label: f.label };
  if (f.hint) q.hint = f.hint;
  const { required, ...rules } = f.validations ?? {};
  if (required) q.required = convertRequired(required, f);
  const validation = Object.entries<any>(rules).flatMap(([k, r]) =>
    convertRule(k, r, f),
  );
  if (validation.length) q.validation = validation;
  if (f.isHidden === true) q.visible = false;
  if (f.isDisabled) q.disabled = true;
  if (f.defaultValue !== undefined) q.default = f.defaultValue;
  if (ui.hideLabel === true) q.parts = { label: { visible: false } };
  const fa = f.behaviours?.find((b: any) => b.type === "fieldArray");
  if (fa) {
    q.repeat = { min: fa.min, max: fa.max };
    if (fa.addAnotherLabel) q.repeat.addLabel = fa.addAnotherLabel;
  }
  const l = level(f, step);
  const conds = (f.behaviours ?? []).filter(
    (b: any) => b.type === "fieldConditionalOn",
  );
  const optionHosts = conds.filter((b: any) => {
    const host = step.find((h) => h.fieldId === b.targetFieldId);
    return host && hostsOptions(host) && revealOption(b) !== null;
  });
  if (l?.startsWith("sh:")) q.layout = { under: { block: l.slice(3) } };
  else if (l) {
    const [, host, value] = l.split(":");
    q.layout = { under: { question: host, option: kebab(value!) } };
  } else if (!optionHosts.length && ui.indent)
    q.layout = { under: { block: conds[0].targetFieldId } };

  const config: any = {};
  const drawsWidth = !["radio", "date", "file"].includes(ht);
  if (ui.width && drawsWidth) config.width = ui.width;
  if (f.placeholder && ht !== "select") config.placeholder = f.placeholder;
  if (f.mask) config.mask = f.mask;
  if (ui.prefix) config.prefix = ui.prefix;
  if (f.step !== undefined)
    config[ht === "time" ? "stepSeconds" : "step"] = f.step;
  if (ht === "file" && f.multiple !== undefined) config.multiple = f.multiple;
  if (f.geocodeTargets) {
    const t = f.geocodeTargets;
    config.targets = {
      ...(t.line2FieldId && { line2: t.line2FieldId }),
      ...(t.parishFieldId && { parish: t.parishFieldId }),
      ...(t.coordinatesFieldId && { coordinates: t.coordinatesFieldId }),
    };
  }
  const option = (o: any) => ({ id: kebab(o.value), label: o.label, value: o.value });
  const kinds: Record<string, string> = {
    text: "text",
    textarea: "long-text",
    tel: "phone",
    email: "email",
    number: "number",
    date: "date",
    time: "time",
    file: "file",
    "address-lookup": "address-lookup",
    "opening-hours": "opening-hours",
  };
  if (ui.hidden) throw new Error("ui.hidden on a named component");
  if (ht in kinds) q.kind = kinds[ht];
  else if (ht === "radio" || ht === "select" || ht === "checkbox") {
    q.kind = "choice";
    q.options = f.options.map(option);
    const one = ht === "checkbox" && q.options.length === 1;
    config.selection = ht === "checkbox" && !one ? "multiple" : "single";
    config.presentation =
      ht === "radio" ? "radio" : ht === "select" ? "dropdown" : "checkboxes";
  } else if (ht === "show-hide") {
    q.kind = "boolean";
    config.presentation = "disclosure";
    q.review = false;
  } else throw new Error(`no kind for ${ht}`);
  if (Object.keys(config).length) q.config = config;
  return q;
}

// ---- #8: v1 overrides to v2 ref + overrides ----
const isChoice = (ht: string) => ["radio", "select", "checkbox"].includes(ht);
function convertRef(name: string, c1: any, o1: any, h: any, expected: any, src: string) {
  const ht = c1.htmlType;
  const ov: any = {};
  const ref: any = { type: "question", ref: `components/${name}` };
  const sub = (k: string) => {
    ov[k] ??= {};
    return ov[k];
  };
  for (const [k, v] of Object.entries<any>(o1)) {
    switch (k) {
      case "fieldId":
        count("ALL fieldId", src);
        if (v !== name) ref.id = v;
        count(v === name ? "fieldId equal to the name: dropped" : "fieldId: the ref's id", src);
        break;
      case "label":
      case "hint":
        ov[k] = v;
        count(`${k}: replaced`, src);
        break;
      case "isHidden":
        if (v === true) ref.visible = false;
        count(`isHidden ${v}: ${v ? "the ref's visible: false" : "dropped"}`, src);
        break;
      case "conditionalLabel":
      case "conditionalHint":
        count(`${k}: logic (#72)`, src);
        break;
      case "behaviours":
        for (const b of v) {
          if (b.type === "fieldArray") {
            ov.repeat = { min: b.min, max: b.max, ...(b.addAnotherLabel && { addLabel: b.addAnotherLabel }) };
            count("behaviour fieldArray: repeat (F3)", src);
          } else count(`behaviour ${b.type}: logic (#72)`, src);
        }
        break;
      case "placeholder":
        if (ht === "select") count("placeholder on a select: dropped", src);
        else {
          sub("config").placeholder = v;
          count("placeholder: config.placeholder", src);
        }
        break;
      case "multiple":
        if (ht === "file") {
          sub("config").multiple = v;
          count("multiple on a file: config.multiple", src);
        } else count(`multiple on ${ht}: dropped`, src);
        break;
      case "geocodeTargets":
        sub("config").targets = {
          ...(v.line2FieldId && { line2: v.line2FieldId }),
          ...(v.parishFieldId && { parish: v.parishFieldId }),
          ...(v.coordinatesFieldId && { coordinates: v.coordinatesFieldId }),
        };
        count("geocodeTargets: config.targets", src);
        break;
      case "ui":
        for (const [uk, uv] of Object.entries<any>(v)) {
          if (uk === "width") {
            if (!["radio", "date", "file"].includes(ht)) {
              sub("config").width = uv;
              count("ui.width: config.width", src);
            } else count(`ui.width on ${ht}: dropped`, src);
          } else if (uk === "hideLabel") {
            if (c1.ui?.hideLabel !== undefined) throw new Error("component sets hideLabel");
            if (uv) ov.parts = { label: { visible: false } };
            count(`ui.hideLabel ${uv}: ${uv ? "parts.label.visible false" : "dropped"}`, src);
          } else if (uk === "prefix") {
            sub("config").prefix = uv;
            count("ui.prefix: config.prefix", src);
          } else if (uk === "indent") count("ui.indent: the ref's layout", src);
          else throw new Error(`ui.${uk}`);
        }
        break;
      case "options": {
        count("ALL options", src);
        if (!isChoice(ht)) {
          count(`options on ${ht}: dropped`, src);
          break;
        }
        const base = c1.options;
        const opt = (o: any) => ({ id: kebab(o.value), label: o.label, value: o.value });
        const same = (a: any, b: any) => a.value === b.value && a.label === b.label;
        if (v.length === base.length && v.every((o: any, i: number) => same(o, base[i]))) {
          count("options identical to the component's: dropped", src);
        } else if (v.length === base.length && v.every((o: any, i: number) => o.value === base[i].value)) {
          ov.options = Object.fromEntries(
            v.flatMap((o: any, i: number) => (o.label === base[i].label ? [] : [[kebab(o.value), { label: o.label }]])),
          );
          count("options relabelled: patched by option id", src);
        } else if (v.length > base.length && base.every((o: any, i: number) => same(o, v[i]))) {
          ov.options = Object.fromEntries(
            v.slice(base.length).map((o: any) => {
              const { id, ...rest } = opt(o);
              return [id, rest];
            }),
          );
          count("options appended: patched by option id", src);
        } else {
          ov.options = v.map(opt);
          count(`options on ${name}, another list: replaced`, src);
        }
        if (v.some((o: any) => "disabled" in o)) count("option disabled: dropped", src);
        break;
      }
      case "validations":
        for (const [rk, rv] of Object.entries<any>(v)) {
          if (rk === "required") {
            ov.required = convertRequired(rv, h);
            count("ALL required", src);
            if (rv.error === undefined) count("ALL required without error", src);
            count(
              `required: merged, written whole${rv.error === undefined ? ` (no error, value ${rv.value}: v1's fallback)` : ""}`,
              src,
            );
            continue;
          }
          const next = convertRule(rk, rv, h);
          const prev = c1.validations?.[rk] ? convertRule(rk, c1.validations[rk], c1) : [];
          if (!next.length && !prev.length) {
            count(`${rk} on ${ht}: dropped (#76)`, src);
            continue;
          }
          for (const { id, ...rest } of next) sub("validation")[id] = rest;
          for (const { id } of prev)
            if (!next.some((r: any) => r.id === id)) sub("validation")[id] = null;
          count(`validation ${rk}: ${prev.length ? "patched" : "added"}`, src);
          count(`ALL rules ${prev.length ? "patched" : "added"}`, src);
        }
        break;
      default:
        throw new Error(`override ${k}`);
    }
  }
  if (expected.layout) ref.layout = expected.layout;
  if (Object.keys(ov).length) ref.overrides = ov;
  return ref;
}

const sorted = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sorted)
    : v && typeof v === "object"
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as any)[k])]))
      : v;
const same = (a: unknown, b: unknown) =>
  JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

let checked = 0;
let nontrivial = 0, withOverrides = 0, aliased = 0, objectsWalked = 0;
const perKey = new Map<string, number>();
const recipes = new Set<string>();
const dir = join(ROOT, "apps/api/src/forms/form-definitions/recipes");
const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
for (const file of files) {
  const recipe = JSON.parse(readFileSync(join(dir, file), "utf8"));
  const hydrated = hydrateForm(recipe);
  recipe.steps.forEach((step: any, s: number) => {
    const fields = hydrated.steps[s].elements;
    let at = 0;
    for (const el of step.elements) {
      const ref: string = el.ref;
      const pairs: [string, any, any][] = ref.startsWith("blocks/")
        ? REGISTRY_BLOCKS[ref].elements.map((c: any) => [c.fieldId, c, el.overrides?.[c.fieldId] ?? {}])
        : [[ref.slice("components/".length), REGISTRY_COMPONENTS[ref], el.overrides ?? {}]];
      if (ref.startsWith("blocks/")) count(`block ref: one ref per child`, file);
      for (const [name, c1, o1] of pairs) {
        const h = fields[at++];
        if (ref.startsWith("components/generic-") || ref === "components/content") continue;
        if (h.htmlType === "show-hide" && h.content) {
          count("content on a show-hide: an expandable (#81)", file);
          continue;
        }
        const src = `${file} ${step.stepId} ${h.fieldId}`;
        try {
          const c2v1 = REGISTRY_COMPONENTS[`components/${name}`];
          if (JSON.stringify(c2v1) !== JSON.stringify(c1)) throw new Error("block child isn't its component");
          const expected = v2.questionSchema.parse(convert(h, fields));
          const { type, id, key, visible, layout, ...component } = convert(c1, [c1]);
          const ref2 = convertRef(name, c1, o1, h, expected, file);
          const parsedRef = v2.componentRefSchema.parse(ref2);
          if (!same(parsedRef, ref2)) throw new Error("the ref changes when parsed");
          const actual = v2.applyOverrides(component, parsedRef);
          const bare = v2.applyOverrides(component, { type: "question", ref: parsedRef.ref, ...(parsedRef.id && { id: parsedRef.id }), ...(parsedRef.visible !== undefined && { visible: parsedRef.visible }), ...(parsedRef.layout && { layout: parsedRef.layout }) });
          if (!same(bare, expected)) nontrivial++;
          const refs = new Set<object>();
          const collect = (v: any) => { if (v && typeof v === "object") { refs.add(v); Object.values(v).forEach(collect); } };
          collect(component); collect(parsedRef);
          const walk = (v: any): void => { if (v && typeof v === "object") { if (refs.has(v)) aliased++; Object.values(v).forEach(walk); } };
          walk(actual); objectsWalked++;
          if (parsedRef.overrides) withOverrides++;
          for (const k of ["required", "validation", "options", "config", "parts", "label", "hint", "repeat"]) if (parsedRef.overrides?.[k] !== undefined) { const b2 = v2.applyOverrides(component, { ...parsedRef, overrides: Object.fromEntries(Object.entries(parsedRef.overrides).filter(([kk]) => kk !== k)) }); if (!same(b2, expected)) perKey.set(k, (perKey.get(k) ?? 0) + 1); }
          if (!same(actual, expected))
            failures.push(`${src}\n  expected ${JSON.stringify(sorted(expected))}\n  actual   ${JSON.stringify(sorted(actual))}`);
          checked++;
          recipes.add(file);
        } catch (e) {
          failures.push(`${src}: ${(e as Error).message.slice(0, 400)}`);
        }
      }
    }
    if (at !== fields.length) failures.push(`${file} ${step.stepId}: walked ${at} of ${fields.length}`);
  });
}
console.log(`recipes: ${files.length}; refs checked: ${checked} in ${recipes.size} recipes`);
console.log("| pattern | uses | recipes |");
for (const [k, e] of [...counts].sort(([a], [b]) => a.localeCompare(b)))
  console.log(`| ${k} | ${e.n} | ${e.recipes.size} |`);
console.log(`failures: ${failures.length}`);
console.log(`aliased objects: ${aliased} over ${objectsWalked} results`);
console.log(`refs with overrides: ${withOverrides}; refs whose overrides change the result: ${nontrivial}`);
console.log(`refs where dropping that override key breaks parity: ${JSON.stringify([...perKey])}`);
for (const f of failures.slice(0, 20)) console.log(f);
