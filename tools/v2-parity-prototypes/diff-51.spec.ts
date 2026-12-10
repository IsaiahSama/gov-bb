// #51: the reviewer's diff.spec.ts, run against each reader as it now reads
// (CAMS readPath, the email processor's own resolver, payment's readAnswer and
// string check, the catchment fill's readAnswer/writeAnswer).
import { readAnswer, writeAnswer } from "@/forms/submissions/answers";
import { readPath } from "@/forms/submissions/processors/webhook-mapping";
import { EmailProcessor } from "@/forms/submissions/processors/email.processor";
const newEmail = (values: unknown, p: string): unknown =>
  (EmailProcessor.prototype as any).resolveSubmittedRecipient({ values }, p);

import * as fs from "node:fs";
const OUT = "/tmp/claude-1000/s/762182574734/scratchpad/diff-51.out";
const log = (...a: unknown[]) => fs.appendFileSync(OUT, a.join(" ") + "\n");
type V = Record<string, any>;
// ---- old readers, copied from a1412369 ----
function asString(value: unknown): string | null {
  if (typeof value === "string") { const t = value.trim(); return t.length > 0 ? t : null; }
  if (Array.isArray(value)) {
    const e = value.filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter((v) => v.length > 0);
    return e.length > 0 ? e.join(", ") : null;
  }
  return null;
}
function oldCams(values: V, path: string): string | null {
  const dot = path.indexOf("."); if (dot === -1) return null;
  const step = values[path.slice(0, dot)]; if (!step || Array.isArray(step)) return null;
  return asString(step[path.slice(dot + 1)]);
}
function oldCatch(values: V, path: string): unknown {
  const dot = path.indexOf("."); if (dot === -1) return undefined;
  const step = values[path.slice(0, dot)]; if (!step || Array.isArray(step)) return undefined;
  return step[path.slice(dot + 1)];
}
function oldCatchWrite(values: V, path: string, point: unknown): V {
  const dot = path.indexOf(".");
  const stepId = path.slice(0, dot); const fieldId = path.slice(dot + 1);
  const step = values[stepId]; const stepValues = step && !Array.isArray(step) ? step : {};
  return { ...values, [stepId]: { ...stepValues, [fieldId]: point } };
}
function oldEmail(values: V, path: string): unknown {
  const [stepId, fieldId] = path.split(".");
  const sv = values[stepId];
  return sv && !Array.isArray(sv) ? sv[fieldId as string] : undefined;
}
function oldPay(obj: unknown, path: string): string | undefined {
  const r = path.split(".").reduce<unknown>((acc, k) => acc && typeof acc === "object" ? (acc as any)[k] : undefined, obj);
  return typeof r === "string" ? r : undefined;
}
// ---- fixture ----
// The reviewer's fixture: it also holds shapes expandSubmission rejects
// (non-object steps) or that no contract can name (a dotted field key).
const ALL: V = JSON.parse(JSON.stringify({
  "s-obj": { "f-str": " a@b.c ", "f-arr": ["x@y.z", " ", "p"], "f-obj": { sub: "deep", "0": "zero" }, "f-num": 5, "f-null": null, "f-false": false, "a.b": "dotted", "f-empty": "" },
  "s-rep": [{ "f-str": "r0", sub: "rs", "f-arr": ["e0"] }, { "f-str": "r1" }],
  "s-str": "abc", "s-num": 7, "s-true": true, "s-false": false, "s-null": null,
}));
// What a validated v1 submission can hold: steps are objects or lists of
// objects, field keys are kebab-case ids, answers are any JSON.
const VALIDATED: V = JSON.parse(JSON.stringify({
  "s-obj": { "f-str": " a@b.c ", "f-arr": ["x@y.z", " ", "p"], "f-obj": { sub: "deep", "0": "zero" }, "f-num": 5, "f-null": null, "f-false": false, "f-empty": "", constructor: "own" },
  "s-rep": [{ "f-str": "r0", sub: "rs", "f-arr": ["e0"] }, { "f-str": "r1" }],
  constructor: { "f-str": "c@d.e" },
}));
const steps = ["s-obj", "s-rep", "s-str", "s-num", "s-true", "s-false", "s-null", "s-missing", "constructor"];
const segs = ["f-str", "f-arr", "f-obj", "f-num", "f-null", "f-false", "f-empty", "f-missing", "a", "b", "0", "1", "length", "sub", "constructor", ""];
const paths: string[] = [...steps];
for (const s of steps) for (const a of segs) {
  paths.push(`${s}.${a}`);
  for (const b of segs) { paths.push(`${s}.${a}.${b}`); for (const c of ["sub", "0", "x"]) paths.push(`${s}.${a}.${b}.${c}`); }
}
const n = (p: string) => p.split(".").length;
const emailOutcome = (r: unknown) => !r ? "NO_RECIPIENT" : typeof r === "string" ? `SEND:${r}` : "FAILED(TypeError)";
const payOutcome = (r: unknown) => typeof r === "string" && r ? `OK:${r}` : "THROW";

it.each([["ALL", ALL], ["VALIDATED", VALIDATED]] as const)("compares old and new readers on %s", (name, VALUES) => {
  log("FIXTURE", name);
  const diffs: Record<string, Record<number, string[]>> = {};
  const note = (reader: string, p: string, o: unknown, nw: unknown) => {
    ((diffs[reader] ??= {})[n(p)] ??= []).push(`${p}: old=${JSON.stringify(o)} new=${JSON.stringify(nw)}`);
  };
  for (const p of paths) {
    const r = readAnswer(VALUES as any, p);
    const c0 = oldCams(VALUES, p), c1 = readPath(VALUES as any, p);
    if (c0 !== c1) note("cams", p, c0, c1);
    const k0 = oldCatch(VALUES, p);
    if (!Object.is(k0, r) && JSON.stringify(k0) !== JSON.stringify(r)) note("catchRead", p, k0 === undefined ? "undef" : typeof k0 === "function" ? "fn" : k0, r === undefined ? "undef" : typeof r === "function" ? "fn" : r);
    const e0 = emailOutcome(oldEmail(VALUES, p)), e1 = emailOutcome(newEmail(VALUES, p));
    if (e0 !== e1) note("email", p, e0, e1);
    const p0 = payOutcome(oldPay(VALUES, p)), p1 = payOutcome(r);
    if (p0 !== p1) note("payment", p, p0, p1);
    const w0 = JSON.stringify(oldCatchWrite(VALUES, p, "PT")); let w1: string; try { w1 = JSON.stringify(writeAnswer(VALUES as any, p, "PT")); } catch (e) { w1 = "THROWS " + (e as Error).message; }
    if (w0 !== w1) note(n(p) > 2 && w1.startsWith("THROWS") ? "catchWriteRefused" : "catchWrite", p, w0.length > 200 ? "..." : w0, w1.length > 200 ? "..." : w1);
  }
  const summary: Record<string, Record<number, number>> = {};
  for (const [r, byN] of Object.entries(diffs)) for (const [k, list] of Object.entries(byN)) (summary[r] ??= {})[+k] = list.length;
  log("TOTAL PATHS", paths.length, "by seg", [1, 2, 3, 4].map((k) => paths.filter((p) => n(p) === k).length));
  log("SUMMARY", JSON.stringify(summary));
  for (const [r, byN] of Object.entries(diffs)) for (const k of ["1", "2"]) for (const l of (byN as any)[k] ?? []) log("DIFF", r, k, l);
  for (const r of ["payment", "email", "cams"]) for (const k of ["3", "4"]) for (const l of (diffs[r] as any)?.[k] ?? []) log("DIFF", r, k, l);
  for (const k of ["3", "4"]) log("SAMPLE catchRead", k, ((diffs.catchRead as any)?.[k] ?? []).slice(0, 6).join("\n   "));
});
