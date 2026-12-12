/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { convertRecipe } from "@govtech-bb/recipe-converter";
import { registerRichText } from "@lexical/rich-text";
import { expect, test, vi } from "vitest";
import {
  $createTextNode,
  $getEditor,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  $isTextNode,
  KEY_BACKSPACE_COMMAND,
  KEY_DELETE_COMMAND,
  KEY_ENTER_COMMAND,
  PASTE_COMMAND,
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
import { $native, $setNative, nativeBlockId } from "../../src/forms/formats/native/native-state";
import { markBlocks } from "../../src/forms/canvas/structure/structure-projection";
import {
  $deepCopy,
  $depth,
  $depthAt,
  $isOptionNode,
  $rebase,
  $setHidden,
  $turnInto,
} from "../../src/forms/canvas/form-nodes";
import { $setDepth } from "../../src/forms/canvas/block-state";
import { $addFollowUp, $hostOf, $moveOut, $normalizeDepths } from "../../src/forms/canvas/nesting";
import { $enter, keepFormTitle } from "../../src/forms/canvas/structure/structure-editing";
import { $remapCopies } from "../../src/forms/mentions/mention-editor";
import { registerBehaviors } from "../../src/forms/canvas/structure";
import { lineHint } from "../../src/editor/react/block-dom";
import { $insertBlocks } from "../../src/forms/canvas/form-insertion";
import { shortcuts } from "../../src/forms/canvas/structure/structure-keyboard";
import {
  $blockZone,
  $dropBlocks,
  $duplicateQuestion,
  $moveBlocks,
  $removeBlocks,
  $restoreCopiedOptionValues,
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

const option = (id: string, question = "radio") =>
  find((node) => $native(node).question?.id === question && $native(node).option?.id === id);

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

type Change = (() => void) | (() => void)[];

/**
 * A block's "Shown for every answer" tag, as drawn: real text in the block (markBlocks), or null. A hidden block's tag
 * that says Hidden alone (#304) isn't one.
 */
const tagOf = (dom: HTMLElement) => {
  const tag = dom.querySelector<HTMLElement>(":scope > [data-block-tag]:not([hidden])");

  return tag?.textContent?.endsWith("Shown for every answer") ? tag : null;
};

/**
 * A change made as the canvas would, each step its own edit, with the canvas's behaviours and rich text, on the canvas
 * as drawn: what it exports, and the blocks it labels Shown for every answer, by their element's id.
 */
function drawn(change: Change, form = underChoice()) {
  const editor = open(form),
    root = document.createElement("div");

  root.contentEditable = "true";
  document.body.append(root);
  editor.setRootElement(root);
  const stop = [registerBehaviors(editor), registerRichText(editor)];

  try {
    for (const step of [change].flat()) editor.update(step, { discrete: true });
    editor.update(() => $getRoot().getLastChild()!.markDirty(), { discrete: true });

    const labelled = editor.read(() =>
      $getRoot()
        .getChildren()
        .filter((node) => tagOf(editor.getElementByKey(node.getKey())!))
        .map((node) => $native(node).owner ?? nativeBlockId($native(node))),
    );

    return { exported: save(editor), labelled };
  } finally {
    for (const done of stop) done();
    editor.dispose();
    root.remove();
  }
}

/** What exports under the question itself, in order. */
const itself = (form: AnyFormDefinition | null, question = "radio") =>
  form!.steps
    .flatMap(({ elements }) => elements)
    .flatMap((e) =>
      "layout" in e && e.layout && "block" in e.layout.under && e.layout.under.block === question
        ? [e.id]
        : [],
    );

test("the canvas labels the blocks under the question itself (#296)", () => {
  const { exported, labelled } = drawn(() => {});

  expect(labelled).toEqual(["about", "about-note"]);
  expect(itself(exported.schema)).toEqual(labelled);
});

test.each<[string, Change, (string | undefined)[]]>([
  // Options added or moved don't move the line (#301's review)
  [
    "Enter after the last option",
    () => enter(() => option("two"), "Three"),
    ["about", "about-note"],
  ],
  ["the last option moved up", () => $moveBlocks([option("two")], false), ["about", "about-note"]],
  [
    "the first option moved down",
    () => $moveBlocks([option("zero")], true),
    ["about", "about-note"],
  ],
  [
    "the first option dragged after the last",
    () => $dropBlocks(option("zero"), $blockZone(option("two"))),
    ["about", "about-note"],
  ],
  // A block that crosses the line changes its label, and nothing else does
  // Moved twice: once into the question, as its hint, then past it
  [
    "the option's block moved down past them",
    () => [1, 2].forEach(() => $moveBlocks([content("two-note")], true)),
    ["about", "two-note", "about-note"],
  ],
  [
    "the option's block dragged after them",
    () => $dropBlocks(content("two-note"), $blockZone(content("about-note"))),
    ["about", "about-note", "two-note"],
  ],
  [
    "the last of them moved up out",
    () => [1, 2].forEach(() => $moveBlocks([content("about-note")], false)),
    ["about"],
  ],
  [
    "the first of them moved down",
    () => $moveBlocks([label("about")], true),
    ["about-note", "about"],
  ],
  ["the first of them moved up out", () => $moveBlocks([label("about")], false), ["about-note"]],
  ["the first of them moved out", () => $moveOut(label("about")), ["about-note"]],
  // A line typed after the first of them has no marker of its own: the line stays before it
  [
    "the first of them moved down past a line typed after it",
    [
      () => enter(() => find((node) => $native(node).question?.id === "about"), "Typed"),
      () => $moveBlocks([label("about")], true),
    ],
    [undefined, "about", "about-note"],
  ],
  [
    "the first of them moved out, a line typed after it staying",
    [
      () => enter(() => find((node) => $native(node).question?.id === "about"), "Typed"),
      () => $moveOut(label("about")),
    ],
    [undefined, "about-note"],
  ],
  [
    "the first of them indented under the option's block, a line typed after that",
    () => {
      $getRoot()
        .getChildren()
        .filter((node) => $native(node).owner === "about")
        .forEach((node) => $setDepth(node, 2));
      enter(() => find((node) => $native(node).question?.id === "about"));
      enter(() => $getSelection()!.getNodes()[0]!, "Typed");
    },
    ["about-note"],
  ],
  // The question after them takes no marker from it, so under an option it is that option's
  [
    "the last of them moved up out, then the next question dragged under an option",
    () => {
      [1, 2].forEach(() => $moveBlocks([content("about-note")], false));
      $dropBlocks(
        label("checkboxes"),
        $blockZone(
          find((node) => $native(node).question?.id === "nested" && $native(node).part === "input"),
        ),
      );
    },
    ["about"],
  ],
  [
    "the first of them dropped where it is",
    () => $dropBlocks(label("about"), $blockZone(content("two-note"))),
    ["about", "about-note"],
  ],
  // Under an option, another question's marker is no line for this one
  [
    "the option's block marked under another question",
    () => $setNative(content("two-note"), { under: "checkboxes" }),
    ["about", "about-note"],
  ],
  [
    "a line typed after them",
    () => enter(() => content("about-note"), "Typed"),
    ["about", "about-note", undefined],
  ],
  // A follow-up added to the last option goes before them (#301's re-review)
  [
    "a follow-up added to the last option",
    () => {
      const two = option("two");

      if ($isOptionNode(two)) $addFollowUp(two).selectStart();
      $getSelection()!.insertText("Follow");
    },
    ["about", "about-note"],
  ],
  // Pasted under another option, a copy is that option's: the question wasn't copied with it
  [
    "one of them pasted under another option",
    () => {
      const original = content("about-note"),
        copy = $deepCopy(original),
        zero = option("zero");

      zero.insertAfter(copy);
      $rebase([copy], $depthAt(zero));
      $restoreCopiedOptionValues([[original, copy]]);
      $remapCopies([[original, copy]]);
    },
    ["about", "about-note"],
  ],
  // Removed as the block menu's Delete does, a line typed after it stays under the question
  [
    "the first of them deleted from its menu, a line typed after it staying",
    [
      () => enter(() => find((node) => $native(node).question?.id === "about"), "Typed"),
      () =>
        [label("about"), find((node) => $native(node).question?.id === "about")].forEach((b) =>
          b.remove(),
        ),
    ],
    [undefined, "about-note"],
  ],
])(
  "%s: the label shows exactly on what exports under the question itself (#296)",
  (_, change, labels) => {
    const form = underChoice();

    // Removing the question removes its rules' only target
    if (_.includes("deleted")) form.logic = [];
    const { exported, labelled } = drawn(change, form);

    expect(exported.diagnostics).toEqual([]);
    expect(labelled).toEqual(labels.map((id) => id ?? typed));
    expect(itself(exported.schema)).toEqual(labelled);

    // A block keeps where it is under unless it crossed the line
    const before = new Map(layouts(underChoice()).map(([id, under]) => [id, under])),
      crossed = (id: string) =>
        before.has(id) && itself(underChoice()).includes(id) !== labels.includes(id);

    for (const [id, under] of layouts(exported.schema))
      if (id && before.has(id) && !crossed(id)) expect(under).toEqual(before.get(id));
  },
);

test("removed, the first of them leaves the rest under the question itself (#296)", () => {
  const form = underChoice();

  form.logic = [];

  const { exported, labelled } = drawn(
    [
      () => enter(() => find((node) => $native(node).question?.id === "about"), "Typed"),
      () => $removeBlocks([label("about")]),
    ],
    form,
  );

  expect(exported.diagnostics).toEqual([]);
  expect(labelled).toEqual([typed, "about-note"]);
  expect(itself(exported.schema)).toEqual(labelled);
  expect(element(exported.schema, "about-note")).toMatchObject({
    layout: { under: { block: "radio" } },
  });
});

// SAFETY: the converter writes the v2 contract the editor's native schema reads; the import validates it again
const waste = convertRecipe(
  JSON.parse(
    readFileSync(
      resolve("../api/src/forms/form-definitions/recipes/apply-for-offensive-waste-licence.json"),
      "utf8",
    ),
  ),
).definition as AnyFormDefinition;

const applying = (id: string) => option(id, "applying-for-question");

test.each<[string, () => void]>([
  ["as opened", () => {}],
  ["Enter after its last option", () => enter(() => applying("business"), "A charity")],
  ["its last option moved up", () => $moveBlocks([applying("business")], false)],
  ["its first option moved down", () => $moveBlocks([applying("yourself")], true)],
  [
    "its first option dragged after the last",
    () => $dropBlocks(applying("yourself"), $blockZone(applying("business"))),
  ],
])(
  "offensive waste licence, %s: the question under its choice itself stays there, labelled (#296)",
  (_, change) => {
    const { exported, labelled } = drawn(change, waste),
      under = (id: string) => {
        const found = element(exported.schema, id);

        return found && "layout" in found ? found.layout : undefined;
      };

    expect(exported.diagnostics).toEqual([]);
    expect(labelled).toEqual(["relationship-to-licence-holder"]);
    expect(itself(exported.schema, "applying-for-question")).toEqual(labelled);
    expect(under("person-has-permission")).toEqual({
      under: { question: "applying-for-question", option: "another-person" },
    });
    expect(under("business-has-permission")).toEqual({
      under: { question: "applying-for-question", option: "business" },
    });
  },
);

/** The note listed first of the two under the radio itself, so it is the first marked block. */
function noteFirst(): AnyFormDefinition {
  const form = underChoice(),
    elements = form.steps[0]!.elements,
    note = elements.splice(
      elements.findIndex((e) => e.id === "about-note"),
      1,
    )[0]!;

  elements.splice(
    elements.findIndex((e) => e.id === "about"),
    0,
    note,
  );

  return form;
}

const key = (backward: boolean) =>
  $getEditor().dispatchCommand(
    backward ? KEY_BACKSPACE_COMMAND : KEY_DELETE_COMMAND,
    new KeyboardEvent("keydown", { key: backward ? "Backspace" : "Delete" }),
  );

test.each<[string, Change]>([
  [
    "Backspace joins it to the option's block",
    [() => content("about-note").selectStart(), () => key(true)],
  ],
  [
    "Delete pulls it into the option's block",
    [() => content("two-note").selectEnd(), () => key(false)],
  ],
  [
    "Backspace takes it away once it is empty",
    [
      () => {
        const note = content("about-note");

        if ($isElementNode(note)) note.clear();
      },
      () => content("about-note").selectStart(),
      () => key(true),
    ],
  ],
])(
  "the first of them, a line typed after it: %s, and the line stays under the question (#296)",
  (_, change) => {
    const { exported, labelled } = drawn(
      [() => enter(() => content("about-note"), "Typed"), ...[change].flat()],
      noteFirst(),
    );

    expect(exported.diagnostics).toEqual([]);
    expect(labelled).toEqual([typed, "about"]);
    expect(itself(exported.schema)).toEqual(labelled);
    expect(element(exported.schema, "two-note")).toMatchObject({
      layout: { under: { question: "radio", option: "two" } },
    });
  },
);

test("turned into headings with the option's block in one edit, the first of them stays under the question itself (#296)", () => {
  const { exported } = drawn(() => {
    $turnInto(content("two-note"), "h2");
    $turnInto(content("about-note"), "h2");
  }, noteFirst());

  expect(exported.diagnostics).toEqual([]);
  expect(itself(exported.schema)).toEqual([expect.stringMatching(/^heading/), "about"]);
});

test("the first of them turned into a heading stays under the question itself (#296)", () => {
  const { exported, labelled } = drawn(() => $turnInto(content("about-note"), "h2"), noteFirst());

  expect(exported.diagnostics).toEqual([]);
  expect(itself(exported.schema)).toEqual([expect.stringMatching(/^heading/), "about"]);
  expect(labelled).toHaveLength(2);
});

test("the label is real text in the block, after its own, and typing keeps it there (#296)", () => {
  const editor = open(underChoice()),
    root = document.createElement("div");

  root.contentEditable = "true";
  document.body.append(root);
  editor.setRootElement(root);
  const stop = [markBlocks(editor), keepFormTitle(editor)];

  try {
    editor.update(() => enter(() => content("about-note"), "Typed"), { discrete: true });
    editor.update(
      () => {
        const note = content("about-note");

        $setHidden(note, true);
        note.selectEnd();
        $getSelection()!.insertText(" too");

        // A new child, after the tag is drawn, which Lexical puts before it
        if ($isElementNode(note)) note.append($createTextNode(" more").toggleFormat("bold"));
      },
      { discrete: true },
    );

    editor.read(() => {
      const tags = $getRoot()
        .getChildren()
        .flatMap((node) => {
          const dom = editor.getElementByKey(node.getKey())!,
            tag = tagOf(dom);

          return tag ? [{ node, dom, tag }] : [];
        });

      // A text node, read out where it is, with "Hidden" when the block is hidden too
      expect(tags.map(({ tag }) => tag.firstChild?.nodeType)).toEqual([3, 3, 3]);
      expect(tags.map(({ tag }) => tag.textContent)).toEqual([
        "Shown for every answer",
        "Hidden. Shown for every answer",
        "Shown for every answer",
      ]);
      expect(tags[1]!.dom.hasAttribute("data-hidden")).toBe(true);
      expect(tags.every(({ tag }) => tag.getAttribute("aria-hidden") === "false")).toBe(true);

      // After the block's own text, which the editor keeps apart from it
      for (const { node, dom, tag } of tags.slice(1)) {
        expect(dom.lastElementChild).toBe(tag);
        expect(dom.textContent).toBe(`${node.getTextContent()}${tag.textContent}`);
      }

      expect(tags[1]!.node.getTextContent()).toBe("Under the radio too more");
    });
  } finally {
    for (const done of stop) done();
    editor.dispose();
    root.remove();
  }
});

test("moved out, then indented back under the option, it is that option's follow-up (#296)", () => {
  const relationship = () => label("relationship-to-licence-holder"),
    { exported, labelled } = drawn(
      [
        () => $moveOut(relationship()),
        () =>
          $getRoot()
            .getChildren()
            .filter((node) => $native(node).owner === "relationship-to-licence-holder")
            .forEach((node) => $setDepth(node, 1)),
      ],
      waste,
    );

  expect(exported.diagnostics).toEqual([]);
  expect(labelled).toEqual([]);
  expect(element(exported.schema, "relationship-to-licence-holder")).toMatchObject({
    layout: { under: { question: "applying-for-question", option: "business" } },
  });
});

/** The first block under the radio itself, whatever it has been turned into. */
const firstMarked = () => {
  const block = find((node) => !!$native(node).under && $depth(node) === 1);

  if (!$isElementNode(block)) throw Error("Not a block");

  return block;
};

/** What Lexical's paste reads of a clipboard. */
interface PastedData {
  getData(type: string): string;
  readonly types: readonly string[];
  readonly files: Iterable<File>;
  readonly items: Iterable<DataTransferItem>;
}

class FakeClipboardEvent extends Event {
  constructor(readonly clipboardData: PastedData | null) {
    super("paste", { cancelable: true });
  }
}

/** A real paste, as the browser sends it, over the whole text of a block: the first under the radio itself. */
const pasteOver = (data: Record<string, string>, target = firstMarked) => [
  () => {
    const text = target().getFirstDescendant()!;

    if ($isTextNode(text)) text.select(0, text.getTextContentSize());
  },
  () =>
    $getEditor().dispatchCommand(
      PASTE_COMMAND,
      // SAFETY: a ClipboardEvent as far as Lexical's paste reads it: getData, types, files and items
      new FakeClipboardEvent({
        getData: (type: string) => data[type] ?? "",
        types: Object.keys(data),
        files: [],
        items: [],
      }) as ClipboardEvent,
    ),
];

const turned = (kind: string) => [
  () => $turnInto(content("about-note"), kind),
  () => firstMarked().selectStart(),
  () => key(true),
];

test.each<[string, Change, number]>([
  ["pasted over as two paragraphs", pasteOver({ "text/html": "<p>One</p><p>Two</p>" }), 3],
  ["pasted over as one paragraph", pasteOver({ "text/html": "<p>Replacement</p>" }), 2],
  ["pasted over as plain lines", pasteOver({ "text/plain": "One\nTwo" }), 3],
  [
    "emptied, then a question inserted into it",
    [
      () => {
        const note = content("about-note");

        if ($isElementNode(note)) note.clear();
      },
      () => $insertBlocks(shortcuts.get("[a]")!(), content("about-note")),
    ],
    2,
  ],
  ["a bullet, Backspace at its start", turned("bullet"), 2],
  ["an inset, Backspace at its start", turned("inset"), 2],
  ["a warning, Backspace at its start", turned("warning"), 2],
  ["a show/hide, Backspace at its start", turned("show-hide"), 2],
  [
    "an emptied bullet, Enter on it",
    [
      () => $turnInto(content("about-note"), "bullet"),
      () => {
        const line = firstMarked();

        if ($isElementNode(line)) line.clear().selectStart();
      },
      () =>
        $getEditor().dispatchCommand(
          KEY_ENTER_COMMAND,
          new KeyboardEvent("keydown", { key: "Enter" }),
        ),
    ],
    2,
  ],
])(
  "the first of them replaced in one edit, %s: what replaces it stays under the question itself (#296)",
  (_, change, count) => {
    // jsdom has neither; Lexical's paste checks an event against both
    vi.stubGlobal("ClipboardEvent", FakeClipboardEvent);
    vi.stubGlobal("DragEvent", class DragEvent extends Event {});

    try {
      const { exported, labelled } = drawn(change, noteFirst());

      expect(exported.diagnostics).toEqual([]);
      expect(labelled).toHaveLength(count);
      expect(labelled.at(-1)).toBe("about");
      expect(itself(exported.schema)).toEqual(labelled);
      expect(element(exported.schema, "two-note")).toMatchObject({
        layout: { under: { question: "radio", option: "two" } },
      });
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

test.each(["inset", "bullet", "show-hide"])(
  "the label stays after a labelled %s's own text when bold text is added to it (#296)",
  (kind) => {
    const editor = open(noteFirst()),
      root = document.createElement("div");

    root.contentEditable = "true";
    document.body.append(root);
    editor.setRootElement(root);
    const stop = [registerBehaviors(editor), registerRichText(editor)];

    try {
      editor.update(() => $turnInto(content("about-note"), kind), { discrete: true });
      editor.update(
        () => {
          const text = firstMarked().getLastDescendant()!;

          text.insertAfter($createTextNode(" bold").toggleFormat("bold"));
        },
        { discrete: true },
      );

      editor.read(() => {
        const block = firstMarked(),
          dom = editor.getElementByKey(block.getKey())!,
          tag = tagOf(dom)!;

        expect(tag.textContent).toBe("Shown for every answer");
        expect(dom.lastElementChild).toBe(tag);
        expect(dom.textContent).toContain(`${block.getTextContent()}`);
        expect(block.getTextContent()).toMatch(/ bold$/);
      });
    } finally {
      for (const done of stop) done();
      editor.dispose();
      root.remove();
    }
  },
);

test("an empty labelled line keeps its hint before the label (#296)", () => {
  const editor = open(noteFirst()),
    root = document.createElement("div");

  root.contentEditable = "true";
  document.body.append(root);
  editor.setRootElement(root);
  const stop = [registerBehaviors(editor), registerRichText(editor)];

  try {
    editor.update(() => firstMarked().clear(), { discrete: true });

    const dom = editor.getElementByKey(editor.read(() => firstMarked().getKey()))!;

    // The hint's selector, as lineHint draws it, matches the emptied line with its tag
    expect(lineHint).toContain("has-[>br:first-child+[data-block-tag]:last-child]:before:content-");
    expect(tagOf(dom)).not.toBeNull();
    expect(dom.querySelector(":scope > br:first-child + [data-block-tag]:last-child")).toBe(
      tagOf(dom),
    );
  } finally {
    for (const done of stop) done();
    editor.dispose();
    root.remove();
  }
});

test("a choice under an option, with a block under it itself just before the outer ones: replacing that block keeps each line (#296)", () => {
  const form = noteFirst(),
    elements = form.steps[0]!.elements;

  elements.splice(
    elements.findIndex((e) => e.id === "two-note") + 1,
    0,
    {
      id: "inner",
      type: "question",
      kind: "choice",
      label: "Inner",
      config: { selection: "single", presentation: "radio", width: "long" },
      options: [
        { id: "x", value: "x", label: "X" },
        { id: "y", value: "y", label: "Y" },
      ],
      layout: { under: { question: "radio", option: "two" } },
    },
    {
      id: "inner-note",
      type: "content",
      kind: "paragraph",
      content: "Under inner",
      layout: { under: { block: "inner" } },
    },
  );

  // An inset, then Backspace at its start: text in its place
  const { exported } = drawn(
    [
      () => $turnInto(content("inner-note"), "inset"),
      () => find((node) => $native(node).under === "inner").selectStart(),
      () => key(true),
    ],
    form,
  );

  expect(exported.diagnostics).toEqual([]);
  expect(itself(exported.schema, "inner")).toEqual([typed]);
  expect(itself(exported.schema)).toEqual(["about-note", "about"]);
});

test("Add follow-up goes after the option's blocks that are marked under another question (#296)", () => {
  const { exported } = drawn([
    () => $setNative(content("two-note"), { under: "checkboxes" }),
    () => {
      const two = option("two");

      if ($isOptionNode(two)) $addFollowUp(two).append($createTextNode("Follow"));
    },
  ]);

  const ids = exported.schema!.steps[0]!.elements.map(({ id }) => id);

  expect(ids.slice(ids.indexOf("two-note"), ids.indexOf("two-note") + 3)).toEqual([
    "two-note",
    typed,
    "about",
  ]);
});
