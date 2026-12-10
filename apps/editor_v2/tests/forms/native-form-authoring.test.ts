import { expect, test } from "vitest";
import { nativeDefinition } from "../helpers/native-definition";
import repeat from "../fixtures/forms/v2/examples/repeat-example.json";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $isElementNode,
  HISTORY_PUSH_TAG,
  UNDO_COMMAND,
} from "lexical";
import { registerEditorHistory } from "../../src/editor/core/history";
import { $setPageId } from "../../src/forms/form-pages/form-page-buttons";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { draftImport, draftExport } from "../helpers/native-form";
import { lexicalToFormMarkdown } from "../../src/converters/lexical-to-form-markdown";
import { formMarkdownToLexical } from "../../src/converters/form-markdown-to-lexical";
import { $native, $setNative } from "../../src/forms/formats/native/native-state";
import {
  $isPageBreak,
  $isPageTitleNode,
  $createQuestionNode,
  $createPageTitleNode,
  $isQuestionNode,
  $setSettings,
  $turnInto,
} from "../../src/forms/canvas/form-nodes";
import { $createOptionNode, $createWidgetNode } from "../../src/forms/canvas/answer-nodes";
import { groupedCheckboxesInsertion } from "../../src/forms/fields/grouped-checkboxes";
import { openingHoursEntry } from "../../src/forms/fields/opening-hours";
import { $settings } from "../../src/forms/canvas/block-state";
import { $createDrawnInput } from "../../src/forms/canvas/field-nodes";
import {
  nativeBlocks,
  type AnyFormDefinition,
  type QuestionBase,
} from "../../src/forms/formats/native/schema";

const form: AnyFormDefinition = {
  schemaVersion: 2,
  id: "authoring",
  title: "Authoring",
  mode: "application",
  locale: "en-BB",
  timeZone: "America/Barbados",
  settings: { visibility: "preview", hiddenAnswers: "retain" },
  steps: [
    {
      id: "page",
      role: "questions",
      title: "First page",
      elements: [{ id: "original", type: "question", kind: "text", key: "name", label: "Name" }],
    },
  ],
  calculated: [{ id: "score", valueType: "number", key: "amount", submit: true, expression: 0 }],
};

function setup(value: AnyFormDefinition = form) {
  const imported = draftImport(value, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  return createHeadlessEditor(govbbFormEditor, imported.state);
}

function exported(editor: ReturnType<typeof setup>) {
  const result = draftExport(editor.getEditorState(), govbbFormEditor, editor);
  expect(result.diagnostics).toEqual([]);

  if (result.status !== "ready") throw Error("Export failed");

  return result.schema;
}

const questions = (value: AnyFormDefinition) =>
  nativeBlocks(value).filter((block): block is QuestionBase => block.type === "question");

test("new native questions take a readable id unique across the form, kept after label edits (#41)", () => {
  const editor = setup();

  try {
    editor.update(
      () => {
        $getRoot().append(
          $createQuestionNode().append($createTextNode("Amount")),
          $createDrawnInput("number"),
        );
      },
      { discrete: true },
    );
    const before = questions(exported(editor)).at(-1)!;
    // "amount" is the calculated value's submitted key, not an id, so the id takes it; the key
    // must avoid it in this scope, so it differs from the id and is written
    expect(before.id).toBe("amount");
    expect(before.key).toBe("amount-2");
    expect(before.kind).toBe("number");
    editor.update(
      () => {
        const label = $getRoot()
          .getChildren()
          .find((node) => $isQuestionNode(node) && $native(node).owner === before.id)!;

        if ($isQuestionNode(label)) label.clear().append($createTextNode("Annual amount"));
      },
      { discrete: true },
    );
    expect(questions(exported(editor)).at(-1)).toMatchObject({
      id: before.id,
      key: "amount-2",
      label: "Annual amount",
    });
    const snapshot = editor.getEditorState().toJSON();
    exported(editor);
    exported(editor);
    expect(editor.getEditorState().toJSON()).toEqual(snapshot);
  } finally {
    editor.dispose();
  }
});

test("a new page takes a readable id from its title, in one namespace with questions, kept after retitling (#41)", () => {
  const editor = setup();

  const pageIds = () => exported(editor).steps.map((step) => step.id);

  try {
    editor.update(
      () => {
        $getRoot().append(
          $createWidgetNode("page-break"),
          $createPageTitleNode().append($createTextNode("Score")),
          $createQuestionNode().append($createTextNode("Page")),
          $createDrawnInput("text"),
        );
      },
      { discrete: true },
    );
    // "score" is the calculated value's id and "page" the first page's
    expect(pageIds()).toEqual(["page", "score-2"]);
    expect(questions(exported(editor)).at(-1)?.id).toBe("page-2");

    editor.update(
      () => {
        const title = $getRoot()
          .getChildren()
          .find((node) => $native(node).owner === "score-2")!;

        if ($isElementNode(title)) title.clear().append($createTextNode("Renamed"));
      },
      { discrete: true },
    );
    expect(pageIds()).toEqual(["page", "score-2"]);
  } finally {
    editor.dispose();
  }
});

test("a new page's id, its submitted key too, avoids the form-level keys as well as ids (#42)", () => {
  const pageNamed = (value: AnyFormDefinition, title: string, before?: string) => {
    const editor = setup(value);

    try {
      editor.update(
        () => {
          const nodes = [
              $createWidgetNode("page-break"),
              $createPageTitleNode().append($createTextNode(title)),
            ],
            next = $getRoot()
              .getChildren()
              .find((node) => before && $native(node).page?.id === before);

          if (next) for (const node of nodes) next.insertBefore(node);
          else $getRoot().append(...nodes);
        },
        { discrete: true },
      );

      return exported(editor).steps.map((step) => step.id);
    } finally {
      editor.dispose();
    }
  };

  // The calculated value "score" submits under the key "amount"
  expect(pageNamed(form, "Amount")).toEqual(["page", "amount-2"]);
  // The household page repeats under the key "members"
  expect(pageNamed(nativeDefinition(repeat), "Members", "review-page")).toEqual([
    "requester-page",
    "household-members-page",
    "members-2",
    "review-page",
    "confirmation-page",
  ]);
});

// A page made with "---": a page break and an empty title, with the caret in the title
const dashPage = (editor: ReturnType<typeof setup>) =>
  editor.update(
    () => {
      const title = $createPageTitleNode();
      $getRoot().append($createWidgetNode("page-break"), title);
      title.select();
    },
    { discrete: true },
  );

const $lastTitle = () => $getRoot().getChildren().filter($isPageTitleNode).at(-1)!;

const typeTitle = (editor: ReturnType<typeof setup>, text: string) =>
  editor.update(
    () => {
      $lastTitle().clear().append($createTextNode(text));
      $lastTitle().selectEnd();
    },
    { discrete: true },
  );

// Its own undo step, as an edit after leaving the title is
const editElsewhere = (editor: ReturnType<typeof setup>) =>
  editor.update(() => $getRoot().append($createParagraphNode()).selectEnd(), {
    discrete: true,
    tag: HISTORY_PUSH_TAG,
  });

const pageIds = (editor: ReturnType<typeof setup>) =>
  editor.read(() =>
    $getRoot()
      .getChildren()
      .flatMap((node) =>
        $isPageBreak(node) && $native(node).page ? [$native(node).page!.id] : [],
      ),
  );

test("a page made with --- is named from its title once the author leaves it, then keeps it (#41)", () => {
  const editor = setup();

  try {
    dashPage(editor);
    expect(pageIds(editor)).toEqual(["page-2"]);

    for (const text of ["C", "Contact details"]) typeTitle(editor, text);
    // Still typing it
    expect(pageIds(editor)).toEqual(["page-2"]);

    // The next edit outside the title names the page
    editElsewhere(editor);
    expect(pageIds(editor)).toEqual(["contact-details"]);

    typeTitle(editor, "Your contact details");
    editElsewhere(editor);
    expect(pageIds(editor)).toEqual(["contact-details"]);
  } finally {
    editor.dispose();
  }
});

test("a --- page named from its title, and a new calculated value, avoid the form-level keys (#42)", () => {
  // The household page repeats under the key "members"
  const editor = setup(nativeDefinition(repeat));

  try {
    dashPage(editor);
    typeTitle(editor, "Members");
    editElsewhere(editor);
    expect(pageIds(editor).at(-1)).toBe("members-2");
  } finally {
    editor.dispose();
  }

  // The calculated value "score" submits under the key "calculated", the id a new one starts from
  const keyed = structuredClone(form);
  keyed.calculated![0]!.key = "calculated";
  const calculated = setup(keyed);

  try {
    calculated.update(() => $getRoot().append($createWidgetNode("calculated-fields")), {
      discrete: true,
    });
    // v2 asks every calculated value for its expression (#65)
    calculated.update(
      () => {
        const value = $getRoot().getLastChild()!;
        $setNative(value, { calculated: { ...$native(value).calculated!, expression: 0 } });
      },
      { discrete: true },
    );
    expect(
      nativeBlocks(exported(calculated)).flatMap((block) =>
        block.type === "calculated" ? [[block.id, block.key]] : [],
      ),
    ).toEqual([
      ["score", "calculated"],
      ["calculated-2", undefined],
    ]);
  } finally {
    calculated.dispose();
  }
});

test("a --- page keeps a Page ID set before its title, and is named again after an undo (#41)", async () => {
  const editor = setup(),
    unregister = registerEditorHistory(editor);

  try {
    dashPage(editor);
    editor.update(
      () => $setPageId($getRoot().getChildren().filter($isPageBreak).at(-1)!, "pinned"),
      {
        discrete: true,
      },
    );
    typeTitle(editor, "Contact details");
    editElsewhere(editor);
    expect(pageIds(editor)).toEqual(["pinned"]);

    dashPage(editor);
    typeTitle(editor, "Address");
    editElsewhere(editor);
    expect(pageIds(editor)).toEqual(["pinned", "address"]);

    editor.dispatchCommand(UNDO_COMMAND, undefined);
    await Promise.resolve();
    expect(pageIds(editor)).toEqual(["pinned", "page-2"]);
    editElsewhere(editor);
    expect(pageIds(editor)).toEqual(["pinned", "address"]);
  } finally {
    unregister();
    editor.dispose();
  }
});

test("new repeat pages own local submitted keys and preserve navigation and repeat configuration", () => {
  const editor = setup();

  try {
    editor.update(
      () => {
        $getRoot().append(
          $setSettings($createWidgetNode("page-break"), {
            repeatable: { min: 1, max: 3, addAnotherLabel: "Add member", instanceLabel: "Member" },
            button: "Next member",
            backButton: "Back",
          }),
          $createPageTitleNode().append($createTextNode("Member")),
          $createQuestionNode().append($createTextNode("Name")),
          $createDrawnInput("text"),
        );
      },
      { discrete: true },
    );

    const value = exported(editor),
      page = value.steps.find((step) => step.repeat);

    expect(page).toMatchObject({
      repeat: { min: 1, max: 3, addLabel: "Add member", itemLabel: "Member" },
      navigation: { nextLabel: "Next member", backLabel: "Back" },
    });
    // The repeated page's own key "name" equals its new id, so it is not written (#41)
    expect(questions(value).map((question) => [question.id, question.key])).toEqual([
      ["original", "name"],
      ["name", undefined],
    ]);
  } finally {
    editor.dispose();
  }
});

test("new options allocate stable values and changing presentation updates the same question", () => {
  const value: AnyFormDefinition = structuredClone(form);
  value.steps[0]!.elements.push({
    id: "choice",
    type: "question",
    kind: "choice",
    label: "Choice",
    config: { selection: "single", presentation: "radio" },
    options: [
      { id: "a", label: "Three", value: 3 },
      { id: "b", label: "Zero", value: 0 },
    ],
  });
  const editor = setup(value);

  try {
    // After the last option: the page's calculated value follows its questions (#43)
    editor.update(
      () =>
        $getRoot()
          .getChildren()
          .find((node) => $native(node).option?.id === "b")!
          .insertAfter($createOptionNode("multiple-choice").append($createTextNode("New number"))),
      { discrete: true },
    );
    const before = questions(exported(editor)).at(-1)!;
    expect(before.options?.map((option) => option.value)).toEqual([3, 0, 1]);
    editor.update(
      () =>
        $turnInto(
          $getRoot()
            .getChildren()
            .find((node) => $native(node).option?.id === "a")!,
          "checkboxes",
        ),
      { discrete: true },
    );
    const after = questions(exported(editor)).at(-1)!;
    expect(after).toMatchObject({
      id: "choice",
      config: { selection: "multiple", presentation: "checkboxes" },
    });
    expect(after.options).toEqual(before.options);
  } finally {
    editor.dispose();
  }
});

test("unfinished native logic remains visible and Markdown-saveable while runnable export is blocked", () => {
  const editor = setup();

  try {
    editor.update(() => $getRoot().append($createWidgetNode("conditional-logic")), {
      discrete: true,
    });
    const value = draftExport(editor.getEditorState(), govbbFormEditor, editor);
    expect(value.status).toBe("blocked");
    // Moved: a rule with no action is the contract's logic schema (#65)
    expect(value.diagnostics.some((issue) => issue.code === "schema")).toBe(true);

    const markdown = lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor),
      parsed = formMarkdownToLexical(markdown, govbbFormEditor);

    expect(parsed.diagnostics.filter((issue) => issue.severity === "fatal")).toEqual([]);
    expect(parsed.state).toBeDefined();
    const loaded = createHeadlessEditor(govbbFormEditor, parsed.state!);

    try {
      expect(draftExport(loaded.getEditorState(), govbbFormEditor, loaded).status).toBe("blocked");
    } finally {
      loaded.dispose();
    }
  } finally {
    editor.dispose();
  }
});

test("new decorator questions take readable ids and accordion defaults before Markdown persistence", () => {
  const editor = setup();

  try {
    editor.update(
      () => {
        $getRoot().append(
          $createQuestionNode().append($createTextNode("Office opening hours")),
          ...openingHoursEntry.create(),
        );
        $getRoot().append(
          $createQuestionNode().append($createTextNode("Services offered")),
          ...groupedCheckboxesInsertion.create(),
        );
      },
      { discrete: true },
    );

    const before = exported(editor),
      added = questions(before).slice(-2);

    expect(added.map((question) => [question.id, question.key])).toEqual([
      ["office-opening-hours", undefined],
      ["services-offered", undefined],
    ]);
    expect(added[1]!.options?.map((option) => option.label)).toEqual(["Option 1", "Option 2"]);
    expect(added[1]!.options?.map((option) => option.value)).toEqual(["option-1", "option-2"]);
    expect(added[1]!.config).toMatchObject({
      selection: "multiple",
      presentation: "accordion",
      groups: [{ label: "Category", optionIds: added[1]!.options!.map((option) => option.id) }],
    });
    editor.read(() => {
      for (const node of $getRoot().getChildren())
        if (added.some((question) => question.id === $native(node).question?.id))
          expect($settings(node).fieldId).toBe($native(node).question!.id);
    });

    const source = lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor),
      parsed = formMarkdownToLexical(source, govbbFormEditor);

    expect(parsed.diagnostics.filter((issue) => issue.severity === "fatal")).toEqual([]);
    expect(parsed.state).toBeDefined();
    const loaded = createHeadlessEditor(govbbFormEditor, parsed.state!);

    try {
      expect(exported(loaded)).toEqual(before);
    } finally {
      loaded.dispose();
    }
  } finally {
    editor.dispose();
  }
});
