import { expect, test } from "vitest";
import { $getRoot, $getSelection, $getState, type ElementNode, type RangeSelection } from "lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { govbbFormCodec, govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import type { AnyFormDefinition } from "../../src/forms/formats/native/schema";
import type { VisibilityTarget } from "../../src/forms/formats/native/schema/types";
import { $native } from "../../src/forms/formats/native/native-state";
import { $turnInto } from "../../src/forms/canvas/form-nodes";
import { listIndexState } from "../../src/forms/content/list-nodes";
import { $setDepth } from "../../src/forms/canvas/block-state";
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

// A rule naming one of two lists that join names its items in the joined list, so it shows or hides what it did;
// one naming both names the joined list
test.each<[unknown[], unknown[]]>([
  [
    ["m"],
    [
      { list: "l", item: "x" },
      { list: "l", item: "y" },
    ],
  ],
  [["l"], [{ list: "l", item: "a" }]],
  [["l", "m"], ["l"]],
])("a rule naming %j names %j once its list joins the one above it (#362)", (targets, joined) => {
  const exported = reloaded(
    [() => introduction("m").remove()],
    page([name, list("l", ["a"]), list("m", ["x", "y"])], hide(targets)),
  );

  expect(exported.diagnostics).toEqual([]);
  expect(elements(exported.schema).slice(1)).toEqual([list("l", ["a", "x", "y"])]);
  expect(exported.schema!.logic).toEqual(hide(joined));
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

const show = (targets: unknown[]) => [
  {
    id: "show",
    when: { op: "empty", value: { answer: "name" } },
    actions: [{ type: "setVisible", targets, value: true }],
  },
];

const hidden = (l: ReturnType<typeof list>, items: string[] = []) => ({
  ...l,
  config: {
    items: l.config.items.map((i) => (items.includes(i.id) ? { ...i, visible: false } : i)),
  },
});

// A list hidden until a rule shows it, joined to one that isn't: its items are hidden, not the joined list, and the
// rule shows them. Both hidden, the joined list is (#362)
test.each<[string, AnyFormDefinition, unknown]>([
  [
    "the list below",
    page([name, list("l", ["a"]), { ...list("m", ["x", "y"]), visible: false }], show(["m"])),
    [
      hidden(list("l", ["a", "x", "y"]), ["x", "y"]),
      show([
        { list: "l", item: "x" },
        { list: "l", item: "y" },
      ]),
    ],
  ],
  [
    "the list above",
    page([name, { ...list("l", ["a"]), visible: false }, list("m", ["x", "y"])], show(["l"])),
    [hidden(list("l", ["a", "x", "y"]), ["a"]), show([{ list: "l", item: "a" }])],
  ],
  [
    "both lists",
    page(
      [name, { ...list("l", ["a"]), visible: false }, { ...list("m", ["x", "y"]), visible: false }],
      show(["l", "m"]),
    ),
    [{ ...list("l", ["a", "x", "y"]), visible: false }, show(["l"])],
  ],
])(
  "%s hidden until a rule shows it keeps the same lines hidden once the lists join (#362)",
  (_, definition, expected) => {
    const exported = reloaded([() => introduction("m").remove()], definition);

    expect(exported.diagnostics).toEqual([]);
    expect([element(exported.schema, "l"), exported.schema!.logic]).toEqual(expected);
  },
);

// A line added on the canvas has no hidden setting of its own: the join gives it one, so it stays hidden
test.each([
  ["saved", saved],
  ["reloaded", reloaded],
])(
  "a line added to a hidden list stays hidden once it joins one that isn't, %s (#362)",
  (_, save) => {
    const exported = save(
      [
        () => {
          item("a").selectEnd();
          // SAFETY: selectEnd makes a range selection.
          ($getSelection() as RangeSelection).insertParagraph();
          $getSelection()!.insertText("N");
        },
        () => introduction("m").remove(),
      ],
      page([name, { ...list("l", ["a"]), visible: false }, list("m", ["x"])]),
    );

    expect(exported.diagnostics).toEqual([]);
    expect(element(exported.schema, "l")).toEqual({
      ...list("l", []),
      config: {
        items: [
          { id: "a", content: "A", visible: false },
          { id: expect.any(String), content: "N", visible: false },
          { id: "x", content: "X" },
        ],
      },
    });
  },
);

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

// Hidden lists that rules show at different times are shown and hidden by item once they join, so a citizen sees the
// same lines for every answer as before (#362)
test.each<[string, unknown[], unknown[], string[]]>([
  [
    "both hidden, each shown by its own rule",
    [
      { ...list("l", ["a"]), visible: false },
      { ...list("m", ["x", "y"]), visible: false },
    ],
    [shows("name", ["l"]), shows("other", ["m"])],
    ["axy", "xy", "a", ""],
  ],
  [
    "the list above hidden, one rule showing both",
    [{ ...list("l", ["a"]), visible: false }, list("m", ["x", "y"])],
    [shows("name", ["l", "m"])],
    ["axy", "xy", "axy", "xy"],
  ],
  [
    "both hidden, one rule showing both and another the list below",
    [
      { ...list("l", ["a"]), visible: false },
      { ...list("m", ["x", "y"]), visible: false },
    ],
    [shows("name", ["l", "m"]), shows("other", ["m"])],
    ["axy", "xy", "axy", ""],
  ],
])("%s: a citizen sees the same lines once the lists join (#362)", (_, lists, logic, lines) => {
  const definition = page([name, other, ...lists], logic),
    exported = reloaded([() => introduction("m").remove()], definition);

  expect(exported.diagnostics).toEqual([]);
  expect(seen(saved([], definition).schema)).toEqual(lines);
  expect(seen(exported.schema)).toEqual(lines);
});

// Lists shown at first keep rules that name all of the joined list whole, though another rule names part of it
test("a rule naming both shown lists names the joined list whole, beside one naming part of it (#362)", () => {
  const hides = (answer: string, targets: unknown[]) => ({
      ...shows(answer, targets),
      actions: [{ type: "setVisible", targets, value: false }],
    }),
    exported = reloaded(
      [() => introduction("m").remove()],
      page(
        [name, other, list("l", ["a"]), list("m", ["x", "y"])],
        [hides("name", ["l"]), hides("other", ["l", "m"])],
      ),
    );

  expect(exported.diagnostics).toEqual([]);
  expect(exported.schema!.logic).toEqual([
    hides("name", [{ list: "l", item: "a" }]),
    hides("other", ["l"]),
  ]);
});
