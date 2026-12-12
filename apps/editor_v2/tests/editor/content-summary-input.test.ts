/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  $createParagraphNode,
  $createRangeSelection,
  $createTextNode,
  $getEditor,
  $getRoot,
  $isTextNode,
  $setSelection,
  CONTROLLED_TEXT_INSERTION_COMMAND,
  DRAGSTART_COMMAND,
  DROP_COMMAND,
  PASTE_COMMAND,
  mergeRegister,
  type ElementNode,
} from "lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { contentEditor } from "../../src/presets/content";
import { $depth, $setDepth } from "../../src/forms/canvas/block-state";
import { $createShowHideNode } from "../../src/forms/content/details-node";

/*
 * Text into a show/hide summary in the content editor goes in as one plain line, by every route rich text takes, not
 * only a paste's text/plain (#320, #331): no new block, the summary unsplit and its body unchanged.
 */

/** What Lexical's paste and drop read of a clipboard. */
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

const transfer = (data: Record<string, string>): PastedData => ({
  getData: (type: string) => data[type] ?? "",
  types: Object.keys(data),
  files: [],
  items: [],
});

const block = (index: number) => $getRoot().getChildAtIndex<ElementNode>(index)!;

/** The text node and offset of a point in a block. */
const $point = (index: number, offset: number) =>
  [block(index).getFirstDescendant()!.getKey(), offset, "text"] as const;

/** A point in a block's text: the block's index and an offset. */
type At = readonly [index: number, offset: number];

/**
 * Make a change at a caret, by default `Mo|re` in a summary, with the content editor's own browser behaviours. The
 * blocks after it: what type, depth and text each has, and whether any text is formatted.
 */
function edited(change: () => void, at: At = [0, 2], to: At = at) {
  const editor = createHeadlessEditor(contentEditor),
    root = document.createElement("div");

  root.contentEditable = "true";
  document.body.append(root);
  editor.setRootElement(root);

  const stop = mergeRegister(
    ...contentEditor.registrations
      .filter((item) => item.phase === "browser")
      .map((item) => item.register(editor)),
  );

  try {
    editor.update(
      () => {
        $getRoot()
          .clear()
          .append(
            $createShowHideNode().append($createTextNode("More")),
            $setDepth($createParagraphNode().append($createTextNode("Inside")), 1),
            $createParagraphNode().append($createTextNode("After")),
            $createParagraphNode().append($createTextNode("Last")),
          );
        const selection = $createRangeSelection();

        selection.anchor.set(...$point(...at));
        selection.focus.set(...$point(...to));
        $setSelection(selection);
      },
      { discrete: true },
    );
    editor.update(change, { discrete: true });

    return editor.getEditorState().read(
      () => ({
        blocks: $getRoot()
          .getChildren<ElementNode>()
          .map((node) => [node.getType(), $depth(node), node.getTextContent()]),
        formatted: $getRoot()
          .getAllTextNodes()
          .some((node) => $isTextNode(node) && node.getFormat() !== 0),
      }),
      { editor },
    );
  } finally {
    stop();
    editor.dispose();
    root.remove();
  }
}

const $paste = (data: Record<string, string>) => () =>
  $getEditor().dispatchCommand(
    PASTE_COMMAND,
    // SAFETY: a ClipboardEvent as far as Lexical's paste reads it
    new FakeClipboardEvent(transfer(data)) as ClipboardEvent,
  );

/** Text the browser inserts at the caret through beforeinput, as Lexical passes it on. */
const $input = (inputType: string, data: Record<string, string>) => () =>
  $getEditor().dispatchCommand(
    CONTROLLED_TEXT_INSERTION_COMMAND,
    // jsdom's InputEvent takes no dataTransfer
    Object.defineProperty(new InputEvent("beforeinput", { inputType }), "dataTransfer", {
      value: transfer(data),
    }),
  );

/** Drag "ter" and "La", from "Af|ter" to "La|st", and drop them at a point. */
const $drag = (at: At) => () => {
  const editor = $getEditor();
  const data: Record<string, string> = {};
  const [key, offset] = $point(...at);
  const range = document.createRange();

  // What Lexical's own drag start writes
  const dragged = {
    ...transfer(data),
    get types() {
      return Object.keys(data);
    },
    setData: (type: string, value: string) => void (data[type] = value),
  };

  const selection = $createRangeSelection();

  selection.anchor.set(...$point(2, 2));
  selection.focus.set(...$point(3, 2));
  $setSelection(selection);
  range.setStart(editor.getElementByKey(key)!.firstChild!, offset);
  // jsdom has no layout: the drop point is the caret
  document.caretRangeFromPoint = () => range;
  // SAFETY: a DragEvent as far as Lexical's drag start reads it
  editor.dispatchCommand(DRAGSTART_COMMAND, new FakeDragEvent(dragged) as DragEvent);
  // SAFETY: a DragEvent as far as Lexical's drop reads it
  editor.dispatchCommand(DROP_COMMAND, new FakeDragEvent(dragged) as DragEvent);
};

const summary = (text: string) => ({
  blocks: [
    ["show-hide", 0, text],
    ["paragraph", 1, "Inside"],
    ["paragraph", 0, "After"],
    ["paragraph", 0, "Last"],
  ],
  formatted: false,
});

const paragraphs = "<p>Alpha</p><p>Beta</p>";

test.each([
  ["a plain multi-line paste", $paste({ "text/plain": "Alpha\nBeta" })],
  ["an HTML-only paste", $paste({ "text/html": paragraphs })],
  [
    "a drop from outside, with HTML",
    $input("insertFromDrop", { "text/html": paragraphs, "text/plain": "Alpha\n\nBeta" }),
  ],
  ["an HTML-only drop from outside", $input("insertFromDrop", { "text/html": paragraphs })],
  [
    "a plain multi-line drop from outside",
    $input("insertFromDrop", { "text/plain": "Alpha\nBeta" }),
  ],
])("%s into a show/hide summary goes in as one line (#331)", (_, change) => {
  expect(edited(change)).toEqual(summary("MoAlpha Betare"));
});

test("text dragged within the content editor into a show/hide summary goes in as one line (#331)", () => {
  // The dragged text left the two paragraphs, which join, as deleting it would join them
  expect(edited($drag([0, 2]))).toEqual({
    blocks: [
      ["show-hide", 0, "Moter Lare"],
      ["paragraph", 1, "Inside"],
      ["paragraph", 0, "Afst"],
    ],
    formatted: false,
  });
});

test.each([
  ["pasted without its text", $paste({ "text/html": "<b>Bold</b> rest" })],
  [
    "dropped with its text",
    $input("insertFromDrop", { "text/html": "<b>Bold</b> rest", "text/plain": "Bold rest" }),
  ],
])(
  "one line of inline HTML %s into a show/hide summary stays one plain line (#331)",
  (_, change) => {
    expect(edited(change)).toEqual(summary("MoBold restre"));
  },
);

// One line the browser puts in for you goes in as rich text puts it, spaces and all
test.each(["insertFromYank", "insertReplacementText"])(
  "one line from %s into a show/hide summary keeps its spaces (#331)",
  (inputType) => {
    expect(edited($input(inputType, { "text/plain": " rest " }))).toEqual(summary("Mo rest re"));
  },
);

// An empty payload goes in as nothing, and doesn't split the summary
test.each([
  ["pasted", $paste({ "text/html": "<p></p>" })],
  ["dropped", $input("insertFromDrop", { "text/html": "<p></p>" })],
])("an empty HTML paragraph %s into a show/hide summary changes nothing (#331)", (_, change) => {
  expect(edited(change)).toEqual(summary("More"));
});

// HTML that gives no nodes, as Chrome's "Copy image" does, is left to rich text, which keeps the selected text
test("an image's HTML pasted over text in a show/hide summary changes nothing (#331)", () => {
  const image = '<meta charset="utf-8"><img src="https://example.com/a.png">';

  expect(edited($paste({ "text/html": image }), [0, 1], [0, 3])).toEqual(summary("More"));
});

// Outside a summary, rich text inserts as it always has
const outside = (...blocks: (readonly [string, number, string])[]) => ({
  blocks: [["show-hide", 0, "More"], ...blocks],
  formatted: false,
});

const split = outside(
  ["paragraph", 1, "Inside"],
  ["paragraph", 0, "AfAlpha"],
  ["paragraph", 0, "Betater"],
  ["paragraph", 0, "Last"],
);

test.each([
  ["an HTML-only paste", $paste({ "text/html": paragraphs }), [2, 2], split],
  ["a plain-lines drop", $input("insertFromDrop", { "text/plain": "Alpha\nBeta" }), [2, 2], split],
  [
    "one line of inline HTML",
    $paste({ "text/html": "<b>Bold</b> rest" }),
    [2, 2],
    {
      ...outside(
        ["paragraph", 1, "Inside"],
        ["paragraph", 0, "AfBold restter"],
        ["paragraph", 0, "Last"],
      ),
      formatted: true,
    },
  ],
  [
    "a drag within the editor",
    $drag([1, 3]),
    [1, 3],
    outside(["paragraph", 1, "Inster"], ["paragraph", 0, "Laide"], ["paragraph", 0, "Afst"]),
  ],
] as const)(
  "%s outside a show/hide summary goes in as rich text puts it (#331)",
  (_, change, at, after) => {
    expect(edited(change, at)).toEqual(after);
  },
);
