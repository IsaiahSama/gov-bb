import { jsonSettings } from "../helpers/serialized-test-data";
import { expect, test } from "vitest";
import { $getRoot } from "lexical";
import { $native } from "../../src/forms/formats/native/native-state";
import { $toggleHidden } from "../../src/forms/canvas/form-nodes";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import {
  nativeFormToSerialized,
  serializedToNativeForm,
} from "../../src/forms/formats/native/native-bindings";
import { rawNative } from "../../src/forms/formats/native/native-state";
import { syncNativeSource } from "../../src/forms/formats/native/native-source";
import { nativeSemanticEqual } from "../../src/forms/formats/native/schema/semantics";
import { lexicalToFormMarkdown } from "../../src/converters/lexical-to-form-markdown";
import { formMarkdownToLexical } from "../../src/converters/form-markdown-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import type { AnyFormDefinition } from "../../src/forms/formats/native/schema/types";
import { nativeBlocks } from "../../src/forms/formats/native/schema/references";

const form: AnyFormDefinition = {
  schemaVersion: 2,
  id: "source-controls",
  title: "Source controls",
  mode: "application",
  locale: "en-BB",
  timeZone: "America/Barbados",
  settings: { visibility: "preview", hiddenAnswers: "retain" },
  steps: [
    {
      id: "questions",
      role: "questions",
      title: "Questions",
      elements: [
        {
          id: "amount",
          type: "question",
          kind: "number",
          key: "amount-due",
          label: "Amount",
          required: { value: true, message: "Enter the amount" },
          default: 0,
          config: { width: "short" },
        },
        {
          id: "choice",
          type: "question",
          kind: "choice",
          label: "Choose a number",
          config: { selection: "single", presentation: "radio" },
          options: [
            { id: "zero", value: 0, label: "Zero" },
            { id: "two", value: 2, label: "Two" },
          ],
        },
      ],
    },
    { id: "confirmation", role: "confirmation", title: "Confirmation", elements: [] },
  ],
  logic: [
    {
      id: "always",
      when: true,
      actions: [{ type: "setRequired", target: "amount", value: false }],
    },
  ],
  calculated: [
    {
      id: "total",
      valueType: "number",
      expression: { op: "multiply", args: [{ answer: "amount" }, 2] },
    },
  ],
};

test("source sync preserves native omissions and false/zero values without modifying input", () => {
  const state = nativeFormToSerialized(form, govbbFormEditor),
    before = structuredClone(state);

  const synced = syncNativeSource(state, govbbFormEditor);
  expect(state).toEqual(before);
  expect(nativeSemanticEqual(serializedToNativeForm(synced, govbbFormEditor), form)).toBe(true);
});

test("editable source settings update native payloads while preserving identities and errors", () => {
  const state = nativeFormToSerialized(form, govbbFormEditor),
    nodes = state.root.children;

  const question = nodes.find((node) => rawNative(node).question?.id === "amount")!;
  question.$!.settings = {
    ...jsonSettings(question.$!.settings),
    required: false,
    width: "long",
    defaultAnswer: 10,
  };
  const option = nodes.find((node) => rawNative(node).option?.id === "zero")!;
  option.$!.settings = { ...jsonSettings(option.$!.settings), optionValue: "3" };
  const calculated = nodes.find((node) => rawNative(node).calculated)!;
  calculated.$!.settings = {
    native: {
      ...rawNative(calculated).calculated!,
      expression: { op: "multiply", args: [{ answer: "amount" }, 5] },
    },
  };
  const logic = nodes.find((node) => rawNative(node).logic)!;
  logic.$!.settings = {
    native: {
      ...rawNative(logic).logic!,
      rules: [
        {
          id: "always",
          when: true,
          actions: [{ type: "setRequired", target: "amount", value: true }],
        },
      ],
    },
  };

  const exported = serializedToNativeForm(
    syncNativeSource(state, govbbFormEditor),
    govbbFormEditor,
  );

  expect(nativeBlocks(exported).find((block) => block.id === "amount")).toMatchObject({
    id: "amount",
    key: "amount-due",
    required: { value: false, message: "Enter the amount" },
    default: 10,
    config: { width: "long" },
  });
  expect(nativeBlocks(exported).find((block) => block.id === "choice")).toMatchObject({
    options: [
      { id: "zero", value: 3 },
      { id: "two", value: 2 },
    ],
  });
  expect(nativeBlocks(exported).find((block) => block.id === "total")).toMatchObject({
    expression: { op: "multiply", args: [{ answer: "amount" }, 5] },
  });
  expect(exported.logic).toMatchObject([{ actions: [{ value: true }] }]);
});

test("omitting the source field alias preserves a submitted key while an explicit blank remains repairable", () => {
  const state = nativeFormToSerialized(form, govbbFormEditor);

  const question = state.root.children.find((node) => rawNative(node).question?.id === "amount")!;

  const settings = jsonSettings(question.$!.settings);
  question.$!.settings = settings;
  delete settings.fieldId;
  expect(
    nativeBlocks(
      serializedToNativeForm(syncNativeSource(state, govbbFormEditor), govbbFormEditor),
    ).find((block) => block.id === "amount"),
  ).toMatchObject({ key: "amount-due" });
  settings.fieldId = "";
  const synced = syncNativeSource(state, govbbFormEditor);
  expect(
    rawNative(synced.root.children.find((node) => rawNative(node).question?.id === "amount")!)
      .question?.key,
  ).toBe("");
});

test("malformed native source fences stay visible instead of reviving cached valid rules", () => {
  const state = nativeFormToSerialized(form, govbbFormEditor);
  const logic = state.root.children.find((node) => rawNative(node).logic)!;
  logic.$!.settings = { native: { rules: null, inactiveFutureValue: false } };
  const result = syncNativeSource(state, govbbFormEditor);

  const retained = result.root.children.find((node) => node.$?.id === logic.$!.id)!;

  expect(
    nativeSemanticEqual(rawNative(retained).logic, { rules: null, inactiveFutureValue: false }),
  ).toBe(true);
  expect(() => serializedToNativeForm(result, govbbFormEditor)).toThrow("valid logic payload");
  expect(rawNative(logic).logic?.rules).toHaveLength(1);
});

test("export refuses a malformed logic fence on its block rather than throwing (#120)", () => {
  const state = nativeFormToSerialized(form, govbbFormEditor);
  const logic = state.root.children.find((node) => rawNative(node).logic)!;
  logic.$!.settings = { native: { rules: null, inactiveFutureValue: false } };
  const editor = createHeadlessEditor(govbbFormEditor, syncNativeSource(state, govbbFormEditor));

  try {
    const result = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

    expect(result.status).toBe("blocked");
    // This draft has no review or confirmation page yet, which the contract also refuses
    expect(
      result.diagnostics.map(({ code, path, blockId }) => [code, path, blockId]),
    ).toContainEqual(["native-binding", [], logic.$!.id]);
  } finally {
    editor.dispose();
  }
});

test("editing readable Markdown attributes changes the exported native question", () => {
  const editor = createHeadlessEditor(
    govbbFormEditor,
    nativeFormToSerialized(form, govbbFormEditor),
  );

  try {
    const source = lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor);

    const changed = source
      .replace('width="short"', 'width="long"')
      .replace(/(\? Amount\n[^\n]*?) required(?=[ }])/, '$1 required="false"');

    expect(changed).not.toBe(source);
    const parsed = formMarkdownToLexical(changed, govbbFormEditor);
    expect(parsed.diagnostics.filter((issue) => issue.severity === "fatal")).toEqual([]);
    expect(parsed.state).toBeDefined();

    if (!parsed.state) return;

    const result = serializedToNativeForm(
      syncNativeSource(parsed.state, govbbFormEditor),
      govbbFormEditor,
    );

    expect(nativeBlocks(result).find((block) => block.id === "amount")).toMatchObject({
      config: { width: "long" },
    });
  } finally {
    editor.dispose();
  }
});

test("hiding and showing a native question preserves label visibility through Markdown reload", () => {
  const editor = createHeadlessEditor(
    govbbFormEditor,
    nativeFormToSerialized(form, govbbFormEditor),
  );

  try {
    for (const visible of [false, true]) {
      editor.update(
        () => {
          const label = $getRoot()
            .getChildren()
            .find((node) => {
              const native = $native(node);

              return native.owner === "amount" && native.part === "label";
            });

          if (!label) throw new Error("Question label was not imported");
          $toggleHidden(label);
        },
        { discrete: true },
      );
      const before = serializedToNativeForm(editor.getEditorState().toJSON(), govbbFormEditor);
      expect(nativeBlocks(before).find((block) => block.id === "amount")).toMatchObject({
        visible,
        parts: { label: { visible } },
      });
      const source = lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor);
      const parsed = formMarkdownToLexical(source, govbbFormEditor);
      expect(parsed.diagnostics.filter((issue) => issue.severity === "fatal")).toEqual([]);

      if (!parsed.state) throw new Error("Native question source did not parse");
      const reopened = createHeadlessEditor(govbbFormEditor, parsed.state);

      try {
        expect(serializedToNativeForm(reopened.getEditorState().toJSON(), govbbFormEditor)).toEqual(
          before,
        );
      } finally {
        reopened.dispose();
      }
    }
  } finally {
    editor.dispose();
  }
});
