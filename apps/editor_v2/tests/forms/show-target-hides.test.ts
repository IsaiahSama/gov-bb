/** @vitest-environment jsdom */
import { $getRoot, HISTORY_PUSH_TAG, REDO_COMMAND, UNDO_COMMAND } from "lexical";
import { expect, test } from "vitest";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { registerEditorHistory } from "../../src/editor/core/history";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import type { AnyFormDefinition } from "../../src/forms/formats/native/schema";
import type { LogicAction, VisibilityTarget } from "../../src/forms/formats/native/schema/types";
import { $native } from "../../src/forms/formats/native/native-state";
import { $settings } from "../../src/forms/canvas/block-state";
import { $setNativeWidget } from "../../src/forms/conditional-logic/logic-native-authoring";
import { nativeDefinition } from "../helpers/native-definition";
import bindings from "../fixtures/forms/v2/bindings.json";

/*
 * What a Show rule shows starts hidden, and the rule shows it, as v1's conditionalOn and the converter's
 * `visible: false` (#395). Naming a question or option in a Show rule hides it on the canvas, as a follow-up's
 * rule does; once no Show rule names it, it is shown again.
 */

const relabel: LogicAction = { type: "setLabel", target: "long-text", value: "Changed" };

/** The fixture with a rule to edit, a hint on `text`, and `nested`, the radio's follow-up, visible or not. */
function form(nestedVisible = true): AnyFormDefinition {
  const definition = nativeDefinition(structuredClone(bindings));

  element(definition, "text").hint = "Some help";

  if (nestedVisible) delete element(definition, "nested").visible;
  definition.logic = [
    {
      id: "rule",
      when: { op: "selected", question: "checkboxes", option: "two" },
      actions: [{ type: "setLabel", target: "long-text", value: "Changed" }],
    },
  ];

  return definition;
}

const element = (definition: AnyFormDefinition | null, id: string) =>
  // SAFETY: every id these tests read is a question of the fixture's first page
  definition!.steps[0]!.elements.find((e) => "id" in e && e.id === id) as {
    visible?: boolean;
    hint?: string;
    options?: { id: string; visible?: boolean }[];
    parts?: { label?: { visible: boolean } };
  };

const logicNode = () =>
  $getRoot()
    .getChildren()
    .find((node) => $native(node).logic)!;

/** Set the first rule's actions, as its controls do. */
const $actions = (...actions: LogicAction[]) => {
  const node = logicNode(),
    logic = $native(node).logic!;

  $setNativeWidget(node.getKey(), {
    ...logic,
    rules: logic.rules.map((rule, index) => (index ? rule : { ...rule, actions })),
  });
};

const show = (...targets: VisibilityTarget[]): LogicAction => ({
  type: "setVisible",
  targets,
  value: true,
});

/** Import, then export the form unedited and after each change, made in its own update. */
function edited(definition: AnyFormDefinition, ...changes: (() => void)[]) {
  const imported = formSchemaToLexical(definition, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  const exported = () => {
    const saved = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

    expect(saved.diagnostics).toEqual([]);

    return saved.schema!;
  };

  try {
    const steps = [exported()];

    for (const change of changes) {
      editor.update(change, { discrete: true });
      steps.push(exported());
    }

    return steps;
  } finally {
    editor.dispose();
  }
}

const cases: [
  name: string,
  target: VisibilityTarget,
  read: (d: AnyFormDefinition) => boolean | undefined,
][] = [
  ["a question", "text", (d) => element(d, "text").visible],
  ["a follow-up question", "nested", (d) => element(d, "nested").visible],
  [
    "an option",
    { question: "radio", option: "two" },
    (d) => element(d, "radio").options![1]!.visible,
  ],
];

test.each(cases)(
  "%s a Show rule names starts hidden, and is shown again once none does",
  (_, target, read) => {
    const [unedited, added, removed] = edited(
      form(),
      () => $actions(relabel, show(target)),
      () => $actions(relabel),
    );

    expect(read(unedited!)).toBeUndefined();
    expect(read(added!)).toBe(false);
    expect(added!.logic).toEqual([expect.objectContaining({ actions: [relabel, show(target)] })]);
    // Removing it gives back the form as it came
    expect(removed).toEqual(unedited);
  },
);

test("the canvas draws a question a Show rule names hidden, label, hint and answer, as a follow-up's, and a label hidden on its own stays so", () => {
  const definition = form();

  element(definition, "text").parts = { label: { visible: false } };
  const imported = formSchemaToLexical(definition, govbbFormEditor);

  if (imported.status !== "ready") throw Error("Expected a ready import");
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  const hidden = () =>
    editor.read(() =>
      $getRoot()
        .getChildren()
        .filter((node) => $native(node).owner === "text")
        .map((node) => [$native(node).part, $settings(node).hidden === true]),
    );

  try {
    expect(hidden()).toEqual([
      ["label", true],
      ["hint", false],
      ["input", false],
    ]);
    editor.update(() => $actions(relabel, show("text")), { discrete: true });
    expect(hidden()).toEqual([
      ["label", true],
      ["hint", true],
      ["input", true],
    ]);
    editor.update(() => $actions(relabel), { discrete: true });
    expect(hidden()).toEqual([
      ["label", true],
      ["hint", false],
      ["input", false],
    ]);
  } finally {
    editor.dispose();
  }
});

test("one undo takes back a Show target and its hiding, and redo puts both back", async () => {
  const imported = formSchemaToLexical(form(), govbbFormEditor);

  if (imported.status !== "ready") throw Error("Expected a ready import");

  const editor = createHeadlessEditor(govbbFormEditor, imported.state),
    stop = registerEditorHistory(editor);

  const exported = () =>
    lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor).schema;

  const change = (update: () => void) =>
    editor.update(update, { discrete: true, tag: HISTORY_PUSH_TAG });

  const command = async (which: typeof UNDO_COMMAND | typeof REDO_COMMAND) => {
    editor.dispatchCommand(which, undefined);
    await Promise.resolve();

    return exported();
  };

  try {
    const unedited = exported();

    change(() => $actions(relabel, show("text", { question: "radio", option: "two" })));
    const added = exported();

    change(() => $actions(relabel));
    const removed = exported();

    expect(element(added, "text").visible).toBe(false);
    expect(element(added, "radio").options![1]!.visible).toBe(false);
    expect(removed).toEqual(unedited);
    expect(await command(UNDO_COMMAND)).toEqual(added);
    expect(await command(UNDO_COMMAND)).toEqual(unedited);
    expect(await command(REDO_COMMAND)).toEqual(added);
    expect(await command(REDO_COMMAND)).toEqual(removed);
  } finally {
    stop();
    editor.dispose();
  }
});

test("a question imported hidden stays hidden under a Show rule, and is shown once no Show rule names it", () => {
  const [unedited, added, removed] = edited(
    form(false),
    () => $actions(relabel, show("nested")),
    () => $actions(relabel),
  );

  expect(element(unedited!, "nested").visible).toBe(false);
  expect(element(added!, "nested").visible).toBe(false);
  // The canvas can't tell a question hidden for its rule from one hidden before it: with no rule, it is shown
  expect(element(removed!, "nested").visible).toBeUndefined();
});

test("a target another Show rule still names stays hidden, and a Hide rule changes nothing", () => {
  const again =
    (...actions: LogicAction[]) =>
    () => {
      const node = logicNode(),
        logic = $native(node).logic!;

      $setNativeWidget(node.getKey(), {
        ...logic,
        rules: [
          logic.rules[0]!,
          {
            id: "again",
            when: { op: "selected", question: "radio", option: "zero" },
            actions,
          },
        ],
      });
    };

  const steps = edited(
    form(),
    () => $actions(relabel, show("text")),
    again(show("text")),
    () => $actions(relabel),
    again({ type: "setVisible", targets: ["text"], value: false }),
  ).map((step) => element(step, "text").visible);

  // Hidden by the first rule; the second still shows it once the first doesn't; a Hide rule alone leaves it shown
  expect(steps).toEqual([undefined, false, false, false, undefined]);
});

test("an option of a hidden choice waits for its Show rule, and stays hidden with its question once none names it", () => {
  const definition = form();

  element(definition, "radio").visible = false;
  const imported = formSchemaToLexical(definition, govbbFormEditor);

  if (imported.status !== "ready") throw Error("Expected a ready import");
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  const state = () => ({
    visible: element(
      lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor).schema,
      "radio",
    ).options![1]!.visible,
    hidden: editor.read(
      () =>
        $settings(
          $getRoot()
            .getChildren()
            .find(
              (node) =>
                $native(node).question?.id === "radio" && $native(node).option?.id === "two",
            )!,
        ).hidden,
    ),
  });

  try {
    expect(state()).toEqual({ visible: undefined, hidden: true });
    editor.update(() => $actions(relabel, show({ question: "radio", option: "two" })), {
      discrete: true,
    });
    expect(state()).toEqual({ visible: false, hidden: true });
    editor.update(() => $actions(relabel), { discrete: true });
    expect(state()).toEqual({ visible: undefined, hidden: true });
  } finally {
    editor.dispose();
  }
});
