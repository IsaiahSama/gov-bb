import { expect, test } from "vitest";
import { $getRoot, type LexicalNode } from "lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { executeAction } from "../../src/editor/core/actions";
import { $settings, $setSettings } from "../../src/forms/canvas/block-state";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { createFormRuntime } from "../../src/forms/canvas/form-runtime";
import { createFormDraftCodec, readMarkdown, toEditor } from "../helpers/default-form";
import { openingHoursField } from "../../src/forms/fields/opening-hours";
import {
  OPENING_HOURS_PATTERN,
  OPENING_HOURS_ERROR,
} from "../../src/forms/fields/opening-hours-defaults";
import { groupedChoices } from "../../src/forms/fields/grouped-checkboxes-groups";
import { $native } from "../../src/forms/formats/native/native-state";
import { $setFormSettings } from "../../src/forms/formats/native/native-settings";
import { serializedToNativeForm } from "../../src/forms/formats/native/native-bindings";
import type { ChoiceConfig, QuestionOption } from "../../src/forms/formats/native/schema/types";
import { nativeBlocks } from "../../src/forms/formats/native/schema/references";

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

test("opening hours owns its complete copied defaults, pattern validation and limited capabilities", () => {
  expect(openingHoursField.defaults).toEqual({
    pattern: OPENING_HOURS_PATTERN,
    ref: "components/opening-hours",
    sourceFieldId: "opening-hours",
    sourceLabel: "Opening hours",
    errors: { required: "Add hours for at least one day", pattern: OPENING_HOURS_ERROR },
    required: true,
  });
  expect(openingHoursField.capabilities).toMatchObject({
    repeat: false,
    formula: true,
    mention: true,
    comparisons: ["IS_EMPTY", "IS_NOT_EMPTY"],
  });
  expect(openingHoursField.validate({ pattern: "[" }, "hours")).toEqual([
    expect.objectContaining({ code: "pattern", where: "hours" }),
  ]);
});

test("specialized module insertions survive canonical source reload", () => {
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
      executeAction(editor, govbbFormEditor, "question_OPENING_HOURS", { targetKey: anchor })
        .executed,
    ).toBe(true);

    const openingKey = editor.getEditorState().read(
      () =>
        $getRoot()
          .getChildren()
          .find((node) => field(node, "opening-hours"))!
          .getKey(),
      { editor },
    );

    expect(
      executeAction(editor, govbbFormEditor, "question_CHECKBOX_ACCORDION", {
        targetKey: openingKey,
      }).executed,
    ).toBe(true);
    let groups: ReturnType<typeof groupedChoices> = [];
    editor.update(
      () => {
        const opening = $getRoot()
          .getChildren()
          .find((node) => field(node, "opening-hours"))!;

        expect($settings(opening)).toMatchObject(openingHoursField.defaults);

        const accordion = $getRoot()
          .getChildren()
          .find((node) => field(node, "checkbox-accordion"))!;

        groups = structuredClone(groupedChoices($settings(accordion)));
        groups[0]!.higherRisk = true;
        groups[0]!.label = "Activities";
        groups[0]!.options[0]!.label = "Advice";
        groups[0]!.options[0]!.optionValue = "approved";
        $setSettings(accordion, { groups, hasMinChoices: true, minChoices: 1, isDisabled: true });
      },
      { discrete: true },
    );

    const state = editor.getEditorState().toJSON(),
      source = codec.encode(state),
      loaded = codec.prepare(source);

    expect(source).toContain("::opening-hours[");
    expect(source).toContain("::checkbox-accordion[");
    expect(codec.encode(loaded.state)).toBe(loaded.source);
    expect(codec.prepare(loaded.source).source).toBe(loaded.source);
    const restored = createHeadlessEditor(govbbFormEditor, loaded.state, { prepare: false });

    try {
      restored.getEditorState().read(
        () => {
          const accordion = $getRoot()
            .getChildren()
            .find((node) => field(node, "checkbox-accordion"))!;

          expect(groupedChoices($settings(accordion))).toEqual(groups);
          expect($settings(accordion)).toMatchObject({
            isDisabled: true,
            minChoices: 1,
          });
          expect(
            $settings(
              $getRoot()
                .getChildren()
                .find((node) => field(node, "opening-hours"))!,
            ),
          ).toMatchObject({ pattern: OPENING_HOURS_PATTERN });
        },
        { editor: restored },
      );
    } finally {
      restored.dispose();
    }
  } finally {
    editor.dispose();
  }
});

test("fresh native grouped choices retain defaults and edits through Markdown and native export", () => {
  const editor = createHeadlessEditor(govbbFormEditor, codec.prepare(emptySource).state, {
    prepare: false,
  });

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
      executeAction(editor, govbbFormEditor, "question_OPENING_HOURS", { targetKey: anchor })
        .executed,
    ).toBe(true);

    const openingKey = editor.getEditorState().read(
      () =>
        $getRoot()
          .getChildren()
          .find((node) => field(node, "opening-hours"))!
          .getKey(),
      { editor },
    );

    expect(
      executeAction(editor, govbbFormEditor, "question_CHECKBOX_ACCORDION", {
        targetKey: openingKey,
      }).executed,
    ).toBe(true);

    let id = "",
      groups: NonNullable<ChoiceConfig["groups"]> = [],
      options: QuestionOption[] = [];

    editor.update(
      () => {
        const accordion = $getRoot()
          .getChildren()
          .find((node) => field(node, "checkbox-accordion"))!;

        const native = $native(accordion),
          defaults = groupedChoices($settings(accordion));

        // A new question's readable id comes from its label, else its kind (#41)
        id = native.question!.id;
        expect(id).toBe("checkbox-accordion");
        expect(native.options?.map((option) => option.id)).toEqual(
          defaults.flatMap((group) => group.options.map((option) => option.id)),
        );
        groups = defaults.map((group) => ({
          id: group.id,
          label: group.label,
          optionIds: group.options.map((option) => option.id),
        }));
        expect(native.question!.config).toMatchObject({ groups });
        options = structuredClone(native.options!);
        expect(groups.map((group) => group.optionIds)).toEqual(
          defaults.map((group) => group.options.map((option) => option.id)),
        );
        groups[0]!.label = "Activities";
        groups[0]!.higherRisk = true;
        options[0]!.label = [{ text: "Advice", marks: ["bold"] }];
        options[0]!.value = "approved";
        $setFormSettings(accordion, {
          nativeGroups: groups,
          nativeOptions: options,
          hasMinChoices: true,
          minChoices: 1,
          isDisabled: true,
        });
      },
      { discrete: true },
    );

    const source = codec.encode(editor.getEditorState().toJSON()),
      loaded = codec.prepare(source);

    expect(loaded.source).toBe(source);
    const form = serializedToNativeForm(loaded.state, govbbFormEditor);
    expect(
      nativeBlocks(form).find((block) => block.type === "question" && block.id === id),
    ).toMatchObject({
      kind: "choice",
      id,
      options,
      config: { selection: "multiple", presentation: "accordion", groups },
      disabled: true,
      validation: [expect.objectContaining({ type: "minSelections", value: 1 })],
    });
    expect(
      nativeBlocks(form).find(
        (block) => block.type === "question" && block.kind === "opening-hours",
      ),
    ).toMatchObject({ id: "opening-hours" });
  } finally {
    editor.dispose();
  }
});
