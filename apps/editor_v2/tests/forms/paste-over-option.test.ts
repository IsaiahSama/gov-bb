/** @vitest-environment jsdom */
import { registerRichText } from "@lexical/rich-text";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  $getEditor,
  $createRangeSelection,
  $getRoot,
  $isElementNode,
  $isTextNode,
  $setSelection,
  CONTROLLED_TEXT_INSERTION_COMMAND,
  DROP_COMMAND,
  FORMAT_TEXT_COMMAND,
  INSERT_LINE_BREAK_COMMAND,
  PASTE_COMMAND,
  type LexicalNode,
} from "lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import type { AnyFormDefinition } from "../../src/forms/formats/native/schema";
import { $native } from "../../src/forms/formats/native/native-state";
import { registerBehaviors } from "../../src/forms/canvas/structure";
import { nativeDefinition } from "../helpers/native-definition";
import bindings from "../fixtures/forms/v2/bindings.json";

/*
 * A paste over a selection that starts in an option's label (#313). Pasted lines become options only while the
 * selection stays among the question's options. A selection that runs out of them takes the text into the label where
 * it starts, as one line, as a page heading does, rather than adding the lines as options.
 */

const logic = [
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
];

/** A radio with a follow-up under its first and last options, then a paragraph and a question its rule shows. */
function form(): AnyFormDefinition {
  const [page, ...steps] = structuredClone(bindings).steps;

  const elements = [
    {
      id: "radio",
      type: "question",
      kind: "choice",
      label: "radio",
      config: { selection: "single", presentation: "radio", width: "long" },
      options: [
        { id: "zero", value: 0, label: "Zero" },
        { id: "one", value: 1, label: "One" },
        { id: "two", value: 2, label: "Two" },
      ],
    },
    {
      id: "zero-note",
      type: "content",
      kind: "paragraph",
      content: "Under zero",
      layout: { under: { question: "radio", option: "zero" } },
    },
    {
      id: "two-note",
      type: "content",
      kind: "paragraph",
      content: "Under two",
      layout: { under: { question: "radio", option: "two" } },
    },
    { id: "after", type: "content", kind: "paragraph", content: "After" },
    { id: "about", type: "question", kind: "text", label: "About", visible: false },
  ];

  return nativeDefinition({ ...bindings, steps: [{ ...page, elements }, ...steps], logic });
}

const find = (match: (node: LexicalNode) => boolean) => $getRoot().getChildren().find(match)!;

const option = (id: string) => () =>
  find((node) => $native(node).question?.id === "radio" && $native(node).option?.id === id);

const content = (id: string) => () => find((node) => $native(node).content?.id === id);

/** What Lexical's paste reads of a clipboard. */
interface PastedData {
  getData(type: string): string;
  readonly types: readonly string[];
  readonly files: Iterable<File>;
  readonly items: Iterable<DataTransferItem>;
}

class FakeClipboardEvent extends Event {
  constructor(readonly clipboardData: PastedData) {
    super("paste", { cancelable: true });
  }
}

/** A drop at a point. Lexical tells events apart by their class's name. */
const FakeDragEvent = class DragEvent extends Event {
  readonly clientX = 0;
  readonly clientY = 0;
  constructor(readonly dataTransfer: PastedData) {
    super("drop", { cancelable: true });
  }
};

beforeEach(() => {
  // jsdom has neither; Lexical's paste checks an event against both
  vi.stubGlobal("ClipboardEvent", FakeClipboardEvent);
  vi.stubGlobal("DragEvent", FakeDragEvent);
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "caretRangeFromPoint");
});

/** A point in a block's text. */
type End = [block: () => LexicalNode, offset: number];

const $point = ([block, offset]: End) => {
  const node = block(),
    text = $isElementNode(node) ? node.getFirstDescendant() : null;

  if (!$isTextNode(text)) throw Error("Not text");

  return [text.getKey(), offset, "text"] as const;
};

/**
 * Select the text between two points, as dragged forwards or backwards, and make a change over it, on the canvas with
 * its behaviours and rich text. What then exports.
 */
function edited(start: End, end: End, backward: boolean, change: () => void) {
  const imported = formSchemaToLexical(form(), govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  const editor = createHeadlessEditor(govbbFormEditor, imported.state),
    root = document.createElement("div");

  root.contentEditable = "true";
  document.body.append(root);
  editor.setRootElement(root);
  const stop = [registerBehaviors(editor), registerRichText(editor)];

  try {
    editor.update(
      () => {
        const selection = $createRangeSelection();

        selection.anchor.set(...$point(backward ? end : start));
        selection.focus.set(...$point(backward ? start : end));
        $setSelection(selection);
      },
      { discrete: true },
    );
    editor.update(change, { discrete: true });

    return lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
  } finally {
    for (const done of stop) done();
    editor.dispose();
    root.remove();
  }
}

const transfer = (data: Record<string, string>): PastedData => ({
  getData: (type: string) => data[type] ?? "",
  types: Object.keys(data),
  files: [],
  items: [],
});

/** Paste a clipboard as the browser sends it. */
const $paste = (data: Record<string, string>) => () =>
  $getEditor().dispatchCommand(
    PASTE_COMMAND,
    // SAFETY: a ClipboardEvent as far as Lexical's paste reads it
    new FakeClipboardEvent(transfer(data)) as ClipboardEvent,
  );

const clipboards = {
  "one HTML paragraph": { "text/html": "<p>Alpha</p>", "text/plain": "Alpha" },
  "two HTML paragraphs": { "text/html": "<p>Alpha</p><p>Beta</p>", "text/plain": "Alpha\n\nBeta" },
  "two plain lines": { "text/plain": "Alpha\nBeta" },
  // Rich text pastes these itself, as it does a drop (#323)
  "one HTML-only paragraph": { "text/html": "<p>Alpha</p>" },
  "two HTML-only paragraphs": { "text/html": "<p>Alpha</p><p>Beta</p>" },
};

type Clipboard = keyof typeof clipboards;

// An option the paste added
const added = expect.not.stringMatching(/^(zero|one|two)$/);

type Case = [string, End, End, Clipboard, [unknown, string][], string[]];

/** The same case pasted again without its text/plain (#323). */
const andHtmlOnly = (row: Case): Case[] => [
  row,
  // SAFETY: each clipboard with HTML has a twin named HTML-only
  [row[0], row[1], row[2], row[3].replace(" HTML ", " HTML-only ") as Clipboard, row[4], row[5]],
];

const amongOptions: Case[] = [
  // Among the options, each line after the first is an option, as before
  [
    "in the same option",
    [option("zero"), 1],
    [option("zero"), 3],
    "one HTML paragraph",
    [
      ["zero", "ZAlphao"],
      ["one", "One"],
      ["two", "Two"],
    ],
    ["radio", "zero-note", "two-note", "after", "about"],
  ],
  [
    "in the same option",
    [option("zero"), 1],
    [option("zero"), 3],
    "two HTML paragraphs",
    [
      ["zero", "ZAlphao"],
      [added, "Beta"],
      ["one", "One"],
      ["two", "Two"],
    ],
    ["radio", "zero-note", "two-note", "after", "about"],
  ],
  // The selected options and follow-ups go, as typing over them would
  [
    "in another option",
    [option("zero"), 1],
    [option("one"), 2],
    "one HTML paragraph",
    [
      ["zero", "ZAlphae"],
      ["two", "Two"],
    ],
    ["radio", "two-note", "after", "about"],
  ],
  [
    "in another option",
    [option("zero"), 1],
    [option("one"), 2],
    "two HTML paragraphs",
    [
      ["zero", "ZAlphae"],
      [added, "Beta"],
      ["two", "Two"],
    ],
    ["radio", "two-note", "after", "about"],
  ],
];

const cases = amongOptions.flatMap(andHtmlOnly);

cases.push(
  // Past the question: one line in the label where the selection starts, then the rest of the block where it ends.
  // SAFETY: the keys of the clipboards literal
  ...(Object.keys(clipboards) as Clipboard[]).map((clipboard): Case => [
    "past the question",
    [option("two"), 2],
    [content("after"), 2],
    clipboard,
    [
      ["zero", "Zero"],
      ["one", "One"],
      ["two", clipboard.startsWith("one") ? "TwAlphater" : "TwAlpha Betater"],
    ],
    ["radio", "zero-note", "about"],
  ]),
);

test.each(
  cases.flatMap(([ends, ...row]) =>
    [false, true].map(
      (backward) =>
        [`${ends}, ${row[2]}, ${backward ? "backwards" : "forwards"}`, ...row, backward] as const,
    ),
  ),
)(
  "a paste over a selection that starts in an option's label and ends %s (#313)",
  (_, start, end, clipboard, options, ids, backward) => {
    expectExport(edited(start, end, backward, $paste(clipboards[clipboard])), options, ids);
  },
);

/** The radio's options, the elements in order, and the follow-ups and the rule that name a surviving option. */
function expectExport(
  { schema, diagnostics }: ReturnType<typeof edited>,
  options: [unknown, string][],
  ids: string[],
) {
  const elements = schema!.steps[0]!.elements;
  const radio = elements[0]!;

  expect(diagnostics).toEqual([]);
  expect("options" in radio && radio.options!.map(({ id, label }) => [id, label])).toEqual(options);
  expect(elements.map((element) => "id" in element && element.id)).toEqual(ids);
  // The follow-ups and the rule that name a surviving option still resolve to it
  expect(
    elements.flatMap((element) =>
      "layout" in element && element.layout ? [[element.id, element.layout.under]] : [],
    ),
  ).toEqual(
    ids.flatMap((id) =>
      id === "zero-note" || id === "two-note"
        ? [[id, { question: "radio", option: id.replace("-note", "") }]]
        : [],
    ),
  );
  expect(schema!.logic).toEqual(logic);

  return elements;
}

/*
 * A drop into an option's label takes rich text's own insertion, not the canvas's paste (#323). A drop lands at a
 * caret among the options, so its lines become options, as a paste there does, and no block lands between them.
 */

const dropped: [unknown, string][] = [
  ["zero", "Zero"],
  ["one", "OAlphane"],
  [added, "Beta"],
  ["two", "Two"],
];

const unmoved = ["radio", "zero-note", "two-note", "after", "about"];

/** Drop text from outside the canvas at the caret: the browser's insertFromDrop. */
const $dropFromOutside = (data: Record<string, string>) => () =>
  $getEditor().dispatchCommand(
    CONTROLLED_TEXT_INSERTION_COMMAND,
    // jsdom's InputEvent takes no dataTransfer
    Object.defineProperty(
      new InputEvent("beforeinput", { inputType: "insertFromDrop" }),
      "dataTransfer",
      {
        value: transfer(data),
      },
    ),
  );

test.each([
  ["HTML", { "text/html": "<p>Alpha</p><p>Beta</p>", "text/plain": "Alpha\n\nBeta" }],
  ["HTML only", { "text/html": "<p>Alpha</p><p>Beta</p>" }],
  ["plain lines", { "text/plain": "Alpha\nBeta" }],
])("text dropped from outside the canvas into an option's label, as %s (#323)", (_, data) => {
  const at: End = [option("one"), 1];

  expectExport(edited(at, at, false, $dropFromOutside(data)), dropped, unmoved);
});

/** Drop at a point in a block's text what the canvas's drag start writes for two dragged paragraphs. */
const $dragTo = (at: End) => () => {
  const editor = $getEditor();
  const [key, offset] = $point(at);
  const paragraph = (text: string) => ({ type: "paragraph", children: [{ type: "text", text }] });

  const range = document.createRange();

  range.setStart(editor.getElementByKey(key)!.firstChild!, offset);
  // jsdom has no layout: the drop point is the caret
  document.caretRangeFromPoint = () => range;
  editor.dispatchCommand(
    DROP_COMMAND,
    // SAFETY: a DragEvent as far as Lexical's drop reads it
    new FakeDragEvent(
      transfer({
        "application/x-lexical-editor": JSON.stringify({
          namespace: editor._config.namespace,
          nodes: [paragraph("Alpha"), paragraph("Beta")],
        }),
        "application/x-lexical-drag": JSON.stringify({ editorKey: editor.getKey() }),
        "text/html": "<p>Alpha</p><p>Beta</p>",
        "text/plain": "Alpha\n\nBeta",
      }),
    ) as DragEvent,
  );
};

test("two paragraphs dragged within the canvas into an option's label (#323)", () => {
  // The dragged text is "Af", at the start of the paragraph after the question
  const elements = expectExport(
    edited([content("after"), 0], [content("after"), 2], false, $dragTo([option("one"), 1])),
    dropped,
    unmoved,
  );

  expect(elements.find((element) => "id" in element && element.id === "after")).toMatchObject({
    content: "ter",
  });
});

test.each([
  ["bold", () => $getEditor().dispatchCommand(FORMAT_TEXT_COMMAND, "bold")],
  ["Shift+Enter", () => $getEditor().dispatchCommand(INSERT_LINE_BREAK_COMMAND, false)],
] as const)(
  "%s over a selection that starts in an option's label and ends past the question does nothing, either way (#313)",
  (_, change) => {
    const unchanged = edited([option("one"), 1], [content("after"), 2], false, () => {});

    for (const backward of [false, true]) {
      const { schema, diagnostics } = edited(
        [option("one"), 1],
        [content("after"), 2],
        backward,
        change,
      );

      expect(diagnostics).toEqual([]);
      // Plain labels and text: nothing turned bold, and no option or block removed
      expect(schema).toEqual(unchanged.schema);
    }
  },
);
