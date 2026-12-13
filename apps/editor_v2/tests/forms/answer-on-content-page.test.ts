import { expect, test } from "vitest";
import { $createNodeSelection, $getEditor, $getRoot, type LexicalNode } from "lexical";
import {
  $generateJSONFromSelectedNodes,
  $generateNodesFromSerializedNodes,
} from "@lexical/clipboard";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import type { AnyFormDefinition } from "../../src/forms/formats/native/schema";
import { $native } from "../../src/forms/formats/native/native-state";
import { $setFormSettings } from "../../src/forms/formats/native/native-settings";
import type { Settings } from "../../src/forms/model/settings";
import { $blockGroup, $turnInto } from "../../src/forms/canvas/form-nodes";
import { $describe } from "../../src/forms/canvas/form-gutter";
import { strayLabel } from "../../src/forms/formats/native/native-bindings";
import {
  $blockZone,
  $dropBlocks,
  $moveBlocks,
} from "../../src/forms/canvas/structure/structure-blocks";
import { $insertionGroups } from "../helpers/insertion";
import { nativeDefinition } from "../helpers/native-definition";

/*
 * A Check your answers page, a confirmation page and a calculator's result page hold only content (#389). The insert
 * menu offers no answers on any of them, and an answer that gets there another way is refused at the block, in the
 * same words in its menu, rather than failing export with a schema error.
 */

const pages = { check: "check-p", done: "done-p", result: "res-p" };

type Page = keyof typeof pages;

const form = (page: Page = "check"): AnyFormDefinition =>
  nativeDefinition({
    schemaVersion: 2,
    id: "content-pages",
    title: "Content pages",
    mode: page === "result" ? "calculator" : "application",
    locale: "en-BB",
    timeZone: "America/Barbados",
    settings: { visibility: "preview", hiddenAnswers: "retain" },
    steps: [
      {
        id: "about",
        role: "questions",
        title: "About you",
        elements: [
          {
            id: "colour",
            type: "question",
            kind: "choice",
            label: "Colour",
            config: { selection: "single", presentation: "radio" },
            options: [
              { id: "red", value: "red", label: "Red" },
              { id: "blue", value: "blue", label: "Blue" },
            ],
          },
          {
            id: "why",
            type: "question",
            kind: "text",
            label: "Why red",
            layout: { under: { question: "colour", option: "red" } },
          },
          { id: "phone", type: "question", kind: "text", label: "Phone" },
          {
            id: "email",
            type: "question",
            kind: "text",
            label: "Email",
            hint: [{ id: "email-hint", type: "content", kind: "paragraph", content: "We reply" }],
          },
        ],
      },
      ...(page === "result"
        ? [
            {
              id: "res",
              role: "result",
              title: "Result",
              elements: [{ id: "res-p", type: "content", kind: "paragraph", content: "Result" }],
            },
          ]
        : [
            {
              id: "check",
              role: "review",
              title: "Check your answers",
              elements: [{ id: "check-p", type: "content", kind: "paragraph", content: "Check" }],
            },
            {
              id: "done",
              role: "confirmation",
              title: "Confirmation",
              elements: [{ id: "done-p", type: "content", kind: "paragraph", content: "Done" }],
            },
          ]),
    ],
    // Names the question and its hint: left out with them, so not reported as well
    logic: [
      {
        id: "hide",
        when: { op: "empty", value: { answer: "email" } },
        actions: [{ type: "setVisible", targets: ["email-hint"], value: false }],
      },
    ],
  });

type Change = () => void;

const find = (test: (node: LexicalNode) => boolean) => $getRoot().getChildren().find(test)!;

const label = (id: string) => find((n) => $native(n).owner === id && $native(n).part === "label");

const answer = (id: string) => find((n) => $native(n).question?.id === id);

const paragraph = (id: string) => find((n) => $native(n).content?.id === id);

const asks = (page: Page) =>
  `A ${{ check: "Check your answers", done: "confirmation", result: "result" }[page]} page can't ask questions. Move this question to another page, or delete it.`;

const imported = (definition: AnyFormDefinition) => {
  const result = formSchemaToLexical(definition, govbbFormEditor);

  if (result.status !== "ready") throw Error(JSON.stringify(result.diagnostics));

  return createHeadlessEditor(govbbFormEditor, result.state);
};

/** Runs each change as its own edit, then reads every block's menu problem and the export. */
function exported(changes: readonly Change[], definition = form()) {
  const editor = imported(definition);
  const problems: Record<string, string> = {};

  try {
    for (const change of changes) editor.update(change, { discrete: true });

    editor.read(() => {
      for (const node of $getRoot().getChildren()) {
        const problem = $describe(node.getKey())?.menu.problem;

        if (problem) problems[node.getTextContent()] = problem;
      }
    });

    return { ...lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor), problems };
  } finally {
    editor.dispose();
  }
}

/** Cut a question, label, hint and answer, and paste it after another block. */
const cutPaste =
  (of: () => LexicalNode, after: () => LexicalNode): Change =>
  () => {
    const selection = $createNodeSelection(),
      group = $blockGroup(of());

    group.forEach((node) => selection.add(node.getKey()));
    const { nodes } = $generateJSONFromSelectedNodes($getEditor(), selection);

    group.forEach((node) => node.remove());
    $generateNodesFromSerializedNodes(nodes).reduce<LexicalNode>(
      (at, node) => at.insertAfter(node),
      after(),
    );
  };

const unlabelled: Change = () => label("phone").remove();

const turned = (id: string): Change[] => [
  () => $turnInto(answer(id), "long-answer"),
  () => expect($native(answer(id)).question?.kind).toBe("long-text"),
];

// Down past the rule and the page's start, onto the page: one more onto the confirmation page
const moves = (page: Page): Change[] =>
  Array<Change>(page === "done" ? 4 : 3).fill(() => $moveBlocks([label("email")], true));

const after = (page: Page) => () => paragraph(pages[page]);

const everyPage = ["check", "done", "result"] as const;

test.each(everyPage)("the %s page's insert menu offers no answers (#389)", (page) => {
  const editor = imported(form(page));

  editor.update(
    () => {
      const line = paragraph(pages[page]);

      for (const anchor of [line.getPreviousSibling()!, line]) {
        const groups = $insertionGroups(anchor);

        // Rules and values are written for the whole form, so they can be placed on any page but the confirmation
        // page, as on base
        expect(groups.map(([name]) => name)).toEqual(
          page === "done" ? ["Layout blocks"] : ["Layout blocks", "Advanced blocks"],
        );
        const ids = groups.flatMap(([, entries]) => entries.map((entry) => entry.id));

        expect(ids).toContain("TEXT");

        for (const id of ["question_INPUT_TEXT", "INPUT_TEXT", "GOVBB_NAME"])
          expect(ids).not.toContain(id);

        // A Check your answers or result page holds any content; the confirmation page what its email can show
        expect(ids.includes("WARNING_TEXT")).toBe(page !== "done");
      }

      // Another page still offers them
      expect($insertionGroups(paragraph("email-hint")).map(([name]) => name)).toContain(
        "Questions",
      );
    },
    { discrete: true },
  );
  editor.dispose();
});

test.each(["check", "result"] as const)("the %s fixture saves unchanged", (page) => {
  const { diagnostics, schema, problems } = exported([], form(page));

  expect(diagnostics).toEqual([]);
  expect(schema).toEqual(form(page));
  expect(problems).toEqual({});
});

// Each way onto each page, for a labelled question with a hint and an unlabelled one
const ways: [string, (page: Page) => Change[], string][] = [
  ["moved", moves, "email"],
  ["dragged", (page) => [() => $dropBlocks(label("email"), $blockZone(after(page)()))], "email"],
  ["pasted", (page) => [cutPaste(() => label("email"), after(page))], "email"],
  [
    "moved, then turned into a long answer",
    (page) => [...moves(page), ...turned("email")],
    "email",
  ],
  [
    "unlabelled, dragged",
    (page) => [unlabelled, () => $dropBlocks(answer("phone"), $blockZone(after(page)()))],
    "phone",
  ],
  [
    "unlabelled, pasted",
    (page) => [unlabelled, cutPaste(() => answer("phone"), after(page))],
    "phone",
  ],
  [
    "unlabelled, dragged, then turned into a long answer",
    (page) => [
      unlabelled,
      () => $dropBlocks(answer("phone"), $blockZone(after(page)())),
      ...turned("phone"),
    ],
    "phone",
  ],
];

test.each(everyPage.flatMap((page) => ways.map((way) => [page, ...way] as const)))(
  "an answer on the %s page, %s, is refused by name (#389)",
  (page, _, changes, refused) => {
    const { status, diagnostics, problems } = exported(changes(page), form(page));

    expect(status).toBe("blocked");
    // Once, at the answer: not the schema's error, nor the rule naming what's left out
    expect(diagnostics).toEqual([
      expect.objectContaining({ code: "native-binding", message: asks(page), blockId: refused }),
    ]);
    // The label, the hint and the answer each say so
    expect(problems).toEqual(
      refused === "email"
        ? { Email: asks(page), "We reply": asks(page), "": asks(page) }
        : { "": asks(page) },
    );
  },
);

test.each(everyPage)(
  "a choice dragged onto the %s page is refused once, and its follow-up once (#389)",
  (page) => {
    const { diagnostics, problems } = exported(
      [() => $dropBlocks(label("colour"), $blockZone(after(page)()))],
      form(page),
    );

    // Not again at each of its options
    expect(diagnostics).toEqual([
      expect.objectContaining({ code: "native-binding", message: asks(page), blockId: "colour" }),
      expect.objectContaining({ code: "native-binding", message: asks(page), blockId: "why" }),
    ]);
    expect(problems).toEqual({
      Colour: asks(page),
      Red: asks(page),
      Blue: asks(page),
      "Why red": asks(page),
      "": asks(page),
    });
  },
);

test.each<[Settings, Page]>([
  [{ pageType: "check-answers" }, "check"],
  [{ confirmation: true }, "done"],
  [{ pageType: "result" }, "result"],
])("a page of questions made a %o page refuses each by name (#389)", (patch, page) => {
  const { diagnostics } = exported([
    () =>
      $setFormSettings(
        find((n) => $native(n).page?.id === "about"),
        patch,
      ),
  ]);

  // The pages are out of order too, which the schema reports; never as a schema error at a question
  expect(diagnostics.filter(({ code }) => code === "native-binding")).toEqual(
    ["colour", "why", "phone", "email"].map((blockId) =>
      expect.objectContaining({ message: asks(page), blockId }),
    ),
  );
  expect(diagnostics.map(({ message }) => message).join()).not.toContain("discriminator");
});

// Export refuses the question at its answer before it reads the hint, so the hint's menu says the same, not that the
// hint has moved out of its question
test("a hint left on the page before the answer's says why its question won't save (#389)", () => {
  const { diagnostics, problems } = exported([
    () => {
      const start = find((n) => $native(n).page?.id === "check"),
        title = start.getNextSibling()!;

      // The page's start and title, between the question's hint and its answer
      answer("email").insertBefore(start);
      answer("email").insertBefore(title);
    },
    () => expect($native(paragraph("email-hint")).hintOwner).toBe("email"),
  ]);

  expect(diagnostics).toEqual([
    expect.objectContaining({ message: strayLabel, blockId: "question-label" }),
    expect.objectContaining({ message: asks("check"), blockId: "email" }),
  ]);
  expect(problems).toEqual({ Email: strayLabel, "We reply": asks("check"), "": asks("check") });
});

const rest = (definition: AnyFormDefinition, id: string) =>
  definition.steps.flatMap((step) => step.elements).find((element) => element.id === id)!;

/** `form()` with the email's hint a warning its rule hides, with two further paragraphs (#350). */
const headedHint = () => {
  const definition = form();

  Object.assign(rest(definition, "email"), {
    hint: [
      {
        id: "h-c",
        type: "content",
        kind: "callout",
        content: "Read",
        config: {
          tone: "warning",
          blocks: [
            { id: "h-c1", type: "content", kind: "paragraph", content: "More" },
            { id: "h-c2", type: "content", kind: "paragraph", content: "Last" },
          ],
        },
      },
    ],
  });
  definition.logic![0]!.actions = [{ type: "setVisible", targets: ["h-c"], value: false }];

  return definition;
};

/** `form()` with its rule also hiding the confirmation page's paragraph. */
const namedDone = () => {
  const definition = form();

  definition.logic![0]!.actions = [
    { type: "setVisible", targets: ["email-hint", "done-p"], value: false },
  ];

  return definition;
};

// A question on the page is refused once, at its answer, as its blocks' menus say: not first for a block of its
// hint that couldn't be saved anyway (#350, #390)
test.each<[string, () => AnyFormDefinition, Change[], string, string[]]>([
  [
    "a hint's warning with a heading it can't hold",
    headedHint,
    [
      () => $turnInto(paragraph("h-c2"), "h2"),
      () => $dropBlocks(label("email"), $blockZone(paragraph("check-p"))),
    ],
    "email",
    ["Email", "Read", "More", "Last", ""],
  ],
  [
    "a block a rule names moved into its text hint",
    namedDone,
    [
      () => $dropBlocks(label("phone"), $blockZone(paragraph("check-p"))),
      () => $dropBlocks(paragraph("done-p"), $blockZone(label("phone"))),
      () => expect($native(paragraph("done-p"))).toMatchObject({ part: "hint", owner: "phone" }),
    ],
    "phone",
    ["Phone", "Done", ""],
  ],
])(
  "a question on the check page with %s is refused once (#389)",
  (_, definition, changes, question, blocks) => {
    const { diagnostics, problems } = exported(changes, definition());

    expect(diagnostics).toEqual([
      expect.objectContaining({ message: asks("check"), blockId: question }),
    ]);
    expect(problems).toEqual(Object.fromEntries(blocks.map((text) => [text, asks("check")])));
  },
);
