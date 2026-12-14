import { createEditor } from "../helpers/default-form";
import { LinkNode } from "@lexical/link";
import { HeadingNode } from "@lexical/rich-text";
import { expect, test } from "vitest";
import { $createTextNode, $getRoot } from "lexical";
import { MentionNode } from "../../src/forms/mentions/mention-node";
import {
  $blockGroup,
  $blockKind,
  $createFormTitleNode,
  $createPageTitleNode,
  $createQuestionNode,
  $ensureBlockIds,
  $ensureQuestionFields,
  $formBlocks,
  $isInput,
  $isPageTitleNode,
  $isQuestionNode,
  $questionKey,
} from "../../src/forms/canvas/form-nodes";
import {
  $createInputNode,
  $createWidgetNode,
  $isOptionNode,
} from "../../src/forms/canvas/answer-nodes";
import { $setSettings, $settings } from "../../src/forms/canvas/block-state";
import { $ssbIds } from "../../src/forms/canvas/readable-ids";
import { conditionalLogic } from "../../src/forms/model/logic";
import { formNodes } from "../helpers/default-form";
import { newGroup } from "../../src/forms/fields/grouped-checkboxes-groups";
import { fromEditor, readMarkdown, toEditor, writeMarkdown } from "../helpers/default-form";
import { prepareSource } from "../helpers/default-form";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import type { v2 } from "@govtech-bb/form-types";

const makeEditor = () =>
  createEditor({
    nodes: [...formNodes, HeadingNode, LinkNode, MentionNode],
    onError: (error) => {
      throw error;
    },
  });

/** The canvas's questions, with their options' submitted values, and its logic blocks. */
const canvas = (editor: ReturnType<typeof makeEditor>) =>
  editor.read(() => {
    const ids = $ssbIds(),
      seen = new Set<string>(),
      blocks = $formBlocks();

    const questions = blocks.filter($isInput).flatMap((input) => {
      const id = $questionKey(input);

      if (seen.has(id)) return [];
      seen.add(id);
      const group = $blockGroup(input);

      return [
        {
          id,
          kind: $blockKind(input),
          fieldId: ids.fields.get(id)?.id,
          title: group.find($isQuestionNode)?.getTextContent() ?? "",
          settings: $settings(input),
          options: group.filter($isOptionNode).map((option) => ({
            label: option.getTextContent(),
            value: ids.options.get(option.getKey())?.id,
          })),
        },
      ];
    });

    const logic = blocks
      .filter((block) => $blockKind(block) === "conditional-logic")
      .map((block) => conditionalLogic($settings(block)));

    return { questions, logic };
  });

test("canonical markdown keeps new field settings, grouped option references, conditional labels and age rules together", () => {
  const editor = makeEditor();
  editor.update(
    () => {
      const group = newGroup();
      group.label = "Business types";
      group.higherRisk = true;
      group.options[0]!.label = "Food";
      group.options[0]!.optionValue = "food-business";

      const choices = $setSettings($createWidgetNode("checkbox-accordion"), {
        groups: [group],
        required: true,
      });

      const date = $createInputNode("date");
      const time = $setSettings($createInputNode("time"), { step: 90, isDisabled: true });
      const title = $createQuestionNode().append($createTextNode("Closing time"));
      const logic = $createWidgetNode("conditional-logic");
      $getRoot().append(
        $setSettings($createFormTitleNode().append($createTextNode("Business application")), {
          logicVersion: 2,
        }),
        $createPageTitleNode().append($createTextNode("Business details")),
        $createQuestionNode().append($createTextNode("Business types")),
        choices,
        $createQuestionNode().append($createTextNode("Date of birth")),
        date,
        title,
        time,
        logic,
      );
      $ensureBlockIds($getRoot());
      $ensureQuestionFields($getRoot());
      $getRoot().append(
        $setSettings($createWidgetNode("conditional-logic"), {
          logicalOperator: "AND",
          conditionals: [
            {
              id: "wording",
              type: "SINGLE",
              field: $questionKey(choices),
              comparison: "CONTAINS",
              value: group.options[0]!.id,
            },
          ],
          actions: [
            {
              id: "change-label",
              type: "CHANGE_LABEL",
              changeLabel: { target: $questionKey(time), text: "Kitchen closing time" },
            },
          ],
        }),
      );
      $ensureBlockIds($getRoot());
      $setSettings(logic, {
        conditionals: [
          {
            id: "age",
            type: "SINGLE",
            field: $questionKey(date),
            comparison: "GREATER_OR_EQUAL_THAN",
            transform: "yearsSince",
            value: 18,
          },
        ],
        actions: [{ id: "require", type: "REQUIRE_ANSWER", requireAnswer: $questionKey(time) }],
      });
    },
    { discrete: true },
  );
  const before = canvas(editor);
  const source = writeMarkdown(fromEditor(editor.getEditorState().toJSON()));
  const parsed = readMarkdown(source);
  expect(parsed.diagnostics.filter((issue) => issue.severity === "fatal")).toEqual([]);
  const hydrated = makeEditor();
  hydrated.setEditorState(hydrated.parseEditorState(toEditor(parsed.document!)));
  const after = canvas(hydrated);
  const [choices, date, time] = after.questions;
  expect(after.questions.map((field) => field.kind)).toEqual([
    "checkbox-accordion",
    "date",
    "time",
  ]);
  expect(choices!.settings.groups).toEqual(before.questions[0]!.settings.groups);
  expect(choices!.settings.groups).toMatchObject([
    {
      higherRisk: true,
      options: [{ label: "Food", optionValue: "food-business" }, { label: "Option 2" }],
    },
  ]);
  expect(time!.settings.step).toBe(90);
  expect(time!.settings.isDisabled).toBe(true);
  const wording = after.logic.find((rule) => rule.actions[0]!.type === "CHANGE_LABEL")!;
  expect(wording.actions[0]!.changeLabel).toEqual({
    target: time!.id,
    text: "Kitchen closing time",
  });
  expect(wording.conditionals[0]).toMatchObject({
    field: choices!.id,
    comparison: "CONTAINS",
  });
  const age = after.logic.find((rule) => rule.actions[0]!.type === "REQUIRE_ANSWER")!;
  expect(age.conditionals[0]).toMatchObject({
    field: date!.id,
    transform: "yearsSince",
    value: 18,
  });
  expect(age.actions[0]!.requireAnswer).toBe(time!.id);
  expect(writeMarkdown(fromEditor(hydrated.getEditorState().toJSON()))).toBe(source);
});

test("version 1 followups and wording migrate once; deleting the new rules survives reload", () => {
  const source =
    '---\nformat: govbb-form\nformatVersion: 1\ntitle: Business\n---\n\n# Type\n\n::multiple-choice[Application type]{#type}\n- :option[Business]{#business optionValue="business"}\n\n  ::text[Trading name]{#trading-name}\n\n- Person\n\n---\n\n# Details\n::page{#details}\n\n::text[Name]{#name}\n';

  const legacy = readMarkdown(source).document!;
  const question = legacy.pages[0]!.blocks[0]!;

  if (question.type !== "question") throw Error("Expected choice question");
  question.settings.conditionalLabel = [
    {
      id: "wording",
      field: "type",
      operator: "equal",
      value: "business",
      text: "Business application type",
    },
  ];
  legacy.pages[1]!.titleNode = {
    settings: {
      conditionalTitle: [
        {
          id: "page-wording",
          field: "type",
          operator: "equal",
          value: { option: "business" },
          text: "Business details",
        },
      ],
    },
  };
  const prepared = prepareSource(writeMarkdown(legacy));
  expect(prepared.migrated).toBe(true);
  const migrated = readMarkdown(prepared.source).document!;
  expect(migrated.formatVersion).toBe(2);
  expect(prepared.source).not.toContain('"conditionalLabel"');
  expect(prepared.source).not.toContain('"conditionalTitle"');
  const loaded = makeEditor();
  loaded.setEditorState(loaded.parseEditorState(prepared.state));
  const { questions, logic } = canvas(loaded);
  const [type, trading] = questions;
  const actions = logic.flatMap((rule) => rule.actions);
  expect(logic).toHaveLength(3);
  expect(actions.map((action) => action.type).sort()).toEqual([
    "CHANGE_LABEL",
    "CHANGE_PAGE_TITLE",
    "SHOW_BLOCKS",
  ]);
  expect(type!.title).toBe("Application type");
  expect(actions.find((action) => action.type === "CHANGE_LABEL")?.changeLabel).toEqual({
    target: type!.id,
    text: "Business application type",
  });
  expect(
    actions.find((action) => action.type === "CHANGE_PAGE_TITLE")?.changePageTitle,
  ).toMatchObject({ text: "Business details" });
  expect(trading!.title).toBe("Trading name");
  expect(actions.find((action) => action.type === "SHOW_BLOCKS")?.showBlocks).toContain(
    trading!.id,
  );
  expect(
    new Set(
      logic.flatMap((rule) =>
        rule.conditionals.map((row) => ("field" in row ? row.field : undefined)),
      ),
    ),
  ).toEqual(new Set([type!.id]));
  expect(prepareSource(prepared.source).source).toBe(prepared.source);

  for (const page of migrated.pages)
    page.blocks = page.blocks.filter((block) => block.type !== "content" || block.kind !== "logic");
  const withoutRules = prepareSource(writeMarkdown(migrated));
  expect(withoutRules.migrated).toBeUndefined();
  expect(withoutRules.source).not.toContain(":::logic");
  expect(prepareSource(withoutRules.source).source).toBe(withoutRules.source);
  const noRules = makeEditor();
  noRules.setEditorState(noRules.parseEditorState(withoutRules.state));
  const after = canvas(noRules);
  expect(after.logic).toHaveLength(0);
  expect(after.questions[1]).toMatchObject({
    title: "Trading name",
    settings: { hidden: true },
  });
  expect(
    noRules.read(() =>
      $formBlocks()
        .filter($isPageTitleNode)
        .map((title) => $settings(title).conditionalTitle),
    ),
  ).toEqual([undefined, undefined]);
});

test("both source versions expand Team shorthand from frozen defaults despite registry changes", () => {
  // SAFETY: Country is a choice component, so it has options.
  const preset = REGISTRY_COMPONENTS_V2["components/country"] as {
    options: v2.Option[];
    label: string;
  };

  const original = { options: preset.options, label: preset.label };

  try {
    preset.options = [
      { id: "new-registry-option", label: "New registry option", value: "new-value" },
    ];
    preset.label = "New country";

    for (const version of [1, 2]) {
      const prepared = prepareSource(
        `---\nformat: govbb-form\nformatVersion: ${version}\ntitle: Test\n---\n\n# Details\n\n::dropdown[Country]{#country preset="country"}\n`,
      );

      const editor = makeEditor();
      editor.setEditorState(editor.parseEditorState(prepared.state));

      const field = canvas(editor).questions[0]!;

      expect(field.fieldId).toBe("country");
      expect(
        field.options.find((option) => option.label === "Democratic Republic of the Congo")?.value,
      ).toBe("dr-congo");
      expect(field.options.some((option) => option.label === "New registry option")).toBe(false);
      expect(prepareSource(prepared.source).source).toBe(prepared.source);
    }
  } finally {
    Object.assign(preset, original);
  }
});

test("Team shorthand keeps edited labels and explicit removal of inherited snapshot defaults", () => {
  const base =
    '---\nformat: govbb-form\nformatVersion: 1\ntitle: Test\n---\n\n# Details\n\n::text[National Identification (ID) number]{#identity preset="national-id-number"}\n';

  const document = readMarkdown(base).document!;
  const question = document.pages[0]!.blocks[0]!;

  if (question.type !== "question") throw Error("Expected question");
  delete question.settings.sourceFieldId;
  delete question.settings.sourceLabel;
  const source = writeMarkdown(document);
  expect(source).toContain('"removeSettings"');
  const prepared = prepareSource(source);
  const editor = makeEditor();
  editor.setEditorState(editor.parseEditorState(prepared.state));

  const field = canvas(editor).questions[0]!;

  expect(field.fieldId).toBe("identity");
  expect(field.title).toBe("National Identification (ID) number");
  expect(field.settings.sourceFieldId).toBeUndefined();
  expect(field.settings.sourceLabel).toBeUndefined();
  expect(prepareSource(prepared.source).source).toBe(prepared.source);

  const renamed = prepareSource(
    base.replace("[National Identification (ID) number]", "[Your identification number]"),
  );

  const renamedEditor = makeEditor();
  renamedEditor.setEditorState(renamedEditor.parseEditorState(renamed.state));
  expect(canvas(renamedEditor).questions[0]).toMatchObject({
    fieldId: "national-id-number",
    title: "Your identification number",
  });
});
