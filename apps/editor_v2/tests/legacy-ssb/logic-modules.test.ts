// The legacy-ssb projection, moved out of tests/forms/logic-modules.test.ts (#432). #40 deletes this file.
import { jsonSetting } from "../helpers/serialized-test-data";
import { expect, test } from "vitest";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $setState,
  type LexicalNode,
} from "lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { defineFormEditor } from "../../src/forms/definition";
import { govbbFormEditor, govbbFormModules } from "../../src/presets/govbb-form";
import { createFormRuntime } from "../../src/forms/canvas/form-runtime";
import { createFormDraftCodec } from "../helpers/default-form";
import { lexicalToLegacySsb } from "../../src/converters/lexical-to-legacy-ssb";
import {
  $blockId,
  $blockKind,
  $createFormTitleNode,
  $createInputNode,
  $createPageTitleNode,
  $createQuestionNode,
  $createWidgetNode,
  $ensureBlockIds,
  $ensureQuestionFields,
  $questionKey,
  $setSettings,
  $settings,
} from "../../src/forms/canvas/form-nodes";
import { $createMentionNode, defaultState } from "../../src/forms/mentions/mention-node";
import { conditionalLogic } from "../../src/forms/model/logic";

const runtime = createFormRuntime(govbbFormEditor),
  codec = createFormDraftCodec(runtime);

function fixture() {
  const editor = createHeadlessEditor(govbbFormEditor, undefined, {
    prepare: false,
  });

  let page!: LexicalNode, rule!: LexicalNode;
  editor.update(
    () => {
      const input = $createInputNode();
      page = $setSettings($createWidgetNode("page-break"), { folded: true });

      const calculated = $setSettings($createWidgetNode("calculated-fields"), {
        calculatedFields: [{ id: "score", name: "Score", type: "NUMBER", value: 0 }],
      });

      rule = $createWidgetNode("conditional-logic");
      $getRoot().append(
        $setSettings($createFormTitleNode().append($createTextNode("Application")), {
          logicVersion: 2,
        }),
        $createPageTitleNode().append($createTextNode("About you")),
        $createQuestionNode().append($createTextNode("Name")),
        input,
        page,
        $createPageTitleNode().append($createTextNode("Review")),
        calculated,
        rule,
        $createParagraphNode().append(
          $setState(
            $createMentionNode("missing-answer", "Removed answer"),
            defaultState,
            "No answer yet",
          ),
        ),
      );
      $ensureBlockIds($getRoot());
      $ensureQuestionFields($getRoot());

      const field = $questionKey(input),
        score = `${$blockId(calculated)}:score`;

      $setSettings(rule, {
        logicalOperator: "AND",
        conditionals: [
          {
            id: "condition",
            type: "SINGLE",
            field,
            comparison: "IS_NOT_EMPTY",
            value: "retained literal",
          },
        ],
        actions: [
          {
            id: "calculate",
            type: "CALCULATE",
            calculate: {
              field: score,
              operator: "FORMULA",
              expression: "1 + 2",
              value: { field },
            },
            changeLabel: { target: field, text: "Inactive replacement" },
            jumpToPage: "missing-page",
          },
        ],
      });
      govbbFormEditor.$normalizeInitial();
    },
    { discrete: true },
  );

  return { editor, page, rule };
}

test("an absent calculation capability keeps active and inactive payloads saveable and diagnoses only the active action", () => {
  const { editor, rule } = fixture();

  try {
    editor.update(
      () => {
        $getRoot()
          .getChildren()
          .find((node) => $blockKind(node) === "calculated-fields")!
          .remove();
        const active = conditionalLogic($settings(rule)).actions[0]!;
        $setSettings(rule, {
          actions: jsonSetting([
            active,
            { ...active, id: "inactive-calculation", type: "CHANGE_LABEL" },
          ]),
        });
      },
      { discrete: true },
    );
    const source = codec.encode(editor.getEditorState().toJSON());

    const definition = defineFormEditor({
      modules: govbbFormModules.filter((module) => module.key !== "form-calculations"),
    });

    const withoutCalculations = createFormDraftCodec(createFormRuntime(definition));
    const prepared = withoutCalculations.prepare(source);
    expect(withoutCalculations.encode(prepared.state)).toBe(source);

    const restored = createHeadlessEditor(definition, prepared.state, {
      prepare: false,
    });

    try {
      const output = lexicalToLegacySsb(restored.getEditorState(), definition, restored);

      const rules = output
        .schema!.pages.flatMap((page) => page.blocks)
        .filter((block) => block.type === "logic");

      expect(rules).toHaveLength(1);
      expect(
        rules[0]!.actions.map((action) => [
          action.type,
          action.calculate?.expression,
          action.changeLabel?.text,
          action.jumpToPage,
        ]),
      ).toEqual([
        ["CALCULATE", "1 + 2", "Inactive replacement", "missing-page"],
        ["CHANGE_LABEL", "1 + 2", "Inactive replacement", "missing-page"],
      ]);
      expect(
        output.diagnostics.filter((issue) => issue.code === "unavailable-logic-action"),
      ).toEqual([
        {
          code: "unavailable-logic-action",
          where: rules[0]!.id,
          message:
            "The calculate action is unavailable in this editor. Its saved settings are retained.",
        },
      ]);
      expect(definition.logicActions.some((action) => action.type === "CALCULATE")).toBe(false);
    } finally {
      restored.dispose();
    }
  } finally {
    editor.dispose();
  }
});
