// #84 proof: convert every v1 field in the 95 recipes (hydrated as
// apps/api/src/registry/hydrate-form.ts does) and in the registry to a v2
// question by the table in questions.ts, parse it with v2.questionSchema, and
// check every htmlType and property in use is mapped or marked dropped.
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

// Every v1 property path, and what v2 does with it. A path missing here fails.
const TABLE: Record<string, string> = {
  fieldId: "id, key (#64)",
  htmlType: "kind",
  label: "label",
  hint: "hint",
  placeholder: "config.placeholder (text); dropped (select)",
  mask: "config.mask",
  step: "config.step (number) / config.stepSeconds (time)",
  multiple: "config.multiple (file); dropped (select)",
  defaultValue: "default",
  isDisabled: "disabled",
  isHidden: "visible: false; false dropped",
  options: "options (choice); dropped (text)",
  "option.label": "option label",
  "option.value": "option value (and id)",
  "option.disabled": "dropped",
  groups: "config.groups + options",
  "groups[].label": "group label",
  "groups[].higherRisk": "group higherRisk",
  "groups[].options": "options + group optionIds",
  geocodeTargets: "config.targets",
  "geocodeTargets.line2FieldId": "config.targets.line2",
  "geocodeTargets.parishFieldId": "config.targets.parish",
  "geocodeTargets.coordinatesFieldId": "config.targets.coordinates",
  ui: "(below)",
  "ui.width": "config.width; dropped on radio, date, file",
  "ui.hideLabel": "parts.label.visible false; false dropped",
  "ui.hidden": "kind hidden",
  "ui.indent": "layout.under; dropped on content (#81)",
  "ui.prefix": "config.prefix",
  validations: "required, validation (#76)",
  behaviours: "(below)",
  "behaviour fieldArray": "repeat",
  "behaviour fieldConditionalOn": "logic (#72), layout.under",
  "behaviour optionalIf": "logic (#72)",
  conditionalLabel: "logic (#72)",
  conditionalHint: "logic (#72)",
  content: "content blocks (#81)",
  variant: "content blocks (#81)",
  summary: "content blocks (#81)",
};

const counts = new Map<
  string,
  { fields: number; registry: number; recipes: Set<string> }
>();
const count = (k: string, src: string) => {
  const e = counts.get(k) ?? { fields: 0, registry: 0, recipes: new Set() };
  if (src.startsWith("registry ")) e.registry++;
  else {
    e.fields++;
    e.recipes.add(src);
  }
  counts.set(k, e);
};
const unmapped = new Set<string>();
const failures: string[] = [];
let jobstart: unknown;
let parsed = 0;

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

function convert(f: any, step: any[], src: string): unknown {
  const ht = f.htmlType;
  count(`htmlType ${ht}`, src);
  for (const [k, v] of Object.entries(f)) {
    if (v === undefined) continue;
    const paths = [k];
    if (k === "ui" || k === "geocodeTargets" || k === "metadata")
      paths.push(...Object.keys(v as object).map((kk) => `${k}.${kk}`));
    if (k === "options")
      for (const o of v as any[])
        paths.push(...Object.keys(o).map((ok) => `option.${ok}`));
    if (k === "groups")
      for (const g of v as any[]) {
        paths.push(...Object.keys(g).map((gk) => `groups[].${gk}`));
        for (const o of g.options)
          paths.push(...Object.keys(o).map((ok) => `option.${ok}`));
      }
    if (k === "behaviours")
      paths.push(...(v as any[]).map((b) => `behaviour ${b.type}`));
    for (const p of paths) {
      count(`prop ${p}`, src);
      if (!(p in TABLE)) unmapped.add(p);
    }
  }
  if (ht === "content") return undefined; // #81
  if (ht === "show-hide" && f.content) {
    count("show-hide holding only notices", src);
    return undefined; // an expandable (#81)
  }

  const ui = f.ui ?? {};
  const q: any = { type: "question", id: f.fieldId, label: f.label };
  if (f.hint) q.hint = f.hint;
  const req = f.validations?.required;
  if (req && req.value !== false)
    q.required = { value: true, message: req.error ?? "Required" };
  if (f.isHidden === true) q.visible = false;
  if (f.isDisabled) q.disabled = true;
  if (f.defaultValue !== undefined) q.default = f.defaultValue;
  if (ui.hideLabel === true) q.parts = { label: { visible: false } };
  const fa = f.behaviours?.find((b: any) => b.type === "fieldArray");
  if (fa) {
    q.repeat = { min: fa.min, max: fa.max };
    if (fa.addAnotherLabel) q.repeat.addLabel = fa.addAnotherLabel;
    else count("fieldArray without addAnotherLabel", src);
  }

  // layout.under, by the rule in questions.ts (layout-parity-84 checks it
  // against buildFieldGroups): the show-hide it names; else the option of a
  // question it names that sits at its own level, the inner one of two; else
  // (indent) below the question it reads.
  const l = level(f, step);
  const conds = (f.behaviours ?? []).filter(
    (b: any) => b.type === "fieldConditionalOn",
  );
  const optionHosts = conds.filter((b: any) => {
    const host = step.find((h) => h.fieldId === b.targetFieldId);
    return host && hostsOptions(host) && revealOption(b) !== null;
  });
  if (l?.startsWith("sh:")) {
    q.layout = { under: { block: l.slice(3) } };
    count("field a show-hide reveals", src);
  } else if (l) {
    const [, host, value] = l.split(":");
    const hostField = step.find((h) => h.fieldId === host);
    if (!hostField.options.some((o: any) => o.value === value))
      failures.push(`${src} ${f.fieldId}: no option ${value}`);
    q.layout = { under: { question: host, option: kebab(value!) } };
    count("field nested under one option", src);
    if (new Set(optionHosts.map((b: any) => b.targetFieldId)).size > 1)
      count("field nested under one option, naming two hosts", src);
  } else if (optionHosts.length) {
    count("field revealed by an option but not nested", src);
  } else if (ui.indent) {
    const host = conds[0].targetFieldId;
    q.layout = { under: { block: host } };
    count("indented field nested nowhere", src);
  }
  if (ui.indent) {
    count("ui.indent on a field", src);
    if (!q.layout) failures.push(`${src} ${f.fieldId}: indent, no layout`);
  }

  const config: any = {};
  const drawsWidth = !["radio", "date", "file"].includes(ht);
  if (f.isHidden !== undefined) count(`isHidden ${f.isHidden}`, src);
  if (ui.hideLabel !== undefined) count(`ui.hideLabel ${ui.hideLabel}`, src);
  if (fa) count("fieldArray", src);
  if (ui.width) {
    if (drawsWidth) {
      config.width = ui.width;
      count("ui.width mapped", src);
    }
    else count(`ui.width dropped on ${ht}`, src);
  }
  if (f.placeholder) {
    if (ht === "select") count("placeholder dropped on select", src);
    else config.placeholder = f.placeholder;
  }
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
  if (f.options && !["radio", "select", "checkbox"].includes(ht))
    count(`options dropped on ${ht}`, src);

  const option = (o: any) => ({
    id: kebab(o.value),
    label: o.label,
    value: o.value,
  });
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
  if (ui.hidden) {
    count("ui.hidden", src);
    return { type: "question", id: f.fieldId, kind: "hidden", label: f.label };
  }
  if (ht in kinds) q.kind = kinds[ht];
  else if (ht === "radio" || ht === "select" || ht === "checkbox") {
    q.kind = "choice";
    q.options = f.options.map(option);
    // Owner decision on #84: jobstart's checkbox with no options becomes a
    // one-option checkbox. The option carries the text; the question's label
    // is hidden, so it shows once.
    if (ht === "checkbox" && f.options.length === 0 && !src.startsWith("registry ")) {
      q.label = f.label.trim();
      q.options = [{ id: "currently-working-here", label: q.label, value: "currently-working-here" }];
      q.parts = { label: { visible: false } };
      jobstart = q;
    }
    const one = ht === "checkbox" && q.options.length === 1;
    if (one) count("checkbox with one option", src);
    if (ht === "checkbox" && f.options.length > 1)
      count("checkbox with several options", src);
    if (f.options.length === 0) count(`${ht} with no options`, src);
    config.selection = ht === "checkbox" && !one ? "multiple" : "single";
    config.presentation =
      ht === "radio" ? "radio" : ht === "select" ? "dropdown" : "checkboxes";
  } else if (ht === "checkbox-accordion") {
    q.kind = "choice";
    q.options = f.groups.flatMap((g: any) => g.options.map(option));
    config.selection = "multiple";
    config.presentation = "accordion";
    config.groups = f.groups.map((g: any, i: number) => ({
      id: `group-${i + 1}`,
      label: g.label,
      ...(g.higherRisk !== undefined && { higherRisk: g.higherRisk }),
      optionIds: g.options.map((o: any) => kebab(o.value)),
    }));
  } else if (ht === "show-hide") {
    q.kind = "boolean";
    config.presentation = "disclosure";
    q.review = false;
    count("show-hide as a boolean", src);
  } else failures.push(`${src} ${f.fieldId}: no kind for ${ht}`);
  if (Object.keys(config).length) q.config = config;
  return q;
}

function check(f: any, step: any[], src: string) {
  const q = convert(f, step, src);
  if (q === undefined) return;
  const result = v2.questionSchema.safeParse(q);
  if (result.success) parsed++;
  else
    failures.push(
      `${src} ${f.fieldId}: ${JSON.stringify(result.error.issues).slice(0, 300)}`,
    );
}

const dir = join(ROOT, "apps/api/src/forms/form-definitions/recipes");
const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
for (const file of files) {
  const recipe = JSON.parse(readFileSync(join(dir, file), "utf8"));
  for (const el of recipe.steps.flatMap((s: any) => s.elements)) {
    const ref: string = el.ref;
    count(
      ref.startsWith("blocks/")
        ? "ref blocks/…"
        : ref.startsWith("components/generic-")
          ? "ref components/generic-*"
          : ref === "components/content"
            ? "ref components/content"
            : "ref a named component",
      file,
    );
  }
  for (const step of hydrateForm(recipe).steps)
    for (const f of step.elements) check(f, step.elements, file);
}
for (const [ref, c] of Object.entries(REGISTRY_COMPONENTS))
  check(c, [c], `registry ${ref}`);
for (const [ref, b] of Object.entries(REGISTRY_BLOCKS))
  for (const c of (b as any).elements)
    check(c, (b as any).elements, `registry ${ref}`);

console.log(`recipes: ${files.length}`);
console.log("| key | recipe uses | recipes | registry uses |");
for (const [k, e] of [...counts].sort(([a], [b]) => a.localeCompare(b)))
  console.log(`| ${k} | ${e.fields} | ${e.recipes.size} | ${e.registry} |`);
// The spec sample in questions.spec.ts ("checkbox with no options").
const expected = {
  type: "question",
  id: "previous-working-here",
  kind: "choice",
  label: "I am currently working here",
  parts: { label: { visible: false } },
  options: [
    {
      id: "currently-working-here",
      label: "I am currently working here",
      value: "currently-working-here",
    },
  ],
  config: { selection: "single", presentation: "checkboxes" },
};
const sorted = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sorted)
    : v && typeof v === "object"
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as any)[k])]))
      : v;
console.log(
  "jobstart previous-working-here equals the spec sample:",
  JSON.stringify(sorted(jobstart)) === JSON.stringify(sorted(expected)),
  JSON.stringify(jobstart),
);
console.log("\nunmapped paths:", [...unmapped]);
console.log(`parsed: ${parsed}; failures: ${failures.length}`);
for (const f of failures.slice(0, 30)) console.log("  ", f);
