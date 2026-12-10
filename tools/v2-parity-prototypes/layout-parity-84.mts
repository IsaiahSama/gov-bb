// Compare the forms app's nesting (buildFieldGroups, copied verbatim from
// apps/forms/src/components/form-renderer.tsx) with the layout.under the
// convert-84 script assigns, over the 95 hydrated recipes.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
const ROOT = process.argv[2]!;
const { hydrateForm } = await import(join(ROOT, "apps/api/src/registry/hydrate-form.ts"));

function supportsOptionConditionals(field: any): boolean {
  return field.htmlType === "radio" || field.htmlType === "select" ||
    (field.htmlType === "checkbox" && (field.options?.length ?? 0) > 1);
}
function revealedOptionValue(behaviour: any): string | null {
  if (behaviour.type !== "fieldConditionalOn" || !("value" in behaviour)) return null;
  if (behaviour.operator === "equal" && !Array.isArray(behaviour.value)) return String(behaviour.value);
  if (behaviour.operator === "in" && Array.isArray(behaviour.value) && behaviour.value.length === 1) return String(behaviour.value[0]);
  return null;
}
function buildFieldGroups(fields: any[]): any[] {
  const groups: any[] = [];
  const controlledIds = new Set<string>();
  for (const field of fields) {
    if (controlledIds.has(field.id)) continue;
    if (field.htmlType === "show-hide") {
      const controlled = fields.filter((f) => f.behaviours?.some((b: any) =>
        b.type === "fieldConditionalOn" && "targetFieldId" in b && b.targetFieldId === field.fieldId));
      controlled.forEach((f) => controlledIds.add(f.id));
      groups.push({ type: "show-hide", toggle: field, controlled });
    } else if (supportsOptionConditionals(field)) {
      const conditionalsByOption = new Map<string, any[]>();
      for (const other of fields) {
        if (controlledIds.has(other.id) || other.id === field.id) continue;
        const optionValue = other.behaviours?.filter((b: any) =>
          b.type === "fieldConditionalOn" && "targetFieldId" in b && b.targetFieldId === field.fieldId)
          .map(revealedOptionValue).find((v: any) => v !== null);
        if (optionValue != null) {
          if (!conditionalsByOption.has(optionValue)) conditionalsByOption.set(optionValue, []);
          conditionalsByOption.get(optionValue)!.push(other);
          controlledIds.add(other.id);
        }
      }
      if (conditionalsByOption.size > 0) {
        groups.push({ type: "option-conditional", field, conditionalsByOption: new Map(
          [...conditionalsByOption.entries()].map(([v, revealed]) => [v, buildFieldGroups(revealed)])) });
      } else groups.push({ type: "plain", field });
    } else groups.push({ type: "plain", field });
  }
  return groups;
}
// Where each field ends up: "sh:<toggle>", "opt:<host>:<value>", or nothing.
function placements(groups: any[], out: Map<string, string[]>, ctx: string | null, rendered: Map<string, number>) {
  for (const g of groups) {
    if (g.type === "plain") { rendered.set(g.field.fieldId, (rendered.get(g.field.fieldId) ?? 0) + 1); continue; }
    if (g.type === "show-hide") {
      rendered.set(g.toggle.fieldId, (rendered.get(g.toggle.fieldId) ?? 0) + 1);
      for (const c of g.controlled) {
        rendered.set(c.fieldId, (rendered.get(c.fieldId) ?? 0) + 1);
        out.set(c.fieldId, [...(out.get(c.fieldId) ?? []), `sh:${g.toggle.fieldId}${ctx ? " (inside " + ctx + ")" : ""}`]);
      }
      continue;
    }
    rendered.set(g.field.fieldId, (rendered.get(g.field.fieldId) ?? 0) + 1);
    for (const [v, inner] of g.conditionalsByOption) {
      for (const ig of inner) {
        const f = ig.type === "show-hide" ? ig.toggle : ig.field;
        out.set(f.fieldId, [...(out.get(f.fieldId) ?? []), `opt:${g.field.fieldId}:${v}`]);
      }
      placements(inner, out, `opt:${g.field.fieldId}:${v}`, rendered);
    }
  }
}
// #84's rule, as the table in questions.ts states it: a field goes under the
// option of a question it names when that question sits at the field's own
// level (on the page, or under an option the field also names); with two, the
// inner one. A field naming a show-hide goes under it. Otherwise, the page.
function level(f: any, step: any[]): string | null {
  const conds = (f.behaviours ?? []).filter((b: any) => b.type === "fieldConditionalOn");
  const toggle = conds.map((b: any) => step.find((h) => h.fieldId === b.targetFieldId)).find((h: any) => h?.htmlType === "show-hide");
  if (toggle) return `sh:${toggle.fieldId}`;
  const named = new Set(conds.map((b: any) => `${b.targetFieldId}:${revealedOptionValue(b)}`));
  let best: string | null = null;
  for (const b of conds) {
    const host = step.find((h) => h.fieldId === b.targetFieldId);
    const value = revealedOptionValue(b);
    if (!host || !supportsOptionConditionals(host) || value === null) continue;
    const hostLevel = level(host, step);
    if (hostLevel === null) best ??= `opt:${host.fieldId}:${value}`;
    else if (hostLevel.startsWith("opt:") && named.has(hostLevel.slice(4))) best = `opt:${host.fieldId}:${value}`;
  }
  return best;
}
function scriptLayout(f: any, step: any[]): string | null {
  const l = level(f, step);
  if (l) return l;
  if (f.ui?.indent) return "indent:";
  return null;
}
const dir = join(ROOT, "apps/api/src/forms/form-definitions/recipes");
const optApp: string[] = [], shApp: string[] = []; let agree = 0, nestedApp = 0; const diffs: string[] = []; const dup: string[] = [];
const multiHost: string[] = [];
for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
  const recipe = JSON.parse(readFileSync(join(dir, file), "utf8"));
  for (const step of hydrateForm(recipe).steps) {
    const fields = step.elements.map((e: any, i: number) => ({ ...e, id: `${step.stepId}_${e.fieldId}#${i}` }));
    const out = new Map<string, string[]>(); const rendered = new Map<string, number>();
    placements(buildFieldGroups(fields), out, null, rendered);
    for (const [k, n] of rendered) if (n > 1) dup.push(`${file} ${step.stepId}.${k} rendered ${n}x`);
    for (const f of fields) {
      const hosts = new Set((f.behaviours ?? []).filter((b: any) => b.type === "fieldConditionalOn").map((b: any) => b.targetFieldId));
      if (hosts.size > 1) multiHost.push(`${file} ${f.fieldId} -> ${[...hosts].join(",")}`);
      if (f.htmlType === "content") continue;
      if (f.htmlType === "show-hide" && f.content) continue;
      const app = out.get(f.fieldId)?.join(" | ") ?? null;
      const scr = scriptLayout(f, fields); if (scr?.startsWith("opt:")) (globalThis as any).so = ((globalThis as any).so ?? 0) + 1; if (scr?.startsWith("opt:") && (f.ui?.hidden || f.htmlType === "show-hide")) console.log("ODD", file, f.fieldId);
      if (scr?.startsWith("opt:") && !app?.startsWith("opt:")) console.log("SCRONLY", file, f.fieldId, app); if (app?.startsWith("opt:") && !scr?.startsWith("opt:")) console.log("APPONLY", file, f.fieldId, scr);
      if (app) nestedApp++; if (app?.startsWith("opt:")) optApp.push(file); if (app?.startsWith("sh:")) shApp.push(file);
      const appNorm = app?.replace(/ \(inside .*\)$/, "") ?? null;
      if (appNorm === scr || (scr?.startsWith("indent:") && !app)) agree++;
      else diffs.push(`${file} ${step.stepId}.${f.fieldId}: app=${app} script=${scr}`);
    }
  }
}
console.log({ agree, nestedApp, diffs: diffs.length, optApp: optApp.length, optAppRecipes: new Set(optApp).size, shApp: shApp.length });
for (const d of diffs) console.log("  DIFF", d);
for (const d of dup) console.log("  DUP", d);
console.log("fields with conditions on several hosts:", multiHost.length);
for (const m of multiHost) console.log("  ", m);
console.log("script opt", (globalThis as any).so);
