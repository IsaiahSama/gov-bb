import { createEditor } from "../helpers/default-form";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { HeadingNode } from "@lexical/rich-text";
import { expect, test } from "vitest";
import {
  $createTextNode,
  $getRoot,
  $getSelection,
  $isParagraphNode,
  $isRangeSelection,
} from "lexical";
import { $enter } from "../../src/forms/canvas/structure/structure-editing";
import { $describe } from "../../src/forms/canvas/form-gutter";
import { $fields } from "../../src/forms/conditional-logic/logic-queries";
import { $mentionTargets } from "../../src/forms/mentions/mention-editor";
import {
  $createFormTitleNode,
  $createQuestionNode,
  $ensureBlockIds,
  $ensureQuestionFields,
  $questionKey,
} from "../../src/forms/canvas/form-nodes";
import {
  $createInputNode,
  $createLongAnswerNode,
  $createOptionNode,
  choiceKinds,
} from "../../src/forms/canvas/answer-nodes";
import { $setSettings } from "../../src/forms/canvas/block-state";
import { formNodes } from "../helpers/default-form";

const newEditor = () =>
  createEditor({
    nodes: [...formNodes, HeadingNode],
    onError: (e) => {
      throw e;
    },
  });

const run = (editor: ReturnType<typeof newEditor>, fn: () => void) =>
  editor.update(
    () => {
      fn();
      $ensureBlockIds($getRoot());
      $ensureQuestionFields($getRoot());
    },
    { discrete: true },
  );

const inputKinds = govbbFormEditor.fields
  .filter((field) => field.source.storage.type === "input")
  .map((field) => field.kind);

const drawnInputs = [
  ...inputKinds.map((kind) => () => $createInputNode(kind)),
  $createLongAnswerNode,
];

test("typing in short and long answers and the other drawn inputs leaves their slots empty", () => {
  for (const $make of drawnInputs) {
    const editor = newEditor();
    run(editor, () => {
      const input = $make();
      $getRoot().append($createFormTitleNode(), input);
      input.selectStart().insertText("A typed placeholder");
    });
    editor
      .getEditorState()
      .read(() => expect($getRoot().getLastChild()!.getTextContent()).toBe(""), { editor: editor });
  }
});

test("loading a saved draft clears old placeholder text from every drawn input", () => {
  const editor = newEditor();
  run(editor, () =>
    $getRoot().append($createFormTitleNode(), ...drawnInputs.map(($make) => $make())),
  );
  const draft = editor.getEditorState().toJSON();

  const text = {
    type: "text",
    version: 1,
    text: "Saved placeholder",
    format: 0,
    detail: 0,
    mode: "normal",
    style: "",
  };

  // Seed the saved JSON itself: a normal update would already have cleared this text.
  for (const block of draft.root.children.slice(1)) Object.assign(block, { children: [text] });
  editor.setEditorState(editor.parseEditorState(draft));
  editor.getEditorState().read(
    () =>
      expect(
        $getRoot()
          .getChildren()
          .slice(1)
          .map((node) => node.getTextContent()),
      ).toEqual(drawnInputs.map(() => "")),
    { editor: editor },
  );
});

test("stray input text cannot name a field in its menu, logic or mentions", () => {
  const editor = newEditor();
  run(editor, () => {
    const input = $createInputNode().append($createTextNode("Stray placeholder"));
    $getRoot().append($createFormTitleNode(), input);
    $ensureBlockIds($getRoot());
    $ensureQuestionFields($getRoot());
    expect($describe(input.getKey())!.menu.header).toMatchObject({
      name: "Unlabelled text input",
    });
    expect($fields()[0]!.title).toBe("Unlabelled text input");
    expect($mentionTargets().get($questionKey(input))).toBe("@Unlabelled text input");
    input.insertBefore($createQuestionNode().append($createTextNode("Event name")));
    expect($describe(input.getKey())!.menu.header!.name).toBe("Event name");
    $setSettings(input, { name: "Applicant's event" });
    expect($describe(input.getKey())!.menu.header!.name).toBe("Event name");
    expect($fields()[0]!.title).toBe("Event name");
    expect($mentionTargets().get($questionKey(input))).toBe("@Event name");
  });
});

test("logic treats only Checkboxes as multiple and keeps Dropdown's prompt as its untitled name", () => {
  const editor = newEditor();
  run(editor, () => {
    const options = choiceKinds.map((kind) =>
      $setSettings($createOptionNode(kind), {
        allowMultiple: true,
        placeholder: "Select a parish",
      }).append($createTextNode("Christ Church")),
    );

    $getRoot().append($createFormTitleNode(), ...options);
    $ensureBlockIds($getRoot());
    $ensureQuestionFields($getRoot());
    expect($fields().map(({ kind, multiple }) => [kind, multiple])).toEqual([
      ["checkboxes", true],
      ["multiple-choice", false],
      ["dropdown", false],
    ]);
    expect($describe(options[2]!.getKey())!.menu.header!.name).toBe("Select a parish");
    expect($fields()[2]!.title).toBe("Select a parish");
  });
});

test("Enter in an empty hidden input slot makes a text line after its box", () => {
  for (const $make of drawnInputs) {
    const editor = newEditor();
    run(editor, () => {
      const input = $make();
      $getRoot().append($createFormTitleNode(), input);
      input.selectStart();
      expect($enter()).toBe(false);
      const selection = $getSelection();

      if (!$isRangeSelection(selection)) throw new Error("Expected the input's caret");
      selection.insertParagraph();
      expect($getRoot().getChildAtIndex(1)!.is(input)).toBe(true);
      expect($isParagraphNode(input.getNextSibling())).toBe(true);
      expect($getRoot().getChildrenSize()).toBe(3);
    });
  }
});
