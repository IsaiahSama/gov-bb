import { expect, test } from "vitest";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getState,
  type ElementNode,
  type RangeSelection,
} from "lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { govbbFormCodec, govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import type { AnyFormDefinition } from "../../src/forms/formats/native/schema";
import type { VisibilityTarget } from "../../src/forms/formats/native/schema/types";
import { $native } from "../../src/forms/formats/native/native-state";
import { $turnInto } from "../../src/forms/canvas/form-nodes";
import { $createListLine, listIndexState } from "../../src/forms/content/list-nodes";
import { $depth, $setDepth } from "../../src/forms/canvas/block-state";
import { $describe } from "../../src/forms/canvas/form-gutter";
import { $normalizeDepths } from "../../src/forms/canvas/nesting";
import { $enterList, $exitList } from "../../src/forms/content/lists";
import { nativeDefinition } from "../helpers/native-definition";

/*
 * A list is written in one place, so its lines stay one run (#362). A line turned into another kind, or ended with
 * Enter, parts the lines below it from the list: they are a list of their own, and the export keeps the canvas order.
 * Lines that touch a list's again, numbered on from them on the canvas, join it.
 */

const list = (
  id: string,
  items: string[],
  layout?: { under: { question: string; option: string } | { block: string } },
) => ({
  id,
  type: "content" as const,
  kind: "list" as const,
  content: "",
  config: { items: items.map((i) => ({ id: i, content: i.toUpperCase() })) },
  ...(layout !== undefined && { layout }),
});

// SAFETY: each fixture is a v2 definition, which import validates before the canvas takes it.
const page = (elements: unknown[], logic?: unknown[]): AnyFormDefinition =>
  nativeDefinition({
    schemaVersion: 2,
    id: "list-order",
    title: "List order",
    mode: "application",
    locale: "en-BB",
    timeZone: "America/Barbados",
    settings: { visibility: "preview", hiddenAnswers: "retain" },
    steps: [
      { id: "page", role: "questions", title: "Questions", elements },
      { id: "check", role: "review", title: "Check your answers", elements: [] },
      { id: "done", role: "confirmation", title: "Confirmation", elements: [] },
    ],
    ...(logic && { logic }),
  } as never);

const name = { id: "name", type: "question", kind: "text", label: "Name" };

/** A list of three at the top of the page, and one in details. */
const threes = (logic?: unknown[]) =>
  page(
    [
      name,
      list("l", ["a", "b", "x"]),
      {
        id: "d",
        type: "content",
        kind: "expandable",
        content: "More",
        config: { blocks: [list("dl", ["da", "db", "dx"])] },
      },
    ],
    logic,
  );

const item = (id: string) =>
  $getRoot()
    .getChildren()
    .find((node) => $native(node).listItem?.id === id)!;

/** Runs each change as its own edit, then saves. */
function saved(changes: (() => void)[], definition: AnyFormDefinition) {
  const imported = formSchemaToLexical(definition, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    for (const change of changes) editor.update(change, { discrete: true });

    return lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
  } finally {
    editor.dispose();
  }
}

const elements = (schema: AnyFormDefinition | null) => schema!.steps[0]!.elements;

const element = (schema: AnyFormDefinition | null, id: string) =>
  elements(schema).find((e) => e.id === id);

const kinds = {
  paragraph: (content: string) => ({ kind: "paragraph", content }),
  h2: (content: string) => ({ kind: "heading", content, config: { level: 2 } }),
};

const first = (p: string) => ["turned", list(`${p}l`, [`${p}b`, `${p}x`])],
  middle = (p: string) => [list(`${p}l`, [`${p}a`]), "turned", list(`${p}l-2`, [`${p}x`])];

// `p` prefixes the ids in details: `dl` and its items `da`, `db`, `dx`. "turned" stands for the turned line.
test.each<[string, keyof typeof kinds, string, typeof first]>([
  ["first", "paragraph", "a", first],
  ["first", "h2", "a", first],
  ["middle", "paragraph", "b", middle],
  ["middle", "h2", "b", middle],
])(
  "a list's %s line turned into %s keeps its place, at the top of a page and in details (#362)",
  (_, kind, at, expected) => {
    const blocks = (p: string) =>
      expected(p).map((b) =>
        b === "turned"
          ? { id: expect.any(String), type: "content", ...kinds[kind](`${p}${at}`.toUpperCase()) }
          : b,
      );

    const top = saved([() => $turnInto(item(at), kind)], threes());

    expect(top.diagnostics).toEqual([]);
    expect(elements(top.schema)).toEqual([name, ...blocks(""), element(threes(), "d")]);

    const held = saved([() => $turnInto(item(`d${at}`), kind)], threes());

    expect(held.diagnostics).toEqual([]);
    expect(elements(held.schema)).toEqual([
      name,
      list("l", ["a", "b", "x"]),
      { ...element(threes(), "d"), config: { blocks: blocks("d") } },
    ]);
  },
);

test("a list's middle line ended with Enter parts the lines below it, as Turn into does (#362)", () => {
  const exported = saved(
    [
      () => {
        // SAFETY: a list line is an element.
        const line = item("b") as ElementNode;

        line.clear();
        // SAFETY: selectStart makes a range selection.
        $enterList(line, line.selectStart() as RangeSelection, true);
      },
    ],
    threes(),
  );

  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema).slice(1, 4)).toEqual([
    list("l", ["a"]),
    { id: expect.any(String), type: "content", kind: "paragraph", content: "" },
    list("l-2", ["x"]),
  ]);
});

test("a rule naming the list names both halves, and one naming an item follows its line (#362)", () => {
  const rule = (targets: unknown[]) => [
    {
      id: "hide",
      when: { op: "empty", value: { answer: "name" } },
      actions: [{ type: "setVisible", targets, value: false }],
    },
  ];

  const exported = saved(
    [() => $turnInto(item("b"), "paragraph")],
    threes(rule(["l", { list: "l", item: "a" }, { list: "l", item: "x" }, "dl"])),
  );

  expect(exported.diagnostics).toEqual([]);
  expect(exported.schema!.logic).toEqual(
    rule(["l", "l-2", { list: "l", item: "a" }, { list: "l-2", item: "x" }, "dl"]),
  );
});

// v2 has no start number, so the second half starts at 1, as the canvas numbers it
test("a numbered list's second half is numbered from 1, on the canvas as in the export (#362)", () => {
  const three = list("l", ["a", "b", "x"]);
  let index = -1;

  const exported = saved(
    [() => $turnInto(item("b"), "paragraph"), () => (index = $getState(item("x"), listIndexState))],
    page([name, { ...three, config: { ...three.config, ordered: true } }]),
  );

  expect(index).toBe(0);
  expect(exported.diagnostics).toEqual([]);
  expect(
    elements(exported.schema).flatMap((e) =>
      e.type === "content" && e.kind === "list" ? [[e.id, e.config]] : [],
    ),
  ).toEqual([
    ["l", { ordered: true, items: [{ id: "a", content: "A" }] }],
    ["l-2", { ordered: true, items: [{ id: "x", content: "X" }] }],
  ]);
});

test("a hint's list keeps its order in the hint (#362)", () => {
  const definition = page([{ ...name, hint: [list("h", ["ha", "hb", "hx"])] }]);
  const exported = saved([() => $turnInto(item("hb"), "paragraph")], definition);

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "name")).toEqual({
    ...name,
    hint: [
      list("h", ["ha"]),
      { id: expect.any(String), type: "content", kind: "paragraph", content: "HB" },
      list("h-2", ["hx"]),
    ],
  });
});

const radio = {
  id: "radio",
  type: "question",
  kind: "choice",
  label: "Radio",
  config: { selection: "single", presentation: "radio" },
  options: [
    { id: "yes", value: "yes", label: "Yes" },
    { id: "no", value: "no", label: "No" },
  ],
};

test("a list under a choice's option keeps its order there (#362)", () => {
  const under = { under: { question: "radio", option: "no" } };

  const exported = saved(
    [() => $turnInto(item("ub"), "paragraph")],
    page([radio, list("u", ["ua", "ub", "ux"], under)]),
  );

  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema)).toEqual([
    radio,
    list("u", ["ua"], under),
    { id: expect.any(String), type: "content", kind: "paragraph", content: "UB", layout: under },
    list("u-2", ["ux"], under),
  ]);
});

// Refused by name: what the canvas shows can't be written
test.each<[string, AnyFormDefinition, string, string, string]>([
  [
    "a line with items of its own",
    page([
      name,
      {
        ...list("n", ["na", "nb", "nx"]),
        config: {
          items: [
            { id: "na", content: "NA" },
            { id: "nb", content: "NB", items: [{ id: "nb-1", content: "NB1" }] },
            { id: "nx", content: "NX" },
          ],
        },
      },
    ]),
    "nb",
    "n-2",
    "A list item can hold items one level deep only. Undo your change.",
  ],
  [
    "the first line under an introduction",
    page([name, { ...list("t", ["ta", "tb"]), content: "Bring:" }]),
    "ta",
    "t",
    "A list's introduction has to sit right above its first item. Undo your change.",
  ],
])(
  "%s turned into a paragraph is refused by name (#362)",
  (_, definition, at, blockId, message) => {
    const exported = saved([() => $turnInto(item(at), "paragraph")], definition);

    expect(exported.diagnostics).toEqual([expect.objectContaining({ blockId, message })]);
  },
);

// Only the lines' kind changed, so nothing is parted
test("a list turned whole into a numbered list stays one list (#362)", () => {
  const exported = saved([() => $turnInto(item("b"), "number")], threes());

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "l")).toEqual({
    ...list("l", ["a", "b", "x"]),
    config: { ordered: true, items: list("l", ["a", "b", "x"]).config.items },
  });
});

/** As saved, through a draft reload, which reads each rule back from its widget's settings. */
function reloaded(changes: (() => void)[], definition: AnyFormDefinition) {
  const imported = formSchemaToLexical(definition, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  for (const change of changes) editor.update(change, { discrete: true });
  const draft = govbbFormCodec.encode(editor.getEditorState().toJSON());

  editor.dispose();
  const again = createHeadlessEditor(govbbFormEditor, govbbFormCodec.prepare(draft).state);

  try {
    return lexicalToFormSchema(again.getEditorState(), govbbFormEditor, again);
  } finally {
    again.dispose();
  }
}

const below = (id: string) => item(id).getNextSibling()!;

const introduction = (id: string) =>
  $getRoot()
    .getChildren()
    .find((node) => $native(node).owner === id && $native(node).part === "list-content")!;

// Lines that touch the list above them again, of its kind and depth, are numbered on from it, so they join it
test.each<[string, (() => void)[], string[]]>([
  [
    "Backspace twice at the start of the middle line",
    [
      // SAFETY: a list line is an element.
      () => $exitList(item("b") as ElementNode),
      () => {
        // SAFETY: the line left by Backspace is a paragraph, and the line above it a list line: both elements.
        const line = below("a") as ElementNode,
          above = item("a") as ElementNode;

        above.append(...line.getChildren());
        line.remove();
      },
    ],
    ["a", "x"],
  ],
  [
    "the middle line turned into a paragraph, then deleted",
    [() => $turnInto(item("b"), "paragraph"), () => below("a").remove()],
    ["a", "x"],
  ],
  [
    "the middle line turned into a paragraph, then back",
    [() => $turnInto(item("b"), "paragraph"), () => $turnInto(below("a"), "number")],
    ["a", "", "x"],
  ],
  [
    "Enter on the emptied middle line, then the paragraph deleted",
    [
      () => {
        // SAFETY: a list line is an element.
        const line = item("b") as ElementNode;

        line.clear();
        // SAFETY: selectStart makes a range selection.
        $enterList(line, line.selectStart() as RangeSelection, true);
      },
      () => below("a").remove(),
    ],
    ["a", "x"],
  ],
])("a numbered list parted by %s is one list again (#362)", (_, changes, ids) => {
  const three = list("l", ["a", "b", "x"]);
  let index = -1;

  const exported = saved(
    [...changes, () => (index = $getState(item("x"), listIndexState))],
    page([name, { ...three, config: { ...three.config, ordered: true } }]),
  );

  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema).slice(1)).toEqual([
    {
      id: "l",
      type: "content",
      kind: "list",
      content: "",
      config: {
        ordered: true,
        items: ids.map((id) => ({ id: id || expect.any(String), content: expect.any(String) })),
      },
    },
  ]);
  // Numbered on the canvas as in the export
  expect(index).toBe(ids.length - 1);
});

const hide = (targets: unknown[]) => [
  {
    id: "hide",
    when: { op: "empty", value: { answer: "name" } },
    actions: [{ type: "setVisible", targets, value: false }],
  },
];

// Rules are read back from the widget's settings on a draft reload, so they follow there too
test.each<[string, (() => void)[], unknown[]]>([
  [
    "split",
    [() => $turnInto(item("b"), "paragraph")],
    ["l", "l-2", { list: "l", item: "a" }, { list: "l-2", item: "x" }],
  ],
  [
    "split and joined again",
    [() => $turnInto(item("b"), "paragraph"), () => below("a").remove()],
    ["l", { list: "l", item: "a" }, { list: "l", item: "x" }],
  ],
])("a rule follows a list %s, through a draft reload (#362)", (_, changes, targets) => {
  const exported = reloaded(
    changes,
    threes(hide(["l", { list: "l", item: "a" }, { list: "l", item: "x" }])),
  );

  expect(exported.diagnostics).toEqual([]);
  expect(exported.schema!.logic).toEqual(hide(targets));
});

// Lists a rule names apart stay apart, as before. A rule naming both, or only items, follows the lines into the
// joined list
test.each<[unknown[], string[], unknown[]]>([
  [["m"], ["l", "m"], ["m"]],
  [["l"], ["l", "m"], ["l"]],
  [["l", "m"], ["l"], ["l"]],
  [[{ list: "m", item: "x" }], ["l"], [{ list: "l", item: "x" }]],
])("a rule naming %j leaves the lists %j, naming %j (#362)", (targets, lists, named) => {
  const exported = reloaded(
    [() => introduction("m").remove()],
    page([name, list("l", ["a"]), list("m", ["x", "y"])], hide(targets)),
  );

  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema).slice(1)).toEqual(
    lists.length === 1 ? [list("l", ["a", "x", "y"])] : [list("l", ["a"]), list("m", ["x", "y"])],
  );
  expect(exported.schema!.logic).toEqual(hide(named));
});

// Export writes the lists apart, so the canvas numbers the lower one from 1, not on from the list above it
test("a numbered line kept apart from the list it runs on from is numbered from 1 on the canvas (#362)", () => {
  const numbered = (l: ReturnType<typeof list>) => ({
    ...l,
    config: { ...l.config, ordered: true },
  });

  let indexes: unknown[] = [];

  const exported = saved(
    [
      () => introduction("m").remove(),
      () => (indexes = ["a", "x", "y"].map((id) => $getState(item(id), listIndexState))),
    ],
    page([name, numbered(list("l", ["a"])), numbered(list("m", ["x", "y"]))], hide(["l"])),
  );

  expect(indexes).toEqual([0, 0, 1]);
  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema).slice(1)).toEqual([
    numbered(list("l", ["a"])),
    numbered(list("m", ["x", "y"])),
  ]);
});

// Lines the canvas numbers apart, or shows in another place, stay lists of their own. One indented to a held
// list's depth sits under its block, as any block does there.
test.each<[string, unknown, number, Parameters<typeof list>[2]]>([
  [
    "a list's item of an item",
    {
      ...list("l", ["a"]),
      config: { items: [{ id: "a", content: "A", items: [{ id: "a1", content: "A1" }] }] },
    },
    0,
    undefined,
  ],
  [
    "a list in details",
    {
      id: "d",
      type: "content",
      kind: "expandable",
      content: "More",
      config: { blocks: [list("dl", ["da"])] },
    },
    1,
    { under: { block: "d" } },
  ],
  [
    "a list under an option",
    list("u", ["ua"], { under: { question: "radio", option: "no" } }),
    1,
    { under: { question: "radio", option: "no" } },
  ],
])(
  "a list's line touching %s, at another depth or in another place, doesn't join it (#362)",
  (_, held, depth, layout) => {
    const exported = saved(
      [
        () => {
          introduction("m").remove();
          $setDepth(item("x"), depth);
        },
      ],
      page([radio, held, list("m", ["x"])]),
    );

    expect(exported.diagnostics).toEqual([]);
    expect(elements(exported.schema)).toEqual([radio, held, list("m", ["x"], layout)]);
  },
);

const ok = {
  id: "ok",
  type: "question",
  kind: "choice",
  label: "Confirmation",
  config: { selection: "multiple", presentation: "checkboxes" },
  options: [{ id: "agree", value: "agree", label: "I agree to the statements above" }],
};

const statement = expect.stringMatching(/^ok-statements(-\d+)?$/);

// Both halves of a list among a question's statements, and the block between them, are statements (#353)
test.each<[string, () => void]>([
  ["Turn into", () => $turnInto(item("b"), "paragraph")],
  [
    "Enter",
    () => {
      // SAFETY: a list line is an element.
      const line = item("b") as ElementNode;

      line.clear();
      // SAFETY: selectStart makes a range selection.
      $enterList(line, line.selectStart() as RangeSelection, true);
    },
  ],
])("a statement list parted by %s is two statements (#353, #362)", (_, change) => {
  const lead = {
    id: "ok-statements",
    type: "content",
    kind: "paragraph",
    content: "I confirm that:",
  };

  // A second statement's lower half would be ok-statements-2-2, which the email wouldn't list: it is renamed
  const exported = saved([change], page([lead, list("ok-statements-2", ["a", "b", "x"]), ok]));

  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema)).toEqual([
    lead,
    list("ok-statements-2", ["a"]),
    { id: statement, type: "content", kind: "paragraph", content: expect.any(String) },
    { ...list("ok-statements-2", ["x"]), id: statement },
    ok,
  ]);
  expect(new Set(elements(exported.schema).map((e) => ("id" in e ? e.id : ""))).size).toBe(5);
});

// A list above a question's statements, touching the first, stays out of them; two statements join (#353, #362)
test.each<[string, ReturnType<typeof list>[], ReturnType<typeof list>[]]>([
  [
    "a list above a question's statements",
    [list("plain", ["p"]), list("ok-statements", ["a"])],
    [list("plain", ["p"]), list("ok-statements", ["a"])],
  ],
  [
    "two of its statements",
    [list("ok-statements", ["p"]), list("ok-statements-2", ["a"])],
    [list("ok-statements", ["p", "a"])],
  ],
])("touching lines of %s join only within them (#362)", (_, lists, joined) => {
  const exported = saved([() => introduction(lists[1]!.id).remove()], page([...lists, ok]));

  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema)).toEqual([...joined, ok]);
});

// An empty introduction carries a list's place under a choice question itself; the block it leaves on top takes it
test("a list under a choice question itself keeps its place when its first line is turned (#296, #362)", () => {
  const under = { under: { block: "radio" } };

  const exported = saved(
    [() => $turnInto(item("x"), "paragraph")],
    page([
      radio,
      list("u", ["ua"], { under: { question: "radio", option: "no" } }),
      { ...list("m", ["x", "y"]), layout: under },
    ]),
  );

  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema).slice(2)).toEqual([
    { id: expect.any(String), type: "content", kind: "paragraph", content: "X", layout: under },
    { ...list("m", ["y"]), layout: under },
  ]);
});

// Lines in two hints, or one and none, don't join: a list above a hint left without its question isn't moved
test("a list touching a hint's list left without its question stays its own (#362)", () => {
  const exported = saved(
    [
      () => {
        $getRoot()
          .getChildren()
          .find((node) => $native(node).part === "label" && $native(node).owner === "q")!
          .remove();
        introduction("h").remove();
      },
    ],
    page([name, list("l", ["a"]), { ...name, id: "q", label: "Q", hint: [list("h", ["ha"])] }]),
  );

  expect(exported.diagnostics).toEqual([
    expect.objectContaining({
      blockId: "h",
      message: "This list has moved out of its question's hint. Undo your change.",
    }),
  ]);
});

const other = { ...name, id: "other", label: "Other" };

/** A rule showing its targets while a question is unanswered, named for the question. */
const shows = (answer: string, targets: unknown[]) => ({
  id: answer,
  when: { op: "empty", value: { answer } },
  actions: [{ type: "setVisible", targets, value: true }],
});

/**
 * The list lines a citizen sees with no answer, a name, another answer, and both, decided as form-runtime's
 * `evaluateLogic` does: the last matching rule wins, and an item shows only in a shown list. (editor_v2 can't import
 * form-runtime, whose source doesn't type-check under its stricter settings.)
 */
const seen = (schema: AnyFormDefinition | null) =>
  [[], ["name"], ["other"], ["name", "other"]].map((answered) => {
    const show = (start: boolean | undefined, target: VisibilityTarget) =>
      (schema!.logic ?? []).reduce((shown, rule) => {
        const action = answered.includes(rule.id)
          ? undefined
          : rule.actions.find(
              (a) =>
                a.type === "setVisible" &&
                a.targets.some((t) => JSON.stringify(t) === JSON.stringify(target)),
            );

        return action?.type === "setVisible" ? action.value : shown;
      }, start !== false);

    // SAFETY: every list on these pages is one `list` makes, maybe hidden, and its items maybe hidden too.
    const lists = elements(schema).filter((e) => e.type === "content" && e.kind === "list") as {
      id: string;
      visible?: boolean;
      config: { items: { id: string; visible?: boolean }[] };
    }[];

    return lists
      .flatMap((e) =>
        show(e.visible, e.id)
          ? e.config.items
              .filter((i) => show(i.visible, { list: e.id, item: i.id }))
              .map((i) => i.id)
          : [],
      )
      .join("");
  });

/** A list with some of its items hidden. */
const hiding = (l: ReturnType<typeof list>, items: string[]) => ({
  ...l,
  config: {
    items: l.config.items.map((i) => (items.includes(i.id) ? { ...i, visible: false } : i)),
  },
});

// Lists shown differently, by a list's own visibility or a rule naming one, stay apart, as before. Lists shown alike
// join, each item keeping its own visibility. Either way a citizen sees the same lines for every answer (#362)
test.each<[string, unknown[], unknown[], string[], string[]]>([
  [
    "both hidden, each shown by its own rule",
    [
      { ...list("l", ["a"]), visible: false },
      { ...list("m", ["x", "y"]), visible: false },
    ],
    [shows("name", ["l"]), shows("other", ["m"])],
    ["l", "m"],
    ["axy", "xy", "a", ""],
  ],
  [
    "the list above hidden, one rule showing both",
    [{ ...list("l", ["a"]), visible: false }, list("m", ["x", "y"])],
    [shows("name", ["l", "m"])],
    ["l", "m"],
    ["axy", "xy", "axy", "xy"],
  ],
  [
    "both hidden, one rule showing both and another the list below",
    [
      { ...list("l", ["a"]), visible: false },
      { ...list("m", ["x", "y"]), visible: false },
    ],
    [shows("name", ["l", "m"]), shows("other", ["m"])],
    ["l", "m"],
    ["axy", "xy", "axy", ""],
  ],
  [
    "the list above hidden with a hidden item, a rule showing it and another the item",
    [{ ...hiding(list("l", ["a", "b"]), ["b"]), visible: false }, list("m", ["x"])],
    [shows("name", ["l"]), shows("other", [{ list: "l", item: "b" }])],
    ["l", "m"],
    ["abx", "x", "ax", "x"],
  ],
  [
    "a hidden item, a rule showing its list",
    [hiding(list("l", ["a", "b"]), ["b"]), list("m", ["x"])],
    [shows("name", ["l"])],
    ["l", "m"],
    ["ax", "ax", "ax", "ax"],
  ],
  [
    "the list above hidden with a hidden item, a rule showing it",
    [{ ...hiding(list("l", ["a", "b"]), ["b"]), visible: false }, list("m", ["x"])],
    [shows("name", ["l"])],
    ["l", "m"],
    ["ax", "x", "ax", "x"],
  ],
  [
    "both hidden, one rule showing both",
    [
      { ...list("l", ["a"]), visible: false },
      { ...list("m", ["x", "y"]), visible: false },
    ],
    [shows("name", ["l", "m"])],
    ["l"],
    ["axy", "", "axy", ""],
  ],
  [
    "a hidden item, no rule",
    [hiding(list("l", ["a", "b"]), ["b"]), list("m", ["x"])],
    [],
    ["l"],
    ["ax", "ax", "ax", "ax"],
  ],
])(
  "%s: the lists are %j, and a citizen sees the same lines (#362)",
  (_, lists, logic, ids, lines) => {
    const definition = page([name, other, ...lists], logic),
      exported = reloaded([() => introduction("m").remove()], definition);

    expect(exported.diagnostics).toEqual([]);
    expect(
      elements(exported.schema).flatMap((e) =>
        e.type === "content" && e.kind === "list" ? [e.id] : [],
      ),
    ).toEqual(ids);
    expect(seen(saved([], definition).schema)).toEqual(lines);
    expect(seen(exported.schema)).toEqual(lines);
  },
);

// A list kept apart from the one above it stays apart when that one is split later (#362)
test("a list a rule keeps apart stays apart when the list above it is split (#362)", () => {
  const definition = page([name, list("l", ["a", "b", "c"]), list("m", ["d"])], hide(["l"])),
    exported = reloaded(
      [() => introduction("m").remove(), () => $turnInto(item("b"), "paragraph")],
      definition,
    );

  expect(exported.diagnostics).toEqual([]);
  expect(
    elements(exported.schema).flatMap((e) =>
      e.type === "content" && e.kind === "list" ? [e.id] : [],
    ),
  ).toEqual(["l", "l-2", "m"]);
  expect(exported.schema!.logic).toEqual(hide(["l", "l-2"]));
});

/*
 * A block under a list sits a level under its first line, as under any block, so one below a nested item, a level
 * out from it, saves where the canvas shows it (#392). One a level under the nested item can't be written: layout
 * names only the list.
 */
const nested = (ordered: boolean, top: boolean, inner = ["na-1", "na-2"]) => ({
  ...list("n", ["na"], top ? undefined : { under: { block: "name" } }),
  config: {
    ordered,
    items: [
      {
        id: "na",
        content: "NA",
        items: inner.map((id) => ({ id, content: id.replace("-", "").toUpperCase() })),
      },
    ],
  },
});

const typed = () =>
  $getRoot()
    .getChildren()
    .find((node) => node.getTextContent() === "Typed")!;

/** Enter at the end of the nested item, then Enter on the empty line it makes, then typing. */
const enterTwice = [
  () => {
    // SAFETY: a list line is an element, and selectEnd makes a range selection.
    (item("na-2") as ElementNode).selectEnd().insertParagraph();
  },
  () => {
    // SAFETY: the line Enter made is a list line, an element.
    const line = below("na-2") as ElementNode;

    // SAFETY: selectStart makes a range selection.
    $enterList(line, line.selectStart() as RangeSelection, true);
  },
  // SAFETY: the line left by Enter is a paragraph, an element.
  () => (below("na-2") as ElementNode).append($createTextNode("Typed")),
];

/** Saves after the changes, with the typed line's depth, id and menu problem, then reloads the save and saves again. */
function placed(changes: (() => void)[], definition: AnyFormDefinition) {
  const imported = formSchemaToLexical(definition, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  for (const change of changes) editor.update(change, { discrete: true });

  const line = editor.getEditorState().read(
    () => ({
      depth: $depth(typed()),
      id: $native(typed()).content!.id,
      problem: $describe(typed().getKey())!.menu.problem,
    }),
    { editor },
  );

  const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

  editor.dispose();

  if (!exported.schema) return { line, exported };
  const again = formSchemaToLexical(exported.schema, govbbFormEditor);

  if (again.status !== "ready") throw Error(JSON.stringify(again.diagnostics));
  const reloaded = createHeadlessEditor(govbbFormEditor, again.state);
  const depth = reloaded.getEditorState().read(() => $depth(typed()), { editor: reloaded });

  try {
    return {
      line,
      exported,
      reloaded: {
        depth,
        ...lexicalToFormSchema(reloaded.getEditorState(), govbbFormEditor, reloaded),
      },
    };
  } finally {
    reloaded.dispose();
  }
}

// How the line is made, and the nested items left in the list
const ways: [string, (() => void)[], string[]][] = [
  ["Enter twice at the end of the nested item", enterTwice, ["na-1", "na-2"]],
  [
    "the last nested item turned into a paragraph",
    [
      () => $turnInto(item("na-2"), "paragraph"),
      // SAFETY: the turned line is a paragraph, an element.
      () => (below("na-1") as ElementNode).clear().append($createTextNode("Typed")),
    ],
    ["na-1"],
  ],
  [
    "Shift+Tab on a line under the nested item",
    [
      ...enterTwice,
      () => $setDepth(typed(), $depth(typed()) + 1),
      () => $setDepth(typed(), $depth(typed()) - 1),
    ],
    ["na-1", "na-2"],
  ],
];

const lists = [false, true].flatMap((ordered) =>
  [true, false].map(
    (top) => [ordered ? "numbered" : "bulleted", top ? 1 : 2, ordered, top] as const,
  ),
);

// At the top of the page its nested items are a level in; under a question, two
test.each(
  ways.flatMap(([way, changes, inner]) => lists.map((l) => [way, ...l, changes, inner] as const)),
)(
  "a line made by %s in a %s list nested %i deep saves and reloads where the canvas shows it (#392)",
  (_, _kind, deep, ordered, top, changes, inner) => {
    const { line, exported, reloaded } = placed(changes, page([name, nested(ordered, top)]));

    expect(line).toEqual({ depth: deep, id: expect.any(String), problem: undefined });
    expect(exported.diagnostics).toEqual([]);
    expect(elements(exported.schema).slice(1)).toEqual([
      nested(ordered, top, inner),
      {
        id: line.id,
        type: "content",
        kind: "paragraph",
        content: "Typed",
        layout: { under: { block: "n" } },
      },
    ]);
    // Reloaded where it was, and saved the same again
    expect(reloaded!.depth).toBe(deep);
    expect(reloaded!.diagnostics).toEqual([]);
    expect(reloaded!.schema).toEqual(exported.schema);
  },
);

const underItem =
  "A block can't sit under a list's nested item. Move it out from under the item, or undo your change.";

// Tab puts the line under the nested item, which layout can't name: refused at the line, and its menu says so
test.each(lists)(
  "a line under a %s list's nested item, %i deep, is refused by name (#392)",
  (_, deep, ordered, top) => {
    const { line, exported } = placed(
      [...enterTwice, () => $setDepth(typed(), $depth(typed()) + 1)],
      page([name, nested(ordered, top)]),
    );

    expect(line).toEqual({ depth: deep + 1, id: expect.any(String), problem: underItem });
    expect(exported.diagnostics).toEqual([
      expect.objectContaining({ blockId: line.id, message: underItem }),
    ]);
  },
);

/** The canvas depth of each line, by its text, in the editor's state. */
const depthsOf = (editor: ReturnType<typeof createHeadlessEditor>, texts: string[]) =>
  editor.getEditorState().read(
    () =>
      texts.map((text) =>
        $depth(
          $getRoot()
            .getChildren()
            .find((node) => node.getTextContent() === text)!,
        ),
      ),
    { editor },
  );

/** Imports, runs each change as its own edit, and gives the lines' depths, then saves. */
function opened(definition: AnyFormDefinition, texts: string[], changes: (() => void)[] = []) {
  const imported = formSchemaToLexical(definition, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    for (const change of changes) editor.update(change, { discrete: true });

    return {
      depths: depthsOf(editor, texts),
      ...lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor),
    };
  } finally {
    editor.dispose();
  }
}

const under = (id: string, content: string) => ({
  id,
  type: "content" as const,
  kind: "paragraph" as const,
  content,
  layout: { under: { block: "n" } },
});

// The second line is placed after the first, past the list's nested items, at the same depth (#392)
test.each(lists)(
  "two lines made below a %s list's nested item, %i deep, save and reload in order (#392)",
  (_, deep, ordered, top) => {
    const made = opened(
      page([name, nested(ordered, top)]),
      ["Typed", "Second"],
      [
        ...enterTwice,
        () => {
          // SAFETY: the typed line is a paragraph, an element, and selectEnd makes a range selection.
          (typed() as ElementNode).selectEnd().insertParagraph();
          // As the canvas's transform places a new line
          $normalizeDepths($getRoot());
        },
        // SAFETY: the line Enter made is a paragraph, an element.
        () => (typed().getNextSibling() as ElementNode).append($createTextNode("Second")),
      ],
    );

    expect(made.depths).toEqual([deep, deep]);
    expect(made.diagnostics).toEqual([]);
    expect(elements(made.schema).slice(1)).toEqual([
      nested(ordered, top),
      under(expect.any(String), "Typed"),
      under(expect.any(String), "Second"),
    ]);

    const again = opened(made.schema!, ["Typed", "Second"]);

    expect(again.depths).toEqual([deep, deep]);
    expect(again.diagnostics).toEqual([]);
    expect(again.schema).toEqual(made.schema);
  },
);

test.each(lists)(
  "two blocks under a %s list that ends in a nested item, %i deep, import in order and save the same (#392)",
  (_, deep, ordered, top) => {
    const definition = page([name, nested(ordered, top), under("x", "X"), under("y", "Y")]),
      loaded = opened(definition, ["X", "Y"]);

    expect(loaded.depths).toEqual([deep, deep]);
    expect(loaded.diagnostics).toEqual([]);
    expect(elements(loaded.schema)).toEqual(elements(definition));
  },
);

const indexesOf = (ids: string[], seen: unknown[]) => () => {
  seen.push(...ids.map((id) => $getState(item(id), listIndexState)));
};

/** `documents` / (`id-card`, `permission`) / `fee` / (`receipt`) / `photo`, numbered. */
const counted = (top: boolean) => ({
  ...list("c", [], top ? undefined : { under: { block: "name" } }),
  config: {
    ordered: true,
    items: [
      {
        id: "documents",
        content: "Documents",
        items: [
          { id: "id-card", content: "ID card" },
          { id: "permission", content: "Permission" },
        ],
      },
      { id: "fee", content: "Fee", items: [{ id: "receipt", content: "Receipt" }] },
      { id: "photo", content: "Photo" },
    ],
  },
});

const countedIds = ["documents", "id-card", "permission", "fee", "receipt", "photo"];

// A line after nested items is numbered on from the line above them, as the export writes it; nested lines count from
// 1 under each line (#429)
test.each([true, false])(
  "a numbered list counts on past its nested lines, at the top of the page %s (#429)",
  (top) => {
    const indexes: unknown[] = [],
      exported = saved([indexesOf(countedIds, indexes)], page([name, counted(top)]));

    expect(indexes).toEqual([0, 0, 1, 1, 0, 2]);
    expect(exported.diagnostics).toEqual([]);
    expect(elements(exported.schema)).toEqual([name, counted(top)]);
  },
);

// Tab on `fee` nests it, and `receipt` with it, under `documents`: `photo`, untouched, counts on from `documents`
test.each([true, false])(
  "a line nested by Tab renumbers the lines below it, at the top of the page %s (#429)",
  (top) => {
    const indexes: unknown[] = [];

    saved(
      [() => $setDepth(item("fee"), $depth(item("fee")) + 1), indexesOf(countedIds, indexes)],
      page([name, counted(top)]),
    );

    expect(indexes).toEqual([0, 0, 1, 2, 3, 1]);
  },
);

// Counting on past nested lines stops at another list's line: `x` touches `a1` once m's introduction is removed
test("a numbered list touching another's nested item is numbered from 1 (#362, #429)", () => {
  const touching = page([
    name,
    {
      ...list("l", ["a"]),
      config: {
        ordered: true,
        items: [{ id: "a", content: "A", items: [{ id: "a1", content: "A1" }] }],
      },
    },
    { ...list("m", ["x", "y"]), config: { ...list("m", ["x", "y"]).config, ordered: true } },
  ]);

  const indexes: unknown[] = [],
    exported = saved(
      [() => introduction("m").remove(), indexesOf(["a", "a1", "x", "y"], indexes)],
      touching,
    );

  expect(indexes).toEqual([0, 0, 0, 1]);
  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema)).toEqual(elements(touching));
});

const underHintList =
  "A hint's block can't sit under a list in the hint. Move it out from under the list, or undo your change.";

// A hint's blocks are written one after another, with no layout, so a line under its hint's list would reload a level
// out: below the nested item a level out from it (Enter twice), or under it (Tab). Refused at the line, as its menu says
test.each(
  [false, true].flatMap((ordered) =>
    [1, 2].map((deep) => [ordered ? "numbered" : "bulleted", deep, ordered] as const),
  ),
)(
  "a hint line below a %s hint list's nested item, %i deep, is refused by name (#399)",
  (_, deep, ordered) => {
    const definition = page([
      {
        ...name,
        hint: [
          {
            ...list("hl", ["ha"]),
            config: {
              ordered,
              items: [{ id: "ha", content: "HA", items: [{ id: "ha-1", content: "HA1" }] }],
            },
          },
          { id: "hp", type: "content", kind: "paragraph", content: "HP" },
        ],
      },
    ]);

    const line = () =>
      $getRoot()
        .getChildren()
        .find((node) => node.getTextContent() === "HP")!;

    let problem: string | undefined;

    const exported = saved(
      [
        () => $setDepth(line(), $depth(item("ha-1")) + deep - 1),
        () => (problem = $describe(line().getKey())!.menu.problem),
      ],
      definition,
    );

    expect(problem).toBe(underHintList);
    expect(exported.diagnostics).toEqual([
      expect.objectContaining({ blockId: "hp", message: underHintList }),
    ]);
  },
);

const one = page([
  name,
  list("l", ["a"]),
  {
    id: "d",
    type: "content",
    kind: "expandable",
    content: "More",
    config: { blocks: [list("dl", ["da"])] },
  },
]);

// The line is all that's left of its list, so no empty list stays to fail export (#360)
test.each<keyof typeof kinds>(["paragraph", "h2"])(
  "a list's only line turned into %s leaves no list, at the top of a page and in details (#360)",
  (kind) => {
    const turned = (text: string) => ({
      id: expect.any(String),
      type: "content",
      ...kinds[kind](text),
    });

    const top = saved([() => $turnInto(item("a"), kind)], one);

    expect(top.diagnostics).toEqual([]);
    expect(elements(top.schema)).toEqual([name, turned("A"), element(one, "d")]);

    const held = saved([() => $turnInto(item("da"), kind)], one);

    expect(held.diagnostics).toEqual([]);
    expect(elements(held.schema)).toEqual([
      name,
      list("l", ["a"]),
      { ...element(one, "d"), config: { blocks: [turned("DA")] } },
    ]);
  },
);

test("a hint list's only line, then every line, turned into text leaves the text in the hint (#360, #386)", () => {
  const paragraph = (content: string) => ({
    id: expect.any(String),
    type: "content",
    kind: "paragraph",
    content,
  });

  const only = saved(
    [() => $turnInto(item("ha"), "paragraph")],
    page([{ ...name, hint: [list("h", ["ha"])] }]),
  );

  expect(only.diagnostics).toEqual([]);
  expect(element(only.schema, "name")).toEqual({ ...name, hint: [paragraph("HA")] });

  // The last line first: turning the first one first parts the introduction from the rest, which already removed it
  const every = saved(
    [() => $turnInto(item("hb"), "paragraph"), () => $turnInto(item("ha"), "paragraph")],
    page([{ ...name, hint: [list("h", ["ha", "hb"])] }]),
  );

  expect(every.diagnostics).toEqual([]);
  expect(element(every.schema, "name")).toEqual({
    ...name,
    hint: [paragraph("HA"), paragraph("HB")],
  });
});

const intro = (list: string) =>
  $getRoot()
    .getChildren()
    .find((node) => $native(node).owner === list && $native(node).part === "list-content")!;

// SAFETY: a list's introduction is a paragraph, an element.
const typeIntro = (list: string) => () =>
  void (intro(list) as ElementNode).append($createTextNode("Bring:"));

const bring = { id: "l", type: "content", kind: "paragraph", content: "Bring:" };

test.each<[string, () => void, unknown[]]>([
  [
    "turned into text",
    () => $turnInto(item("a"), "paragraph"),
    [{ id: expect.any(String), type: "content", kind: "paragraph", content: "A" }],
  ],
  ["deleted", () => item("a").remove(), []],
])(
  "a list's typed introduction stays as text when its only line is %s (#360)",
  (_, change, line) => {
    const exported = saved([typeIntro("l"), change], one);

    expect(exported.diagnostics).toEqual([]);
    expect(elements(exported.schema)).toEqual([name, bring, ...line, element(one, "d")]);
  },
);

test("a hint list's typed introduction stays in the hint as text when its only line is turned (#360, #386)", () => {
  const exported = saved(
    [typeIntro("h"), () => $turnInto(item("ha"), "paragraph")],
    page([{ ...name, hint: [list("h", ["ha"])] }]),
  );

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "name")).toEqual({
    ...name,
    hint: [
      { ...bring, id: "h" },
      { id: expect.any(String), type: "content", kind: "paragraph", content: "HA" },
    ],
  });
});

/*
 * Layout can't name a block that details or inset or warning text holds, so export refuses one under it (#340). The
 * block menu says the same, at the block, before the author saves (#400).
 */
const underDetails = "Details can't hold a block under another of its blocks. Undo your change.";

test.each([false, true])(
  "a line under a details' held list's nested item, ordered %s, is refused by name, and its menu says so (#400)",
  (ordered) => {
    let items: (string | undefined)[] = [];

    const { line, exported } = placed(
      [
        // Unedited, the list's nested items are written with it, not refused as under its line
        () => (items = ["na-1", "na-2"].map((id) => $describe(item(id).getKey())!.menu.problem)),
        ...enterTwice,
      ],
      page([
        name,
        {
          id: "d",
          type: "content",
          kind: "expandable",
          content: "More",
          config: { blocks: [nested(ordered, true)] },
        },
      ]),
    );

    expect(items).toEqual([undefined, undefined]);
    expect(line).toEqual({ depth: 2, id: expect.any(String), problem: underDetails });
    expect(exported.diagnostics).toEqual([
      expect.objectContaining({ blockId: line.id, message: underDetails }),
    ]);
  },
);

// Export reads a held list from its first line, so it asks of the introduction too
test("a held list's introduction moved under a held paragraph is refused by name, and its menu says so (#400)", () => {
  let problem: string | undefined;

  const exported = saved(
    [
      () => {
        const held = $getRoot()
          .getChildren()
          .find((node) => $native(node).content?.id === "dp")!;

        // Tab: the introduction a level under the held paragraph
        $setDepth(intro("m"), $depth(held) + 1);
      },
      () => (problem = $describe(intro("m").getKey())!.menu.problem),
    ],
    page([
      name,
      {
        id: "d",
        type: "content",
        kind: "expandable",
        content: "More",
        config: {
          blocks: [
            { id: "dp", type: "content", kind: "paragraph", content: "Held" },
            { ...list("m", ["ma"]), content: "Intro" },
          ],
        },
      },
    ]),
  );

  expect(problem).toBe(underDetails);
  expect(exported.schema).toBeNull();
  expect(exported.diagnostics).toContainEqual(
    expect.objectContaining({ blockId: "m", message: underDetails }),
  );
});

test("a list a level under an inset's further paragraph is refused by name, and its menu says so (#400)", () => {
  const message =
    "Inset and warning text can't hold a block under one of its paragraphs. Undo your change.";

  let problem: string | undefined;

  const exported = saved(
    [
      () => {
        const nodes = $getRoot().getChildren(),
          held = nodes.find((node) => $native(node).content?.id === "ip")!;

        // Tab: the list, its introduction and lines, a level under the held paragraph
        for (const node of nodes.filter((n) => $native(n).content?.id === "m"))
          $setDepth(node, $depth(held) + 1);
      },
      () => (problem = $describe(item("ma").getKey())!.menu.problem),
    ],
    page([
      name,
      {
        id: "i",
        type: "content",
        kind: "callout",
        content: "Inset",
        config: {
          tone: "inset",
          blocks: [{ id: "ip", type: "content", kind: "paragraph", content: "Held" }],
        },
      },
      list("m", ["ma", "mb"]),
    ]),
  );

  expect(problem).toBe(message);
  expect(exported.schema).toBeNull();
  expect(exported.diagnostics).toContainEqual(expect.objectContaining({ blockId: "m", message }));
});

const aligned = "This block's text alignment or direction has no native form representation";

/** A rule hides `target`. The page holds a paragraph `p`, a list `l`, and a choice `c` whose option is also `p`. */
const hidden = (target: VisibilityTarget) =>
  page(
    [
      name,
      { id: "p", type: "content", kind: "paragraph", content: "Para" },
      list("l", ["a", "b"]),
      {
        id: "c",
        type: "question",
        kind: "choice",
        label: "Colour",
        config: { selection: "single", presentation: "radio" },
        options: [{ id: "p", value: "p", label: "P" }],
      },
    ],
    [{ id: "r", when: true, actions: [{ type: "setVisible", targets: [target], value: false }] }],
  );

/** Centres the line that holds `id`, which export refuses. */
const centre = (id: string) => () =>
  // SAFETY: a paragraph's and a list item's lines are elements.
  (
    $getRoot()
      .getChildren()
      .find(
        (node) => $native(node).content?.id === id || $native(node).listItem?.id === id,
      ) as ElementNode
  ).setFormat("center");

// Export refused the block, so the author sees why once, not again at the rule that names it (#431)
test.each<[string, string, VisibilityTarget]>([
  ["a paragraph", "p", "p"],
  ["a list, by its item's line,", "a", { list: "l", item: "a" }],
])("%s refused at export isn't also reported at a rule that names it (#431)", (_, line, target) => {
  const exported = saved([centre(line)], hidden(target));

  expect(exported.schema).toBeNull();
  expect(exported.diagnostics).not.toEqual([]);
  expect(exported.diagnostics).toEqual(
    exported.diagnostics.map(() =>
      expect.objectContaining({ code: "native-binding", message: aligned }),
    ),
  );
});

// Only the id a reference names is excused, not its option, though that shares a refused block's id (#431)
test("a question that has gone is still reported when its option shares a refused block's id (#431)", () => {
  const exported = saved(
    [
      centre("p"),
      () => {
        for (const node of $getRoot().getChildren())
          if ($native(node).question?.id === "c" || $native(node).owner === "c") node.remove();
      },
    ],
    hidden({ question: "c", option: "p" }),
  );

  expect(exported.diagnostics).toEqual([
    expect.objectContaining({ code: "native-binding", message: aligned, blockId: "p" }),
    expect.objectContaining({ code: "unknown-reference", message: '"c" names no question' }),
  ]);
});

/*
 * A block put between a list's lead-in and its items (#427). The list is written where its lead-in is, so a typed
 * lead-in parted from its items is refused by name, at the list and in the lead-in's menu. An empty one is removed, and
 * a line of the same kind joins the list as its first item, so either way the block exports where it was put.
 */
const contacts = {
  id: "c",
  type: "content",
  kind: "list",
  content: "",
  config: { items: { context: "polyclinicContact" } },
};

const leadIns = (bring: string, ask: string) =>
  page([name, { ...list("t", ["ta", "tb"]), content: bring }, { ...contacts, content: ask }]);

/** Puts `block` right under list `owner`'s lead-in, then saves and reads the lead-in's menu. */
function putUnderLeadIn(owner: string, block: () => ElementNode, definition: AnyFormDefinition) {
  const imported = formSchemaToLexical(definition, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  const editor = createHeadlessEditor(govbbFormEditor, imported.state),
    leadIn = () =>
      $getRoot()
        .getChildren()
        .find((node) => $native(node).owner === owner && $native(node).part === "list-content");

  try {
    editor.update(() => void leadIn()!.insertAfter(block().append($createTextNode("Put"))), {
      discrete: true,
    });

    return {
      exported: lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor),
      problem: editor.read(() => {
        const node = leadIn();

        return node && $describe(node.getKey())!.menu.problem;
      }),
    };
  } finally {
    editor.dispose();
  }
}

const parted = "A list's introduction has to sit right above its first item. Undo your change.";

test.each<[string, string, () => ElementNode]>([
  ["a paragraph", "t", $createParagraphNode],
  ["a numbered line", "t", () => $createListLine("number")],
  ["a paragraph", "c", $createParagraphNode],
  ["a bullet", "c", () => $createListLine("bullet")],
])(
  "%s between list %s's typed lead-in and its items is refused by name, and its menu says so (#427)",
  (_, owner, block) => {
    const { exported, problem } = putUnderLeadIn(owner, block, leadIns("Bring:", "Ask:"));

    expect(exported.diagnostics).toEqual([
      expect.objectContaining({ blockId: owner, message: parted }),
    ]);
    expect(problem).toBe(parted);
  },
);

test("a bullet under a list's lead-in exports as its first item (#427)", () => {
  const { exported } = putUnderLeadIn("t", () => $createListLine("bullet"), leadIns("Bring:", ""));

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "t")).toEqual({
    ...list("t", ["ta", "tb"]),
    content: "Bring:",
    config: {
      items: [
        { id: expect.any(String), content: "Put" },
        { id: "ta", content: "TA" },
        { id: "tb", content: "TB" },
      ],
    },
  });
});

test("a paragraph under the contact list's empty lead-in exports above the list (#427)", () => {
  const { exported } = putUnderLeadIn("c", $createParagraphNode, leadIns("Bring:", ""));

  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema).slice(2)).toEqual([
    { id: expect.any(String), type: "content", kind: "paragraph", content: "Put" },
    contacts,
  ]);
});
