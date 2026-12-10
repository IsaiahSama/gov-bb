import { describe, expect, test } from "vitest";
import { $getRoot, $createTextNode } from "lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { nativeSemanticEqual } from "../../src/forms/formats/native/schema/semantics";
import { $native } from "../../src/forms/formats/native/native-state";
import {
  $updateSettings,
  $isQuestionNode,
  $isPageTitleNode,
} from "../../src/forms/canvas/form-nodes";
import type { AnyFormDefinition } from "../../src/forms/formats/native/schema/types";
import pension from "../fixtures/forms/v2/pension.json";
import severance from "../fixtures/forms/v2/severance.json";
import nis from "../fixtures/forms/v2/nis.json";
import identity from "../fixtures/forms/v2/examples/passport-example.json";
import repeat from "../fixtures/forms/v2/examples/repeat-example.json";
import { nativeBlocks } from "../../src/forms/formats/native/schema/references";
import { $blockZone, $dropBlocks } from "../../src/forms/canvas/structure";

export const basicNativeForm: AnyFormDefinition = {
  schemaVersion: 2,
  id: "editable-native-form",
  title: "Editable native form",
  mode: "application",
  locale: "en-BB",
  timeZone: "America/Barbados",
  settings: { visibility: "preview", hiddenAnswers: "retain" },
  steps: [
    {
      id: "first-page",
      role: "questions",
      title: ["About ", { text: "you", marks: ["bold"] }],
      elements: [
        {
          id: "name",
          type: "question",
          kind: "text",
          key: "first-name",
          label: "Your name",
          hint: "As shown on your passport",
          required: { value: false, message: "Enter your name" },
          default: "",
          config: { width: "long" },
        },
        {
          id: "choice",
          type: "question",
          kind: "choice",
          label: "Pick a number",
          config: { selection: "single", presentation: "radio" },
          options: [
            { id: "one", value: 0, label: "Zero" },
            { id: "two", value: 2, label: "Two" },
          ],
        },
      ],
    },
    { id: "check-your-answers", role: "review", title: "Check your answers", elements: [] },
    {
      id: "confirmation",
      role: "confirmation",
      title: "Application submitted",
      elements: [],
    },
  ],
};

describe("native form converters", () => {
  for (const [name, form] of Object.entries({
    basic: basicNativeForm,
    pension,
    severance,
    nis,
    identity,
    repeat,
  }))
    test(`${name} imports editable content and exports the same native meaning`, () => {
      const result = formSchemaToLexical(form, govbbFormEditor);
      expect(result.diagnostics).toEqual([]);
      expect(result.status).toBe("ready");

      if (result.status !== "ready") return;
      const editor = createHeadlessEditor(govbbFormEditor, result.state);

      try {
        const before = editor.getEditorState().toJSON();
        const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
        expect(exported.status).toBe("ready");
        expect(nativeSemanticEqual(exported.schema, form)).toBe(true);
        expect(lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor)).toEqual(
          exported,
        );
        expect(editor.getEditorState().toJSON()).toEqual(before);
      } finally {
        editor.dispose();
      }
    });

  test("editing real nodes and controls changes JSON while identities and typed literals stay stable", () => {
    const result = formSchemaToLexical(basicNativeForm, govbbFormEditor);
    expect(result.status).toBe("ready");

    if (result.status !== "ready") return;
    const editor = createHeadlessEditor(govbbFormEditor, result.state);

    try {
      editor.update(
        () => {
          const label = $getRoot()
            .getChildren()
            .find((node) => $isQuestionNode(node) && $native(node).owner === "name");

          if ($isQuestionNode(label)) label.clear().append($createTextNode("Your full name"));

          const answer = $getRoot()
            .getChildren()
            .find((node) => $native(node).question?.id === "name")!;

          $updateSettings(answer, { required: true, width: "short" });
          const page = $getRoot().getChildren().find($isPageTitleNode)!;
          page.clear().append($createTextNode("Tell us about yourself"));
        },
        { discrete: true },
      );
      const result = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
      expect(result.status).toBe("ready");
      const question = nativeBlocks(result.schema!).find((block) => block.id === "name");
      expect(question).toMatchObject({
        id: "name",
        key: "first-name",
        label: "Your full name",
        required: { value: true, message: "Enter your name" },
        default: "",
        config: { width: "short" },
      });
      expect(nativeBlocks(result.schema!)[0]).toMatchObject({ title: "Tell us about yourself" });
      expect(nativeBlocks(result.schema!)[2]).toMatchObject({
        options: [
          { id: "one", value: 0, label: "Zero" },
          { id: "two", value: 2, label: "Two" },
        ],
      });
    } finally {
      editor.dispose();
    }
  });

  test("the editing document stays flat, and dragging a question to another page moves it to that step (#42)", () => {
    const form = structuredClone(basicNativeForm);
    form.steps.splice(1, 0, {
      id: "contact",
      role: "questions",
      title: "Contact",
      elements: [{ id: "email", type: "question", kind: "email", label: "Email" }],
    });
    const result = formSchemaToLexical(form, govbbFormEditor);

    if (result.status !== "ready") throw Error("Import failed");
    const editor = createHeadlessEditor(govbbFormEditor, result.state);

    try {
      editor.update(
        () => {
          const nodes = $getRoot().getChildren();
          // Pages are boundaries in one run of blocks: the form title opens the first, a page break each other
          expect(nodes.filter((node) => $native(node).page).map((node) => node.getType())).toEqual([
            "form-title",
            "widget",
            "widget",
            "widget",
          ]);

          const name = nodes.find(
              (node) => $isQuestionNode(node) && $native(node).owner === "name",
            )!,
            email = nodes.find((node) => $native(node).question?.id === "email")!;

          $dropBlocks(name, $blockZone(email));
        },
        { discrete: true },
      );
      const moved = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
      expect(moved.diagnostics).toEqual([]);
      expect(
        moved.schema!.steps.map((step) => [step.id, step.elements.map((block) => block.id)]),
      ).toEqual([
        ["first-page", ["choice"]],
        ["contact", ["email", "name"]],
        ["check-your-answers", []],
        ["confirmation", []],
      ]);
      expect(nativeBlocks(moved.schema!).find((block) => block.id === "name")).toEqual(
        nativeBlocks(form).find((block) => block.id === "name"),
      );
    } finally {
      editor.dispose();
    }
  });

  test("rejects future formats and preserves the original object", () => {
    const original = { ...basicNativeForm, schemaVersion: 3 };
    const result = formSchemaToLexical(original, govbbFormEditor);
    expect(result.status).toBe("blocked");

    if (result.status === "blocked") expect(result.recovery.original).toBe(original);
  });
});
