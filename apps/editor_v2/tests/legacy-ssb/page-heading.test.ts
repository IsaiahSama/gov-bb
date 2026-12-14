// The legacy-ssb projection, moved out of tests/forms/page-heading.test.ts (#432). #40 deletes this file.
import { createEditor } from "../helpers/default-form";
import { LinkNode } from "@lexical/link";
import { HeadingNode } from "@lexical/rich-text";
import { compileForm } from "../helpers/legacy-ssb";
import { expect, test } from "vitest";
import { $createTextNode, $getRoot } from "lexical";
import { MentionNode } from "../../src/forms/mentions/mention-node";
import { $normalizeDepths } from "../../src/forms/canvas/nesting";
import {
  $createFormTitleNode,
  $createQuestionNode,
  $ensureBlockIds,
  $ensureQuestionFields,
  $normalizePages,
  $shareQuestionSettings,
} from "../../src/forms/canvas/form-nodes";
import { $createInputNode, $createWidgetNode } from "../../src/forms/canvas/answer-nodes";
import { $setSettings } from "../../src/forms/canvas/block-state";
import { formNodes } from "../helpers/default-form";
import { $normalizePageHeads } from "../../src/forms/form-pages/form-page-headings";

const newEditor = () =>
  createEditor({
    nodes: [...formNodes, HeadingNode, LinkNode, MentionNode],
    onError: (error) => {
      throw error;
    },
  });

const $settle = () => {
  const root = $getRoot();
  $normalizePageHeads(root);
  $normalizeDepths(root);
  $shareQuestionSettings(root);
  $ensureBlockIds(root);
  $ensureQuestionFields(root);
  $normalizePages(root);
};

const run = (editor: ReturnType<typeof newEditor>, fn: () => void, settle = true) =>
  editor.update(
    () => {
      fn();

      if (settle) $settle();
    },
    { discrete: true },
  );

const text = (value: string) => $createTextNode(value);

test("Hide label compiles only for titled fields that support it", () => {
  const editor = newEditor();
  run(editor, () =>
    $getRoot().append(
      $createFormTitleNode(),
      $createQuestionNode().append(text("Name")),
      $setSettings($createInputNode(), { hideLabel: true }),
      $createQuestionNode().append(text("Evidence")),
      $setSettings($createWidgetNode("file-upload"), { hideLabel: true }),
      $setSettings($createInputNode(), { hideLabel: true }),
    ),
  );

  const questions = compileForm(editor.getEditorState()).pages[0]!.blocks.filter(
    (block) => block.type === "question",
  );

  expect(questions.map((question) => question.settings.hideLabel)).toEqual([
    true,
    undefined,
    undefined,
  ]);
});
