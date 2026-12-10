import { join } from "node:path";
const { v2 } = await import(join(process.argv[2]!, "packages/form-types/src/index.ts"));
const text = (id: string, rest: object = {}) => ({ type: "question", id, kind: "text", label: "A question", ...rest });
const choice = (config: object) => ({
  type: "question", id: "a-choice", kind: "choice", label: "A choice",
  options: [{ id: "yes", label: "yes", value: "yes" }, { id: "no", label: "no", value: "no" }], config,
});
const group = (id: string, ...optionIds: string[]) => ({ id, label: id, optionIds });
const cases: [string, any, unknown][] = [
  ["hidden id", v2.questionSchema, text("Coordinates", { kind: "hidden" })],
  ["hidden key", v2.questionSchema, text("a", { kind: "hidden", key: "a.b" })],
  ["label 42", v2.questionSchema, text("a", { label: 42 })],
  ["visible no", v2.questionSchema, text("a", { visible: "no" })],
  ["validation obj", v2.questionSchema, text("a", { validation: { required: true } })],
  ["loose part", v2.questionSchema, text("a", { parts: { label: { visible: false, hidden: true } } })],
  ["number mask", v2.questionSchema, text("a", { kind: "number", config: { mask: "999" } })],
  ["prefix empty", v2.questionSchema, text("a", { kind: "number", config: { prefix: "" } })],
  ["date config", v2.questionSchema, text("a", { kind: "date", config: { width: "short" } })],
  ["presentation grid", v2.questionSchema, choice({ selection: "multiple", presentation: "grid" })],
  ["selection some", v2.questionSchema, choice({ selection: "some", presentation: "radio" })],
  ["group label 42", v2.questionSchema, choice({ selection: "multiple", presentation: "accordion", groups: [{ ...group("a", "yes", "no"), label: 42 }] })],
  ["ref key", v2.componentRefSchema, { type: "question", ref: "components/email", key: "a.b" }],
  ["ref type", v2.componentRefSchema, { type: "component", ref: "components/email" }],
  ["option visible", v2.optionSchema, { id: "yes", label: "Yes", value: "yes", visible: "no" }],
];
for (const [name, schema, value] of cases) {
  const r = schema.safeParse(value);
  console.log(r.success ? "ACCEPTED!" : "rejects", name, "=>", JSON.stringify(r.error?.issues.map((i: any) => [i.path.join("."), i.code, i.message.slice(0, 50)])));
}
