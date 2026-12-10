import { expect, test } from "vitest";
import {
  validateFormDefinition,
  type AnyFormDefinition,
  type NativeSchemaCapabilities,
} from "../../src/forms/formats/native/schema";

const form: AnyFormDefinition = {
  schemaVersion: 2,
  id: "module-validation",
  title: "Module validation",
  mode: "application",
  locale: "en-BB",
  timeZone: "America/Barbados",
  settings: { visibility: "draft", hiddenAnswers: "retain" },
  steps: [
    {
      id: "page",
      role: "questions",
      title: "Details",
      elements: [{ id: "person", type: "question", kind: "text", key: "person", label: "Person" }],
    },
    { id: "check", role: "review", title: "Check your answers", elements: [] },
    { id: "sent", role: "confirmation", title: "Sent", elements: [] },
  ],
};

const capabilities: NativeSchemaCapabilities = {
  fields: [{ kind: "text", valueType: "string" }],
  contents: [{ kind: "paragraph" }],
};

test("a kind the contract doesn't define is refused where it is, whatever module claims it (#65)", () => {
  const custom = structuredClone(form);
  custom.steps[0]!.elements.push({
    id: "reference",
    type: "question",
    kind: "external",
    key: "reference",
    label: "Reference",
    config: { peer: "person" },
  });

  const result = validateFormDefinition(custom, {
    ...capabilities,
    fields: [...capabilities.fields, { kind: "external", valueType: "string", validate: () => [] }],
  });

  expect(result.status).toBe("blocked");
  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({ code: "schema", path: ["steps", 0, "elements", 1] }),
  );
});

test("context display formats require the right value type and an installed format capability", () => {
  const next = structuredClone(form);
  next.steps[0]!.elements.push({
    id: "message",
    type: "content",
    kind: "paragraph",
    content: [{ context: "today", format: { type: "currency", currency: "BBD" } }],
  });
  // Moved: a display format against its value is the validator's (#90)
  expect(
    validateFormDefinition(next, capabilities).diagnostics.some(
      (issue) => issue.code === "bad-format",
    ),
  ).toBe(true);
  const message = next.steps[0]!.elements.at(-1)!;

  if (message.type !== "content") throw Error();
  message.content = [{ context: "today", format: { type: "date" } }];
  expect(
    validateFormDefinition(next, { ...capabilities, formats: [] }).diagnostics.some(
      (issue) => issue.code === "missing-module",
    ),
  ).toBe(true);
  expect(validateFormDefinition(next, { ...capabilities, formats: ["date"] }).status).toBe("ready");
});

test("a module's validation runs on the contract's kinds, and its failure is located and keeps the input", () => {
  const configured: NativeSchemaCapabilities = {
    ...capabilities,
    fields: [
      {
        kind: "text",
        valueType: "string",
        validate: () => {
          throw Error("Custom module failure");
        },
      },
    ],
  };

  const before = structuredClone(form),
    result = validateFormDefinition(form, configured);

  expect(result.status).toBe("blocked");
  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({
      code: "module-validation",
      blockId: "person",
      path: ["steps", 0, "elements", 0],
      message: "Custom module failure",
    }),
  );
  expect(form).toEqual(before);
});
