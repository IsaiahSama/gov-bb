/** @vitest-environment jsdom */
import { $getRoot, type LexicalNode } from "lexical";
import { expect, test } from "vitest";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { nativeSemanticEqual, type AnyFormDefinition } from "../../src/forms/formats/native/schema";
import { $native } from "../../src/forms/formats/native/native-state";
import { $toggleHidden } from "../../src/forms/canvas/form-nodes";
import {
  $blockZone,
  $dropBlocks,
  $hideBlocks,
} from "../../src/forms/canvas/structure/structure-blocks";
import { $describe } from "../../src/forms/canvas/form-gutter";
import { nativeDefinition } from "../helpers/native-definition";
import bindings from "../fixtures/forms/v2/bindings.json";

/*
 * A choice draws its options as its answer blocks, so hiding it from its title's menu hides its title and every
 * option. That is the question hidden, `visible: false`, as for any other question, and so is every option hidden,
 * as import draws a hidden choice (#387). Only an option a rule shows makes every option hidden something else.
 */

// The fixture's radio, checkboxes and dropdown, and a radio in a follow-up of the radio's first option
const choices = ["radio", "checkboxes", "dropdown", "inner"];

const hiddenOptions =
  "Every option of this question is hidden, so people would see it with nothing to choose. Show one of its options, or hide the question.";

const empty =
  "Every option of this question is hidden, and a rule shows one of them, so until it does people would see the question with nothing to choose. Show one of its options, or hide the question.";

function form(): AnyFormDefinition {
  const definition = nativeDefinition(structuredClone(bindings)),
    elements = definition.steps[0]!.elements;

  elements.splice(elements.findIndex((element) => element.id === "nested") + 1, 0, {
    id: "inner",
    type: "question",
    kind: "choice",
    label: "Inner",
    config: { selection: "single", presentation: "radio" },
    options: [
      { id: "a", value: "a", label: "A" },
      { id: "b", value: "b", label: "B" },
    ],
    layout: { under: { question: "radio", option: "zero" } },
  });

  return definition;
}

const question = (definition: AnyFormDefinition | null, id: string) =>
  // SAFETY: every id these tests read is a choice question of the fixture
  definition!.steps[0]!.elements.find((e) => "id" in e && e.id === id) as {
    visible?: boolean;
    options: { id: string; visible?: boolean }[];
  };

const find = (match: (node: LexicalNode) => boolean) => $getRoot().getChildren().find(match)!;

const label = (id: string) =>
  find((node) => $native(node).owner === id && $native(node).part === "label");

const options = (id: string) =>
  $getRoot()
    .getChildren()
    .filter((node) => $native(node).question?.id === id && $native(node).option);

const hints = (id: string) =>
  $getRoot()
    .getChildren()
    .filter((node) => $native(node).owner === id && $native(node).part === "hint");

/** Export the form after each change, made as the canvas would, in its own update. */
function edited(definition: AnyFormDefinition, ...changes: (() => void)[]) {
  const imported = formSchemaToLexical(definition, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    for (const change of changes) editor.update(change, { discrete: true });

    return {
      saved: lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor),
      // What each block's menu says is wrong, by question
      problems: editor.read(() =>
        Object.fromEntries(
          choices.map((id) => [
            id,
            [label(id), ...options(id), ...hints(id)].map(
              (node) => $describe(node.getKey())!.menu.problem,
            ),
          ]),
        ),
      ),
    };
  } finally {
    editor.dispose();
  }
}

test.each(choices)(
  "a %s hidden from its title's menu exports visible: false, and showing it restores it",
  (id) => {
    const original = question(form(), id),
      hidden = edited(form(), () => $toggleHidden(label(id))).saved,
      shown = edited(
        form(),
        () => $toggleHidden(label(id)),
        () => $toggleHidden(label(id)),
      ).saved;

    expect(question(hidden.schema, id)).toEqual({
      ...original,
      visible: false,
      parts: { label: { visible: false } },
    });
    // As a date question shown again: each part says it shows
    expect(question(shown.schema, id)).toEqual({
      ...original,
      visible: true,
      parts: { label: { visible: true } },
      options: original.options.map((option) => ({ ...option, visible: true })),
    });
  },
);

/** The form with the choice imported as `visible: false`, and the options given hidden on their own before it was. */
function hiddenChoice(id: string, own: number[]) {
  const definition = form(),
    imported = question(definition, id);

  imported.visible = false;

  for (const index of own) imported.options[index]!.visible = false;

  return { definition, imported };
}

test.each(choices)(
  "a %s imported as visible: false exports as it came, and showing one option asks it with the rest hidden",
  (id) => {
    for (const own of [[], [1], [0, 1]]) {
      const { definition } = hiddenChoice(id, own);

      expect(nativeSemanticEqual(edited(definition).saved.schema, definition)).toBe(true);
    }

    const { definition, imported } = hiddenChoice(id, [1]),
      paragraph = () => find((node) => $native(node).content?.id === "paragraph");

    // Hidden again alongside another block, an option leaves its question as it was
    expect(
      question(
        edited(definition, () => $hideBlocks([paragraph(), options(id)[0]!])).saved.schema,
        id,
      ),
    ).toEqual(imported);

    // The other option is hidden on the canvas, so stays hidden, whether or not it was on its own
    for (const own of [[], [1]]) {
      const { definition, imported } = hiddenChoice(id, own);

      expect(
        question(edited(definition, () => $toggleHidden(options(id)[0]!)).saved.schema, id),
      ).toEqual({
        ...imported,
        visible: true,
        options: [
          { ...imported.options[0], visible: true },
          { ...imported.options[1], visible: false },
        ],
      });
    }
  },
);

test.each(choices)(
  "a %s with some options hidden from their own menus stays asked; with every one it is hidden",
  (id) => {
    const some = edited(form(), () => $toggleHidden(options(id)[0]!)).saved,
      original = question(form(), id);

    expect(question(some.schema, id)).toEqual({
      ...original,
      options: [{ ...original.options[0], visible: false }, original.options[1]],
    });

    // A rule that shows another question's option changes nothing here, nor one that hides this one's
    const ruled = shownByRule(id === "radio" ? "dropdown" : "radio").definition,
      [show] = ruled.logic!;

    ruled.logic!.push({
      ...show!,
      id: "hide-first",
      actions: [
        {
          type: "setVisible",
          targets: [{ question: id, option: original.options[0]!.id }],
          value: false,
        },
      ],
    });

    const every = edited(ruled, () => {
      for (const option of options(id)) $toggleHidden(option);
    }).saved;

    expect(question(every.schema, id)).toEqual({ ...original, visible: false });

    // Saved by base, or written by hand: a visible question with every option hidden is refused at import
    const written = form();

    for (const option of question(written, id).options) option.visible = false;
    expect(() => edited(written)).toThrow(hiddenOptions);
  },
);

/** The form with the choice's first option hidden until a rule, on another question, shows it, and any blocks named. */
function shownByRule(id: string, ...blocks: string[]) {
  const definition = form(),
    choice = question(definition, id);

  choice.options[0]!.visible = false;
  definition.logic = [
    {
      id: "show-first",
      when: { op: "selected", question: id === "radio" ? "checkboxes" : "radio", option: "two" },
      actions: [
        {
          type: "setVisible",
          targets: [{ question: id, option: choice.options[0]!.id }, ...blocks],
          value: true,
        },
      ],
    },
  ];

  return { definition, choice };
}

test.each(choices)(
  "a %s whose option a rule shows: hidden from its title, the option keeps waiting for its rule; every option hidden from its own menu is refused",
  (id) => {
    const { definition, choice } = shownByRule(id),
      hidden = edited(definition, () => $toggleHidden(label(id))).saved;

    expect(question(hidden.schema, id)).toEqual({
      ...choice,
      visible: false,
      parts: { label: { visible: false } },
    });

    // Imported hidden, it stays hidden when one of its options is hidden again alongside another block
    const imported = shownByRule(id);

    question(imported.definition, id).visible = false;
    expect(
      question(
        edited(imported.definition, () =>
          $hideBlocks([find((node) => $native(node).content?.id === "paragraph"), options(id)[1]!]),
        ).saved.schema,
        id,
      ),
    ).toEqual(question(imported.definition, id));

    const every = edited(shownByRule(id).definition, () => $toggleHidden(options(id)[1]!));

    expect(every.saved.status).toBe("blocked");
    expect(every.saved.diagnostics).toEqual([
      expect.objectContaining({ blockId: id, message: empty }),
    ]);
    expect(every.problems[id]).toEqual([empty, empty, empty]);
  },
);

test.each(choices)(
  "a %s with every option hidden under a rule and its hint moved out is refused for the hint first, as the hint's menu says",
  (id) => {
    const { definition, choice } = shownByRule(id),
      moved = "This block has moved out of its question's hint. Undo your change.";

    // SAFETY: a choice question takes a text hint
    (choice as { hint?: string }).hint = "Pick one";

    const both = edited(
      definition,
      () => $toggleHidden(options(id)[1]!),
      () => options(id)[1]!.insertAfter(hints(id)[0]!),
    );

    expect(both.saved.diagnostics[0]).toEqual(
      expect.objectContaining({ blockId: `hint:${id}`, message: moved }),
    );
    expect(both.problems[id]!.at(-1)).toBe(moved);
  },
);

test.each(choices)(
  "a %s with every option hidden under a rule and a block the rule names moved into its hint is refused for the block first, as its menu says",
  (id) => {
    const { definition } = shownByRule(id, "paragraph"),
      named =
        "This block has moved into its question's hint, but a rule still names it. Undo your change, or change the rule.";

    const both = edited(
      definition,
      () => $toggleHidden(options(id).at(-1)!),
      () =>
        $dropBlocks(
          find((node) => $native(node).content?.id === "paragraph"),
          $blockZone(label(id)),
        ),
    );

    expect(both.saved.diagnostics[0]).toEqual(
      expect.objectContaining({ blockId: "paragraph", message: named }),
    );
    expect(both.problems[id]!.at(-1)).toBe(named);
  },
);
