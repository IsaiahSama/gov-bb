// The legacy-ssb projection, moved out of tests/forms/dynamic-text.test.ts (#432). #40 deletes this file.
import { jsonSetting } from "../helpers/serialized-test-data";
import { conditionalLogic } from "../../src/forms/model/logic";
import { createEditor } from "../helpers/default-form";
import { compileForm } from "../helpers/legacy-ssb";
import { expect, test } from "vitest";
import { $createTextNode, $getRoot } from "lexical";
import { type WordingVariant } from "../../src/forms/model/dynamic-text";
import { $blockId, $setSettings, $settings } from "../../src/forms/canvas/block-state";
import {
  $createFormTitleNode,
  $createPageTitleNode,
  $createQuestionNode,
  $ensureBlockIds,
  $ensureQuestionFields,
  $formBlocks,
  $isInput,
  $questionKey,
  $shareQuestionSettings,
  $updateSettings,
} from "../../src/forms/canvas/form-nodes";
import {
  $createInputNode,
  $createOptionNode,
  $createWidgetNode,
} from "../../src/forms/canvas/answer-nodes";
import { formNodes } from "../helpers/default-form";

import { $migrateLegacyConditions } from "../../src/forms/conditional-logic/logic-migration";
import { logicIssues } from "../../src/forms/formats/legacy-ssb/legacy-ssb-capabilities";

const row = (patch: Partial<WordingVariant> = {}): WordingVariant => ({
  id: "one",
  field: "who",
  operator: "equal",
  value: { option: "myself" },
  text: "Tell us about yourself",
  ...patch,
});

const makeEditor = () =>
  createEditor({
    nodes: formNodes,
    onError: (error) => {
      throw error;
    },
  });

function setup(migrate = false) {
  const editor = makeEditor();

  let field = "",
    option = "",
    page = "",
    question = "";

  editor.update(
    () => {
      const input = $createOptionNode("multiple-choice").append($createTextNode("Myself"));
      const head = $createPageTitleNode().append($createTextNode("Tell us about the person"));
      const label = $createQuestionNode().append($createTextNode("Their name"));
      $getRoot().append(
        $createFormTitleNode().append($createTextNode("Apply")),
        $createPageTitleNode(),
        $createQuestionNode().append($createTextNode("Application for")),
        input,
        $createOptionNode("multiple-choice").append($createTextNode("Someone else")),
        $createWidgetNode("page-break"),
        head,
        label,
        $createInputNode(),
      );
      $ensureBlockIds($getRoot());
      $ensureQuestionFields($getRoot());
      $shareQuestionSettings($getRoot());
      field = $questionKey(input);
      option = $blockId(input);
      page = head.getKey();
      question = label.getKey();
      const variants = jsonSetting([row({ field, value: { option } })]);
      $setSettings(head, { conditionalTitle: variants });
      $updateSettings(label, { conditionalLabel: variants });

      if (migrate) $migrateLegacyConditions();
    },
    { discrete: true },
  );

  return { editor, field, option, page, question };
}

test("compiler keeps static fallback and one field identity while resolving migrated wording rules", () => {
  const { editor } = setup(true);
  const form = compileForm(editor.getEditorState());
  expect(form.pages[1]?.title).toBe("Tell us about the person");
  expect(form.pages[1]?.conditionalTitle?.[0]).toMatchObject({
    targetFieldId: "application-for",
    value: "myself",
    title: "Tell us about yourself",
  });
  const question = form.pages[1]!.blocks.find((block) => block.type === "question")!;
  expect(question.title).toBe("Their name");
  expect(question.conditionalLabel?.[0]).toMatchObject({
    label: "Tell us about yourself",
  });
  expect(question.settings.conditionalLabel).toBeUndefined();
  expect(form.dynamicTextIssues).toBeUndefined();
  expect(form.pages[1]!.blocks).toHaveLength(1);
});

test("deleting a source keeps repairable logic conditions and surfaces a reference issue", () => {
  const { editor, field } = setup(true);
  editor.update(
    () =>
      $formBlocks()
        .filter((node) => $isInput(node) && $questionKey(node) === field)
        .forEach((node) => node.remove()),
    { discrete: true },
  );
  const form = compileForm(editor.getEditorState());
  expect(logicIssues(form).filter((issue) => issue.code === "missing-reference")).toHaveLength(2);
  editor.getEditorState().read(
    () => {
      const conditions = $formBlocks().flatMap((node) =>
        Array.isArray($settings(node).conditionals)
          ? conditionalLogic($settings(node)).conditionals.flatMap((condition) =>
              condition.type === "SINGLE" ? [condition] : [],
            )
          : [],
      );

      expect(conditions.map((condition) => condition.field)).toEqual([field, field]);
    },
    { editor: editor },
  );
});
