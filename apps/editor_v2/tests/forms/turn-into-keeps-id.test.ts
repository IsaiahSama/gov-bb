import { describe, expect, test } from "vitest";
import {
  $createNodeSelection,
  $createParagraphNode,
  $createTextNode,
  $getEditor,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  REDO_COMMAND,
  UNDO_COMMAND,
  type LexicalNode,
} from "lexical";
import {
  $generateJSONFromSelectedNodes,
  $generateNodesFromSerializedNodes,
} from "@lexical/clipboard";
import { $enter } from "../../src/forms/canvas/structure/structure-editing";
import { $normalizeDepths } from "../../src/forms/canvas/nesting";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { registerEditorHistory } from "../../src/editor/core/history";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import type { AnyFormDefinition, ContentBase } from "../../src/forms/formats/native/schema";
import { $native, $setNative } from "../../src/forms/formats/native/native-state";
import {
  $blockGroup,
  $createQuestionNode,
  $editHint,
  $hintBlocks,
  $turnInto,
} from "../../src/forms/canvas/form-nodes";
import { $describe } from "../../src/forms/canvas/form-gutter";
import { $nativeTargets } from "../../src/forms/conditional-logic/logic-native-authoring";
import { strayLabel } from "../../src/forms/formats/native/native-bindings";
import {
  $blockZone,
  $dropBlocks,
  $moveBlocks,
} from "../../src/forms/canvas/structure/structure-blocks";
import { $createDrawnInput } from "../../src/forms/canvas/field-nodes";
import { $setDepth } from "../../src/forms/canvas/block-state";
import { nativeDefinition } from "../helpers/native-definition";

/*
 * Turn into changes a content block's kind, not its identity (#291): the rule that hides it, and the block placed
 * under it, still name it once the form is saved.
 */

const form = (): AnyFormDefinition =>
  nativeDefinition({
    schemaVersion: 2,
    id: "turn-into",
    title: "Turn into",
    mode: "application",
    locale: "en-BB",
    timeZone: "America/Barbados",
    settings: { visibility: "preview", hiddenAnswers: "retain" },
    steps: [
      {
        id: "page",
        role: "questions",
        title: "Questions",
        elements: [
          { id: "name", type: "question", kind: "text", label: "Name" },
          { id: "p", type: "content", kind: "paragraph", content: "A paragraph" },
          {
            id: "under-p",
            type: "content",
            kind: "paragraph",
            content: "Under it",
            layout: { under: { block: "p" } },
          },
          {
            id: "w",
            type: "content",
            kind: "callout",
            content: "Read this",
            config: { tone: "warning" },
          },
          {
            id: "l",
            type: "content",
            kind: "list",
            content: "",
            config: {
              ordered: false,
              items: [
                { id: "one", content: "One" },
                { id: "two", content: "Two" },
              ],
            },
          },
          {
            id: "d",
            type: "content",
            kind: "expandable",
            content: "More",
            config: {
              blocks: [
                { id: "d-1", type: "content", kind: "paragraph", content: "Held" },
                { id: "d-2", type: "content", kind: "paragraph", content: "Also held" },
              ],
            },
          },
          {
            id: "c",
            type: "content",
            kind: "callout",
            content: "First",
            config: {
              tone: "warning",
              blocks: [
                { id: "c-1", type: "content", kind: "paragraph", content: "Second" },
                { id: "c-2", type: "content", kind: "paragraph", content: "Third" },
              ],
            },
          },
          {
            id: "email",
            type: "question",
            kind: "text",
            label: "Email",
            hint: [{ id: "email-hint", type: "content", kind: "paragraph", content: "We reply" }],
          },
        ],
      },
      { id: "check", role: "review", title: "Check your answers", elements: [] },
      { id: "done", role: "confirmation", title: "Confirmation", elements: [] },
    ],
    logic: [
      {
        id: "hide",
        when: { op: "empty", value: { answer: "name" } },
        actions: [
          {
            type: "setVisible",
            targets: ["p", "w", "l", { list: "l", item: "two" }],
            value: false,
          },
        ],
      },
    ],
  });

type Change = (block: (id: string) => LexicalNode) => void;

/** Runs each change as its own edit, so the canvas binds what one adds before the next. */
function turned(change: Change | Change[], definition = form()) {
  const imported = formSchemaToLexical(definition, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    for (const step of [change].flat())
      editor.update(
        () =>
          step((id) =>
            $getRoot()
              .getChildren()
              .find(
                (node) => $native(node).content?.id === id && $native(node).part !== "list-content",
              )!,
          ),
        { discrete: true },
      );

    return lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
  } finally {
    editor.dispose();
  }
}

const elements = (schema: AnyFormDefinition | null) => schema!.steps[0]!.elements;

test("the fixture saves unchanged", () => {
  const exported = turned(() => {});

  expect(exported.diagnostics).toEqual([]);
  expect(exported.schema).toEqual(form());
});

test.each<[string, string, string, object]>([
  ["callout", "inset", "w", { kind: "callout", content: "Read this", config: { tone: "inset" } }],
  ["callout", "paragraph", "w", { kind: "paragraph", content: "Read this" }],
  ["callout", "h2", "w", { kind: "heading", content: "Read this", config: { level: 2 } }],
  ["paragraph", "h2", "p", { kind: "heading", content: "A paragraph", config: { level: 2 } }],
  [
    "paragraph",
    "warning",
    "p",
    { kind: "callout", content: "A paragraph", config: { tone: "warning" } },
  ],
  [
    "paragraph",
    "show-hide",
    "p",
    { kind: "expandable", content: "A paragraph", config: { blocks: [] } },
  ],
])(
  "a %s turned into %s keeps its id, its rule and what sits under it (#291)",
  (_, kind, id, as) => {
    const exported = turned((block) => $turnInto(block(id), kind));

    expect(exported.diagnostics).toEqual([]);
    const after = elements(exported.schema);

    expect(after.find((element) => element.id === id)).toEqual({ id, type: "content", ...as });
    // Nothing else moved: the same blocks in the same order, and the same rule
    expect(after.map((element) => element.id)).toEqual(elements(form()).map((e) => e.id));
    expect(exported.schema!.logic).toEqual(form().logic);
    expect(after.find((element) => element.id === "under-p")).toMatchObject({
      layout: { under: { block: "p" } },
    });
  },
);

test.each(["number", "bullet"])(
  "a list turned into %s keeps its id and its items' ids (#291)",
  (kind) => {
    const exported = turned((block) => $turnInto(block("l"), kind));

    expect(exported.diagnostics).toEqual([]);
    expect(elements(exported.schema).find((element) => element.id === "l")).toEqual({
      id: "l",
      type: "content",
      kind: "list",
      content: "",
      config: {
        ordered: kind === "number",
        items: [
          { id: "one", content: "One" },
          { id: "two", content: "Two" },
        ],
      },
    });
    expect(exported.schema!.logic).toEqual(form().logic);
  },
);

/** Two bullet lists in place of the fixture's list, the second with items of its own items. */
function twoLists(): AnyFormDefinition {
  const definition = form(),
    page = definition.steps[0]!.elements,
    at = page.findIndex((element) => element.id === "l");

  page.splice(
    at,
    1,
    {
      id: "la",
      type: "content",
      kind: "list",
      content: "",
      config: {
        items: [
          { id: "a1", content: "A1" },
          { id: "a2", content: "A2" },
        ],
      },
    },
    {
      id: "lb",
      type: "content",
      kind: "list",
      content: "",
      config: {
        items: [
          { id: "b1", content: "B1", items: [{ id: "b1-1", content: "B1.1" }] },
          { id: "b2", content: "B2" },
        ],
      },
    },
  );
  definition.logic![0]!.actions = [{ type: "setVisible", targets: ["p", "w"], value: false }];

  return definition;
}

// The lists touch, so the canvas shows one list, and saves one: the first, which the second joins (#362)
test("a list run that spans two lists turns both, every line of each, keeping their items' ids (#291)", () => {
  let types: string[] = [];

  const lines = () =>
    $getRoot()
      .getChildren()
      .filter(
        (node) =>
          ["la", "lb"].includes($native(node).owner ?? "") && $native(node).part === "list-item",
      );

  const exported = turned(() => {
    // Without the second list's empty introduction, the two lists touch
    $getRoot()
      .getChildren()
      .find((node) => $native(node).owner === "lb" && $native(node).part === "list-content")!
      .remove();
    $turnInto(lines()[0]!, "number");
    types = lines().map((line) => line.getType());
  }, twoLists());

  expect(types).toEqual(Array(5).fill("number"));
  expect(exported.diagnostics).toEqual([]);

  expect(
    elements(exported.schema).flatMap((element) =>
      element.id === "la" || element.id === "lb"
        ? [
            {
              id: element.id,
              kind: "kind" in element && element.kind,
              config: "config" in element && element.config,
            },
          ]
        : [],
    ),
  ).toEqual([
    {
      id: "la",
      kind: "list",
      config: {
        ordered: true,
        items: [
          { id: "a1", content: "A1" },
          { id: "a2", content: "A2" },
          { id: "b1", content: "B1", items: [{ id: "b1-1", content: "B1.1" }] },
          { id: "b2", content: "B2" },
        ],
      },
    },
  ]);
});

// A list's id is its lines', so the rule isn't dropped: export refuses it, and the author can undo
test("a paragraph turned into a bullet takes a new id, and export reports the rule still naming the old one (#291)", () => {
  const exported = turned((block) => $turnInto(block("p"), "bullet"));

  expect(exported.diagnostics).toEqual([
    expect.objectContaining({
      code: "unknown-reference",
      path: ["logic", 0, "actions", 0, "targets", 0],
    }),
  ]);
});

const element = (schema: AnyFormDefinition | null, id: string) =>
  elements(schema).find((e) => e.id === id);

// A held block keeps its container where its new kind fits it, and is placed like an unmarked line where it doesn't
test.each([0, 1])(
  "the show/hide's held block %i turned into a heading stays held, with its id (#291)",
  (at) => {
    const held: object[] = [
        { id: "d-1", type: "content", kind: "paragraph", content: "Held" },
        { id: "d-2", type: "content", kind: "paragraph", content: "Also held" },
      ],
      exported = turned((block) => $turnInto(block(`d-${at + 1}`), "h2"));

    held[at] = { ...held[at], kind: "heading", config: { level: 2 } };
    expect(exported.diagnostics).toEqual([]);
    expect(element(exported.schema, "d")).toEqual({
      ...element(form(), "d"),
      config: { blocks: held },
    });
  },
);

test.each([
  [
    "c-1",
    "h2",
    "Inset and warning text hold only paragraphs. Move this heading below the last paragraph.",
  ],
  [
    "d-1",
    "show-hide",
    "Details can't hold another details block. Move it below the details' last block.",
  ],
])(
  "a held block turned into a kind its container can't hold, before another held one, is refused by name (#291)",
  (id, kind, message) => {
    const exported = turned((block) => $turnInto(block(id), kind));

    expect(exported.diagnostics).toEqual([expect.objectContaining({ blockId: id, message })]);
  },
);

test("a callout's last further paragraph turned into a heading leaves the callout, as an unmarked line does (#291)", () => {
  const exported = turned((block) => $turnInto(block("c-2"), "h2"));

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "c")).toMatchObject({
    config: { blocks: [expect.objectContaining({ id: "c-1" })] },
  });
  expect(element(exported.schema, "c-2")).toMatchObject({ kind: "heading", content: "Third" });
});

test("warning text turned into a heading keeps its further paragraphs under it (#340)", () => {
  const exported = turned((block) => $turnInto(block("c"), "h2"));

  expect(exported.diagnostics).toEqual([]);
  expect(["c", "c-1", "c-2"].map((id) => element(exported.schema, id))).toEqual([
    { id: "c", type: "content", kind: "heading", content: "First", config: { level: 2 } },
    ...["Second", "Third"].map((content, at) => ({
      id: `c-${at + 1}`,
      type: "content",
      kind: "paragraph",
      content,
      layout: { under: { block: "c" } },
    })),
  ]);
});

// The details `d` holds the warning text `c`, whose one further paragraph is `c-1`. Layout can't name a block held in
// details, so what sits under one there can't be placed as it is at the top of the page (#340).
const inDetails = () => {
  const definition = form(),
    page = definition.steps[0]!,
    // SAFETY: form() builds c and d with a list of held blocks each.
    [c, d] = ["c", "d"].map((id) => element(definition, id)) as { config: { blocks: unknown[] } }[];

  c!.config.blocks.splice(1);
  page.elements = page.elements.filter((e) => e.id !== "c");
  d!.config.blocks.push(c);

  return nativeDefinition(definition);
};

const underHeld = "Details can't hold a block under another of its blocks. Undo your change.";

test("warning text and its further paragraph in a details save unchanged, and as inset text (#340)", () => {
  const unchanged = turned(() => {}, inDetails());

  expect(unchanged.diagnostics).toEqual([]);
  expect(unchanged.schema).toEqual(inDetails());

  const exported = turned((block) => $turnInto(block("c"), "inset"), inDetails());

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "d")).toMatchObject({
    config: {
      blocks: [
        expect.anything(),
        expect.anything(),
        {
          id: "c",
          config: {
            tone: "inset",
            blocks: [{ id: "c-1", type: "content", kind: "paragraph", content: "Second" }],
          },
        },
      ],
    },
  });
});

// Into or out of a list a block takes a new id (#291), and keeps its container: it stays held, or is refused (#356)
test.each([0, 1])("the show/hide's held block %i turned into a list stays held (#356)", (at) => {
  const exported = turned((block) => $turnInto(block(`d-${at + 1}`), "bullet")),
    held: unknown[] = [
      expect.objectContaining({ id: "d-1", kind: "paragraph" }),
      expect.objectContaining({ id: "d-2", kind: "paragraph" }),
    ];

  held[at] = expect.objectContaining({
    kind: "list",
    config: {
      ordered: false,
      items: [{ id: expect.any(String), content: ["Held", "Also held"][at] }],
    },
  });
  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "d")).toMatchObject({ config: { blocks: held } });
  expect(elements(exported.schema)).toHaveLength(elements(form()).length);
});

test("a held list's last line turned into a paragraph stays held, after the list (#356)", () => {
  const definition = form();

  // SAFETY: form() builds d with a list of held blocks.
  (element(definition, "d") as { config: { blocks: unknown[] } }).config.blocks.push({
    id: "d-l",
    type: "content",
    kind: "list",
    content: "",
    config: {
      ordered: false,
      items: [
        { id: "d-l-1", content: "Listed" },
        { id: "d-l-2", content: "Unlisted" },
      ],
    },
  });

  const exported = turned(
    () =>
      $turnInto(
        $getRoot()
          .getChildren()
          .findLast((n) => $native(n).owner === "d-l")!,
        "paragraph",
      ),
    definition,
  );

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "d")).toMatchObject({
    config: {
      blocks: [
        expect.objectContaining({ id: "d-1" }),
        expect.objectContaining({ id: "d-2" }),
        expect.objectContaining({
          id: "d-l",
          config: { ordered: false, items: [{ id: "d-l-1", content: "Listed" }] },
        }),
        expect.objectContaining({ kind: "paragraph", content: "Unlisted" }),
      ],
    },
  });
  expect(elements(exported.schema)).toHaveLength(elements(form()).length);
});

test("a callout's further paragraph turned into a list, before another one, is refused by name (#356)", () => {
  const exported = turned((block) => $turnInto(block("c-1"), "bullet"));

  expect(exported.diagnostics).toEqual([
    expect.objectContaining({
      message:
        "Inset and warning text hold only paragraphs. Move this list below the last paragraph.",
    }),
  ]);
});

test("a callout's last further paragraph turned into a list leaves the callout, as a heading does (#291, #356)", () => {
  const exported = turned((block) => $turnInto(block("c-2"), "bullet"));

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "c")).toMatchObject({
    config: { blocks: [expect.objectContaining({ id: "c-1" })] },
  });
  expect(elements(exported.schema)).toContainEqual(
    expect.objectContaining({ kind: "list", layout: { under: { block: "c" } } }),
  );
});

test("a callout's last further paragraph turned into a list and back is held again, as a heading is (#291, #356)", () => {
  const exported = turned([
    (block) => $turnInto(block("c-2"), "bullet"),
    (block) => $turnInto(block("c-1").getNextSibling()!, "paragraph"),
  ]);

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "c")).toMatchObject({
    config: {
      blocks: [
        expect.objectContaining({ id: "c-1" }),
        expect.objectContaining({ kind: "paragraph", content: "Third" }),
      ],
    },
  });
});

test.each([
  ["c-1", "its further paragraph"],
  ["c", "the warning text"],
])(
  "in a details, %s turned into a list (%s) is refused by name, not moved out of the details (#340, #356)",
  (id) => {
    const exported = turned((block) => $turnInto(block(id), "bullet"), inDetails());

    expect(exported.schema).toBeNull();
    expect(exported.diagnostics).toEqual([expect.objectContaining({ message: underHeld })]);
  },
);

test.each(["h2", "warning"])(
  "the further paragraph of warning text in a details turned into %s is refused by name (#340)",
  (kind) => {
    const exported = turned((block) => $turnInto(block("c-1"), kind), inDetails());

    expect(exported.diagnostics).toEqual([
      expect.objectContaining({ blockId: "c-1", message: underHeld }),
    ]);
  },
);

test.each(["h2", "paragraph"])(
  "warning text in a details turned into %s doesn't take its further paragraph into the details, and is refused by name (#340)",
  (kind) => {
    const exported = turned((block) => $turnInto(block("c"), kind), inDetails());

    expect(exported.schema).toBeNull();
    expect(exported.diagnostics).toEqual([
      expect.objectContaining({ blockId: "c-1", message: underHeld }),
    ]);
  },
);

test("a hint's paragraph turned into warning text stays in the hint, with its id (#291)", () => {
  const exported = turned((block) => $turnInto(block("email-hint"), "warning"));

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "email")).toMatchObject({
    hint: [
      {
        id: "email-hint",
        type: "content",
        kind: "callout",
        content: "We reply",
        config: { tone: "warning" },
      },
    ],
  });
});

// A v2 hint holds content blocks, lists too (#81), so a hint's line turned into a list stays in it (#321)
const textHint = () => {
  const definition = form();

  Object.assign(element(definition, "email")!, { hint: "We reply" });

  return definition;
};

const hintLine = () =>
  $getRoot()
    .getChildren()
    .find((node) => $native(node).part === "hint")!;

/** Enter where the selection is, as the canvas runs it. */
const enter = () => {
  const selection = $getSelection();

  if (!$enter() && $isRangeSelection(selection)) selection.insertParagraph();
  $normalizeDepths($getRoot());
};

/** Enter at the end of a block, then a typed word. */
const enterAfter = (node: LexicalNode) => {
  node.selectEnd();
  enter();
  $getSelection()!.insertText("Typed");
};

describe.each([
  ["bullet", false],
  ["number", true],
])("a hint's line turned into a %s list", (kind, ordered) => {
  const list = {
    type: "content",
    kind: "list",
    content: "",
    config: { ordered, items: [{ id: expect.any(String), content: "We reply" }] },
  };

  test.each([
    ["block", form, (block: (id: string) => LexicalNode) => block("email-hint")],
    ["text", textHint, hintLine],
  ])("stays in the hint when the hint is a %s (#321)", (_, definition, line) => {
    const exported = turned((block) => $turnInto(line(block), kind), definition());

    expect(exported.diagnostics).toEqual([]);
    // Nothing is placed before the question
    expect(elements(exported.schema).map((e) => e.id)).toEqual(elements(form()).map((e) => e.id));
    expect(element(exported.schema, "email")).toMatchObject({
      hint: [{ ...list, id: expect.any(String) }],
    });
  });

  test("is refused by name, with the list's id, when the hint is text of more than one line (#321)", () => {
    const exported = turned(
      [() => enterAfter(hintLine()), () => $turnInto(hintLine(), kind)],
      textHint(),
    );

    expect(exported.diagnostics).toEqual([
      expect.objectContaining({
        // A new list's id, as authoring gives it
        blockId: "list",
        message: "This hint's lines can't mix text and blocks. Undo your change.",
      }),
    ]);
  });
});

test("a line added to a hint of blocks stays in the hint, as a paragraph (#321)", () => {
  const exported = turned((block) => enterAfter(block("email-hint")));

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "email")).toMatchObject({
    hint: [
      { id: "email-hint", content: "We reply" },
      { type: "content", kind: "paragraph", content: "Typed" },
    ],
  });
});

// An item added to a hint's list stays in the list, and the list in the hint (#321)
const listHint = () => {
  const definition = form();

  Object.assign(element(definition, "email")!, {
    hint: [
      {
        id: "h-l",
        type: "content",
        kind: "list",
        content: "Bring:",
        config: {
          ordered: true,
          items: [
            { id: "a", content: "A" },
            { id: "b", content: "B" },
          ],
        },
      },
    ],
  });

  return definition;
};

const item = (id: string) =>
  $getRoot()
    .getChildren()
    .find((node) => $native(node).listItem?.id === id)!;

test("an item added to a text hint turned into a list stays in the hint's list (#321)", () => {
  const exported = turned(
    [
      () => $turnInto(hintLine(), "bullet"),
      () =>
        enterAfter(
          $getRoot()
            .getChildren()
            .find((node) => node.getTextContent() === "We reply")!,
        ),
    ],
    textHint(),
  );

  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema).map((e) => e.id)).toEqual(elements(form()).map((e) => e.id));
  expect(element(exported.schema, "email")).toMatchObject({
    hint: [
      {
        kind: "list",
        config: {
          items: [
            { id: expect.any(String), content: "We reply" },
            { id: expect.any(String), content: "Typed" },
          ],
        },
      },
    ],
  });
});

test("an item added to an imported hint's list stays in the hint's list (#321)", () => {
  const exported = turned(() => enterAfter(item("b")), listHint());

  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema).map((e) => e.id)).toEqual(elements(form()).map((e) => e.id));
  expect(element(exported.schema, "email")).toMatchObject({
    hint: [
      {
        id: "h-l",
        content: "Bring:",
        config: {
          items: [
            { id: "a", content: "A" },
            { id: "b", content: "B" },
            { id: expect.any(String), content: "Typed" },
          ],
        },
      },
    ],
  });
});

test("a hint's list written outside the hint is refused by name, not dropped from the hint (#321)", () => {
  // A line of the list that has lost its hint, so the list is written before the question. It splits the label from
  // the answer on the canvas, so the label is refused too (#363)
  const exported = turned(() => $setNative(item("b"), { hintOwner: undefined }), listHint());

  expect(exported.diagnostics).toEqual([
    noAnswer(),
    expect.objectContaining({
      blockId: "h-l",
      message: "This list has moved out of its question's hint. Undo your change.",
    }),
  ]);
});

/** Enter at the end of a block, Enter again as often as it takes to leave it, then a typed word. */
const typeAfter = (line: () => LexicalNode, enters: number): Change[] => [
  () => {
    line().selectEnd();
    enter();
  },
  ...Array<Change>(enters - 1).fill(enter),
  () => $getSelection()!.insertText("Typed"),
];

const content = (id: string) =>
  $getRoot()
    .getChildren()
    .find((node) => $native(node).content?.id === id)!;

const typed = { id: expect.any(String), type: "content", kind: "paragraph", content: "Typed" };

const list = (id: string, items: string[]) => ({
  id,
  type: "content",
  kind: "list",
  content: "",
  config: { ordered: false, items: items.map((i) => ({ id: i, content: i.toUpperCase() })) },
});

// A line typed after a hint's list or callout stays in the hint, as a paragraph (#341)
test.each<[string, unknown[], () => LexicalNode, number]>([
  ["a list", [list("h-l", ["a", "b"])], () => item("b"), 2],
  [
    "a callout",
    [{ id: "h-c", type: "content", kind: "callout", content: "Read", config: { tone: "warning" } }],
    () => content("h-c"),
    1,
  ],
  [
    "a callout's further paragraph",
    [
      {
        id: "h-c",
        type: "content",
        kind: "callout",
        content: "Read",
        config: {
          tone: "warning",
          blocks: [{ id: "h-c1", type: "content", kind: "paragraph", content: "More" }],
        },
      },
    ],
    () => content("h-c1"),
    2,
  ],
])("a line typed after %s in a hint stays in the hint (#341)", (_, hint, line, enters) => {
  const definition = form();

  Object.assign(element(definition, "email")!, { hint });
  const exported = turned(typeAfter(line, enters), definition);

  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema)).toEqual(
    elements(definition).map((e) => (e.id === "email" ? { ...e, hint: [...hint, typed] } : e)),
  );
});

// The hint of blocks ends at the question's input: nothing else is taken into it (#341)
const neighbours = (): AnyFormDefinition =>
  nativeDefinition({
    schemaVersion: 2,
    id: "neighbours",
    title: "Neighbours",
    mode: "application",
    locale: "en-BB",
    timeZone: "America/Barbados",
    settings: { visibility: "preview", hiddenAnswers: "retain" },
    steps: [
      {
        id: "page",
        role: "questions",
        title: "Questions",
        elements: [
          // Two questions in a row, each with a list hint
          {
            id: "first",
            type: "question",
            kind: "text",
            label: "First",
            hint: [list("f-l", ["a", "a2"])],
          },
          {
            id: "second",
            type: "question",
            kind: "text",
            label: "Second",
            hint: [list("s-l", ["b"])],
          },
          { id: "texted", type: "question", kind: "text", label: "Texted", hint: "Text hint" },
          // A standalone list after a question with no hint
          { id: "bare", type: "question", kind: "text", label: "Bare" },
          list("loose", ["c"]),
          {
            id: "radio",
            type: "question",
            kind: "choice",
            label: "Radio",
            config: { selection: "single", presentation: "radio" },
            options: [
              { id: "yes", value: "yes", label: "Yes" },
              { id: "no", value: "no", label: "No" },
            ],
          },
          // An option's follow-up with a list hint
          {
            id: "follow",
            type: "question",
            kind: "text",
            label: "Follow",
            hint: [list("fu-l", ["d"])],
            layout: { under: { question: "radio", option: "yes" } },
          },
          { id: "after", type: "content", kind: "paragraph", content: "After" },
        ],
      },
      { id: "check", role: "review", title: "Check your answers", elements: [] },
      { id: "done", role: "confirmation", title: "Confirmation", elements: [] },
    ],
  });

test("the neighbours fixture saves unchanged", () => {
  const exported = turned(() => {}, neighbours());

  expect(exported.diagnostics).toEqual([]);
  expect(exported.schema).toEqual(neighbours());
});

// `at` is the question whose hint takes the line, or, with no hint given, the block the line stands after
test.each<[string, () => LexicalNode, number, string, unknown[] | null]>([
  [
    "the first of two questions' hint lists",
    () => item("a2"),
    2,
    "first",
    [list("f-l", ["a", "a2"]), typed],
  ],
  [
    "the second of two questions' hint lists",
    () => item("b"),
    2,
    "second",
    [list("s-l", ["b"]), typed],
  ],
  [
    "a text hint",
    () =>
      $getRoot()
        .getChildren()
        .find((node) => node.getTextContent() === "Text hint")!,
    1,
    "texted",
    ["Text hint", { break: true }, "Typed"],
  ],
  ["a standalone list after a question with no hint", () => item("c"), 2, "loose", null],
  ["a follow-up's hint list", () => item("d"), 2, "follow", [list("fu-l", ["d"]), typed]],
  ["the question's next content", () => content("after"), 1, "after", null],
])("a line typed after %s goes there and nowhere else (#341)", (_, line, enters, at, hint) => {
  const exported = turned(typeAfter(line, enters), neighbours());

  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema)).toEqual(
    elements(neighbours()).flatMap<unknown>((e) =>
      e.id !== at ? [e] : hint ? [{ ...e, hint }] : [e, typed],
    ),
  );
});

const label = (id: string) =>
  $getRoot()
    .getChildren()
    .find((node) => $native(node).owner === id && $native(node).part === "label")!;

/** A question label by its words, whether or not it has an answer. */
const labelled = (text: string) =>
  $getRoot()
    .getChildren()
    .find((node) => node.getType() === "question" && node.getTextContent() === text)!;

/** A label left without an answer, refused at the id authoring gives it (#363). */
const noAnswer = (blockId = "question-label") =>
  expect.objectContaining({
    blockId,
    message: "This question has no answer right under it. Put one there, or undo your change.",
  });

// A list that isn't a hint's, put right after a label as pasting there puts it, doesn't make a hint (#341)
// The list splits the label from its answer, so the label is refused by name until it goes (#363)
test("a line typed after a list put right after a label stays out of the hint (#341)", () => {
  const changes = [() => label("bare").insertAfter(item("c")), ...typeAfter(() => item("c"), 2)];

  expect(turned(changes, neighbours()).diagnostics).toEqual([noAnswer()]);

  const exported = turned([...changes, () => labelled("Bare").remove()], neighbours());

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "bare")).not.toHaveProperty("hint");
  expect(elements(exported.schema)).toContainEqual(typed);
});

// A hint's list item moved into another question's hint is that question's (#349). Below that hint's list, it runs
// on from it, numbered on from it too, so it joins it (#362)
test.each([false, true])(
  "a hint's list item moved onto another question's hint list joins it, ordered %s (#349, #362)",
  (ordered) => {
    const hint = (id: string, items: string[]) => [
      { ...list(id, items), config: { ...list(id, items).config, ordered } },
    ];

    const definition = neighbours();

    Object.assign(element(definition, "first")!, { hint: hint("f-l", ["a", "a2"]) });
    Object.assign(element(definition, "second")!, { hint: hint("s-l", ["b"]) });

    const exported = turned(() => item("b").insertAfter(item("a2")), definition);

    expect(exported.diagnostics).toEqual([]);
    expect(element(exported.schema, "first")).toEqual({
      ...element(definition, "first"),
      hint: hint("f-l", ["a"]),
    });
    expect(element(exported.schema, "second")).toEqual({
      ...element(definition, "second"),
      hint: hint("s-l", ["b", "a2"]),
    });
  },
);

// One with the id of an item that list has can't join it, so the canvas's one list can't be written (#362)
test("a hint's list item moved onto another question's hint list with an item of its id is refused by name (#362)", () => {
  const definition = neighbours();

  Object.assign(element(definition, "second")!, { hint: [list("s-l", ["b", "a2"])] });

  const exported = turned(() => item("b").insertAfter(item("a2")), definition);

  expect(exported.diagnostics).toEqual([
    expect.objectContaining({
      blockId: "s-l",
      message:
        "An item moved into this list has the same id as an item already in it. Undo your change.",
    }),
  ]);
});

const input = (id: string) =>
  $getRoot()
    .getChildren()
    .find((node) => $native(node).owner === id && $native(node).part === "input")!;

/** The keys of the label "First", of the input after its hint's list, and of the group each of them gives. */
function bothEnds(changes: Change[]) {
  const ends = { label: "", input: "", fromLabel: [""], fromInput: [""] };

  const exported = turned(
    [
      ...changes,
      () => {
        const first = $getRoot()
          .getChildren()
          .find((node) => node.getType() === "question" && node.getTextContent() === "First")!;

        const answer = item("a2").getNextSibling()!;

        Object.assign(ends, {
          label: first.getKey(),
          input: answer.getKey(),
          fromLabel: $blockGroup(first).map((block) => block.getKey()),
          fromInput: $blockGroup(answer).map((block) => block.getKey()),
        });
      },
    ],
    neighbours(),
  );

  return { exported, ...ends };
}

// A question's group is the same from its label and from its input, so what the canvas shows is what is saved (#341)
test("a question whose input is replaced is one question from either end, and saved whole (#341)", () => {
  const { exported, fromLabel, fromInput } = bothEnds([
    () => input("first").replace($createDrawnInput("text")),
  ]);

  // The label, the list's introduction line and two items, and the input
  expect(fromLabel).toHaveLength(5);
  expect(fromInput).toEqual(fromLabel);
  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema)).toContainEqual(
    expect.objectContaining({ label: "First", hint: [list("f-l", ["a", "a2"])] }),
  );
});

// Authoring gives the label the input's question, and the hint with it: one question from either end, saved whole (#349)
test("a label and its hint, then another question's input, are one question, saved with the hint (#349)", () => {
  const { exported, fromLabel, fromInput } = bothEnds([
    () => $hintBlocks(label("second"))!.forEach((block) => block.remove()),
    () => label("second").remove(),
    () => input("first").remove(),
  ]);

  expect(fromLabel).toHaveLength(5);
  expect(fromInput).toEqual(fromLabel);
  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "first")).toBeUndefined();
  expect(element(exported.schema, "second")).toMatchObject({
    label: "First",
    hint: [list("f-l", ["a", "a2"])],
  });
});

// A new label isn't bound yet: the hint is still its input's question's, so the question stays whole (#341)
test("a question whose label is replaced keeps its hint (#341)", () => {
  const exported = turned(() => {
    const fresh = $createQuestionNode();

    fresh.append($createTextNode("Renamed"));
    label("second").replace(fresh);
  }, neighbours());

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "second")).toMatchObject({
    label: "Renamed",
    hint: [list("s-l", ["b"])],
  });
});

const calloutHint = (blocks?: unknown[]) => [
  {
    id: "h-c",
    type: "content",
    kind: "callout",
    content: "Read",
    config: { tone: "warning", ...(blocks && { blocks }) },
  },
];

// The question menu's hint text actions see a hint of lists and callouts whole (#341)
describe.each<[string, unknown[]]>([
  ["a list with an introduction", [{ ...list("h-l", ["a", "b"]), content: "Bring:" }]],
  ["a list", [list("h-l", ["a", "b"])]],
  ["a callout", calloutHint()],
  [
    "a callout with a further paragraph",
    calloutHint([{ id: "h-c1", type: "content", kind: "paragraph", content: "More" }]),
  ],
])("a hint of %s", (_, hint) => {
  const definition = () => {
    const withHint = form();

    Object.assign(element(withHint, "email")!, { hint });

    return withHint;
  };

  test("offers Edit and Remove hint text, not Add (#341)", () => {
    let offered: boolean | undefined;

    turned(() => {
      offered = $describe(label("email").getKey())!.menu.hint;
    }, definition());

    expect(offered).toBe(true);
  });

  test("Remove hint text removes all of it (#341)", () => {
    const exported = turned(
      () => $hintBlocks(label("email"))!.forEach((block) => block.remove()),
      definition(),
    );

    expect(exported.diagnostics).toEqual([]);
    expect(elements(exported.schema)).toEqual(
      elements(form()).map((e) => (e.id === "email" ? { ...e, hint: undefined } : e)),
    );
  });

  test("Edit hint text puts the caret in its first block and changes nothing (#341)", () => {
    let caret: string | undefined;

    const exported = turned(
      [
        () => $editHint(label("email")),
        () => {
          const selection = $getSelection();

          caret = $isRangeSelection(selection)
            ? $native(selection.anchor.getNode().getTopLevelElementOrThrow()).hintOwner
            : undefined;
        },
      ],
      definition(),
    );

    expect(caret).toBe("email");
    expect(exported.diagnostics).toEqual([]);
    expect(exported.schema).toEqual(definition());
  });
});

/** Enter with the caret `at` characters into a block, or at its end, then a typed word. */
const typeIn = (line: () => LexicalNode, at?: number): Change[] => [
  () => {
    const selection = at === undefined ? line().selectEnd() : line().selectStart();

    if (at)
      for (const point of [selection.anchor, selection.focus]) point.set(point.key, at, "text");
    enter();
  },
  () => $getSelection()!.insertText("Typed"),
];

const further = (id: string, content: string) => ({
  id,
  type: "content",
  kind: "paragraph",
  content,
});

// A line made inside a hint's callout is a line of that callout, in the hint, and saves there; saved again, it
// doesn't move (#350)
test.each<[string, string, () => AnyFormDefinition, Change[], string, object[]]>([
  [
    "Enter at the end of the callout's own line",
    "email",
    form,
    typeIn(() => content("h-c")),
    "Read",
    [typed, further("h-c1", "More"), further("h-c2", "Last")],
  ],
  [
    "Enter in the middle of the callout's own line",
    "email",
    form,
    typeIn(() => content("h-c"), 2),
    "Re",
    [{ ...typed, content: "Typedad" }, further("h-c1", "More"), further("h-c2", "Last")],
  ],
  [
    "Enter at the end of a further paragraph",
    "email",
    form,
    typeIn(() => content("h-c1")),
    "Read",
    [further("h-c1", "More"), typed, further("h-c2", "Last")],
  ],
  [
    "Enter at the start of a further paragraph",
    "email",
    form,
    typeIn(() => content("h-c1"), 0),
    "Read",
    [{ ...typed, content: "" }, further("h-c1", "TypedMore"), further("h-c2", "Last")],
  ],
  [
    "Enter in the middle of a further paragraph",
    "email",
    form,
    typeIn(() => content("h-c1"), 2),
    "Read",
    [further("h-c1", "Mo"), { ...typed, content: "Typedre" }, further("h-c2", "Last")],
  ],
  [
    "Enter at the end of the last further paragraph",
    "email",
    form,
    typeIn(() => content("h-c2")),
    "Read",
    [further("h-c1", "More"), further("h-c2", "Last"), typed],
  ],
  [
    "two paragraphs pasted at the end of the last further paragraph",
    "email",
    form,
    [
      () => {
        content("h-c2").selectEnd();
        $getSelection()!.insertNodes(
          ["One", "Two"].map((words) => $createParagraphNode().append($createTextNode(words))),
        );
        $normalizeDepths($getRoot());
      },
    ],
    "Read",
    [further("h-c1", "More"), further("h-c2", "LastOne"), { ...typed, content: "Two" }],
  ],
  [
    "Enter at the end of the callout's own line in a follow-up's hint",
    "follow",
    neighbours,
    typeIn(() => content("h-c")),
    "Read",
    [typed, further("h-c1", "More"), further("h-c2", "Last")],
  ],
  [
    "Enter at the end of a further paragraph in a follow-up's hint",
    "follow",
    neighbours,
    typeIn(() => content("h-c1")),
    "Read",
    [further("h-c1", "More"), typed, further("h-c2", "Last")],
  ],
])(
  "%s keeps the line in the hint's callout (#350)",
  (_, question, fixture, change, words, blocks) => {
    const definition = () => {
      const withHint = fixture();

      Object.assign(element(withHint, question)!, {
        hint: calloutHint([further("h-c1", "More"), further("h-c2", "Last")]),
      });

      return withHint;
    };

    const exported = turned(change, definition());

    expect(exported.diagnostics).toEqual([]);
    expect(elements(exported.schema)).toEqual(
      elements(definition()).map((e) =>
        e.id === question ? { ...e, hint: [{ ...calloutHint(blocks)[0], content: words }] } : e,
      ),
    );

    const again = turned(() => {}, exported.schema!);

    expect(again.diagnostics).toEqual([]);
    expect(again.schema).toEqual(exported.schema);
  },
);

/** The form with `question`'s hint set, in `fixture`. */
const withHint =
  (hint: unknown[], question = "email", fixture = form) =>
  () => {
    const definition = fixture();

    Object.assign(element(definition, question)!, { hint });

    return definition;
  };

const detailsHint = [
  {
    id: "h-d",
    type: "content",
    kind: "expandable",
    content: "More",
    config: { blocks: [further("h-d1", "Held")] },
  },
];

// A line made inside a hint's details is held there too, as the canvas draws it (#350)
test.each<[string, Change[], object[]]>([
  [
    "Enter at the end of the summary",
    typeIn(() => content("h-d")),
    [typed, further("h-d1", "Held")],
  ],
  [
    "Enter at the end of the last held block",
    typeIn(() => content("h-d1")),
    [further("h-d1", "Held"), typed],
  ],
])("%s of a hint's details keeps the line in the details (#350)", (_, change, blocks) => {
  const exported = turned(change, withHint(detailsHint)());

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "email")).toEqual({
    ...element(form(), "email"),
    hint: [{ ...detailsHint[0], config: { blocks } }],
  });

  const again = turned(() => {}, exported.schema!);

  expect(again.diagnostics).toEqual([]);
  expect(again.schema).toEqual(exported.schema);
});

const nestedListHint = [
  {
    id: "h-l",
    type: "content",
    kind: "list",
    content: "",
    config: {
      ordered: false,
      items: [{ id: "a", content: "A", items: [{ id: "a1", content: "A1" }] }],
    },
  },
];

// A list's item holds no paragraph, so a line left under a hint list's nested item isn't taken into the hint: it is
// refused by name, not moved out of the list (#350)
test.each<[string, string, () => AnyFormDefinition]>([
  ["a question's", "email", form],
  ["a follow-up's", "follow", neighbours],
])(
  "a line typed under %s hint list's nested item is refused by name (#350)",
  (_, question, fixture) => {
    const exported = turned(
      typeAfter(() => item("a1"), 2),
      withHint(nestedListHint, question, fixture)(),
    );

    expect(exported.diagnostics).toEqual([
      noAnswer(),
      expect.objectContaining({ blockId: "h-l", message: movedHint("list") }),
    ]);
  },
);

const lineWith = (words: string) =>
  $getRoot()
    .getChildren()
    .find((node) => node.getTextContent() === words)!;

const noAnswerMessage =
  "This question has no answer right under it. Put one there, or undo your change.";

const calloutRefusal = (name: string) =>
  `Inset and warning text hold only paragraphs. Move this ${name} below the last paragraph.`;

// A block at the end of a hint's callout or details that it can't hold would leave it on save, and a hint has no
// "under" to place it. It is refused by name, and its menu says the same (#350)
test.each<[string, unknown[], Change[], string, string, string]>([
  [
    "the callout's last paragraph turned into a heading",
    calloutHint([further("h-c1", "More"), further("h-c2", "Last")]),
    [() => $turnInto(content("h-c2"), "h2")],
    "Last",
    calloutRefusal("heading"),
    "h-c2",
  ],
  [
    "the callout's last paragraph turned into a list",
    calloutHint([further("h-c1", "More"), further("h-c2", "Last")]),
    [() => $turnInto(content("h-c2"), "bullet")],
    "Last",
    calloutRefusal("list"),
    "list",
  ],
  [
    "a line made with Enter in the callout, turned into a heading",
    calloutHint([further("h-c1", "More")]),
    [...typeIn(() => content("h-c1")), () => $turnInto(lineWith("Typed"), "h2")],
    "Typed",
    calloutRefusal("heading"),
    "paragraph",
  ],
  [
    "a line made with Enter in the details, turned into details",
    detailsHint,
    [...typeIn(() => content("h-d1")), () => $turnInto(lineWith("Typed"), "show-hide")],
    "Typed",
    "Details can't hold another details block. Move it below the details' last block.",
    "paragraph",
  ],
])(
  "%s, at the end of a hint's, is refused by name (#350)",
  (_, hint, changes, words, message, id) => {
    const { problems, refused, named } = menuProblems(changes, withHint(hint)());

    expect(refused).toEqual([message]);
    expect(named).toEqual([id]);
    expect(problems).toEqual({ [words]: message });
  },
);

// A question moved to the end of a hint's callout is refused as a label with no answer and a hint moved out of its
// question, as before: not as a block the callout can't hold (#350)
test("a question moved to the end of a hint's callout is refused as before (#350)", () => {
  const { problems, refused, named } = menuProblems(
    [
      () => {
        const moved = [label("name"), input("name")];

        content("h-c2").insertAfter(moved[0]!);
        moved[0]!.insertAfter(moved[1]!);
        moved.forEach((node) => $setDepth(node, 1));
      },
    ],
    withHint(calloutHint([further("h-c1", "More"), further("h-c2", "Last")]))(),
  );

  expect(refused).toEqual([noAnswerMessage, movedHint("inset or warning text")]);
  expect(named).toEqual(["question-label", "h-c"]);
  expect(problems).toEqual({
    Email: noAnswerMessage,
    Read: movedHint("inset or warning text"),
    More: movedHint("block"),
    Last: movedHint("block"),
  });
});

// A paragraph nested under a text hint's line, or under a block dragged into a question with no hint, isn't held by a
// callout or details, so it doesn't join the hint: it is refused by name, and its menu says the same (#350)
// `movedHint` is defined further down, so each row's refusals are read when its test runs
test.each<[string, Change[], () => [[string, string][], Record<string, string>]]>([
  [
    "a line typed under a text hint",
    [
      () =>
        worded("Text hint").insertAfter(
          $setDepth($createParagraphNode().append($createTextNode("Nested")), 1),
        ),
    ],
    () => [
      [
        ["question-label", noAnswerMessage],
        ["hint:texted", movedHint("block")],
      ],
      { Texted: noAnswerMessage, "Text hint": movedHint("block") },
    ],
  ],
  [
    "a block nested under one dragged onto a label",
    [
      () =>
        content("after").insertAfter(
          $setDepth($createParagraphNode().append($createTextNode("Under")), 1),
        ),
      () => $dropBlocks(content("after"), $blockZone(label("bare"))),
    ],
    () => [[["question-label", noAnswerMessage]], { Bare: noAnswerMessage }],
  ],
])("%s is refused by name (#350)", (_, changes, refusals) => {
  const { problems, refused, named } = menuProblems(changes),
    [expected, menu] = refusals();

  expect(refused).toEqual(expected.map(([, message]) => message));
  expect(named).toEqual(expected.map(([id]) => id));
  expect(problems).toEqual(menu);
});

// Turn into Text on a line that is already text, as Ctrl+Alt+0 sends it, changes nothing (#321)
test.each<[string, Change[], unknown]>([
  ["one line", [], "We reply"],
  ["two lines", [() => enterAfter(hintLine())], ["We reply", { break: true }, "Typed"]],
])("a text hint of %s turned into text is unchanged (#321)", (_, before, hint) => {
  const exported = turned([...before, () => $turnInto(hintLine(), "paragraph")], textHint());

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "email")).toEqual({ ...element(textHint(), "email"), hint });
});

// A hint's line made a question label leaves the hint: it isn't kept as an empty hint of blocks (#321). It is the
// question's label now, as the canvas shows it, and the old label is left without an answer (#363)
test.each([
  ["block", form, (block: (id: string) => LexicalNode) => block("email-hint")],
  ["text", textHint, hintLine],
])("a %s hint's line turned into a question label leaves no hint (#321)", (_, definition, line) => {
  const turn: Change = (block) => $turnInto(line(block), "question");

  expect(turned(turn, definition()).diagnostics).toEqual([noAnswer()]);

  const exported = turned([turn, () => labelled("Email").remove()], definition());

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "email")).not.toHaveProperty("hint");
  expect(element(exported.schema, "email")).toMatchObject({ label: "We reply" });
});

// A question's id comes from its label, so the label doesn't take the paragraph's
test("a paragraph turned into a question label, then given an answer, takes a new id, and export reports the rule still naming the old one (#291)", () => {
  const exported = turned((block) => {
    const at = block("p").getNextSibling()!;

    $turnInto(block("p"), "question");
    at.insertBefore($createDrawnInput("text"));
  });

  expect(exported.diagnostics).toEqual([
    expect.objectContaining({
      code: "unknown-reference",
      path: ["logic", 0, "actions", 0, "targets", 0],
    }),
  ]);
});

// A hint block moved into another question's hint is that question's hint; moved out of any hint, it's refused by
// name. Never saved silently in its old question's hint (#349)
const paragraph: ContentBase = { id: "f-p", type: "content", kind: "paragraph", content: "Moved" };

const callout: ContentBase = { ...paragraph, kind: "callout", config: { tone: "warning" } };

const movable = (hint: ContentBase) => () => {
  const definition = neighbours();

  Object.assign(element(definition, "first")!, { hint: [hint] });

  return definition;
};

const moved = () => content("f-p");

/** Cut a block and paste it after another: the same block, with what it's bound to, lands there. */
const cutPaste =
  (after: () => LexicalNode): Change =>
  () => {
    const selection = $createNodeSelection();

    selection.add(moved().getKey());
    const { nodes } = $generateJSONFromSelectedNodes($getEditor(), selection);

    moved().remove();
    after().insertAfter($generateNodesFromSerializedNodes(nodes)[0]!);
  };

// Down past the first question's input, then past the second question's label
const keyedIn: Change[] = [() => $moveBlocks([moved()], true), () => $moveBlocks([moved()], true)];

// A drag takes only a paragraph into another question: the canvas refuses a callout there
test.each<[string, ContentBase, Change[]]>([
  ["a paragraph", paragraph, [() => $dropBlocks(moved(), $blockZone(label("second")))]],
  ["a paragraph", paragraph, keyedIn],
  ["a paragraph", paragraph, [cutPaste(() => label("second"))]],
  ["a callout", callout, keyedIn],
  ["a callout", callout, [cutPaste(() => label("second"))]],
])("%s moved into another question's hint is that question's hint (#349)", (_, hint, changes) => {
  const definition = movable(hint);
  const exported = turned(changes, definition());

  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema)).toEqual(
    elements(definition()).map((e) =>
      e.id === "first"
        ? { ...e, hint: undefined }
        : e.id === "second"
          ? { ...e, hint: [hint, list("s-l", ["b"])] }
          : e,
    ),
  );
});

test.each<[string, ContentBase, string, Change[]]>([
  ["a paragraph", paragraph, "block", [() => $dropBlocks(moved(), $blockZone(content("after")))]],
  // Up past its question's label
  ["a paragraph", paragraph, "block", [() => $moveBlocks([moved()], false)]],
  ["a paragraph", paragraph, "block", [cutPaste(() => content("after"))]],
  ["a callout", callout, "inset or warning text", [() => $moveBlocks([moved()], false)]],
  ["a callout", callout, "inset or warning text", [cutPaste(() => content("after"))]],
])("%s moved out into the form's text is refused by name (#349)", (_, hint, name, changes) => {
  const exported = turned(changes, movable(hint)());

  expect(exported.diagnostics).toEqual([
    expect.objectContaining({
      blockId: "f-p",
      message: `This ${name} has moved out of its question's hint. Undo your change.`,
    }),
  ]);
});

// A question takes a new id when its input is replaced and its id isn't its label's: its hint goes with it (#349)
test.each<[string, unknown]>([
  ["blocks", calloutHint()],
  ["text", "We reply"],
])("a question whose id changes keeps its hint of %s (#349)", (_, hint) => {
  const definition = form();

  Object.assign(element(definition, "email")!, { label: "Your email", hint });
  const exported = turned(() => input("email").replace($createDrawnInput("text")), definition);

  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema).at(-1)).toMatchObject({
    id: "your-email",
    label: "Your email",
    hint,
  });
});

test("a hint whose question's answer is deleted is refused by name, not dropped (#349)", () => {
  const exported = turned(() => input("first").remove(), neighbours());

  expect(exported.diagnostics).toEqual([
    noAnswer(),
    expect.objectContaining({
      blockId: "f-l",
      message:
        "This list is the hint of a question that isn't on this form any more. Undo your change.",
    }),
  ]);
});

// After shape 2 the question still owns the old label: a new label put before its answer leaves the old label and its
// hint outside the question on the canvas, so the hint is refused, not saved in the question (#349)
test("a hint left outside its question by a new label is refused by name, not saved in the question (#349)", () => {
  const exported = turned(
    [
      () => $hintBlocks(label("second"))!.forEach((block) => block.remove()),
      () => label("second").remove(),
      () => input("first").remove(),
      () => item("a2").insertAfter($createQuestionNode().append($createTextNode("New B"))),
    ],
    neighbours(),
  );

  // The old label is left without an answer too (#363)
  expect(exported.diagnostics).toEqual([
    noAnswer(),
    expect.objectContaining({
      blockId: "f-l",
      message: "This list has moved out of its question's hint. Undo your change.",
    }),
  ]);
});

const hintGone = (blockId: string) =>
  expect.objectContaining({
    blockId,
    message:
      "This text is the hint of a question that isn't on this form any more. Undo your change.",
  });

// A label whose answer is deleted stands alone on the canvas: it is refused by name at the label, and its text hint
// too, rather than dropped (#363)
test.each<[string, string, unknown[]]>([
  ["a label", "bare", [noAnswer()]],
  ["a label with a text hint", "texted", [noAnswer(), hintGone("hint:texted")]],
])("%s whose answer is deleted is refused by name, not dropped (#363)", (_, id, diagnostics) => {
  expect(turned(() => input(id).remove(), neighbours()).diagnostics).toEqual(diagnostics);
});

// Once for the whole hint, not once a line
test.each<[string, Change[]]>([
  ["one line", []],
  ["two lines", [() => enterAfter(labelled("Texted").getNextSibling()!)]],
])(
  "a text hint of %s whose question's label and answer are deleted is refused once by name (#363)",
  (_, before) => {
    const exported = turned(
      [...before, () => input("texted").remove(), () => labelled("Texted").remove()],
      neighbours(),
    );

    expect(exported.diagnostics).toEqual([hintGone("hint:texted")]);
  },
);

// An answer deleted, then another put in its place: the label and hint are the question's again (#363)
test.each([
  ["no hint", "bare"],
  ["a text hint", "texted"],
  ["a list hint", "first"],
])(
  "a question whose answer is deleted, then added again, keeps its label and %s (#363)",
  (_, id) => {
    let before = "";

    const exported = turned(
      [
        () => {
          before = input(id).getPreviousSibling()!.getKey();
          input(id).remove();
        },
        () => $getNodeByKey(before)!.insertAfter($createDrawnInput("text")),
      ],
      neighbours(),
    );

    expect(exported.diagnostics).toEqual([]);
    expect(exported.schema).toEqual(neighbours());
  },
);

// A label typed alone is refused by name until it has an answer, then saved as its question's (#363)
test("a label typed alone is refused by name, and saved once it has an answer (#363)", () => {
  const alone: Change = () =>
    content("after").insertAfter($createQuestionNode().append($createTextNode("Alone")));

  expect(turned(alone, neighbours()).diagnostics).toEqual([noAnswer()]);

  const exported = turned(
    [alone, () => labelled("Alone").insertAfter($createDrawnInput("text"))],
    neighbours(),
  );

  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema).at(-1)).toMatchObject({ id: "alone", label: "Alone" });
});

/** After the page's last block: a label no question owns yet, a `kind` block made by Turn into, then an answer. */
const splitLabel = (kind: string): Change[] => [
  () => content("after").insertAfter($createQuestionNode().append($createTextNode("Alone"))),
  () => {
    const line = $createParagraphNode().append($createTextNode("Between"));

    labelled("Alone").insertAfter(line);
    $turnInto(line, kind);
  },
  () =>
    $getRoot()
      .getChildren()
      .find((node) => node.getTextContent() === "Between")!
      .insertAfter($createDrawnInput("text")),
];

// A list, callout or details block between a new label and an answer splits them: the label is refused by name,
// and its menu says why, never with the schema's "Invalid input", whether the blocks come one at a time or at once
// (#354)
describe.each([
  ["bullet", "list"],
  ["number", "list"],
  ["warning", "callout"],
  ["inset", "callout"],
  ["show-hide", "expandable"],
])("a new label, a %s block, then an answer", (kind, saved) => {
  test.each<[string, (changes: Change[]) => Change[]]>([
    ["one at a time", (changes) => changes],
    ["at once", (changes) => [(block) => changes.forEach((change) => change(block))]],
  ])("refuses the label by name, added %s (#354)", (_, edits) => {
    let problem: string | undefined;

    const exported = turned(
      [
        ...edits(splitLabel(kind)),
        () => (problem = $describe(labelled("Alone").getKey())!.menu.problem),
      ],
      neighbours(),
    );

    expect(exported.diagnostics).toEqual([noAnswer()]);
    expect(problem).toBe(strayLabel);
  });

  // An answer with no label, the block beside it rather than its hint, is saved (#354)
  test("saves the block and the answer once the label goes (#354)", () => {
    const exported = turned([...splitLabel(kind), () => labelled("Alone").remove()], neighbours());

    expect(exported.diagnostics).toEqual([]);
    const [block, answer] = elements(exported.schema).slice(-2);

    expect(block).toMatchObject({ type: "content", kind: saved });
    expect(answer).toMatchObject({ type: "question", kind: "text", label: "" });
    expect(answer).not.toHaveProperty("hint");
  });
});

// Shape 2, then a new label put before the answer. The canvas shows the new label with the answer and the old one
// alone, and so does the menu: the old label is refused by name, not saved as the question's (#363)
const relabelled: Change[] = [
  () => $hintBlocks(label("first"))!.forEach((block) => block.remove()),
  () => $hintBlocks(label("second"))!.forEach((block) => block.remove()),
  () => label("second").remove(),
  () => input("first").remove(),
  () => labelled("First").insertAfter($createQuestionNode().append($createTextNode("New B"))),
];

test("a question with a new label keeps the one the canvas shows and refuses the old one by name (#363)", () => {
  const menus: Record<string, string | undefined> = {};

  const exported = turned(
    [
      ...relabelled,
      () => {
        for (const text of ["First", "New B"])
          menus[text] = $describe(labelled(text).getKey())!.menu.header?.name;
      },
    ],
    neighbours(),
  );

  expect(menus).toEqual({ First: undefined, "New B": "New B" });
  expect(exported.diagnostics).toEqual([noAnswer()]);

  const fixed = turned([...relabelled, () => labelled("First").remove()], neighbours());

  expect(fixed.diagnostics).toEqual([]);
  expect(element(fixed.schema, "second")).toMatchObject({ label: "New B" });
});

/** Copy a block with Lexical's generic clipboard, bindings and all, and paste it after another. */
const copyPaste =
  (of: () => LexicalNode, after: () => LexicalNode): Change =>
  () => {
    const selection = $createNodeSelection();

    selection.add(of().getKey());
    const { nodes } = $generateJSONFromSelectedNodes($getEditor(), selection);

    after().insertAfter($generateNodesFromSerializedNodes(nodes)[0]!);
  };

// A copy of a label pasted after its question's answer stands alone on the canvas: the copy is refused by name, and
// the question's untouched hint isn't refused for it (#363)
test.each([
  ["a text hint", "texted"],
  ["a list hint", "first"],
])("a label with %s copied after its answer is refused by name, not its hint (#363)", (_, id) => {
  const exported = turned(
    copyPaste(
      () => label(id),
      () => input(id),
    ),
    neighbours(),
  );

  expect(exported.diagnostics).toEqual([noAnswer()]);
});

// A label left without an answer, turned into text, is text with an id of its own, not the label's (#368)
test.each([
  ["paragraph", { id: "paragraph", kind: "paragraph" }],
  ["h2", { id: "heading", kind: "heading", config: { level: 2 } }],
])("a label whose answer is deleted, turned into %s, takes a new id (#368)", (kind, block) => {
  const exported = turned(
    [() => input("bare").remove(), () => $turnInto(labelled("Bare"), kind)],
    neighbours(),
  );

  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema)[3]).toEqual({ type: "content", content: "Bare", ...block });
});

// The menu of a label with no answer says why it won't save, as export does, before the author saves (#368)
test("the menu of a label whose answer is deleted says why it won't save (#368)", () => {
  const problems: Record<string, string | undefined> = {};

  turned(
    [
      () => input("bare").remove(),
      () => {
        for (const text of ["Bare", "Texted"])
          problems[text] = $describe(labelled(text).getKey())!.menu.problem;
      },
    ],
    neighbours(),
  );

  expect(problems).toEqual({
    Bare: "This question has no answer right under it. Put one there, or undo your change.",
    Texted: undefined,
  });
});

// With no label, a question starts at its answer, as the canvas shows it: a hint line or block before the answer is
// loose text there, so export refuses it rather than saving it in the hint (#368)
test.each<[string, Change[], string, string]>([
  [
    "a text hint left behind by its answer, then its label removed",
    [() => content("after").insertAfter(input("texted")), () => labelled("Texted").remove()],
    "hint:texted",
    "block",
  ],
  ["a text hint whose label is removed", [() => label("texted").remove()], "hint:texted", "block"],
  ["a list hint whose label is removed", [() => label("first").remove()], "f-l", "list"],
])("%s is refused by name, not saved in the hint (#368)", (_, changes, blockId, name) => {
  expect(turned(changes, neighbours()).diagnostics).toEqual([
    expect.objectContaining({
      blockId,
      message: `This ${name} has moved out of its question's hint. Undo your change.`,
    }),
  ]);
});

// A question with no label and no hint saves, and so does one whose label is empty, hint and all (#368)
test("a question with no label, or an empty one, still saves (#368)", () => {
  const removed = turned(() => label("bare").remove(), neighbours());

  expect(removed.diagnostics).toEqual([]);
  expect(element(removed.schema, "bare")).toEqual({
    id: "bare",
    type: "question",
    kind: "text",
    label: "",
  });

  const empty = neighbours();

  Object.assign(element(empty, "texted")!, { label: "" });
  const exported = turned([], empty);

  expect(exported.diagnostics).toEqual([]);
  expect(exported.schema).toEqual(empty);
});

/** The fixture, with `email` given this hint. */
const hinted = (hint: string | object[]) => () => {
  const definition = form();

  Object.assign(element(definition, "email")!, { hint });

  return definition;
};

const paragraphs = [
  { id: "email-hint", type: "content", kind: "paragraph", content: "We reply" },
  { id: "soon", type: "content", kind: "paragraph", content: "Soon" },
];

/** Records each question label's menu problem, by its words, and the words of the labels bound to `email`. */
const labels = (problems: Record<string, string | undefined>, bound: string[]) => () => {
  for (const node of $getRoot().getChildren())
    if (node.getType() === "question") {
      problems[node.getTextContent()] = $describe(node.getKey())!.menu.problem;

      if ($native(node).owner === "email" && $native(node).part === "label")
        bound.push(node.getTextContent());
    }
};

// A hint's line turned into a question label is never dropped, nor bound as a second label of its question (#339).
// The canvas shows it with the answer under it, so it labels that answer, and the hint after it stays that question's
// hint. The old label, left with no answer, is refused by name and its menu says why, as any such label is (#363, #368).
describe.each<[string, () => AnyFormDefinition, () => LexicalNode, object]>([
  ["a text hint", hinted("We reply"), hintLine, {}],
  ["a hint of blocks", hinted(paragraphs), () => content("email-hint"), { hint: [paragraphs[1]] }],
])("the first line of %s turned into a question label", (_, definition, line, rest) => {
  const turn = () => $turnInto(line(), "question");

  test("labels the answer, and the old label is refused by name (#339)", () => {
    const problems: Record<string, string | undefined> = {},
      bound: string[] = [];

    const exported = turned([turn, labels(problems, bound)], definition());

    expect(exported.diagnostics).toEqual([noAnswer()]);
    expect(problems).toEqual({ Name: undefined, Email: strayLabel, "We reply": undefined });
    expect(bound).toEqual(["We reply"]);
  });

  test("saves once the old label is removed (#339)", () => {
    const exported = turned([turn, () => labelled("Email").remove()], definition());

    expect(exported.diagnostics).toEqual([]);
    expect(element(exported.schema, "email")).toEqual({
      id: "email",
      type: "question",
      kind: "text",
      label: "We reply",
      ...rest,
    });
  });
});

// The list's empty introduction, parted from its lines by the new label, is removed, so the rest of the list stays
// the hint under that label (#339, #362)
test("the first item of a hint's list turned into a question label labels the answer (#339)", () => {
  const problems: Record<string, string | undefined> = {},
    bound: string[] = [];

  const definition = hinted([list("h-l", ["a", "b"])]),
    turn = () => $turnInto(item("a"), "question");

  const exported = turned([turn, labels(problems, bound)], definition());

  expect(exported.diagnostics).toEqual([noAnswer()]);
  expect(problems).toEqual({ Name: undefined, Email: strayLabel, A: undefined });
  expect(bound).toEqual(["A"]);

  const saved = turned([turn, () => labelled("Email").remove()], definition());

  expect(saved.diagnostics).toEqual([]);
  expect(element(saved.schema, "email")).toEqual({
    id: "email",
    type: "question",
    kind: "text",
    label: "A",
    hint: [list("h-l", ["b"])],
  });
});

// A hint's line before the turned one is left above a label, outside any hint: refused by name, not dropped (#339)
test("a hint's later line turned into a question label refuses the line before it by name (#339)", () => {
  const exported = turned(
    () => $turnInto(content("email-hint"), "question"),
    hinted([...paragraphs].reverse())(),
  );

  expect(exported.diagnostics).toEqual([
    noAnswer(),
    expect.objectContaining({
      blockId: "soon",
      message: "This block has moved out of its question's hint. Undo your change.",
    }),
  ]);
});

// A callout's further paragraph turned into a question label is held by the callout, with no answer right under it:
// refused at that line by name, and its menu says why (#339)
test("a hint callout's further paragraph turned into a question label is refused at that line (#339)", () => {
  const problems: Record<string, string | undefined> = {};

  const exported = turned(
    [() => $turnInto(content("h-c1"), "question"), labels(problems, [])],
    hinted(
      calloutHint([{ id: "h-c1", type: "content", kind: "paragraph", content: "We reply" }]),
    )(),
  );

  expect(exported.diagnostics).toEqual(expect.arrayContaining([noAnswer("question-label-2")]));
  expect(problems["We reply"]).toBe(strayLabel);
});

/** The menu's problem for every block that has one, by its words, and what export says, after the changes. */
function menuProblems(changes: Change[], definition = neighbours()) {
  const problems: Record<string, string> = {};

  const exported = turned(
    [
      ...changes,
      () => {
        for (const node of $getRoot().getChildren()) {
          const problem = $describe(node.getKey())?.menu.problem;

          if (problem) problems[node.getTextContent()] = problem;
        }
      },
    ],
    definition,
  );

  return {
    problems,
    refused: exported.diagnostics.map(({ message }) => message),
    named: exported.diagnostics.map(({ blockId }) => blockId),
    schema: exported.schema,
  };
}

const goneHint = (name: string) =>
  `This ${name} is the hint of a question that isn't on this form any more. Undo your change.`;

const movedHint = (name: string) =>
  `This ${name} has moved out of its question's hint. Undo your change.`;

// The menu of a hint line or block that export refuses says why, in the export's words, before the author saves (#376)
test.each<[string, Change[], Record<string, string>]>([
  [
    "a list hint whose question's answer is deleted",
    [() => input("first").remove()],
    // The list's empty introduction too
    { First: strayLabel, "": goneHint("list"), A: goneHint("list"), A2: goneHint("list") },
  ],
  [
    "a text hint whose question's label and answer are deleted",
    [() => input("texted").remove(), () => labelled("Texted").remove()],
    { "Text hint": goneHint("text") },
  ],
  [
    "a list hint whose label is removed",
    [() => label("first").remove()],
    { "": movedHint("list"), A: movedHint("list"), A2: movedHint("list") },
  ],
  [
    "a text hint whose label is removed",
    [() => label("texted").remove()],
    { "Text hint": movedHint("block") },
  ],
])("the menu of %s says why it won't save (#376)", (_, changes, expected) => {
  const { problems, refused } = menuProblems(changes);

  expect(problems).toEqual(expected);
  // Export refuses a hint once, by its first block: the menu of each of its blocks says the same
  expect(refused.toSorted()).toEqual([...new Set(Object.values(expected))].toSorted());
});

// A question export refuses is left out, so what names it isn't reported as well: the author sees only why (#376)
test.each<[string, () => AnyFormDefinition, string, string]>([
  [
    "an option's follow-up placed under it",
    () => {
      const definition = neighbours();

      Object.assign(element(definition, "radio")!, { hint: "Pick one" });

      return definition;
    },
    "radio",
    "block",
  ],
  [
    "a rule reading its answer",
    () => {
      const definition = form();

      Object.assign(element(definition, "name")!, { hint: [list("n-l", ["x"])] });

      return definition;
    },
    "name",
    "list",
  ],
])("a refused question named by %s is refused alone (#376)", (_, definition, id, name) => {
  expect(turned(() => label(id).remove(), definition()).diagnostics).toEqual([
    expect.objectContaining({ message: movedHint(name) }),
  ]);
});

// A reference to a question that isn't on the form is still reported beside a refused question (#376)
test("a reference to no question is reported beside a refused question (#376)", () => {
  const definition = form();

  Object.assign(element(definition, "name")!, { hint: [list("n-l", ["x"])] });

  const exported = turned(
    [() => label("name").remove(), (block) => $turnInto(block("p"), "bullet")],
    definition,
  );

  expect(exported.diagnostics).toEqual([
    expect.objectContaining({ message: movedHint("list") }),
    expect.objectContaining({
      code: "unknown-reference",
      path: ["logic", 0, "actions", 0, "targets", 0],
    }),
  ]);
});

type Target = string | { list: string; item: string };

/** `form()` with the email's hint as `hint`, and its rule hiding `target` only. */
function hidingHint(hint: object[], target: Target) {
  const definition = form();

  Object.assign(element(definition, "email")!, { hint });
  Object.assign(definition.logic![0]!.actions[0]!, { targets: [target] });

  return definition;
}

const emailHint = [{ id: "email-hint", type: "content", kind: "paragraph", content: "We reply" }];

// A hint block left out with its question isn't reported again by the rule that hides it (#376)
test.each<[string, object[], Target, Change, unknown[]]>([
  [
    "a refused question's hint block",
    emailHint,
    "email-hint",
    () => label("email").remove(),
    [expect.objectContaining({ blockId: "email-hint", message: movedHint("block") })],
  ],
  [
    "a refused question's hint list item",
    [list("e-l", ["x", "y"])],
    { list: "e-l", item: "y" },
    () => label("email").remove(),
    [expect.objectContaining({ blockId: "e-l", message: movedHint("list") })],
  ],
  [
    "the hint block of a question that has gone",
    emailHint,
    "email-hint",
    () => input("email").remove(),
    [noAnswer(), expect.objectContaining({ blockId: "email-hint", message: goneHint("block") })],
  ],
])("a rule hiding %s isn't reported as well (#376)", (_, hint, target, change, diagnostics) => {
  const definition = hidingHint(hint, target);

  expect(turned([], definition).diagnostics).toEqual([]);
  expect(turned(change, definition).diagnostics).toEqual(diagnostics);
});

/** Move a block up or down with the keyboard, `times` times. */
const moves = (times: number, block: () => LexicalNode, down: boolean): Change[] =>
  Array<Change>(times).fill(() => $moveBlocks([block()], down));

const introduction = (list: string) =>
  $getRoot()
    .getChildren()
    .find((node) => $native(node).owner === list && $native(node).part === "list-content")!;

const worded = (text: string) =>
  $getRoot()
    .getChildren()
    .find((node) => node.getTextContent() === text)!;

/** `neighbours()` with `first`'s hint as `hint`. */
const firstHint = (hint: object[]) => () => {
  const definition = neighbours();

  Object.assign(element(definition, "first")!, { hint });

  return definition;
};

// A list made with Turn into has no introduction: a line typed after its first one joins it
const noIntroduction = firstHint([paragraph]);

const listMadeHere: Change[] = [
  () => $turnInto(content("f-p"), "bullet"),
  () => enterAfter(worded("Moved")),
];

const listsHint = firstHint([list("f-l", ["a", "a2"]), list("f-m", ["m"])]);

/** What export writes as `first`'s and `second`'s hints: each list's id and its items' words. */
const written = (schema: AnyFormDefinition | null) =>
  schema &&
  Object.fromEntries(
    ["first", "second"].map((id) => [
      id,
      // SAFETY: neighbours' first two questions have list hints, or none once their lines have gone.
      (element(schema, id) as { hint?: ContentBase[] }).hint?.map((hint) => [
        hint.id,
        (hint.config as { items: { content: string }[] }).items.map((item) => item.content),
      ]),
    ]),
  );

/** `neighbours()` with the introductions of `first`'s and `second`'s lists worded. */
const introduced = () => {
  const definition = neighbours();

  for (const [id, content] of [
    ["first", "Intro F"],
    ["second", "Intro S"],
  ] as const)
    // SAFETY: neighbours' first two questions each have one list as their hint.
    Object.assign((element(definition, id) as { hint: ContentBase[] }).hint[0]!, { content });

  return definition;
};

const partedIntroduction =
  "A list's introduction has to sit right above its first item. Undo your change.";

// A line moved out of its list is a list of its own, and lines it runs on into join it (#362): it no longer leaves its
// list, and is written once, where it is (#380)
test("a hint list's line moved down into the next question's hint joins the list there, as the canvas shows (#380)", () => {
  const result = menuProblems([
    ...moves(3, () => item("a2"), true),
    // In `second`'s hint, a list of its own that `second`'s line runs on from
    () => expect($native(item("a2"))).toMatchObject({ hintOwner: "second", owner: "f-l-2" }),
  ]);

  expect(result.problems).toEqual({});
  expect(result.refused).toEqual([]);
  expect(written(result.schema)).toEqual({
    first: [["f-l", ["A"]]],
    second: [["f-l-2", ["A2", "B"]]],
  });
});

// Export writes a list whole where its introduction is, or with none its first line: a line out of any hint is refused,
// and the menu of the line says so. A line moved into another hint is a list of its own there, or joins the list it
// runs on into, and saves as the canvas shows it (#380, #362).
test.each<
  [string, Change[], () => AnyFormDefinition, Record<string, string>, string[], object | null]
>([
  [
    "a line moved below its question's answer",
    moves(1, () => item("a2"), true),
    neighbours,
    { A2: movedHint("list") },
    // Was `f-l`: the line parted from its list is a list of its own
    ["f-l-2"],
    null,
  ],
  [
    "a line moved to the end of the next question's hint",
    moves(4, () => item("a2"), true),
    neighbours,
    // Was refused
    {},
    [],
    // `second`'s line ran on from the moved one as it passed, and joined its list
    { first: [["f-l", ["A"]]], second: [["f-l-2", ["B", "A2"]]] },
  ],
  [
    "a line moved below the next question's answer",
    moves(5, () => item("a2"), true),
    neighbours,
    { A2: movedHint("list") },
    // Was `f-l`
    ["f-l-2-2"],
    null,
  ],
  [
    "a line moved above its question's label",
    moves(2, () => item("a"), false),
    neighbours,
    { A: movedHint("list") },
    ["f-l"],
    null,
  ],
  [
    "a line moved up into the previous question's hint",
    moves(3, () => item("b"), false),
    neighbours,
    // Was refused
    {},
    [],
    // It runs on from `first`'s list, and joins it; `second`'s list had no other line
    { first: [["f-l", ["A", "A2", "B"]]], second: undefined },
  ],
  // Was "an introduction moved below its question's answer", whose empty introduction authoring now removes
  [
    "an introduction moved below its question's answer",
    moves(3, () => introduction("f-l"), true),
    introduced,
    { "Intro F": movedHint("list") },
    // Parted from its lines, it is a list of its own
    ["f-l-2"],
    null,
  ],
  [
    // Authoring removes it, and the form saves as base saved it
    "an empty introduction moved down between its list's lines",
    [
      ...moves(1, () => introduction("f-l"), true),
      () => expect(introduction("f-l")).toBeUndefined(),
    ],
    neighbours,
    {},
    [],
    { first: [["f-l", ["A", "A2"]]], second: [["s-l", ["B"]]] },
  ],
  // The list stays where its introduction is, so the line left behind is the one in another hint: a move that
  // still leaves a list's line in another hint. Was an empty introduction, which authoring now removes
  [
    "an introduction moved up into the previous question's hint",
    moves(2, () => introduction("s-l"), false),
    introduced,
    { "Intro S": partedIntroduction, B: movedHint("list") },
    ["s-l", "s-l"],
    null,
  ],
  [
    "an option's follow-up's line moved below its answer",
    moves(1, () => item("d"), true),
    neighbours,
    { D: movedHint("list") },
    ["fu-l"],
    null,
  ],
  [
    "a line of a list with no introduction moved into the next question's hint",
    [...listMadeHere, ...moves(2, () => worded("Typed"), true)],
    noIntroduction,
    // Was refused
    {},
    [],
    {
      first: [["list", ["Moved"]]],
      second: [
        ["list-2", ["Typed"]],
        ["s-l", ["B"]],
      ],
    },
  ],
  [
    "a line of a list with no introduction moved to the end of the next question's hint",
    [...listMadeHere, ...moves(4, () => worded("Typed"), true)],
    noIntroduction,
    // Was refused
    {},
    [],
    { first: [["list", ["Moved"]]], second: [["list-2", ["B", "Typed"]]] },
  ],
  [
    "a line moved into the next question's hint, from a hint of two lists",
    moves(4, () => item("a2"), true),
    listsHint,
    // Was refused
    {},
    [],
    // The hint's other list ran on from the moved line as it passed, and the lines left join as one
    {
      first: [["f-l", ["A", "M"]]],
      second: [
        ["f-l-2", ["A2"]],
        ["s-l", ["B"]],
      ],
    },
  ],
  // Within one hint, a line moved into the other list joins the lines it runs on with
  [
    "a line moved into another list of its hint",
    moves(2, () => item("a2"), true),
    listsHint,
    {},
    [],
    { first: [["f-l", ["A", "M", "A2"]]], second: [["s-l", ["B"]]] },
  ],
  [
    "a list's line moved into the hint's other list",
    moves(3, () => item("m"), false),
    listsHint,
    {},
    [],
    { first: [["f-l", ["M", "A", "A2"]]], second: [["s-l", ["B"]]] },
  ],
])(
  "the menu of %s says why it won't save, as export does (#380)",
  (_, changes, definition, expected, named, saved) => {
    const result = menuProblems(changes, definition());

    expect(result.problems).toEqual(expected);
    expect(new Set(result.refused)).toEqual(new Set(Object.values(expected)));
    expect(result.named).toEqual(named);
    expect(written(result.schema)).toEqual(saved);
  },
);

// Each list's line in another hint is a list of its own there (#362), so the menu and export still agree on each (#380)
test.each<[string, Change[], Record<string, string>, string[], string[], object | null]>([
  [
    "a line of each of two lists moved into the other's hint",
    [...moves(3, () => item("a2"), true), ...moves(4, () => item("b"), false)],
    // Was refused for each list
    {},
    [],
    [],
    { first: [["f-l", ["B", "A"]]], second: [["f-l-2-2", ["A2"]]] },
  ],
  [
    "a line moved into the next question's hint, its own question's label then removed",
    [...moves(3, () => item("a2"), true), () => label("first").remove()],
    // Was `A2` too, refused for `f-l` twice
    { "": movedHint("list"), A: movedHint("list") },
    [movedHint("list")],
    ["f-l"],
    null,
  ],
  [
    "a line moved into the next question's hint, its own question's answer then deleted",
    [...moves(3, () => item("a2"), true), () => input("first").remove()],
    // Was `A2` too, refused for `f-l` again
    { First: strayLabel, "": goneHint("list"), A: goneHint("list") },
    [strayLabel, goneHint("list")],
    ["question-label", "f-l"],
    null,
  ],
])(
  "%s: the menu says what export refuses (#380)",
  (_, changes, expected, refused, named, saved) => {
    const result = menuProblems(changes);

    expect(result.problems).toEqual(expected);
    expect(result.refused).toEqual(refused);
    expect(new Set(result.refused)).toEqual(new Set(Object.values(expected)));
    expect(result.named).toEqual(named);
    expect(written(result.schema)).toEqual(saved);
  },
);

// A block that ends up between a question's label and its answer is that question's hint, saved once, however it got
// there: as the canvas made in one edit saves it (#390)
const after = () => worded("After");

/** The content a save writes again in a question's hint, by its id or its words: none, whatever the canvas (#390). */
function savedTwice(schema: AnyFormDefinition | null) {
  const all = elements(schema),
    hints = JSON.stringify(all.map((e) => ("hint" in e ? e.hint : null)));

  return all.flatMap((e) =>
    e.type === "content" &&
    (hints.includes(`"${e.id}"`) || (e.content !== "" && hints.includes(JSON.stringify(e.content))))
      ? [e.id]
      : [],
  );
}

const typedUnderAlone: Change[] = [
  () => content("after").insertAfter($createQuestionNode().append($createTextNode("Alone"))),
  () => enterAfter(labelled("Alone")),
  () => worded("Typed").insertAfter($createDrawnInput("text")),
];

test.each<[string, Change[]]>([
  ["one edit at a time", typedUnderAlone],
  ["in one edit", [(block) => typedUnderAlone.forEach((change) => change(block))]],
])(
  "a label typed alone, then a line, then an answer, saves the line once, as the hint, %s (#390)",
  (_, changes) => {
    const exported = turned(changes, neighbours());

    expect(exported.diagnostics).toEqual([]);
    expect(elements(exported.schema)).toEqual([
      ...elements(neighbours()),
      { id: "alone", type: "question", kind: "text", label: "Alone", hint: "Typed" },
    ]);
    expect(savedTwice(exported.schema)).toEqual([]);
  },
);

/** `neighbours()` with its follow-up's hint gone. */
const bareFollowUp = () => {
  const definition = neighbours();

  Reflect.deleteProperty(element(definition, "follow")!, "hint");

  return definition;
};

/** Cut `block` and paste it after `at`. */
const cutPasteAfter =
  (block: () => LexicalNode, at: () => LexicalNode): Change =>
  () => {
    const selection = $createNodeSelection();

    selection.add(block().getKey());
    const { nodes } = $generateJSONFromSelectedNodes($getEditor(), selection);

    block().remove();
    at().insertAfter($generateNodesFromSerializedNodes(nodes)[0]!);
  };

test.each<[string, Change[], string, unknown, () => AnyFormDefinition]>([
  [
    "dragged onto a label with no hint",
    [() => $dropBlocks(after(), $blockZone(label("bare")))],
    "bare",
    "After",
    neighbours,
  ],
  [
    "dragged onto a label with a text hint",
    [() => $dropBlocks(after(), $blockZone(label("texted")))],
    "texted",
    ["After", { break: true }, "Text hint"],
    neighbours,
  ],
  [
    "dragged onto a follow-up's label",
    [() => $dropBlocks(after(), $blockZone(label("follow")))],
    "follow",
    "After",
    bareFollowUp,
  ],
  [
    "cut and pasted after a label",
    [cutPasteAfter(after, () => label("bare"))],
    "bare",
    "After",
    neighbours,
  ],
  [
    "dragged onto a label, then turned into a heading",
    [() => $dropBlocks(after(), $blockZone(label("bare"))), () => $turnInto(after(), "h2")],
    "bare",
    "After",
    neighbours,
  ],
  [
    "turned into a heading, then moved up into a choice's hint",
    [() => $turnInto(after(), "h2"), ...moves(2, after, false)],
    "radio",
    "After",
    neighbours,
  ],
  ["moved up into a choice's hint", moves(2, after, false), "radio", "After", neighbours],
  [
    "moved up through a choice's hint and on into a text hint",
    moves(7, after, false),
    "texted",
    ["Text hint", { break: true }, "After"],
    neighbours,
  ],
])("a paragraph %s is saved once, as that hint (#390)", (_, changes, at, hint, definition) => {
  const exported = turned(changes, definition());

  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema)).toEqual(
    elements(definition()).flatMap<unknown>((e) =>
      e.id === "after" ? [] : e.id === at ? [{ ...e, hint }] : [e],
    ),
  );
  expect(savedTwice(exported.schema)).toEqual([]);
});

// Moved on out of the hint, the block is content again, where the canvas shows it, never refused as a hint
test.each(Array.from({ length: 10 }, (_, index) => index + 1))(
  "a paragraph moved up %i times is saved once, never refused as moved out of a hint (#390)",
  (times) => {
    const exported = turned(moves(times, after, false), neighbours());

    expect(exported.diagnostics).toEqual([]);
    expect(savedTwice(exported.schema)).toEqual([]);
    // Saved, as content or in a hint, and only once
    expect(JSON.stringify(elements(exported.schema)).split('"After"')).toHaveLength(2);
  },
);

test("a paragraph moved up through a choice's hint and out is content again (#390)", () => {
  const exported = turned(moves(3, after, false), neighbours());

  expect(element(exported.schema, "radio")).not.toHaveProperty("hint");
  expect(element(exported.schema, "after")).toEqual(element(neighbours(), "after"));
});

test("undo takes a paragraph back out of the hint it was dragged into, and redo saves it there once (#390)", async () => {
  const imported = formSchemaToLexical(neighbours(), govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  const editor = createHeadlessEditor(govbbFormEditor, imported.state),
    stopHistory = registerEditorHistory(editor),
    save = () => lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

  try {
    editor.update(() => $dropBlocks(after(), $blockZone(label("bare"))), { discrete: true });
    const dropped = save();

    expect(element(dropped.schema, "bare")).toMatchObject({ hint: "After" });

    editor.dispatchCommand(UNDO_COMMAND, undefined);
    await Promise.resolve();
    expect(save().schema).toEqual(neighbours());

    editor.dispatchCommand(REDO_COMMAND, undefined);
    await Promise.resolve();
    expect(save()).toEqual(dropped);
    expect(savedTwice(dropped.schema)).toEqual([]);
  } finally {
    stopHistory();
    editor.dispose();
  }
});

/** `neighbours()` with a rule that hides its last paragraph. */
const ruled = () => ({
  ...neighbours(),
  logic: [
    {
      id: "hide",
      when: { op: "empty" as const, value: { answer: "bare" } },
      actions: [{ type: "setVisible" as const, targets: ["after"], value: false }],
    },
  ],
});

const namedInHint =
  "This block has moved into its question's hint, but a rule still names it. Undo your change, or change the rule.";

// In the hint the block is text, with no id for the rule to name: refused by name, so the rule isn't dropped silently,
// and the menu says why
test.each<[string, Change[]]>([
  ["dragged onto a label", [() => $dropBlocks(after(), $blockZone(label("bare")))]],
  ["moved up into a choice's hint", moves(2, after, false)],
])("a paragraph a rule names, %s, is refused by name (#390)", (_, changes) => {
  expect(turned([], ruled()).diagnostics).toEqual([]);

  const { problems, refused, named } = menuProblems(changes, ruled());

  expect(problems).toEqual({ After: namedInHint });
  expect(refused).toEqual([namedInHint]);
  expect(named).toEqual(["after"]);
});

// The show or hide picker doesn't offer a block in a hint, which a rule can't name
test("a paragraph dragged into a question's hint isn't a block a rule can show or hide (#390)", () => {
  const offered: unknown[][] = [];

  turned(
    [
      () => offered.push($nativeTargets().visibility.map(({ target }) => target)),
      () => $dropBlocks(after(), $blockZone(label("bare"))),
      () => offered.push($nativeTargets().visibility.map(({ target }) => target)),
    ],
    neighbours(),
  );

  expect(offered[0]).toContain("after");
  expect(offered[1]).not.toContain("after");
});

test("a paragraph a rule names, moved through a choice's hint and out, is saved as it was (#390)", () => {
  const exported = turned(moves(3, after, false), ruled());

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "after")).toEqual(element(ruled(), "after"));
});

// The label isn't saved, so nothing can be under it: only the label is refused, not the block under it as well
test("a block nested under a label with no answer isn't refused as well (#390)", () => {
  const exported = turned(
    [
      () => content("after").insertAfter($createQuestionNode().append($createTextNode("Alone"))),
      () =>
        labelled("Alone").insertAfter(
          $setDepth($createParagraphNode().append($createTextNode("Nested")), 1),
        ),
    ],
    neighbours(),
  );

  expect(exported.diagnostics).toEqual([noAnswer()]);
});
