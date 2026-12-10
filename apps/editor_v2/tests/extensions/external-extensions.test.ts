import { serializedNodes } from "../helpers/serialized-test-data";
import { expect, test } from "vitest";
import { $getRoot, HISTORY_PUSH_TAG, REDO_COMMAND, UNDO_COMMAND } from "lexical";
import { createHeadlessEditor, defineEditor, executeAction } from "@/editor";
// The form's own settings adapter, which a field's controls edit through (onSettings)
import { $setSettings } from "../../src/forms/canvas/form-nodes";
import { HistoryModule, TextModule } from "@/editor/modules";
import { defineFormEditor, FormRegistryModule } from "../../src/forms";
import { govbbFormModules } from "../../src/presets/govbb-form";
import { NoticeModule } from "./notice-module";
import { NoticeFormModule } from "./notice-form";
import { ReferenceFieldModule } from "./reference-field";
import { applicantRegistry } from "./applicant-preset";

const formModules = [...govbbFormModules, NoticeFormModule(), ReferenceFieldModule()];

test("public Notice module is ordinary content with owned settings, validation, insertion, undo and JSON reload", () => {
  const content = defineEditor([TextModule(), HistoryModule(), NoticeModule()]);
  expect(content.nodes.some((node) => node.type === "form-title" || node.type === "input")).toBe(
    false,
  );
  const editor = createHeadlessEditor(content);

  try {
    const initial = editor.getEditorState().toJSON();
    const targetKey = editor.read(() => $getRoot().getLastChild()!.getKey());
    expect(executeAction(editor, content, "example-notice", { targetKey }).executed).toBe(true);
    editor.update(
      () => $setSettings($getRoot().getFirstChild()!, { tone: "warning", retained: "literal" }),
      { discrete: true, tag: HISTORY_PUSH_TAG },
    );
    const edited = editor.getEditorState().toJSON();
    const reloaded = createHeadlessEditor(content, edited);

    try {
      expect(reloaded.getEditorState().toJSON()).toEqual(edited);
    } finally {
      reloaded.dispose();
    }

    editor.update(() => editor.dispatchCommand(UNDO_COMMAND, undefined), { discrete: true });
    expect(editor.getEditorState().toJSON()).not.toEqual(edited);
    editor.update(() => editor.dispatchCommand(REDO_COMMAND, undefined), { discrete: true });
    expect(editor.getEditorState().toJSON()).toEqual(edited);
    expect(edited).not.toEqual(initial);
    const bad = structuredClone(edited);
    serializedNodes(bad)[0]!.$!.settings!.tone = "urgent";
    expect(() => createHeadlessEditor(content, bad)).toThrow("Notice tone");
    expect(() => createHeadlessEditor(defineEditor([TextModule()]), edited)).toThrow(
      "Unsupported node example-notice",
    );
  } finally {
    editor.dispose();
  }
});

test("native field and content modules compose, but a kind the contract doesn't define can't be in a definition (#65)", () => {
  // The modules install beside the built-ins
  expect(() => defineFormEditor({ modules: formModules })).not.toThrow();
  // A registry entry is a definition's fragment: the contract refuses its custom kinds, where they are
  expect(() =>
    defineFormEditor({
      modules: [
        ...formModules,
        FormRegistryModule(applicantRegistry, { key: "example:applicants" }),
      ],
    }),
  ).toThrow("Registry example/applicant: Invalid input at steps.0.elements.2");
});

test("public native extensions reject overlapping claims and duplicate registrations", () => {
  expect(() => defineFormEditor({ modules: [...formModules, ReferenceFieldModule()] })).toThrow(
    "Overlapping native fields claims",
  );
  expect(() =>
    defineFormEditor({ modules: [...govbbFormModules, FormRegistryModule(applicantRegistry)] }),
  ).toThrow();
});
