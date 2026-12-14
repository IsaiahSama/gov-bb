/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  UNDO_COMMAND,
  type ElementNode,
  type LexicalNode,
  type RangeSelection,
  type SerializedElementNode,
  type SerializedTextNode,
} from "lexical";
import { v2 } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { registerEditorHistory } from "../../src/editor/core/history";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { lexicalToFormMarkdown } from "../../src/converters/lexical-to-form-markdown";
import { formMarkdownToLexical } from "../../src/converters/form-markdown-to-lexical";
import { nativeSemanticEqual, remapNativeForm } from "../../src/forms/formats/native/schema";
import { $native, $setNative } from "../../src/forms/formats/native/native-state";
import {
  $canHide,
  $createBulletNode,
  $depth,
  $setDepth,
  $turnInto,
} from "../../src/forms/canvas/form-nodes";
import { $setFieldId } from "../../src/forms/canvas/form-gutter";
import { $duplicateBlocks } from "../../src/forms/canvas/structure/structure-blocks";
import { polyclinicContactNote } from "../../src/forms/content/list-nodes";
import { $enterList } from "../../src/forms/content/lists";
import { nativeDefinition } from "../helpers/native-definition";

/*
 * List items the canvas holds though it has no editing UI for them (#271): items read from a context (the #88 worked
 * example's polyclinic contact list) and an item's own items. Both import and export unchanged in meaning, through
 * JSON and Markdown.
 */

// A path, not a URL: jsdom's URL, which this file runs with, isn't one node:fs reads
const worked = (): v2.FormDefinition =>
  JSON.parse(
    readFileSync(
      `${import.meta.dirname}/../../../../packages/form-types/src/v2/fixtures/apply-for-offensive-matter-licence.json`,
      "utf8",
    ),
  );

/** The worked example with a list on its first page whose first item has items of its own, one shown by logic. */
function nested(): v2.FormDefinition {
  const form = worked();

  form.steps[0]!.elements.splice(1, 0, {
    id: "bring",
    type: "content",
    kind: "list",
    content: "Bring:",
    config: {
      items: [
        {
          id: "documents",
          content: "your documents:",
          items: [
            {
              id: "id-card",
              content: [
                "an ID card for ",
                { answer: "applying-for-who", format: { type: "choice-label" } },
              ],
            },
            { id: "permission", content: ["a letter ", "of permission"], visible: false },
          ],
        },
        { id: "fee", content: "the fee" },
      ],
    },
  });
  form.logic!.unshift({
    id: "show-permission-letter",
    when: { op: "selected", question: "applying-for-who", option: "another-person" },
    actions: [
      { type: "setVisible", targets: [{ list: "bring", item: "permission" }], value: true },
    ],
  });

  return form;
}

const open = (form: v2.FormDefinition) => {
  const imported = formSchemaToLexical(form, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  return createHeadlessEditor(govbbFormEditor, imported.state);
};

const save = (editor: ReturnType<typeof open>) =>
  lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

/** Export the form after a change made as the canvas would. */
function edited(form: v2.FormDefinition, change: () => void) {
  const editor = open(form);

  try {
    editor.update(change, { discrete: true });

    return save(editor);
  } finally {
    editor.dispose();
  }
}

/** The form after a trip through the canvas's Markdown. */
function throughMarkdown(form: v2.FormDefinition) {
  const editor = open(form);

  try {
    return markdownOf(editor);
  } finally {
    editor.dispose();
  }
}

/** The canvas's form after a trip through its Markdown. */
function markdownOf(editor: ReturnType<typeof open>) {
  const restored = formMarkdownToLexical(
    lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor),
    govbbFormEditor,
  );

  expect(restored.diagnostics.filter(({ severity }) => severity === "fatal")).toEqual([]);
  const reloaded = createHeadlessEditor(govbbFormEditor, restored.state!);

  try {
    return save(reloaded);
  } finally {
    reloaded.dispose();
  }
}

const lines = (owner: string) =>
  $getRoot()
    .getChildren()
    .filter((node) => $native(node).owner === owner && $native(node).part === "list-item");

const listOf = (form: { steps: readonly { elements: readonly object[] }[] } | null, id: string) =>
  // SAFETY: the test forms' lists are content blocks with these ids.
  form!.steps
    .flatMap(({ elements }) => elements)
    .find((element) => "id" in element && element.id === id) as Extract<
    v2.ContentBlock,
    { kind: "list" }
  >;

/** A list's own items, not a context's. */
type Items = Exclude<ReturnType<typeof listOf>["config"]["items"], { context: string }>;

const itemsOf = (form: Parameters<typeof listOf>[0], id: string) =>
  // SAFETY: the list with this id holds its own items.
  listOf(form, id).config.items as Items;

// native-v2-definition.test.ts checks that it imports with nothing refused
test("the whole worked example, its polyclinic contact list too, exports unchanged in meaning (#271)", () => {
  const editor = open(worked());

  try {
    const exported = save(editor);

    expect(exported.diagnostics).toEqual([]);
    expect(nativeSemanticEqual(exported.schema, worked())).toBe(true);
    expect(listOf(exported.schema, "polyclinic-contact").config.items).toEqual({
      context: "polyclinicContact",
    });
    expect(v2.validateDefinition(exported.schema!, REGISTRY_COMPONENTS_V2)).toEqual([]);
  } finally {
    editor.dispose();
  }

  expect(nativeSemanticEqual(throughMarkdown(worked()).schema, worked())).toBe(true);
});

test("a context's items show as one empty list line that says the form fills them in, and can't be hidden alone (#271)", () => {
  const editor = open(worked());
  const root = document.createElement("div");
  root.contentEditable = "true";
  document.body.append(root);

  try {
    editor.setRootElement(root);
    editor.read(() => {
      const [line, ...more] = lines("polyclinic-contact");

      expect(more).toEqual([]);
      expect(line!.getType()).toBe("bullet");
      expect(line!.getTextContent()).toBe("");
      expect($native(line!).listItem).toBeUndefined();
      expect($canHide(line!)).toBe(false);
      // The list's lead-in still can be
      expect($canHide(line!.getPreviousSibling()!)).toBe(true);

      // Read out, as it's all the line says
      const note = [...editor.getElementByKey(line!.getKey())!.querySelectorAll("*")].find(
        (element) => element.textContent === polyclinicContactNote,
      );

      expect(note).toBeDefined();
      expect(note!.closest("[aria-hidden='true']")).toBeNull();
      // And it describes the line's text, for a screen reader's focus mode
      expect(
        editor
          .getElementByKey(line!.getKey())!
          .querySelector("[data-text]")!
          .getAttribute("aria-describedby"),
      ).toBe(note!.id);
    });
  } finally {
    editor.dispose();
    root.remove();
  }
});

test("a context's list in a question's hint exports once, as it was (#271)", () => {
  const form = worked(),
    question = form.steps[3]!.elements.find(
      (element) => "id" in element && element.id === "business-name",
    )!;

  Object.assign(question, {
    hint: [
      { id: "ask-polyclinic", type: "content", kind: "paragraph", content: "Ask your polyclinic:" },
      {
        id: "hint-contacts",
        type: "content",
        kind: "list",
        content: "",
        config: { items: { context: "polyclinicContact" } },
      },
    ],
  });

  const editor = open(form);

  try {
    const exported = save(editor);

    expect(exported.diagnostics).toEqual([]);
    expect(nativeSemanticEqual(exported.schema, form)).toBe(true);
  } finally {
    editor.dispose();
  }
});

// SAFETY: the context's line is a list line, an element.
const contextLine = () => lines("polyclinic-contact")[0] as ElementNode;

/** Text in JSON, as a paste or a stored draft might hold it. */
const textJSON: SerializedTextNode = {
  type: "text",
  version: 1,
  detail: 0,
  format: 0,
  mode: "normal",
  style: "",
  text: "Call us",
};

test("the contact list turned into a numbered list keeps its id and still reads its items from the context (#291)", () => {
  const editor = open(worked());

  try {
    editor.update(() => $turnInto(contextLine(), "number"), { discrete: true });
    const exported = save(editor);

    expect(exported.diagnostics).toEqual([]);
    expect(listOf(exported.schema, "polyclinic-contact").config).toEqual({
      ...listOf(worked(), "polyclinic-contact").config,
      ordered: true,
    });
  } finally {
    editor.dispose();
  }
});

test.each([0, 1, 2, 3])(
  "a list with items of its own items turned into a numbered list from line %i turns at every depth, keeping its ids (#291)",
  (at) => {
    const editor = open(nested());

    try {
      editor.update(() => $turnInto(lines("bring")[at]!, "number"), { discrete: true });
      editor.read(() =>
        expect(lines("bring").map((line) => line.getType())).toEqual(Array(4).fill("number")),
      );
      const exported = save(editor);

      expect(exported.diagnostics).toEqual([]);
      const want = nested();

      listOf(want, "bring").config.ordered = true;
      expect(nativeSemanticEqual(exported.schema, want)).toBe(true);
    } finally {
      editor.dispose();
    }
  },
);

/** The nested list's introduction turned into a bullet or a number, exported. */
function introTurned(kind: string) {
  return edited(nested(), () =>
    $turnInto(
      $getRoot()
        .getChildren()
        .find((node) => $native(node).owner === "bring" && $native(node).part === "list-content")!,
      kind,
    ),
  );
}

// The introduction turned on its own leaves the list with a new id, as before, and the list keeps its order
test("a list's introduction turned into a bullet becomes the list's first item (#291)", () => {
  const exported = introTurned("bullet");

  expect(exported.diagnostics).toEqual([]);
  expect(listOf(exported.schema, "bring")).toMatchObject({ content: "" });
  expect(listOf(exported.schema, "bring").config.ordered).toBeUndefined();
  expect(itemsOf(exported.schema, "bring").map(({ content }) => content)).toEqual([
    "Bring:",
    "your documents:",
    "the fee",
  ]);
});

test("a list's introduction turned into a number becomes a numbered list of its own, before the list (#291)", () => {
  const exported = introTurned("number"),
    elements = exported.schema!.steps[0]!.elements,
    at = elements.findIndex((element) => element.id === "bring");

  expect(exported.diagnostics).toEqual([]);
  expect(listOf(exported.schema, "bring")).toMatchObject({ content: "" });
  expect(listOf(exported.schema, "bring").config.ordered).toBeUndefined();
  expect(itemsOf(exported.schema, "bring").map(({ id }) => id)).toEqual(["documents", "fee"]);
  expect(elements[at - 1]).toMatchObject({
    kind: "list",
    config: { ordered: true, items: [{ content: "Bring:" }] },
  });
});

test("text typed on a context's line goes, so the list exports as it was (#271)", () => {
  const editor = open(worked());

  try {
    editor.update(() => contextLine().append($createTextNode("Call us")), { discrete: true });
    editor.read(() => expect(contextLine().getTextContent()).toBe(""));

    expect(nativeSemanticEqual(save(editor).schema, worked())).toBe(true);
  } finally {
    editor.dispose();
  }
});

test("text on a context's line that gets past the canvas is refused at the list (#271)", () => {
  const editor = open(worked());

  try {
    const json = editor.getEditorState().toJSON(),
      // SAFETY: the context's line is a serialized element, with node state.
      line = json.root.children.find(
        (node) => (node as { $?: { id?: string } }).$?.id === "items:polyclinic-contact",
      ) as SerializedElementNode;

    line.children.push(textJSON);

    const exported = lexicalToFormSchema(
      editor.parseEditorState(JSON.stringify(json)),
      govbbFormEditor,
      editor,
    );

    expect(exported.status).toBe("blocked");
    expect(exported.diagnostics).toEqual([
      expect.objectContaining({
        blockId: "polyclinic-contact",
        message: expect.stringContaining("you can’t write in it"),
      }),
    ]);
  } finally {
    editor.dispose();
  }
});

// A context's line holds its list alone, so a line beside it starts a list of its own, and keeps its text
test.each([
  [
    "a paragraph after the contact list turned into a bullet",
    [
      () =>
        contextLine().insertAfter(
          $createParagraphNode().append($createTextNode("Call the office")),
        ),
      () => $turnInto(contextLine().getNextSibling()!, "bullet"),
    ],
    1,
  ],
  [
    "a bullet pasted after the contact list",
    [
      () =>
        contextLine().insertAfter($createBulletNode().append($createTextNode("Call the office"))),
    ],
    1,
  ],
  [
    "a bullet pasted between the contact list's lead-in and its line",
    [
      () =>
        contextLine().insertBefore($createBulletNode().append($createTextNode("Call the office"))),
    ],
    // Above the line, so before the list: its empty lead-in goes (#362)
    -1,
  ],
  [
    "a bullet added after the contact list, then typed in",
    [
      () => contextLine().insertAfter($createBulletNode()),
      // SAFETY: the line just added is a bullet, an element.
      () => (contextLine().getNextSibling() as ElementNode).append($createTextNode("Call ")),
      // SAFETY: as above.
      () => (contextLine().getNextSibling() as ElementNode).append($createTextNode("the office")),
    ],
    1,
  ],
])("%s keeps its text, as a list of its own, drawn apart (#271, #428)", (_, changes, side) => {
  const editor = open(worked()),
    root = document.createElement("div");

  root.contentEditable = "true";
  document.body.append(root);

  try {
    editor.setRootElement(root);

    for (const change of changes) editor.update(change, { discrete: true });

    editor.read(() => {
      expect(lines("polyclinic-contact")).toHaveLength(1);

      const added = $getRoot()
        .getChildren()
        .filter((node) => node.getTextContent() === "Call the office");

      expect(added).toHaveLength(1);
      // The upper list ends with the gap a list ends with, though a line of the other touches it
      const upper = side > 0 ? contextLine() : added[0]!;

      expect(editor.getElementByKey(upper.getKey())!.hasAttribute("data-list-end")).toBe(true);
      expect(
        editor.getElementByKey(upper.getNextSibling()!.getKey())!.hasAttribute("data-list-end"),
      ).toBe(false);
    });

    const exported = save(editor),
      elements = exported.schema!.steps.flatMap(({ elements }) => elements),
      at = elements.findIndex((element) => "id" in element && element.id === "polyclinic-contact");

    expect(exported.diagnostics).toEqual([]);
    expect(listOf(exported.schema, "polyclinic-contact").config.items).toEqual({
      context: "polyclinicContact",
    });
    expect(elements[at + side]).toMatchObject({
      type: "content",
      kind: "list",
      config: { items: [expect.objectContaining({ content: "Call the office" })] },
    });

    const markdown = markdownOf(editor);

    expect(markdown.diagnostics).toEqual([]);
    expect(nativeSemanticEqual(markdown.schema, exported.schema)).toBe(true);
  } finally {
    editor.dispose();
    root.remove();
  }
});

test.each([
  // As a paste of the line makes: a second one, with no item of its own
  [
    "a copy of its line",
    () => contextLine().insertAfter($setNative($createBulletNode(), $native(contextLine()))),
  ],
  [
    "its line deleted with Backspace",
    () => {
      contextLine().selectStart();
      // SAFETY: selectStart just made a range selection.
      ($getSelection() as RangeSelection).deleteCharacter(true);
    },
  ],
  [
    "its line turned into text with Enter",
    () => {
      const line = contextLine();

      // SAFETY: selectStart makes a range selection.
      $enterList(line, line.selectStart() as RangeSelection, true);
    },
  ],
])("a context's list refuses %s, at the list, until it's undone (#271)", async (_, change) => {
  const editor = open(worked()),
    stopHistory = registerEditorHistory(editor);

  try {
    editor.update(change, { discrete: true });
    expect(editor.read(() => lines("polyclinic-contact").length)).not.toBe(1);
    const exported = save(editor);

    expect(exported.status).toBe("blocked");
    expect(exported.diagnostics).toEqual([
      expect.objectContaining({
        blockId: "polyclinic-contact",
        message: expect.stringContaining("Undo"),
      }),
    ]);

    editor.dispatchCommand(UNDO_COMMAND, undefined);
    await Promise.resolve();

    expect(nativeSemanticEqual(save(editor).schema, worked())).toBe(true);
  } finally {
    stopHistory();
    editor.dispose();
  }
});

test("an item's own items show one deeper, and import and export unchanged in meaning, also through Markdown (#271)", () => {
  const form = nested(),
    editor = open(form);

  try {
    editor.read(() => {
      const shown = lines("bring");

      expect(shown.map((line) => [$native(line).listItem!.id, $depth(line)])).toEqual([
        ["documents", 0],
        ["id-card", 1],
        ["permission", 1],
        ["fee", 0],
      ]);
    });

    const exported = save(editor);

    expect(exported.diagnostics).toEqual([]);
    expect(nativeSemanticEqual(exported.schema, form)).toBe(true);
    expect(v2.validateDefinition(exported.schema!, REGISTRY_COMPONENTS_V2)).toEqual([]);
  } finally {
    editor.dispose();
  }

  const markdown = throughMarkdown(form);

  expect(markdown.diagnostics).toEqual([]);
  expect(nativeSemanticEqual(markdown.schema, form)).toBe(true);
});

test("indenting an item makes it the item above's own, and undo puts it back (#271)", async () => {
  const editor = open(nested()),
    stopHistory = registerEditorHistory(editor);

  try {
    editor.update(() => $setDepth(lines("bring")[3]!, 1), { discrete: true });
    expect(itemsOf(save(editor).schema, "bring")).toEqual([
      expect.objectContaining({
        id: "documents",
        items: [
          expect.objectContaining({ id: "id-card" }),
          expect.objectContaining({ id: "permission" }),
          expect.objectContaining({ id: "fee" }),
        ],
      }),
    ]);

    editor.dispatchCommand(UNDO_COMMAND, undefined);
    await Promise.resolve();

    expect(nativeSemanticEqual(save(editor).schema, nested())).toBe(true);
  } finally {
    stopHistory();
    editor.dispose();
  }
});

test.each([
  ["an item two deeper than its list", 2, 2],
  ["a first item deeper than the next", 0, 1],
])("a list refuses %s, at the list (#271)", (_, at, depth) => {
  const exported = edited(nested(), () => $setDepth(lines("bring")[at]!, depth));

  expect(exported.status).toBe("blocked");
  // Logic that shows one of its items then names no list, too
  expect(exported.diagnostics[0]).toMatchObject({
    blockId: "bring",
    message: expect.stringContaining("one level"),
  });
});

test.each([
  [
    "its own items",
    [
      { id: "a", content: "A" },
      { id: "b", content: "B" },
    ],
  ],
  [
    "items of its items",
    [
      { id: "a", content: "A", items: [{ id: "a1", content: "A1" }] },
      { id: "b", content: "B" },
    ],
  ],
])("a list in an expandable keeps %s (#271)", (_, items) => {
  const form = worked();

  form.steps[0]!.elements.splice(1, 0, {
    id: "more",
    type: "content",
    kind: "expandable",
    content: "More",
    config: {
      blocks: [{ id: "inside", type: "content", kind: "list", content: "", config: { items } }],
    },
  });
  const editor = open(form);

  try {
    const exported = save(editor);

    expect(exported.diagnostics).toEqual([]);
    expect(nativeSemanticEqual(exported.schema, form)).toBe(true);
  } finally {
    editor.dispose();
  }

  expect(nativeSemanticEqual(throughMarkdown(form).schema, form)).toBe(true);
});

test("an item's own item follows a rename of the question it shows (#271)", () => {
  const exported = edited(nested(), () => {
    for (const node of $getRoot().getChildren())
      if ($native(node).owner === "applying-for-who" && $native(node).part === "option") {
        $setFieldId(node, "applying-for-whom");
        break;
      }
  });

  expect(exported.diagnostics).toEqual([]);
  expect(itemsOf(exported.schema, "bring")[0]!.items![0]!.content).toEqual([
    "an ID card for ",
    { answer: "applying-for-whom", format: { type: "choice-label" } },
  ]);
});

test("an item's own item takes the new ids a copy gives it and the question it shows (#271)", () => {
  const form = nativeDefinition(nested()),
    mapped = remapNativeForm(form, {
      blocks: new Map([["applying-for-who", "applying-for-whom"]]),
      listItems: new Map([["bring", new Map([["permission", "letter"]])]]),
    });

  expect(itemsOf(mapped, "bring")[0]!.items).toEqual([
    {
      id: "id-card",
      content: [
        "an ID card for ",
        { answer: "applying-for-whom", format: { type: "choice-label" } },
      ],
    },
    { id: "letter", content: ["a letter ", "of permission"], visible: false },
  ]);
  expect(mapped.logic![0]!.actions[0]).toMatchObject({
    targets: [{ list: "bring", item: "letter" }],
  });
});

test("a copied list with items of its own items keeps them, with new ids the copied logic follows (#271)", () => {
  const exported = edited(nested(), () => {
    $duplicateBlocks(
      $getRoot()
        .getChildren()
        .filter(
          (node: LexicalNode) =>
            $native(node).owner === "bring" ||
            $native(node).logic?.rules[0]?.id === "show-permission-letter",
        ),
    );
  });

  expect(exported.diagnostics).toEqual([]);

  const elements = exported.schema!.steps[0]!.elements,
    lists = elements.filter(
      (element): element is Extract<v2.ContentBlock, { kind: "list" }> =>
        element.type === "content" && element.kind === "list",
    );

  expect(lists).toHaveLength(2);
  const [original, copy] = lists;

  expect(nativeSemanticEqual(original, listOf(nested(), "bring"))).toBe(true);
  expect(copy!.id).not.toBe("bring");
  // The same items, nested the same, each with a new id
  expect(copy!.config.items).toEqual([
    expect.objectContaining({
      content: "your documents:",
      items: [expect.anything(), expect.anything()],
    }),
    expect.objectContaining({ content: "the fee" }),
  ]);

  // SAFETY: the copy holds its own items, as checked just above.
  const copied = (copy!.config.items as Items)[0]!.items![1]!;

  expect(copied).toMatchObject({ content: "a letter of permission", visible: false });
  expect(copied.id).not.toBe("permission");
  expect(JSON.stringify(exported.schema!.logic)).toContain(
    JSON.stringify({ list: copy!.id, item: copied.id }),
  );
  expect(v2.validateDefinition(exported.schema!, REGISTRY_COMPONENTS_V2)).toEqual([]);
});
