// The legacy-ssb projection, moved out of tests/forms/specialized-fields.test.ts (#432). #40 deletes this file.
import { legacyFieldAdapter } from "../../src/forms/legacy";
import { expect, test } from "vitest";
import { $getRoot, type LexicalNode } from "lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { executeAction } from "../../src/editor/core/actions";
import { $setSettings } from "../../src/forms/canvas/block-state";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { createFormRuntime } from "../../src/forms/canvas/form-runtime";
import { createFormDraftCodec, readMarkdown, toEditor } from "../helpers/default-form";
import { lexicalToLegacySsb } from "../../src/converters/lexical-to-legacy-ssb";
import { groupedCheckboxesField } from "../../src/forms/fields/grouped-checkboxes";
import { newGroup, copyGroups } from "../../src/forms/fields/grouped-checkboxes-groups";

const emptySource =
  '---\nformat: govbb-form\nformatVersion: 2\ntitle: Apply\n---\n\n# Application\n\n::page{#application}\n\n::empty\n\n---\n\n# Declaration\n\n::page{#declaration type="declaration"}\n\n::checkboxes[Declaration]{#legal required}\n- I confirm the information I have given is correct\n\n---\n\n# Complete\n\n::page{#complete type="confirmation"}\n';

const runtime = createFormRuntime(govbbFormEditor),
  codec = createFormDraftCodec(runtime);

const legacyEditorFor = () =>
  createHeadlessEditor(govbbFormEditor, toEditor(readMarkdown(emptySource).document!), {
    prepare: false,
  });

const field = (node: LexicalNode, kind: string) => {
  const serialized = node.exportJSON();

  return "widget" in serialized && serialized.widget === kind;
};

test("grouped field projection preserves category and local option IDs, risk and pinned values", () => {
  const group = newGroup();
  group.label = "Regulated services";
  group.higherRisk = true;
  group.options[0]!.label = "Advice";
  group.options[0]!.optionValue = "approved";
  group.options[1]!.label = "Training";

  const raw = {
    required: true,
    groups: [group],
    hasMinChoices: true,
    minChoices: 1,
    hasMaxChoices: true,
    maxChoices: 2,
  };

  const projected = legacyFieldAdapter(groupedCheckboxesField)!.project!(raw);
  expect(projected.groups).toEqual([
    {
      id: group.id,
      label: group.label,
      higherRisk: true,
      optionIds: group.options.map((option) => option.id),
    },
  ]);
  expect(projected.options.map((option) => [option.id, option.value])).toEqual([
    [group.options[0]!.id, "approved"],
    [group.options[1]!.id, "training"],
  ]);
  expect(
    legacyFieldAdapter(groupedCheckboxesField)!
      .rules(raw)
      .map((rule) => [rule.rule, rule.value]),
  ).toEqual([
    ["required", undefined],
    ["minSelection", 1],
    ["maxSelection", 2],
  ]);
  expect(legacyFieldAdapter(groupedCheckboxesField)!.settings(raw).groups).toBeUndefined();
  const duplicate = copyGroups([group]);
  expect(duplicate[0]!.id).not.toBe(group.id);
  expect(duplicate[0]!.options[0]!.id).not.toBe(group.options[0]!.id);
  expect(
    legacyFieldAdapter(groupedCheckboxesField)!.project!({
      groups: duplicate,
    }).options.map((option) => option.value),
  ).toEqual(["approved", "training"]);
});

test("group validation runs after projection and unsupported answer repetition remains a publish issue", () => {
  const editor = legacyEditorFor();

  try {
    const anchor = editor.getEditorState().read(
      () =>
        $getRoot()
          .getChildren()
          .find((node) => node.getType() === "paragraph")!
          .getKey(),
      { editor },
    );

    expect(
      executeAction(editor, govbbFormEditor, "question_CHECKBOX_ACCORDION", {
        targetKey: anchor,
      }).executed,
    ).toBe(true);
    const group = newGroup();
    group.label = "";
    editor.update(
      () => {
        const accordion = $getRoot()
          .getChildren()
          .find((node) => field(node, "checkbox-accordion"))!;

        $setSettings(accordion, {
          groups: [group],
          fieldArray: { minItems: 1 },
        });
      },
      { discrete: true },
    );
    const result = lexicalToLegacySsb(editor.getEditorState(), govbbFormEditor, editor);
    expect(result.schema).not.toBeNull();
    expect(result.diagnostics).toContainEqual({
      code: "choice-group",
      where: group.id,
      message: "Enter a category label",
    });
    expect(result.diagnostics.some((issue) => issue.code === "field-array-kind")).toBe(true);
    const canonical = codec.encode(editor.getEditorState().toJSON());
    expect(codec.encode(codec.prepare(canonical).state)).toBe(canonical);
  } finally {
    editor.dispose();
  }
});
