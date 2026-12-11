/** @vitest-environment jsdom */
import { expect, test } from "vitest";
import {
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  REDO_COMMAND,
  UNDO_COMMAND,
  type LexicalNode,
} from "lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { registerEditorHistory } from "../../src/editor/core/history";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { lexicalToFormMarkdown } from "../../src/converters/lexical-to-form-markdown";
import { formMarkdownToLexical } from "../../src/converters/form-markdown-to-lexical";
import { nativeSemanticEqual, type AnyFormDefinition } from "../../src/forms/formats/native/schema";
import { $native } from "../../src/forms/formats/native/native-state";
import { $depth } from "../../src/forms/canvas/form-nodes";
import { $setDepth } from "../../src/forms/canvas/block-state";
import { $hostOf, $moveOut, $normalizeDepths } from "../../src/forms/canvas/nesting";
import { $enter } from "../../src/forms/canvas/structure/structure-editing";
import {
  $blockZone,
  $dropBlocks,
  $duplicateQuestion,
} from "../../src/forms/canvas/structure/structure-blocks";
import { $setFieldId } from "../../src/forms/canvas/form-gutter";
import { nativeDefinition } from "../helpers/native-definition";
import bindings from "../fixtures/forms/v2/bindings.json";

/*
 * A block placed under a choice question itself (`layout.under: { block }`), not one of its options (#296): the
 * recipe converter places a v1 field with `ui.indent` that shows for two options of a select there, as on the
 * offensive waste licence. The canvas draws a choice's options as its lines, so it shows such a block under the last
 * option, after that option's own blocks, and remembers which question it sits under.
 */

/** The fixture's radio, with a block under each option, then a question and a note under the radio itself. */
function underChoice(): AnyFormDefinition {
  const form = nativeDefinition(structuredClone(bindings)),
    elements = form.steps[0]!.elements;

  elements.splice(
    elements.findIndex((element) => element.id === "nested") + 1,
    0,
    {
      id: "two-note",
      type: "content",
      kind: "paragraph",
      content: "Under two",
      layout: { under: { question: "radio", option: "two" } },
    },
    {
      id: "about",
      type: "question",
      kind: "text",
      label: "About you",
      visible: false,
      layout: { under: { block: "radio" } },
    },
    {
      id: "about-note",
      type: "content",
      kind: "paragraph",
      content: "Under the radio",
      layout: { under: { block: "radio" } },
    },
  );
  form.logic = [
    {
      id: "show-about",
      when: {
        op: "any",
        conditions: [
          { op: "selected", question: "radio", option: "zero" },
          { op: "selected", question: "radio", option: "two" },
        ],
      },
      actions: [{ type: "setVisible", targets: ["about"], value: true }],
    },
    {
      id: "label-about",
      when: { op: "selected", question: "radio", option: "two" },
      actions: [{ type: "setLabel", target: "about", value: "About the two" }],
    },
  ];

  return form;
}

const open = (form: AnyFormDefinition) => {
  const imported = formSchemaToLexical(form, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  return createHeadlessEditor(govbbFormEditor, imported.state);
};

const save = (editor: ReturnType<typeof open>) =>
  lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

const element = (form: AnyFormDefinition | null, id: string) =>
  form!.steps.flatMap(({ elements }) => elements).find((e) => "id" in e && e.id === id);

const layouts = (form: AnyFormDefinition | null) =>
  form!.steps[0]!.elements.flatMap((e) =>
    "layout" in e && e.layout ? [[e.id, e.layout.under] as const] : [],
  );

const find = (match: (node: LexicalNode) => boolean) => $getRoot().getChildren().find(match)!;

const content = (id: string) => find((node) => $native(node).content?.id === id);

const label = (id: string) =>
  find((node) => $native(node).owner === id && $native(node).part === "label");

const option = (id: string) =>
  find((node) => $native(node).question?.id === "radio" && $native(node).option?.id === id);

// The fixture has a "paragraph" already, so a typed line is a new one
const typed = expect.stringMatching(/^paragraph-/);

/** Enter as the canvas runs it: the canvas's own, else Lexical's split at the caret, then depths settle. */
const enter = (block: () => LexicalNode, typed?: string) => {
  const at = block();

  if ($isElementNode(at)) at.selectEnd();
  const selection = $getSelection();

  if (!$enter() && $isRangeSelection(selection)) selection.insertParagraph();
  $normalizeDepths($getRoot());

  if (typed) $getSelection()!.insertText(typed);
};

/** Export the form after a change made as the canvas would. */
function edited(change: () => void) {
  const editor = open(underChoice());

  try {
    editor.update(change, { discrete: true });

    return save(editor);
  } finally {
    editor.dispose();
  }
}

test("a block under a choice question itself shows under its last option, after that option's own block (#296)", () => {
  const editor = open(underChoice());

  try {
    editor.read(() => {
      const two = option("two"),
        blocks = $getRoot().getChildren();

      for (const id of ["two-note", "about", "about-note"]) {
        const block = id === "about" ? label(id) : content(id);

        expect($depth(block)).toBe($depth(two) + 1);
        expect($hostOf(block)!.is(two)).toBe(true);
      }

      // The option's own block first, then those under the question itself
      expect(blocks.indexOf(content("two-note"))).toBeLessThan(blocks.indexOf(label("about")));
      expect(blocks.indexOf(label("about"))).toBeLessThan(blocks.indexOf(content("about-note")));
    });
  } finally {
    editor.dispose();
  }
});

test("a block under a choice question itself exports with the same layout and logic (#296)", () => {
  const form = underChoice(),
    editor = open(form);

  try {
    const exported = save(editor);

    expect(exported.diagnostics).toEqual([]);
    expect(element(exported.schema, "about")).toEqual(element(form, "about"));
    expect(element(exported.schema, "about-note")).toEqual(element(form, "about-note"));
    expect(exported.schema!.logic).toEqual(form.logic);
    expect(nativeSemanticEqual(exported.schema, form)).toBe(true);
  } finally {
    editor.dispose();
  }
});

test("one listed before the last option's own block still shows after it, and keeps its layout (#296)", () => {
  const form = underChoice(),
    elements = form.steps[0]!.elements,
    note = elements.splice(
      elements.findIndex((e) => e.id === "two-note"),
      1,
    )[0]!;

  elements.splice(elements.findIndex((e) => e.id === "about-note") + 1, 0, note);
  const exported = save(open(form));

  expect(exported.diagnostics).toEqual([]);
  expect(layouts(exported.schema)).toEqual(layouts(underChoice()));
});

test("a line typed after it is under the question too (#296)", () => {
  const exported = edited(() => enter(() => content("about-note"), "Typed"));

  expect(exported.diagnostics).toEqual([]);
  expect(layouts(exported.schema)).toEqual([
    ...layouts(underChoice()),
    [typed, { block: "radio" }],
  ]);
});

test("a line typed after the last option's own block, before it, is under that option (#296)", () => {
  const exported = edited(() => enter(() => content("two-note"), "Typed"));

  expect(exported.diagnostics).toEqual([]);
  expect(layouts(exported.schema)).toEqual([
    ...layouts(underChoice()).slice(0, 2),
    [typed, { question: "radio", option: "two" }],
    ...layouts(underChoice()).slice(2),
  ]);
});

test("a line moved out after it, between it and the next question, is on the page (#296)", () => {
  const exported = edited(() => {
    enter(() => content("about-note"));
    // Enter on the empty line moves it out
    enter(() => $getSelection()!.getNodes()[0]!, "Typed");
  });

  expect(exported.diagnostics).toEqual([]);
  expect(layouts(exported.schema)).toEqual(layouts(underChoice()));

  const elements = exported.schema!.steps[0]!.elements,
    at = elements.findIndex((e) => e.type === "content" && e.content === "Typed");

  expect(elements[at - 1]!.id).toBe("about-note");
  expect(elements[at + 1]!.id).toBe("checkboxes");
});

test("indented under the option's own block, it doesn't take a line added after it to the question (#296)", () => {
  const exported = edited(() => {
    $getRoot()
      .getChildren()
      .filter((node) => $native(node).owner === "about")
      .forEach((node) => $setDepth(node, 2));
    enter(() => find((node) => $native(node).question?.id === "about"));
    enter(() => $getSelection()!.getNodes()[0]!, "Typed");
  });

  expect(exported.diagnostics).toEqual([]);
  expect(layouts(exported.schema)).toEqual([
    ...layouts(underChoice()).slice(0, 2),
    ["about", { block: "two-note" }],
    [typed, { question: "radio", option: "two" }],
    ["about-note", { block: "radio" }],
  ]);
});

test("undo takes a typed line back out, and redo puts it under the question again (#296)", async () => {
  const editor = open(underChoice()),
    stopHistory = registerEditorHistory(editor);

  try {
    editor.update(() => enter(() => content("about-note"), "Typed"), { discrete: true });
    expect(layouts(save(editor).schema)).toContainEqual([typed, { block: "radio" }]);

    editor.dispatchCommand(UNDO_COMMAND, undefined);
    await Promise.resolve();
    expect(nativeSemanticEqual(save(editor).schema, underChoice())).toBe(true);

    editor.dispatchCommand(REDO_COMMAND, undefined);
    await Promise.resolve();
    expect(layouts(save(editor).schema)).toContainEqual([typed, { block: "radio" }]);
  } finally {
    stopHistory();
    editor.dispose();
  }
});

test("dragged under another option, it is under that option (#296)", () => {
  const exported = edited(() => {
    const nested = find(
      (node) => $native(node).question?.id === "nested" && $native(node).part === "input",
    );

    $dropBlocks(label("about"), $blockZone(nested));
  });

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "about")).toMatchObject({
    layout: { under: { question: "radio", option: "zero" } },
  });
  expect(element(exported.schema, "about-note")).toMatchObject({
    layout: { under: { block: "radio" } },
  });
});

test("moved out, it drops its layout, and undo puts it back (#296)", async () => {
  const editor = open(underChoice()),
    stopHistory = registerEditorHistory(editor);

  try {
    editor.update(() => $moveOut(label("about")), { discrete: true });
    expect(element(save(editor).schema, "about")).not.toHaveProperty("layout");

    editor.dispatchCommand(UNDO_COMMAND, undefined);
    await Promise.resolve();
    expect(nativeSemanticEqual(save(editor).schema, underChoice())).toBe(true);
  } finally {
    stopHistory();
    editor.dispose();
  }
});

test("a renamed choice question keeps the blocks under it, and its rules read the new id (#296)", () => {
  const exported = edited(() => $setFieldId(option("two"), "choose"));

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "about")).toMatchObject({
    layout: { under: { block: "choose" } },
  });
  expect(element(exported.schema, "about-note")).toMatchObject({
    layout: { under: { block: "choose" } },
  });
  expect(exported.schema!.logic![1]!.when).toEqual({
    op: "selected",
    question: "choose",
    option: "two",
  });
});

test("a copied choice question has copies of the blocks under it, under the copy itself (#296)", () => {
  const exported = edited(() => $duplicateQuestion(option("two")));

  expect(exported.diagnostics).toEqual([]);
  expect(layouts(exported.schema).slice(-2)).toEqual([
    ["about-2", { block: "radio-2" }],
    ["about-note-2", { block: "radio-2" }],
  ]);
});

test("a block under a choice question itself survives the canvas's Markdown (#296)", () => {
  const editor = open(underChoice());

  try {
    const restored = formMarkdownToLexical(
      lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor),
      govbbFormEditor,
    );

    expect(restored.diagnostics.filter(({ severity }) => severity === "fatal")).toEqual([]);
    const reloaded = createHeadlessEditor(govbbFormEditor, restored.state!);

    try {
      const exported = save(reloaded);

      expect(exported.diagnostics).toEqual([]);
      expect(nativeSemanticEqual(exported.schema, underChoice())).toBe(true);
    } finally {
      reloaded.dispose();
    }
  } finally {
    editor.dispose();
  }
});

test("a rule the canvas's order would change is refused by name, not reordered (#296)", () => {
  // Listed before the radio's follow-up, which the canvas writes first, and a rule that hides it reads that follow-up
  const form = underChoice(),
    elements = form.steps[0]!.elements,
    about = elements.splice(
      elements.findIndex((e) => e.id === "about"),
      1,
    )[0]!;

  elements.splice(elements.findIndex((e) => e.id === "radio") + 1, 0, about);
  form.logic!.push({
    id: "hide-about",
    when: { op: "eq", left: { answer: "nested" }, right: "no" },
    actions: [{ type: "setVisible", targets: ["about"], value: false }],
  });
  const imported = formSchemaToLexical(form, govbbFormEditor);

  expect(imported.status).toBe("blocked");
  expect(imported.diagnostics).toEqual([
    expect.objectContaining({ code: "native-preservation", blockId: "hide-about" }),
  ]);
});
