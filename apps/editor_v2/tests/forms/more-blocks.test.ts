import { $createQuestionNode } from "../../src/forms/canvas/form-nodes";
import { createEditor, fieldArrayKinds } from "../helpers/default-form";
import { expect, test } from "vitest";
import { HeadingNode } from "@lexical/rich-text";
import { $createTextNode, $getRoot } from "lexical";
import { $duplicateQuestion } from "../../src/forms/canvas/structure/structure-blocks";
import { $registryBlocks as $govbbField } from "../../src/forms/canvas/form-registry-module";
import { addressLookupEntry } from "../../src/forms/fields/address-lookup";
import { openingHoursEntry } from "../../src/forms/fields/opening-hours";
import { groupedCheckboxesEntry } from "../../src/forms/fields/grouped-checkboxes";
import { newGroup } from "../../src/forms/fields/grouped-checkboxes-groups";
import { $fields } from "../../src/forms/conditional-logic/logic-queries";
import { comparisons } from "../../src/forms/conditional-logic/logic-comparisons";
import {
  $blockKind,
  $createFormTitleNode,
  $ensureBlockIds,
  $ensureQuestionFields,
  $formBlocks,
  $isInput,
  $isPageBreak,
  $questionKey,
  $shareQuestionSettings,
} from "../../src/forms/canvas/form-nodes";
import { $createShowHideNode } from "../../src/forms/content/details-node";
import { $createWidgetNode } from "../../src/forms/canvas/answer-nodes";
import { $depth, $setDepth, $setSettings, $settings } from "../../src/forms/canvas/block-state";
import { $pageBehaviours } from "../../src/forms/repetition/repetition-queries";
import { formNodes } from "../helpers/default-form";
import { OPENING_HOURS_PATTERN } from "../../src/forms/fields/opening-hours-defaults";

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

const questions = (editor: ReturnType<typeof makeEditor>) =>
  editor.read(() =>
    $formBlocks()
      .filter($isInput)
      .map((input) => ({
        id: $questionKey(input),
        kind: $blockKind(input),
        depth: $depth(input),
        settings: $settings(input),
      })),
  );

type Group = {
  id: string;
  higherRisk?: boolean;
  options: { id: string; optionValue?: string }[];
};

// SAFETY: a grouped choice's settings hold its groups as newGroup() writes them.
const groupsOf = (settings: ReturnType<typeof $settings>) => settings.groups as Group[];

const entry = (kind: string) => {
  const descriptor = [addressLookupEntry, openingHoursEntry, groupedCheckboxesEntry].find(
    (entry) => entry.kind === kind,
  )!;

  return { create: () => [$createQuestionNode(), ...descriptor.create()] };
};

test("all three catalog fields insert with stable answer identities, settings and JSON persistence", () => {
  const editor = makeEditor();
  run(editor, () =>
    $getRoot().append(
      $createFormTitleNode(),
      ...entry("address-lookup").create(),
      ...entry("opening-hours").create(),
      ...entry("checkbox-accordion").create(),
    ),
  );
  const fields = questions(editor);
  expect(fields.map((field) => field.kind)).toEqual([
    "address-lookup",
    "opening-hours",
    "checkbox-accordion",
  ]);
  expect(new Set(fields.map((field) => field.id)).size).toBe(3);
  expect(fields[0]!.settings).toMatchObject({
    required: true,
    hasMinCharacters: true,
    minCharacters: 5,
    width: "long",
  });
  expect(fields[1]!.settings.pattern).toBe(OPENING_HOURS_PATTERN);
  expect(groupsOf(fields[2]!.settings)[0]!.options).toHaveLength(2);
  const restored = makeEditor();
  restored.setEditorState(restored.parseEditorState(editor.getEditorState().toJSON()));
  expect(questions(restored)).toEqual(fields);
});

test("opening hours use registry pattern, supported array operators and no repeat-array setting", () => {
  const pattern = new RegExp(OPENING_HOURS_PATTERN);
  expect(pattern.test("Monday 09:00 - 17:00")).toBe(true);
  expect(pattern.test("Sunday 22:00 - 02:00")).toBe(true);
  expect(pattern.test("Monday 09:00 - 09:00")).toBe(false);
  expect(pattern.test("Monday 25:00 - 17:00")).toBe(false);
  const editor = makeEditor();
  run(editor, () => {
    $getRoot().append($createFormTitleNode(), ...$govbbField("components/opening-hours"));
    const field = $fields()[0]!;
    expect(field.multiple).toBe(true);
    expect(comparisons(field)).toEqual(["IS_EMPTY", "IS_NOT_EMPTY"]);
    expect(fieldArrayKinds.has(field.kind)).toBe(false);
  });
});

test("grouped choices expose stable option IDs to logic and retain pinned values and risk on duplicate", () => {
  const editor = makeEditor();
  const group = newGroup();
  group.higherRisk = true;
  group.options[0]!.optionValue = "advice";
  run(editor, () => {
    const nodes = entry("checkbox-accordion").create();
    $setSettings(nodes[1]!, {
      groups: [group],
      isDisabled: true,
      hideLabel: true,
      hasMinChoices: true,
      minChoices: 1,
    });
    $getRoot().append($createFormTitleNode(), ...nodes);
  });
  run(editor, () => {
    expect($fields()[0]!.options).toEqual(group.options.map((option) => [option.id, option.label]));
    expect(comparisons($fields()[0]!)).toContain("IS_EVERY_OF");
    $duplicateQuestion($getRoot().getChildren().find($isInput)!);
  });
  const fields = questions(editor);
  expect(fields).toHaveLength(2);
  expect(fields[0]!.id).not.toBe(fields[1]!.id);
  const [original, copy] = fields.map((field) => groupsOf(field.settings)[0]!);
  expect(original!.id).not.toBe(copy!.id);
  expect(original!.options[0]!.id).not.toBe(copy!.options[0]!.id);
  expect(copy!.options[0]!.optionValue).toBe("advice");
  expect(copy!.higherRisk).toBe(true);
  expect(fields[1]!.settings).toMatchObject({
    isDisabled: true,
    hideLabel: true,
    hasMinChoices: true,
    minChoices: 1,
  });
});

test("new widgets sit within a disclosure and repeating page without new nesting semantics", () => {
  const editor = makeEditor();
  run(editor, () => {
    $getRoot().append(
      $createFormTitleNode(),
      $setSettings($createWidgetNode("page-break"), { repeatable: { min: 1, max: 3 } }),
      $createShowHideNode().append($createTextNode("Business hours")),
      ...$govbbField("components/opening-hours").map((node) => $setDepth(node, 1)),
    );
  });
  const hours = questions(editor)[0]!;
  expect(hours.kind).toBe("opening-hours");
  expect(hours.depth).toBe(1);
  expect(editor.read(() => $pageBehaviours($formBlocks().find($isPageBreak)!)?.[0]?.type)).toBe(
    "repeatable",
  );
});
