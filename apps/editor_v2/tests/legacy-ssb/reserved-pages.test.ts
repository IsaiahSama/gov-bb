// The legacy-ssb projection, moved out of tests/forms/reserved-pages.test.ts (#432). #40 deletes this file.
import { createEditor } from "../helpers/default-form";
import { LinkNode } from "@lexical/link";
import { $createHeadingNode, HeadingNode } from "@lexical/rich-text";
import { $legacyDeclarationPage, compileForm, preflight } from "../helpers/legacy-ssb";
import { expect, test } from "vitest";
import { $createParagraphNode, $createTextNode, $getRoot, type LexicalNode } from "lexical";
import { pageEntries } from "../../src/forms/form-pages/form-page-insertion";
import { MentionNode } from "../../src/forms/mentions/mention-node";
import {
  $createFormTitleNode,
  $createQuestionNode,
  $ensureBlockIds,
  $ensureQuestionFields,
  $shareQuestionSettings,
} from "../../src/forms/canvas/form-nodes";
import {
  $createInputNode,
  $createOptionNode,
  $createWidgetNode,
} from "../../src/forms/canvas/answer-nodes";
import { $setSettings } from "../../src/forms/canvas/block-state";
import { formNodes } from "../helpers/default-form";

const newEditor = () =>
  createEditor({
    nodes: [...formNodes, HeadingNode, LinkNode, MentionNode],
    onError: (e) => {
      throw e;
    },
  });

const $settle = () => {
  $ensureBlockIds($getRoot());
  $shareQuestionSettings($getRoot());
  $ensureQuestionFields($getRoot());
};

const run = (editor: ReturnType<typeof newEditor>, fn: () => void) =>
  editor.update(
    () => {
      fn();
      $settle();
    },
    { discrete: true },
  );

const entry = (id: string) => pageEntries.find((entry) => entry.id === id)!;

const $checkAnswers = () => entry("CHECK_ANSWERS_PAGE").create()[0]!;

const $confirmation = () => $setSettings($createWidgetNode("page-break"), { confirmation: true });

const $checkbox = () =>
  $setSettings($createOptionNode("checkboxes"), { required: true }).append(
    $createTextNode("I confirm"),
  );

test("preflight requires a declaration and confirmation even when no special pages exist", () => {
  const editor = newEditor();
  run(editor, () => $getRoot().append($createFormTitleNode(), $createInputNode()));
  const issues = preflight(compileForm(editor.getEditorState()));
  expect(issues.map(({ code }) => code).sort()).toEqual(["no-confirmation", "no-declaration"]);
  expect(issues.find(({ code }) => code === "no-confirmation")?.message).toBe(
    "Add a confirmation page: SSB ends every form with one",
  );
  expect(issues.find(({ code }) => code === "no-declaration")?.message).toBe(
    "Add a declaration page before the confirmation page",
  );
});

test("preflight rejects any authored check-answers block", () => {
  const editor = newEditor();
  run(editor, () =>
    $getRoot().append(
      $createFormTitleNode(),
      $checkAnswers(),
      $createParagraphNode(),
      ...$legacyDeclarationPage(),
      $confirmation(),
    ),
  );
  expect(preflight(compileForm(editor.getEditorState())).map(({ code }) => code)).toEqual([
    "check-answers-content",
  ]);
});

test("preflight accepts a required declaration checkbox with optional hint paragraphs and rejects invalid content", () => {
  const cases: [string, () => LexicalNode[], boolean][] = [
    ["title and checkbox", () => [$createQuestionNode(), $checkbox()], true],
    [
      "hint paragraphs",
      () => [
        $createQuestionNode(),
        $createParagraphNode(),
        $createParagraphNode().append($createTextNode("Read before submitting")),
        $checkbox(),
      ],
      true,
    ],
    ["no question", () => [], false],
    ["no title", () => [$checkbox()], false],
    [
      "not required",
      () => [$createQuestionNode(), $setSettings($checkbox(), { required: false })],
      false,
    ],
    [
      "radio",
      () => [
        $createQuestionNode(),
        $setSettings($createOptionNode("multiple-choice"), { required: true }),
      ],
      false,
    ],
    ["two checkboxes", () => [$createQuestionNode(), $checkbox(), $checkbox()], false],
    ["heading hint", () => [$createQuestionNode(), $createHeadingNode("h2"), $checkbox()], false],
    ["extra text", () => [$createQuestionNode(), $checkbox(), $createParagraphNode()], false],
    [
      "extra logic",
      () => [$createQuestionNode(), $checkbox(), $createWidgetNode("conditional-logic")],
      false,
    ],
    [
      "extra question",
      () => [$createQuestionNode(), $checkbox(), $createQuestionNode(), $createInputNode()],
      false,
    ],
  ];

  for (const [name, $content, valid] of cases) {
    const editor = newEditor();
    run(editor, () =>
      $getRoot().append(
        $createFormTitleNode(),
        $setSettings($createWidgetNode("page-break"), {
          pageType: "declaration",
        }),
        ...$content(),
        $confirmation(),
      ),
    );
    const issues = preflight(compileForm(editor.getEditorState()));
    expect(
      issues.some(({ code }) => code === "declaration-content"),
      name,
    ).toBe(!valid);

    if (valid) expect(issues, name).toEqual([]);
  }
});

test("preflight checks the final page order with optional check answers and flags duplicate special pages", () => {
  const cases: [string[], boolean][] = [
    [["check-answers", "declaration", "confirmation"], true],
    [["declaration", "confirmation"], true],
    [["declaration", "check-answers", "confirmation"], false],
    [["check-answers", "questions", "declaration", "confirmation"], false],
    [["declaration", "questions", "confirmation"], false],
    [["declaration", "confirmation", "questions"], false],
  ];

  for (const [types, valid] of cases) {
    const editor = newEditor();
    run(editor, () => {
      $getRoot().append($createFormTitleNode());

      for (const type of types)
        $getRoot().append(
          ...(type === "declaration"
            ? $legacyDeclarationPage()
            : [
                type === "check-answers"
                  ? $checkAnswers()
                  : type === "confirmation"
                    ? $confirmation()
                    : $createWidgetNode("page-break"),
              ]),
        );
    });
    const issues = preflight(compileForm(editor.getEditorState()));
    expect(
      issues.some(({ code }) => code === "page-order"),
      types.join(", "),
    ).toBe(!valid);

    if (valid) expect(issues).toEqual([]);
  }

  for (const id of ["CHECK_ANSWERS_PAGE", "DECLARATION_PAGE"]) {
    const editor = newEditor();
    run(editor, () =>
      $getRoot().append(
        $createFormTitleNode(),
        ...(id === "DECLARATION_PAGE" ? $legacyDeclarationPage() : entry(id).create()),
        $checkAnswers(),
        ...$legacyDeclarationPage(),
        $confirmation(),
      ),
    );
    expect(
      preflight(compileForm(editor.getEditorState())).some(
        ({ code }) => code === "duplicate-page-type",
      ),
      id,
    ).toBe(true);
  }
});
