import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
const W = process.env.W!;
(async () => { const { hydrateForm } = await import(join(W, "apps/api/src/registry/hydrate-form.ts"));
const { v2 } = await import(join(W, "packages/form-types/src/index.ts"));

const dir = join(W, "apps/api/src/forms/form-definitions/recipes");
const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
const ROLE: Record<string, string> = { "check-your-answers": "r", declaration: "d", "submission-confirmation": "c" };
const out: Record<string, unknown> = {};
const orders: Record<string, number> = {};
let withReview = 0, injected = 0, regexFail: string[] = [];
const repeats: any[] = [];
const roleBehaviours: string[] = [];
const roleElems: string[] = [];
const contentOnlyQ: string[] = [];
const intros: string[] = [];
const firstHidden: string[] = [];
const hideRef: string[] = [];
const v2fail: string[] = [];
const sharedFields: string[] = [];
const notLast: string[] = [];
const reviewTitles: string[] = [];
const confTitles: Record<string, number> = {};
const QTYPES = new Set<string>();
for (const f of files) {
  const recipe = JSON.parse(readFileSync(join(dir, f), "utf8"));
  let c;
  try { c = hydrateForm(recipe); } catch (e) { out[f] = String(e); continue; }
  const steps = c.steps as any[];
  // role string as v1 has it
  let s = steps.map((st) => ROLE[st.stepId] ?? "q").join("");
  orders[s.replace(/q+/g, "Q")] = (orders[s.replace(/q+/g, "Q")] ?? 0) + 1;
  if (s.includes("r")) withReview++;
  else {
    injected++;
    const i = s.indexOf("d") !== -1 ? s.indexOf("d") : s.indexOf("c");
    s = s.slice(0, i) + "r" + s.slice(i);
  }
  if (!/^q+(rd?c|x)$/.test(s)) regexFail.push(`${f}: ${s}`);
  if (steps.at(-1)?.stepId !== "submission-confirmation") notLast.push(f);
  for (const [i, st] of steps.entries()) {
    const role = ROLE[st.stepId];
    const raw = recipe.steps.find((r: any) => r.stepId === st.stepId);
    if (raw?.hideReferenceNumber !== undefined) hideRef.push(`${f}:${st.stepId} raw=${raw.hideReferenceNumber} hydrated=${st.hideReferenceNumber}`);
    const beh = (st.behaviours ?? []) as any[];
    if (role && beh.length) roleBehaviours.push(`${f}:${st.stepId}:${beh.map((b) => b.type)}`);
    if (role === "r" || role === "c") {
      const nonContent = st.elements.filter((e: any) => e.htmlType !== "content");
      if (nonContent.length) roleElems.push(`${f}:${st.stepId} has ${nonContent.map((e: any) => e.htmlType)}`);
      if (role === "r" && (st.elements.length || st.markdownContent)) roleElems.push(`${f}:${st.stepId} review has elements=${st.elements.length} md=${!!st.markdownContent}`);
    }
    if (role === "r") reviewTitles.push(`${st.title} | ${st.description ?? ""}`);
    if (role === "c") confTitles[st.title] = (confTitles[st.title] ?? 0) + 1;
    if (!role) {
      const qs = st.elements.filter((e: any) => e.htmlType !== "content");
      for (const e of st.elements) QTYPES.add(e.htmlType);
      if (qs.length === 0) (st.stepId === "intro" ? intros : contentOnlyQ).push(`${f}:${st.stepId}@${i} elems=${st.elements.length} md=${!!st.markdownContent}`);
      else if (st.stepId === "intro") intros.push(`${f}:intro@${i} HAS ${qs.length} fields`);
    }
    if (i === 0 && beh.some((b) => b.type === "stepConditionalOn")) firstHidden.push(`${f}:${st.stepId}`);
    if (beh.some((b) => b.type === "sharedFields")) sharedFields.push(`${f}:${st.stepId}`);
    const rep = beh.find((b) => b.type === "repeatable");
    if (rep) repeats.push({ f, step: st.stepId, role, ...rep });
  }
  // Minimal conversion to v2 pages, then parse.
  const pages: any[] = steps.map((st) => {
    const beh = (st.behaviours ?? []) as any[];
    const rep = beh.find((b) => b.type === "repeatable");
    const role = { r: "review", d: "declaration", c: "confirmation" }[ROLE[st.stepId] ?? ""] ?? "questions";
    const elements = [
      ...(st.markdownContent ? [{ id: `${st.stepId}-body`, type: "content", kind: "paragraph", content: "x" }] : []),
      ...st.elements.map((e: any) => e.htmlType === "content"
        ? { id: e.fieldId, type: "content", kind: "paragraph", content: "x" }
        : { id: e.fieldId, type: "question" }),
    ];
    return {
      id: st.stepId, role, title: st.title || "untitled",
      ...(st.description ? { description: st.description } : {}),
      ...(beh.some((b) => b.type === "stepConditionalOn") ? { visible: false } : {}),
      ...(rep ? { repeat: {
        min: Math.max(1, rep.min), ...(rep.max >= rep.min ? { max: rep.max } : {}),
        addLabel: rep.addAnotherLabel ?? "Add another?",
        ...(rep.instanceLabel ? { itemLabel: rep.instanceLabel } : {}) } } : {}),
      elements,
    };
  });
  if (!pages.some((p) => p.role === "review")) {
    const i = pages.findIndex((p) => p.role === "declaration") !== -1 ? pages.findIndex((p) => p.role === "declaration") : pages.findIndex((p) => p.role === "confirmation");
    pages.splice(i, 0, { id: "check-your-answers", role: "review", title: "Check your answers", elements: [] });
  }
  const r = v2.pagesSchema.safeParse(pages);
  if (!r.success) v2fail.push(`${f}: ${r.error.issues.slice(0, 3).map((x: any) => `${x.path.join(".")} ${x.message}`).join(" ; ")}`);
}
const repRecipes = new Set(repeats.map((r) => r.f));
console.log(JSON.stringify({
  recipes: files.length, hydrateErrors: out, orders, withReview, injected, regexFail, notLast,
  roleBehaviours, roleElems, intros, contentOnlyQ, firstHidden, hideRef, sharedFields,
  reviewTitles: [...new Set(reviewTitles)], confTitlesCount: Object.keys(confTitles).length,
  repeats: { steps: repeats.length, recipes: repRecipes.size,
    mins: [...new Set(repeats.map((r) => r.min))], maxs: [...new Set(repeats.map((r) => r.max))].sort((a, b) => a - b),
    maxBelowMin: repeats.filter((r) => r.max < r.min).length, minBelow1: repeats.filter((r) => r.min < 1).length,
    withAdd: repeats.filter((r) => r.addAnotherLabel).length, withoutAdd: repeats.filter((r) => !r.addAnotherLabel).map((r) => `${r.f}:${r.step} min=${r.min} max=${r.max}`),
    withItem: repeats.filter((r) => r.instanceLabel).length, onRole: repeats.filter((r) => r.role).length,
    firstStep: repeats.filter((r) => false).length },
  v2fail, elementTypes: [...QTYPES],
}, null, 1)); })();
