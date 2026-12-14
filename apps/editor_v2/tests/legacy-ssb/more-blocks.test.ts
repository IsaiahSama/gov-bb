// The legacy-ssb projection, moved out of tests/forms/more-blocks.test.ts (#432). #40 deletes this file.
import { createEditor } from "../helpers/default-form";
import { compileForm, preflight } from "../helpers/legacy-ssb";
import { expect, test } from "vitest";
import { HeadingNode } from "@lexical/rich-text";
import { $getRoot } from "lexical";
import { newGroup } from "../../src/forms/fields/grouped-checkboxes-groups";
import {
  $createFormTitleNode,
  $ensureBlockIds,
  $ensureQuestionFields,
  $shareQuestionSettings,
} from "../../src/forms/canvas/form-nodes";
import { $createWidgetNode } from "../../src/forms/canvas/answer-nodes";
import { $setSettings } from "../../src/forms/canvas/block-state";
import { formNodes } from "../helpers/default-form";

const makeEditor = () =>
  createEditor({
    nodes: [...formNodes, HeadingNode],
    onError: (error) => {
      throw error;
    },
  });

const run = (editor: ReturnType<typeof makeEditor>, fn: () => void) =>
  editor.update(
    () => {
      fn();
      $ensureBlockIds($getRoot());
      $ensureQuestionFields($getRoot());
      $shareQuestionSettings($getRoot());
    },
    { discrete: true },
  );

test("preflight reports pinned value collisions, malformed groups and unsupported repeating answers", () => {
  const editor = makeEditor();
  run(editor, () => {
    const group = newGroup();
    group.options.forEach((option) => (option.optionValue = "same"));
    $getRoot().append(
      $createFormTitleNode(),
      $setSettings($createWidgetNode("checkbox-accordion"), {
        groups: [group],
        fieldArray: { min: 1, max: 2 },
      }),
      $setSettings($createWidgetNode("checkbox-accordion"), {
        groups: [{ invalid: true }],
      }),
    );
  });
  const issues = preflight(compileForm(editor.getEditorState()));
  expect(issues.some((issue) => issue.code === "option-value")).toBe(true);
  expect(issues.some((issue) => issue.code === "choice-group")).toBe(true);
  expect(issues.some((issue) => issue.code === "field-array-kind")).toBe(true);
});
