import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { convertRecipe } from "@govtech-bb/recipe-converter";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  type LexicalNode,
} from "lexical";
import { expect, test } from "vitest";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { exportNativeForm, prepareNativeImport } from "../../src/host/native-form-io";
import { draftEditorConnection } from "../../src/host/draft-editor";
import { DraftStore } from "../../src/persistence/draft-store";
import { closedForm } from "../../src/forms/form-registry/validation";
import {
  nativeStatementDiagnostics,
  strayLabel,
  strayStatement,
  unlistedStatement,
} from "../../src/forms/formats/native/native-bindings";
import { govbbFormCodec, govbbFormEditor } from "../../src/presets/govbb-form";
import { $native } from "../../src/forms/formats/native/native-state";
import {
  $renameNativeIds,
  $renameQuestion,
  $takenFieldIds,
} from "../../src/forms/formats/native/native-copy";
import {
  $blockZone,
  $dropBlocks,
  $duplicateBlocks,
  $duplicateQuestion,
  $moveBlocks,
  $removeBlocks,
} from "../../src/forms/canvas/structure/structure-blocks";
import { $describe } from "../../src/forms/canvas/form-gutter";
import { $setDepth } from "../../src/forms/canvas/block-state";
import {
  nativePlacementOrder,
  nativeSemanticEqual,
  type AnyFormDefinition,
} from "../../src/forms/formats/native/schema";
import { draftExport, draftImport } from "../helpers/native-form";
import { $blockGroup, $deepCopy, $turnInto } from "../../src/forms/canvas/form-nodes";
import { $remapCopies } from "../../src/forms/mentions/mention-editor";

/*
 * A ticked one-option checkbox's email row lists the blocks on its page named `<id>-statements` and
 * `<id>-statements-<digits>` (#294). The canvas keeps that name on every block among the statements (#353).
 */

const programme = readFileSync(
  resolve(
    "../api/src/forms/form-definitions/recipes/apply-for-national-summer-camp-programme.json",
  ),
  "utf8",
);

const statements = "parent-guardian-confirmed-statements";

function open() {
  const pending = prepareNativeImport(programme, govbbFormEditor, govbbFormCodec);

  expect(pending.diagnostics).toEqual([]);

  return createHeadlessEditor(govbbFormEditor, pending.prepared!.state);
}

function exported(editor: ReturnType<typeof open>) {
  const result = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

  expect(result.diagnostics).toEqual([]);

  return result.schema!;
}

/** The ids on the declaration page, in page order: the order the email lists the statements in. */
const declaration = (editor: ReturnType<typeof open>) =>
  exported(editor)
    .steps.find(({ id }) => id === "declaration")!
    .elements.map((element) => ("id" in element ? element.id : element.ref));

const edit = (editor: ReturnType<typeof open>, change: () => void) =>
  editor.update(change, { discrete: true });

const find = (match: (node: LexicalNode) => boolean) => $getRoot().getChildren().find(match)!;

const label = (question: string) =>
  find((node) => $native(node).part === "label" && $native(node).owner === question);

const lines = (id: string) =>
  $getRoot()
    .getChildren()
    .filter((node) => $native(node).content?.id === id);

const paragraph = (text: string) => $createParagraphNode().append($createTextNode(text));

test("the programme exports its conversion once authoring has read it (#353)", () => {
  const editor = open(),
    before = exported(editor);

  try {
    // Every transform, the statements' naming among them, reads the whole form
    edit(editor, () => $getRoot().markDirty());
    expect(exported(editor)).toEqual(before);
    expect(
      nativeSemanticEqual(
        nativePlacementOrder(exported(editor)),
        nativePlacementOrder(convertRecipe(JSON.parse(programme)).definition),
      ),
    ).toBe(true);
    expect(declaration(editor)).toEqual([
      "declaration-confirmed",
      statements,
      `${statements}-2`,
      "parent-guardian-confirmed",
    ]);
  } finally {
    editor.dispose();
  }
});

test("renaming the question's Field ID renames its statements with it (#353)", () => {
  const editor = open(),
    before = exported(editor).steps.find(({ id }) => id === "declaration")!.elements;

  try {
    edit(editor, () => $renameQuestion("parent-guardian-confirmed", "guardian-agreed"));

    const after = exported(editor).steps.find(({ id }) => id === "declaration")!.elements;

    expect(after.map((element) => ("id" in element ? element.id : element.ref))).toEqual([
      "declaration-confirmed",
      "guardian-agreed-statements",
      "guardian-agreed-statements-2",
      "guardian-agreed",
    ]);
    // Only the ids change
    expect(after.slice(1, 3)).toEqual(
      before.slice(1, 3).map((block) => ({
        ...block,
        id: "id" in block && block.id?.replace("parent-guardian-confirmed", "guardian-agreed"),
      })),
    );
  } finally {
    editor.dispose();
  }
});

test("a block added among the statements is one, and one above them isn't (#353)", () => {
  const editor = open();

  try {
    edit(editor, () => {
      label("parent-guardian-confirmed").insertBefore(paragraph("I will collect the child"));
      lines(statements)[0]!.insertBefore(paragraph("Read these carefully"));
    });

    expect(declaration(editor)).toEqual([
      "declaration-confirmed",
      "paragraph",
      statements,
      `${statements}-2`,
      `${statements}-3`,
      "parent-guardian-confirmed",
    ]);
  } finally {
    editor.dispose();
  }
});

test("a duplicated statement takes the next statement id (#353)", () => {
  const editor = open();

  try {
    edit(editor, () => $duplicateBlocks(lines(`${statements}-2`)));
    edit(editor, () => $duplicateQuestion(lines(statements)[0]!));

    // Each copy sits after its original; the email lists them in page order
    expect(declaration(editor)).toEqual([
      "declaration-confirmed",
      statements,
      `${statements}-4`,
      `${statements}-2`,
      `${statements}-3`,
      "parent-guardian-confirmed",
    ]);
  } finally {
    editor.dispose();
  }
});

test("a deleted statement leaves the others' ids as they are (#353)", () => {
  const editor = open();

  try {
    edit(editor, () =>
      label("parent-guardian-confirmed").insertBefore(paragraph("I will collect the child")),
    );
    edit(editor, () => $removeBlocks(lines(`${statements}-2`)));

    expect(declaration(editor)).toEqual([
      "declaration-confirmed",
      statements,
      `${statements}-3`,
      "parent-guardian-confirmed",
    ]);
  } finally {
    editor.dispose();
  }
});

test("a question copied with its statements takes them under its own id (#353)", () => {
  const editor = open();

  try {
    edit(editor, () => {
      const question = label("parent-guardian-confirmed");

      $duplicateBlocks([...lines(statements), ...lines(`${statements}-2`), question]);
    });

    expect(declaration(editor)).toEqual([
      "declaration-confirmed",
      statements,
      `${statements}-2`,
      "parent-guardian-confirmed",
      "parent-guardian-confirmed-2-statements",
      "parent-guardian-confirmed-2-statements-2",
      "parent-guardian-confirmed-2",
    ]);
  } finally {
    editor.dispose();
  }
});

const held: AnyFormDefinition = {
  schemaVersion: 2,
  id: "held",
  title: "Held",
  mode: "application",
  locale: "en-BB",
  timeZone: "America/Barbados",
  settings: { visibility: "draft", hiddenAnswers: "retain" },
  steps: [
    {
      id: "details",
      role: "questions",
      title: "Details",
      elements: [
        { id: "gone-statements", type: "content", kind: "paragraph", content: "Left behind" },
        { id: "ok-statements", type: "content", kind: "paragraph", content: "I confirm that:" },
        {
          id: "ok-statements-2",
          type: "content",
          kind: "callout",
          content: "The camp",
          config: {
            blocks: [{ id: "note", type: "content", kind: "paragraph", content: "Its rules" }],
          },
        },
        {
          id: "ok",
          type: "question",
          kind: "choice",
          label: "Confirmation",
          config: { selection: "multiple", presentation: "checkboxes" },
          options: [{ id: "agree", value: "agree", label: "I agree to the statements above" }],
        },
      ],
    },
  ],
};

test("a statement's held block stays its own; one nested after it, or after the statements, is a statement (#353)", () => {
  const imported = draftImport(held);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    edit(editor, () => {
      lines("note")[0]!.insertAfter($setDepth(paragraph("Its hours"), 1));
      label("ok").insertBefore(paragraph("I will collect the child"));
    });

    const result = draftExport(editor.getEditorState(), govbbFormEditor, editor);

    expect(result.diagnostics).toEqual([]);
    expect(result.schema!.steps[0]!.elements).toMatchObject([
      { id: "gone-statements" },
      { id: "ok-statements" },
      { id: "ok-statements-2", config: { blocks: [{ id: "note" }] } },
      // The page shows it under the inset, among the statements
      {
        id: "ok-statements-3",
        content: "Its hours",
        layout: { under: { block: "ok-statements-2" } },
      },
      { id: "ok-statements-4", content: "I will collect the child" },
      { id: "ok" },
    ]);

    // Its statements follow a new Field ID, so it can't be one whose statements are already there
    editor.getEditorState().read(() => {
      expect($takenFieldIds({ id: "ok" })).toContain("gone");
      expect($takenFieldIds({ id: "ok" })).not.toContain("ok");
    });
  } finally {
    editor.dispose();
  }
});

const away = strayStatement;

const unlisted = unlistedStatement("paragraph");

/** What export refuses, by block. */
const refused = (editor: ReturnType<typeof open>) =>
  nativeStatementDiagnostics(editor.getEditorState().toJSON()).map(({ blockId, message }) => [
    blockId,
    message,
  ]);

function openDraft(form: AnyFormDefinition) {
  const imported = draftImport(form);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  return createHeadlessEditor(govbbFormEditor, imported.state);
}

test("a question among the statements ends them: a block added after it isn't one, and those above it are refused (#353)", () => {
  const form = structuredClone(held);

  form.steps[0]!.elements.splice(3, 0, {
    id: "name",
    type: "question",
    kind: "text",
    label: "Name",
  });
  const editor = openDraft(form);

  try {
    edit(editor, () => label("ok").insertBefore(paragraph("I will collect the child")));

    const result = draftExport(editor.getEditorState(), govbbFormEditor, editor);

    expect(result.diagnostics).toEqual([]);
    expect(
      result.schema!.steps[0]!.elements.map((element) => "id" in element && element.id),
    ).toEqual(["gone-statements", "ok-statements", "ok-statements-2", "name", "paragraph", "ok"]);
    // Cut off from the tick, they are still the email's statements
    expect(refused(editor)).toEqual([
      ["ok-statements", away],
      ["ok-statements-2", away],
    ]);
  } finally {
    editor.dispose();
  }
});

test("a line typed after a statement is one (#353)", () => {
  const editor = open();

  try {
    edit(editor, () => {
      lines(statements)[0]!.selectEnd();
      const selection = $getSelection();

      if (!$isRangeSelection(selection)) throw Error("Expected a caret");
      selection.insertParagraph();
      $getSelection()!.insertText("I will collect the child");
    });

    expect(declaration(editor)).toEqual([
      "declaration-confirmed",
      statements,
      `${statements}-3`,
      `${statements}-2`,
      "parent-guardian-confirmed",
    ]);
    expect(refused(editor)).toEqual([]);
  } finally {
    editor.dispose();
  }
});

test("moving a statement above other text renames nothing, and export refuses that text until it is moved back (#353)", () => {
  const form = structuredClone(held);

  form.steps[0]!.elements.splice(1, 0, {
    id: "intro",
    type: "content",
    kind: "paragraph",
    content: "Read these carefully",
  });

  const editor = openDraft(form),
    ids = () =>
      draftExport(editor.getEditorState()).schema!.steps[0]!.elements.map((e) => "id" in e && e.id);

  try {
    const before = ids();

    expect(refused(editor)).toEqual([]);
    edit(editor, () => lines("intro")[0]!.insertBefore(lines("ok-statements")[0]!));

    expect(ids()).toEqual(["gone-statements", "ok-statements", "intro", "ok-statements-2", "ok"]);
    expect(refused(editor)).toEqual([["intro", unlisted]]);

    edit(editor, () => lines("intro")[0]!.insertAfter(lines("ok-statements")[0]!));

    expect(ids()).toEqual(before);
    expect(refused(editor)).toEqual([]);
  } finally {
    editor.dispose();
  }
});

test("a statement moved below the tick is refused (#353)", () => {
  const editor = openDraft(held);

  try {
    edit(editor, () =>
      $getRoot()
        .getChildren()
        .find((node) => $native(node).option)!
        .insertAfter(lines("ok-statements")[0]!),
    );

    expect(refused(editor)).toEqual([["ok-statements", away]]);
  } finally {
    editor.dispose();
  }
});

test("a block among the statements is refused by its kind's name (#373)", () => {
  const form = structuredClone(held);

  form.steps[0]!.elements.splice(2, 0, {
    id: "intro",
    type: "content",
    kind: "heading",
    content: "Read these carefully",
    config: { level: 2 },
  });
  const editor = openDraft(form);

  try {
    expect(refused(editor)).toEqual([["intro", unlistedStatement("heading")]]);
    // In the canvas's words: it calls a paragraph "Text"
    expect(unlistedStatement("heading")).toMatch(/^This heading is among the statements/);
    expect(unlisted).toMatch(/^This text is among the statements/);
  } finally {
    editor.dispose();
  }
});

test("a statement's copy pasted above every statement is plain text, so nothing is refused (#373)", () => {
  const form = structuredClone(held);

  form.steps[0]!.elements.splice(1, 0, {
    id: "intro",
    type: "content",
    kind: "paragraph",
    content: "Read these carefully",
  });
  const editor = openDraft(form);

  try {
    edit(editor, () => {
      const original = lines("ok-statements")[0]!,
        copy = $deepCopy(original);

      lines("intro")[0]!.insertBefore(copy);
      $remapCopies([[original, copy]]);
    });

    expect(
      draftExport(editor.getEditorState()).schema!.steps[0]!.elements.map((e) => "id" in e && e.id),
    ).toEqual(["gone-statements", "paragraph", "intro", "ok-statements", "ok-statements-2", "ok"]);
    expect(refused(editor)).toEqual([]);
  } finally {
    editor.dispose();
  }
});

test("blocks named for a question whose email lists no statements aren't its statements (#373)", () => {
  const editor = openDraft({
    ...held,
    steps: [
      {
        id: "details",
        role: "questions",
        title: "Details",
        elements: [
          { id: "other", type: "content", kind: "paragraph", content: "Other" },
          { id: "r-statements", type: "content", kind: "paragraph", content: "Read this" },
          { id: "r", type: "question", kind: "text", label: "Name" },
        ],
      },
    ],
  });

  try {
    edit(editor, () => label("r").insertBefore(lines("other")[0]!));

    expect(refused(editor)).toEqual([]);
  } finally {
    editor.dispose();
  }
});

test("a question nested under a checkbox's option doesn't make it a one-option checkbox (#373)", () => {
  const editor = openDraft({
    ...held,
    steps: [
      {
        id: "details",
        role: "questions",
        title: "Details",
        elements: [
          { id: "other", type: "content", kind: "paragraph", content: "Other" },
          { id: "q-statements", type: "content", kind: "paragraph", content: "Read this" },
          {
            id: "q",
            type: "question",
            kind: "choice",
            label: "Pick",
            config: { selection: "multiple", presentation: "checkboxes" },
            options: [
              { id: "a", value: "a", label: "A" },
              { id: "b", value: "b", label: "B" },
            ],
          },
          {
            id: "p",
            type: "question",
            kind: "text",
            label: "More",
            layout: { under: { question: "q", option: "a" } },
          },
        ],
      },
    ],
  });

  try {
    edit(editor, () => label("q").insertBefore(lines("other")[0]!));

    expect(refused(editor)).toEqual([]);
  } finally {
    editor.dispose();
  }
});

test("a copy of a later statement pasted above the first is plain text (#373)", () => {
  const editor = openDraft({
    ...held,
    steps: [
      {
        id: "details",
        role: "questions",
        title: "Details",
        elements: [
          { id: "intro", type: "content", kind: "paragraph", content: "Read these carefully" },
          { id: "q-statements", type: "content", kind: "paragraph", content: "One" },
          { id: "q-statements-2", type: "content", kind: "paragraph", content: "Two" },
          {
            id: "q",
            type: "question",
            kind: "choice",
            label: "Confirmation",
            config: { selection: "multiple", presentation: "checkboxes" },
            options: [{ id: "agree", value: "agree", label: "I agree to the statements above" }],
          },
        ],
      },
    ],
  });

  try {
    edit(editor, () => {
      const original = lines("q-statements-2")[0]!,
        copy = $deepCopy(original);

      lines("q-statements")[0]!.insertBefore(copy);
      $remapCopies([[original, copy]]);
    });

    expect(
      draftExport(editor.getEditorState()).schema!.steps[0]!.elements.map((e) => "id" in e && e.id),
    ).toEqual(["intro", "paragraph", "q-statements", "q-statements-2", "q"]);
    expect(refused(editor)).toEqual([]);
  } finally {
    editor.dispose();
  }
});

/** A one-page form with a one-option checkbox `q`, its two statements above it, and `more` after it. */
const declared = (more: AnyFormDefinition["steps"][number]["elements"]) =>
  openDraft({
    ...held,
    steps: [
      {
        id: "details",
        role: "questions",
        title: "Details",
        elements: [
          { id: "other", type: "content", kind: "paragraph", content: "Other" },
          { id: "q-statements", type: "content", kind: "paragraph", content: "One" },
          { id: "q-statements-2", type: "content", kind: "paragraph", content: "Two" },
          {
            id: "q",
            type: "question",
            kind: "choice",
            label: "Confirmation",
            config: { selection: "multiple", presentation: "checkboxes" },
            options: [{ id: "agree", value: "agree", label: "I agree to the statements above" }],
          },
          ...more,
        ],
      },
    ],
  });

test("a declaration copied with its statements above the original takes them under the copy's id (#373)", () => {
  const editor = declared([]);

  try {
    edit(editor, () => {
      const at = lines("q-statements")[0]!,
        pairs = [
          ...lines("q-statements"),
          ...lines("q-statements-2"),
          ...$blockGroup(label("q")),
        ].map((original): [LexicalNode, LexicalNode] => [
          original,
          at.insertBefore($deepCopy(original)),
        ]);

      $remapCopies(pairs);
    });

    expect(
      draftExport(editor.getEditorState()).schema!.steps[0]!.elements.map((e) => "id" in e && e.id),
    ).toEqual([
      "other",
      "q-2-statements",
      "q-2-statements-2",
      "q-2",
      "q-statements",
      "q-statements-2",
      "q",
    ]);
    expect(refused(editor)).toEqual([]);
  } finally {
    editor.dispose();
  }
});

test("a question after a declaration doesn't count as its answer (#373)", () => {
  const editor = declared([{ id: "r", type: "question", kind: "text", label: "Name" }]);

  try {
    edit(editor, () => label("q").insertBefore(lines("other")[0]!));

    expect(refused(editor)).toEqual([["other", unlistedStatement("paragraph")]]);
  } finally {
    editor.dispose();
  }
});

test("copying a question with its statements again, where the last copy's statements stayed, keeps every id unique (#353)", () => {
  const editor = openDraft(held);

  const copyQuestion = () =>
    edit(editor, () =>
      $duplicateBlocks([...lines("ok-statements"), ...lines("ok-statements-2"), label("ok")]),
    );

  try {
    copyQuestion();
    edit(editor, () => $removeBlocks([label("ok-2")]));
    copyQuestion();

    const result = draftExport(editor.getEditorState(), govbbFormEditor, editor);

    expect(result.diagnostics).toEqual([]);
    expect(
      result.schema!.steps[0]!.elements.map((element) => "id" in element && element.id),
    ).toEqual([
      "gone-statements",
      "ok-statements",
      "ok-statements-2",
      "ok",
      "ok-2-statements-3",
      "ok-2-statements-4",
      "ok-2",
      "ok-2-statements",
      "ok-2-statements-2",
    ]);
    // The first copy's statements, left below the new copy's tick, would be in its email too
    expect(refused(editor)).toEqual([
      ["ok-2-statements", away],
      ["ok-2-statements-2", away],
    ]);
  } finally {
    editor.dispose();
  }
});

test("a v2 form with other text among a question's statements opens, and its export refuses that text by name (#353)", () => {
  const form = structuredClone(held);

  form.steps[0]!.elements.splice(2, 0, {
    id: "intro",
    type: "content",
    kind: "paragraph",
    content: "Read these carefully",
  });

  const pending = prepareNativeImport(
    JSON.stringify(closedForm(form)),
    govbbFormEditor,
    govbbFormCodec,
  );

  expect(pending.diagnostics).toEqual([]);
  expect(pending.status).toBe("ready");

  const store = new DraftStore(govbbFormCodec.encode(pending.prepared!.state), govbbFormCodec),
    editor = createHeadlessEditor(govbbFormEditor, store.initial.state),
    disconnect = store.connect(draftEditorConnection(editor));

  try {
    const result = exportNativeForm(store, editor, govbbFormEditor);

    expect(result).toEqual({
      diagnostics: [
        {
          code: "native-statements",
          severity: "error",
          message: unlisted,
          path: ["blocks", expect.any(Number)],
          blockId: "intro",
        },
      ],
    });
  } finally {
    disconnect();
    editor.dispose();
  }
});

test("a rename gives the statements free ids, and only a question's rename moves them (#353)", () => {
  const form = structuredClone(held);

  form.steps[0]!.elements.splice(0, 1, {
    id: "details-statements",
    type: "content",
    kind: "paragraph",
    content: "Page",
  });
  form.steps[0]!.elements.splice(1, 0, {
    id: "renamed-statements",
    type: "content",
    kind: "paragraph",
    content: "Taken",
  });

  const editor = openDraft(form),
    ids = () =>
      draftExport(editor.getEditorState()).schema!.steps[0]!.elements.map((e) => "id" in e && e.id);

  try {
    // A block named for the page isn't a statement: no question has its id
    edit(editor, () => $renameNativeIds(new Map([["details", "page"]])));
    expect(ids()).toEqual([
      "details-statements",
      "renamed-statements",
      "ok-statements",
      "ok-statements-2",
      "ok",
    ]);

    edit(editor, () => $renameQuestion("ok", "renamed"));
    expect(ids()).toEqual([
      "details-statements",
      "renamed-statements",
      "renamed-statements-2",
      "renamed-statements-3",
      "renamed",
    ]);
  } finally {
    editor.dispose();
  }
});

test("a statement on another page than its question's isn't in its email, so isn't refused (#353)", () => {
  const form = structuredClone(held);

  form.steps.push({
    id: "more",
    role: "questions",
    title: "More",
    elements: [{ id: "ok-statements-9", type: "content", kind: "paragraph", content: "Elsewhere" }],
  });
  const editor = openDraft(form);

  try {
    expect(refused(editor)).toEqual([]);
  } finally {
    editor.dispose();
  }
});

test("a label left without an answer among the statements keeps its id and is refused as that (#353, #363)", () => {
  const form = structuredClone(held);

  form.steps[0]!.elements.splice(3, 0, {
    id: "name",
    type: "question",
    kind: "text",
    label: "Name",
  });
  const editor = openDraft(form);

  try {
    edit(editor, () => find((node) => $native(node).question?.id === "name").remove());

    expect(draftExport(editor.getEditorState()).diagnostics).toEqual([
      expect.objectContaining({
        blockId: "question-label",
        message: strayLabel,
      }),
    ]);
    expect(refused(editor)).toEqual([]);
  } finally {
    editor.dispose();
  }
});

const inHint =
  "This statement has moved into its question's hint, where the submission email can't list it. Undo your change.";

// In its checkbox's hint a statement is the hint's text, with no id the email can list it by: refused by name rather
// than saved where the email loses it, and refused once, not as a stray statement too (#390)
test("a statement dragged onto its checkbox's label is refused by name, and its menu says why (#390)", () => {
  const editor = open();

  try {
    edit(editor, () =>
      $dropBlocks(lines(statements)[0]!, $blockZone(label("parent-guardian-confirmed"))),
    );

    expect(
      lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor).diagnostics,
    ).toEqual([expect.objectContaining({ blockId: statements, message: inHint })]);
    expect(refused(editor)).toEqual([]);
    expect(
      editor.getEditorState().read(() => $describe(lines(statements)[0]!.getKey())!.menu.problem, {
        editor,
      }),
    ).toBe(inHint);
  } finally {
    editor.dispose();
  }
});

const worded = (text: string) => find((node) => node.getTextContent() === text);

const confirm = () => worded("I confirm that:"),
  lastItem = () =>
    worded(
      "I understand the child may have to leave camp if they break the camp rules or put anyone at risk",
    );

const dragged = () => $dropBlocks(confirm(), $blockZone(label("parent-guardian-confirmed")));

/** Moves `block` down with the keyboard, `times` times. */
const down = (block: () => LexicalNode, times: number) => () => {
  for (let n = 0; n < times; n++) $moveBlocks([block()], true);
};

// Turn into gives a hint's line a new id where its kind can't keep one (#321), and the email names a statement by its id
// alone: a statement turned into a list, or a line taken out of a statement list, stays one, so in a hint it is refused
// by name rather than saved there with the email no longer listing it (#397)
test.each<[string, () => void, () => LexicalNode, string, string]>([
  ["dragged onto its label, then turned into a bullet", dragged, confirm, "bullet", statements],
  [
    "dragged onto its label, then turned into a numbered list",
    dragged,
    confirm,
    "number",
    statements,
  ],
  ["dragged onto its label, then turned into a heading", dragged, confirm, "h2", statements],
  [
    "moved under its label with the keyboard, then turned into a bullet",
    down(confirm, 8),
    confirm,
    "bullet",
    statements,
  ],
  [
    "list's last line moved under its label, then turned into text",
    down(lastItem, 1),
    lastItem,
    "paragraph",
    `${statements}-3`,
  ],
])(
  "a statement %s is refused by name, and its menu says why (#397)",
  (_, move, block, kind, blockId) => {
    const editor = open();

    try {
      edit(editor, move);
      edit(editor, () => $turnInto(block(), kind));

      expect(
        lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor).diagnostics,
      ).toEqual([expect.objectContaining({ blockId, message: inHint })]);
      // Refused once, not as a statement away from its checkbox too
      expect(refused(editor)).toEqual([]);
      expect(
        editor.getEditorState().read(() => $describe(block().getKey())!.menu.problem, { editor }),
      ).toBe(inHint);
    } finally {
      editor.dispose();
    }
  },
);

// Where it stands, the email lists it as the page shows it, by the id it had
test.each(["bullet", "number", "h2"])(
  "a statement turned into %s where it stands keeps its id (#397)",
  (kind) => {
    const editor = open();

    try {
      edit(editor, () => $turnInto(confirm(), kind));

      expect(declaration(editor)).toEqual([
        "declaration-confirmed",
        statements,
        `${statements}-2`,
        "parent-guardian-confirmed",
      ]);
      expect(refused(editor)).toEqual([]);
    } finally {
      editor.dispose();
    }
  },
);

// Moved on out of the hint, it is refused once, as moved out of it, in the menu's words (#349, #397)
test.each([false, true])(
  "a statement turned into a list in its checkbox's hint, then moved out (down: %s), is refused once as moved out (#397)",
  (below) => {
    const editor = open(),
      movedOut = "This list has moved out of its question's hint. Undo your change.";

    try {
      edit(editor, dragged);
      edit(editor, () => $turnInto(confirm(), "bullet"));
      edit(editor, () => $moveBlocks([confirm()], below));

      expect(
        lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor).diagnostics,
      ).toEqual([expect.objectContaining({ blockId: statements, message: movedOut })]);
      expect(
        editor.getEditorState().read(() => $describe(confirm().getKey())!.menu.problem, { editor }),
      ).toBe(movedOut);
    } finally {
      editor.dispose();
    }
  },
);

// A line turned out of the middle of a statement list, and the lines below it, are statements with the next ids, as
// before (#353, #362)
test("a statement list's line turned into text where it stands is named as before (#397)", () => {
  const editor = open();

  try {
    edit(editor, () => $turnInto(worded("I have read the camp rules"), "paragraph"));

    expect(declaration(editor)).toEqual([
      "declaration-confirmed",
      statements,
      `${statements}-2`,
      `${statements}-3`,
      `${statements}-4`,
      "parent-guardian-confirmed",
    ]);
    expect(refused(editor)).toEqual([]);
  } finally {
    editor.dispose();
  }
});

/** A statement hidden until a rule shows it, while no name is given. */
const shownByRule: AnyFormDefinition = {
  ...held,
  steps: [
    {
      id: "details",
      role: "questions",
      title: "Details",
      elements: [
        { id: "name", type: "question", kind: "text", label: "Name" },
        {
          id: "ok-statements",
          type: "content",
          kind: "paragraph",
          content: "I confirm that:",
          visible: false,
        },
        held.steps[0]!.elements.find((element) => "id" in element && element.id === "ok")!,
      ],
    },
  ],
  logic: [
    {
      id: "show",
      when: { op: "empty", value: { answer: "name" } },
      actions: [{ type: "setVisible", targets: ["ok-statements"], value: true }],
    },
  ],
};

// It keeps its id where it stands, so it stays hidden until the rule shows it, as the canvas says (#397)
test.each(["bullet", "number"])(
  "a statement a rule shows, turned into %s where it stands, stays hidden until the rule shows it (#397)",
  (kind) => {
    const editor = openDraft(shownByRule);

    try {
      edit(editor, () => $turnInto(worded("I confirm that:"), kind));

      const result = draftExport(editor.getEditorState(), govbbFormEditor, editor);

      expect(result.diagnostics).toEqual([]);
      expect(result.schema!.steps[0]!.elements[1]).toMatchObject({
        id: "ok-statements",
        kind: "list",
        visible: false,
      });
      expect(result.schema!.logic).toEqual(shownByRule.logic);
    } finally {
      editor.dispose();
    }
  },
);

// A statement list's hidden line, turned into text where it stands, stays hidden as the canvas says (#397)
test("a statement list's hidden line turned into text where it stands stays hidden (#397)", () => {
  const editor = openDraft({
    ...held,
    steps: [
      {
        id: "details",
        role: "questions",
        title: "Details",
        elements: [
          {
            id: "ok-statements",
            type: "content",
            kind: "list",
            content: "",
            config: {
              items: [
                { id: "a", content: "Shown" },
                { id: "b", content: "Kept back", visible: false },
              ],
            },
          },
          held.steps[0]!.elements.find((element) => "id" in element && element.id === "ok")!,
        ],
      },
    ],
  });

  try {
    edit(editor, () => $turnInto(worded("Kept back"), "paragraph"));

    const result = draftExport(editor.getEditorState(), govbbFormEditor, editor);

    expect(result.diagnostics).toEqual([]);
    expect(result.schema!.steps[0]!.elements[1]).toMatchObject({
      id: "ok-statements-2",
      kind: "paragraph",
      visible: false,
    });
  } finally {
    editor.dispose();
  }
});
