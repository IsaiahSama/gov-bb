import { createEditor } from "../helpers/default-form";
import { LinkNode } from "@lexical/link";
import { HeadingNode } from "@lexical/rich-text";
import { expect, test } from "vitest";
import { $createTextNode, $getRoot } from "lexical";
import { $migrateLegacyConditions } from "../../src/forms/conditional-logic/logic-migration";
import { MentionNode } from "../../src/forms/mentions/mention-node";
import { $blockId, $setDepth, $setSettings, $settings } from "../../src/forms/canvas/block-state";
import {
  $blockKind,
  $createFormTitleNode,
  $createPageTitleNode,
  $createQuestionNode,
  $ensureBlockIds,
  $ensureQuestionFields,
  $formBlocks,
  $isInput,
  $questionKey,
  $shareQuestionSettings,
} from "../../src/forms/canvas/form-nodes";
import {
  $createInputNode,
  $createOptionNode,
  $isWidgetNode,
} from "../../src/forms/canvas/answer-nodes";
import { formNodes } from "../helpers/default-form";

const makeEditor = () =>
  createEditor({
    nodes: [...formNodes, HeadingNode, LinkNode, MentionNode],
    onError: (error) => {
      throw error;
    },
  });

const settle = () => {
  $ensureBlockIds($getRoot());
  $shareQuestionSettings($getRoot());
  $ensureQuestionFields($getRoot());
};

function legacy() {
  const editor = makeEditor();

  let source = "",
    yesId = "",
    noId = "",
    target = "";

  editor.update(
    () => {
      const yes = $createOptionNode("multiple-choice").append($createTextNode("Yes"));
      const no = $createOptionNode("multiple-choice").append($createTextNode("No"));
      const input = $setDepth($createInputNode(), 1);
      $getRoot().append(
        $createFormTitleNode().append($createTextNode("Application")),
        $createPageTitleNode().append($createTextNode("About you")),
        $createQuestionNode().append($createTextNode("Need help?")),
        yes,
        $setDepth($createQuestionNode().append($createTextNode("Details")), 1),
        input,
        no,
      );
      settle();
      source = $questionKey(yes);
      yesId = $blockId(yes);
      noId = $blockId(no);
      target = $questionKey(input);
    },
    { discrete: true },
  );

  return { editor, source, yesId, noId, target };
}

test("legacy follow-ups and ordered wording become visible rules with a Hidden baseline", () => {
  const { editor, source, yesId, noId, target } = legacy();
  editor.update(
    () => {
      const input = $formBlocks().find((node) => $isInput(node) && $questionKey(node) === target)!;
      $setSettings(input, {
        conditionalLabel: [
          {
            id: "one",
            field: source,
            operator: "equal",
            value: { option: yesId },
            text: "Tell us what help you need",
          },
          {
            id: "two",
            field: source,
            operator: "equal",
            value: { option: noId },
            text: "Anything else?",
          },
        ],
      });
      $migrateLegacyConditions();
      expect($settings($getRoot().getFirstChild()!).logicVersion).toBe(2);
      expect($settings(input).conditionalLabel).toBeUndefined();
      expect($settings(input).hidden).toBe(true);
      expect(
        $formBlocks().filter(
          (node) => $isWidgetNode(node) && $blockKind(node) === "conditional-logic",
        ),
      ).toHaveLength(3);
    },
    { discrete: true },
  );
});

test("version 2 indentation never invents conditions; deleting migrated logic survives another migration call", () => {
  const { editor, target } = legacy();
  editor.update(
    () => {
      $migrateLegacyConditions();
      $formBlocks()
        .filter((node) => $isWidgetNode(node) && $blockKind(node) === "conditional-logic")
        .forEach((node) => node.remove());
      $migrateLegacyConditions();
      expect(
        $formBlocks().filter(
          (node) => $isWidgetNode(node) && $blockKind(node) === "conditional-logic",
        ),
      ).toHaveLength(0);
      const input = $formBlocks().find((node) => $isInput(node) && $questionKey(node) === target)!;
      expect($settings(input).hidden).toBe(true);
    },
    { discrete: true },
  );
});

test("malformed legacy wording fails before consuming settings or creating partial rules", () => {
  const { editor, source, target } = legacy();
  editor.update(
    () => {
      const input = $formBlocks().find((node) => $isInput(node) && $questionKey(node) === target)!;

      const raw = [
        { id: "unknown", field: source, operator: "unrecognized", value: "yes", text: "Keep me" },
      ];

      $setSettings(input, { conditionalLabel: raw });
      expect(() => $migrateLegacyConditions()).toThrow("unsupported operator");
      expect($settings(input).conditionalLabel).toEqual(raw);
      expect($settings(input).hidden).toBeUndefined();
      expect($settings($getRoot().getFirstChild()!).logicVersion).toBeUndefined();
    },
    { discrete: true },
  );
});

test("unknown option-wrapper data is preserved by refusing lossy migration", () => {
  const { editor, source, yesId, target } = legacy();
  editor.update(
    () => {
      const input = $formBlocks().find((node) => $isInput(node) && $questionKey(node) === target)!;

      const raw = [
        {
          id: "row",
          field: source,
          operator: "equal",
          value: { option: yesId, future: "keep" },
          text: "Replacement",
        },
      ];

      $setSettings(input, { conditionalLabel: raw });
      expect(() => $migrateLegacyConditions()).toThrow("unsupported comparison value");
      expect($settings(input).conditionalLabel).toEqual(raw);
    },
    { discrete: true },
  );
});
