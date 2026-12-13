/** @vitest-environment jsdom */
import { registerRichText } from "@lexical/rich-text";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  $getEditor,
  $createRangeSelection,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isTextNode,
  $setSelection,
  CONTROLLED_TEXT_INSERTION_COMMAND,
  DRAGSTART_COMMAND,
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
import { InputNode, LongAnswerNode } from "../../src/forms/canvas/answer-nodes";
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
function form(...more: object[]): AnyFormDefinition {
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
    ...more,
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

const $point = ([block, offset]: End): [string, number, "text" | "element"] => {
  const node = block(),
    text = $isElementNode(node) ? node.getFirstDescendant() : null;

  // An empty block, as a drawn input's hidden slot is, takes the caret at its start
  if ($isElementNode(node) && node.isEmpty()) return [node.getKey(), 0, "element"];

  if (!$isTextNode(text)) throw Error("Not text");

  return [text.getKey(), offset, "text"];
};

/**
 * Select the text between two points, as dragged forwards or backwards, and make a change over it, on the canvas with
 * its behaviours and rich text. What then exports.
 */
function edited(start: End, end: End, backward: boolean, change: () => void, definition = form()) {
  const imported = formSchemaToLexical(definition, govbbFormEditor);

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

/** Text the browser inserts at the caret through beforeinput, as Lexical passes it on. */
const $input = (inputType: string, data: Record<string, string> | null, text?: string) => () =>
  $getEditor().dispatchCommand(
    CONTROLLED_TEXT_INSERTION_COMMAND,
    // jsdom's InputEvent takes no dataTransfer
    Object.defineProperty(
      new InputEvent("beforeinput", { inputType, data: text }),
      "dataTransfer",
      {
        value: data && transfer(data),
      },
    ),
  );

test.each([
  ["HTML", { "text/html": "<p>Alpha</p><p>Beta</p>", "text/plain": "Alpha\n\nBeta" }],
  ["HTML only", { "text/html": "<p>Alpha</p><p>Beta</p>" }],
  ["plain lines", { "text/plain": "Alpha\nBeta" }],
])("text dropped from outside the canvas into an option's label, as %s (#323)", (_, data) => {
  const at: End = [option("one"), 1];

  expectExport(edited(at, at, false, $input("insertFromDrop", data)), dropped, unmoved);
});

// One line the browser puts in for you goes in as rich text puts it, spaces and all
test.each([
  ["a yank", $input("insertFromYank", { "text/plain": " rest " })],
  ["a spelling replacement", $input("insertReplacementText", { "text/plain": " rest " })],
  ["a composition", $input("insertFromComposition", null, " rest ")],
])("%s into an option's label keeps its spaces (#323)", (_, change) => {
  const at: End = [option("one"), 1];

  expectExport(
    edited(at, at, false, change),
    [
      ["zero", "Zero"],
      ["one", "O rest ne"],
      ["two", "Two"],
    ],
    unmoved,
  );
});

// One line of inline HTML, as from a web page, is one label: only blocks start new lines
test.each([
  [
    "dropped with its text",
    $input("insertFromDrop", { "text/html": "<b>Bold</b> rest", "text/plain": "Bold rest" }),
  ],
  ["pasted without its text", $paste({ "text/html": "<b>Bold</b> rest" })],
  [
    "with a link, dropped",
    $input("insertFromDrop", {
      "text/html": '<a href="https://example.com">Bold</a> rest',
      "text/plain": "Bold rest",
    }),
  ],
])("one line of inline HTML %s into an option's label stays one label (#323)", (_, change) => {
  const at: End = [option("one"), 1];

  expectExport(
    edited(at, at, false, change),
    [
      ["zero", "Zero"],
      ["one", "OBold restne"],
      ["two", "Two"],
    ],
    unmoved,
  );
});

// A block next to inline text starts a new line on either side of it
test.each([
  ["a paragraph, then inline text", "<p>Alpha</p> rest", "OAlphane", "rest"],
  ["inline text, then a paragraph", "<b>rest</b><p>Alpha</p>", "Orestne", "Alpha"],
])(
  "HTML with %s into an option's label starts an option at the block (#323)",
  (_, html, label, next) => {
    const at: End = [option("one"), 1];

    expectExport(
      edited(at, at, false, $paste({ "text/html": html })),
      [
        ["zero", "Zero"],
        ["one", label],
        [added, next],
        ["two", "Two"],
      ],
      unmoved,
    );
  },
);

test.each([
  ["pasted", $paste({ "text/html": "<p></p>" })],
  ["dropped", $input("insertFromDrop", { "text/html": "<p></p>" })],
])("an empty HTML paragraph %s into an option's label changes nothing (#331)", (_, change) => {
  const at: End = [option("one"), 1];

  expectExport(
    edited(at, at, false, change),
    [
      ["zero", "Zero"],
      ["one", "One"],
      ["two", "Two"],
    ],
    unmoved,
  );
});

// HTML that gives no nodes, as Chrome's "Copy image" does, is left to rich text, which keeps the selected text
test("an image's HTML pasted over text in an option's label changes nothing (#331)", () => {
  const image = '<meta charset="utf-8"><img src="https://example.com/a.png">';

  expectExport(
    edited([option("one"), 1], [option("one"), 2], false, $paste({ "text/html": image })),
    [
      ["zero", "Zero"],
      ["one", "One"],
      ["two", "Two"],
    ],
    unmoved,
  );
});

test.each(["insertFromDrop", "insertFromYank"])(
  "a tab from %s into an option's label exports as a pasted one does (#323)",
  (inputType) => {
    const at: End = [option("one"), 1];
    const tab = { "text/plain": "a\tb" };
    const pasted = edited(at, at, false, $paste(tab));
    const { schema, diagnostics } = edited(at, at, false, $input(inputType, tab));

    expect(pasted.diagnostics).toEqual([]);
    expect(diagnostics).toEqual([]);
    expect(schema).toEqual(pasted.schema);
  },
);

/** What a drag carries, as Lexical's drag start and drop read and write it. */
type Dragged = PastedData & {
  setData(type: string, value: string): void;
  clearData(): void;
  effectAllowed: string;
};

/**
 * Drag the selection, through Lexical's own drag start, and drop it at a point in a block's text, or on the block
 * itself, as on an empty line. What the drag carried, and its drop.
 */
function $drag([block, offset]: [block: () => LexicalNode, offset?: number]) {
  const editor = $getEditor();
  const selection = $getSelection()!;
  const range = document.createRange();

  const data: Record<string, string> = {};

  const dragged: Dragged = {
    ...transfer(data),
    get types() {
      return Object.keys(data);
    },
    setData: (type, value) => void (data[type] = value),
    clearData: () => {
      for (const type of Object.keys(data)) delete data[type];
    },
    effectAllowed: "all",
  };

  // What the browser writes for the selected text before Lexical's drag start adds to it
  dragged.setData("text/plain", selection.getTextContent());
  dragged.setData(
    "text/html",
    [...new Set(selection.getNodes().map((node) => node.getTopLevelElementOrThrow()))]
      .map((block) => editor.getElementByKey(block.getKey())!.outerHTML)
      .join(""),
  );

  if (offset === undefined) range.setStart(editor.getElementByKey(block().getKey())!, 0);
  else {
    const [key] = $point([block, offset]);

    range.setStart(editor.getElementByKey(key)!.firstChild!, offset);
  }

  // jsdom has no layout: the drop point is the caret
  document.caretRangeFromPoint = () => range;
  const drop = new FakeDragEvent(dragged);

  // SAFETY: a DragEvent as far as Lexical's drag start reads it
  editor.dispatchCommand(DRAGSTART_COMMAND, new FakeDragEvent(dragged) as DragEvent);
  // SAFETY: a DragEvent as far as Lexical's drop reads it
  editor.dispatchCommand(DROP_COMMAND, drop as DragEvent);

  return { dragged, drop };
}

/** Drag a selection that spans options and drop it: what then exports, and the drag. */
function draggedOut(
  start: End,
  end: End,
  backward: boolean,
  at: Parameters<typeof $drag>[0],
  definition?: AnyFormDefinition,
) {
  let drag: ReturnType<typeof $drag> | undefined;
  const exported = edited(start, end, backward, () => void (drag = $drag(at)), definition);

  return { ...exported, ...drag! };
}

test("text dragged within the canvas into an option's label (#323)", () => {
  // Drag "der two" and "Af", from the follow-up under option two into the paragraph after it, and drop them at "O|ne"
  const elements = expectExport(
    edited([content("two-note"), 2], [content("after"), 2], false, () => $drag([option("one"), 1])),
    [
      ["zero", "Zero"],
      ["one", "Oder twone"],
      [added, "Af"],
      ["two", "Two"],
    ],
    ["radio", "zero-note", "two-note", "about"],
  );

  // The dragged text left the follow-up and the paragraph, which join, as deleting it would join them
  expect(elements.find((element) => "id" in element && element.id === "two-note")).toMatchObject({
    content: "Unter",
  });
});

/*
 * A drag that spans options copies its text, a line per block, as a cut copies it. Moving it would remove the range as
 * typing over it does, which merges the options and moves their follow-ups (#333).
 */

const unchanged: [unknown, string][] = [
  ["zero", "Zero"],
  ["one", "One"],
  ["two", "Two"],
];

// The drop is the canvas's: the browser's own would put the text in over the dragged range, merging the options
test.each([false, true])(
  "text dragged from option one through option two into a paragraph is copied as lines, backwards: %s (#333)",
  (backward) => {
    const dragged = draggedOut([option("one"), 0], [option("two"), 3], backward, [
      content("after"),
      2,
    ]);

    const elements = expectExport(dragged, unchanged, [
      "radio",
      "zero-note",
      "two-note",
      "after",
      added,
      "about",
    ]);

    expect(elements.slice(3, 5)).toMatchObject([{ content: "AfOne" }, { content: "Twoter" }]);
    expect(dragged.drop.defaultPrevented).toBe(true);
  },
);

// A drop at either end of the dragged range is outside it, as Lexical's own drop judges it
const intoOptions: [string, End, [unknown, string][]][] = [
  [
    "option zero's label",
    [option("zero"), 2],
    [["zero", "ZeOnero"], [added, "Two"], ...unchanged.slice(1)],
  ],
  [
    "the start of the dragged range",
    [option("one"), 0],
    [
      ["zero", "Zero"],
      ["one", "OneOne"],
      [added, "Two"],
      ["two", "Two"],
    ],
  ],
  [
    "the end of the dragged range",
    [option("two"), 3],
    [...unchanged.slice(0, 2), ["two", "TwoOne"], [added, "Two"]],
  ],
];

test.each(intoOptions)(
  "text dragged from option one through option two to %s is copied as options (#333)",
  (_, at, options) => {
    expectExport(draggedOut([option("one"), 0], [option("two"), 3], false, at), options, unmoved);
  },
);

// Letting go on the dragged text itself cancels the drag, as on the base
test.each([false, true])(
  "text dragged from option one through option two and dropped inside itself changes nothing, backwards: %s (#333)",
  (backward) => {
    const dragged = draggedOut([option("one"), 0], [option("two"), 3], backward, [
      option("two"),
      1,
    ]);

    expectExport(dragged, unchanged, unmoved);
    expect(dragged.drop.defaultPrevented).toBe(true);
  },
);

test("a drag that spans options dropped on a block, not in its text, is refused (#333)", () => {
  const dragged = draggedOut([option("one"), 0], [option("two"), 3], false, [content("after")]);

  expect(expectExport(dragged, unchanged, unmoved)[3]).toMatchObject({ content: "After" });
  expect(dragged.drop.defaultPrevented).toBe(true);
});

/** Blocks a transform keeps empty: a drawn input's box and a context list's line. */
const keptEmpty = [
  ["an input", (node: LexicalNode) => node instanceof InputNode],
  ["a long answer", (node: LexicalNode) => node instanceof LongAnswerNode],
  [
    "a context list's line",
    (node: LexicalNode) =>
      $native(node).content?.id === "contacts" && $native(node).part === "list-item",
  ],
] as const;

const withKeptEmpty = () =>
  form(
    { id: "story", type: "question", kind: "long-text", label: "Story" },
    {
      id: "contacts",
      type: "content",
      kind: "list",
      content: "",
      config: { items: { context: "polyclinicContact" } },
    },
  );

// They are elements, but neither is a line to take the text
test.each(keptEmpty)("a drag that spans options dropped on %s is refused (#333)", (_, match) => {
  const definition = withKeptEmpty();
  const box = () => find(match);
  const before = edited([option("one"), 0], [option("two"), 3], false, () => {}, definition);
  const dragged = draggedOut([option("one"), 0], [option("two"), 3], false, [box], definition);

  expect(dragged.diagnostics).toEqual([]);
  expect(dragged.schema).toEqual(before.schema);
  expect(dragged.drop.defaultPrevented).toBe(true);
});

// An empty line has no text to drop into: the drop goes in at its start
test("text dragged from option one through option two onto an empty paragraph is copied as lines (#333)", () => {
  const blank = { id: "blank", type: "content", kind: "paragraph", content: "" };

  const dragged = draggedOut(
    [option("one"), 0],
    [option("two"), 3],
    false,
    [content("blank")],
    form(blank),
  );

  const elements = expectExport(dragged, unchanged, [...unmoved, "blank", added]);

  expect(elements.slice(5)).toMatchObject([{ content: "One" }, { content: "Two" }]);
});

test("text dragged from option one through option two onto an empty option is copied as options (#333)", () => {
  const definition = form();

  // SAFETY: the radio form() builds first
  (definition.steps[0]!.elements[0] as { options: object[] }).options.push({
    id: "three",
    value: 3,
    label: "",
  });

  expectExport(
    draggedOut([option("one"), 0], [option("two"), 3], false, [option("three")], definition),
    [...unchanged, ["three", "One"], [added, "Two"]],
    unmoved,
  );
});

// Only text leaves the canvas, and as a copy, so a drop anywhere else can't take the options either
test("a drag that spans options carries only its text, as a copy (#333)", () => {
  const { dragged, ...exported } = draggedOut([option("one"), 1], [content("two-note"), 2], false, [
    content("after"),
    2,
  ]);

  expectExport(exported, unchanged, [
    "radio",
    "zero-note",
    "two-note",
    "after",
    added,
    added,
    "about",
  ]);
  expect(dragged.types).toEqual(["text/plain"]);
  expect(dragged.getData("text/plain")).toBe("ne\nTwo\nUn");
  expect(dragged.effectAllowed).toBe("copy");
});

// Within one label a drag still moves, as on the base: it takes the text from that label only
test.each([
  ["part of the label", 1, 2, "Oe", "Afnter"],
  ["the whole label", 0, 3, "", "AfOneter"],
])("%s dragged into a paragraph moves there (#333)", (_, start, end, label, after) => {
  const elements = expectExport(
    edited([option("one"), start], [option("one"), end], false, () => $drag([content("after"), 2])),
    [
      ["zero", "Zero"],
      ["one", label],
      ["two", "Two"],
    ],
    unmoved,
  );

  expect(elements[3]).toMatchObject({ content: after });
});

/*
 * A page heading and a show/hide summary are plain text too: a drop or an HTML-only paste goes in as one line, with no
 * new block (#323).
 */

const more = {
  id: "more",
  type: "content",
  kind: "expandable",
  content: "More",
  config: { blocks: [{ id: "inside", type: "content", kind: "paragraph", content: "Inside" }] },
};

const heading = () => find((node) => node.getTextContent() === "Questions");

test.each([
  ["a page heading", heading, { title: "QuAlpha Betaestions" }, { content: "More" }],
  ["a show/hide summary", content("more"), { title: "Questions" }, { content: "MoAlpha Betare" }],
] as const)("text into %s goes in as one line (#323)", (_, block, page, summary) => {
  for (const change of [
    $paste({ "text/html": "<p>Alpha</p><p>Beta</p>" }),
    $input("insertFromDrop", { "text/plain": "Alpha\nBeta" }),
  ]) {
    const at: End = [block, 2];
    const { schema, diagnostics } = edited(at, at, false, change, form(more));
    const elements = schema!.steps[0]!.elements;

    expect(diagnostics).toEqual([]);
    expect(schema!.steps[0]).toMatchObject(page);
    expect(elements.map((element) => "id" in element && element.id)).toEqual([...unmoved, "more"]);
    expect(elements.at(-1)).toMatchObject({ ...summary, config: more.config });
  }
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

/*
 * Text put in a block kept empty goes, as typed text does. Lines pasted or dropped there lost the first line to that
 * and left the rest as a stray block after it, so a paste or drop there is refused (#352).
 */
test.each(
  keptEmpty.flatMap(([name, match]) =>
    (
      [
        ["lines pasted", $paste({ "text/plain": "One\nTwo" })],
        ["HTML paragraphs pasted", $paste({ "text/html": "<p>One</p><p>Two</p>" })],
        ["lines dropped from outside", $input("insertFromDrop", { "text/plain": "One\nTwo" })],
        // As on the base, where one line went in and was cleared
        ["one line pasted", $paste({ "text/plain": "One" })],
        ["one line typed", $input("insertText", null, "One")],
      ] as const
    ).map(([change, $change]) => [`${change} into ${name}`, match, $change] as const),
  ),
)("%s changes nothing (#352)", (_, match, change) => {
  const at: End = [() => find(match), 0];
  const before = edited(at, at, false, () => {}, withKeptEmpty());
  const { schema, diagnostics } = edited(at, at, false, change, withKeptEmpty());

  expect(diagnostics).toEqual([]);
  expect(schema).toEqual(before.schema);
});

// Lexical's own drop takes the text from where it was dragged before it puts it in, so the drop is refused first
test.each(keptEmpty)(
  "text dragged within the canvas onto %s stays where it was (#352)",
  (_, match) => {
    const from: [End, End] = [
      [content("two-note"), 2],
      [content("after"), 2],
    ];

    const before = edited(...from, false, () => {}, withKeptEmpty());
    const dragged = draggedOut(...from, false, [() => find(match)], withKeptEmpty());

    expect(dragged.diagnostics).toEqual([]);
    expect(dragged.schema).toEqual(before.schema);
    expect(dragged.drop.defaultPrevented).toBe(true);
  },
);

// A selection that starts in a block kept empty is refused too, whichever way it was made
test.each([false, true])(
  "lines pasted over text from a long answer into the paragraph after it change nothing, backwards: %s (#352)",
  (backward) => {
    const definition = () =>
      form(
        { id: "story", type: "question", kind: "long-text", label: "Story" },
        { id: "tail", type: "content", kind: "paragraph", content: "Tail" },
      );

    const from: End = [() => find((node) => node instanceof LongAnswerNode), 0];
    const to: End = [content("tail"), 2];
    const before = edited(from, to, backward, () => {}, definition());

    const { schema, diagnostics } = edited(
      from,
      to,
      backward,
      $paste({ "text/plain": "One\nTwo" }),
      definition(),
    );

    expect(diagnostics).toEqual([]);
    expect(schema).toEqual(before.schema);
  },
);
