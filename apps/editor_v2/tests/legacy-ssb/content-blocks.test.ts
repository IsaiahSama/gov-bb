// The legacy-ssb projection, moved out of tests/forms/content-blocks.test.ts (#432). #40 deletes this file.
import { createEditor } from "../helpers/default-form";
import { LinkNode } from "@lexical/link";
import { HeadingNode } from "@lexical/rich-text";
import { compileForm, preflight, type FormSchema } from "../helpers/legacy-ssb";
import { expect, test } from "vitest";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  type ElementNode,
  type LexicalNode,
} from "lexical";
import { MentionNode } from "../../src/forms/mentions/mention-node";
import { $normalizeDepths } from "../../src/forms/canvas/nesting";
import { $migrateLegacyConditions } from "../../src/forms/conditional-logic/logic-migration";
import { logicIssues } from "../../src/forms/formats/legacy-ssb/legacy-ssb-capabilities";
import { $blockId, $setDepth, $setSettings } from "../../src/forms/canvas/block-state";
import {
  $createFormTitleNode,
  $createQuestionNode,
  $ensureBlockIds,
  $ensureQuestionFields,
  $normalizePages,
  $questionKey,
  $shareQuestionSettings,
} from "../../src/forms/canvas/form-nodes";
import { $createBulletNode } from "../../src/forms/content/list-nodes";
import {
  $createInputNode,
  $createOptionNode,
  $createWidgetNode,
} from "../../src/forms/canvas/answer-nodes";
import { $createInsetNode, $createWarningNode } from "../../src/forms/content/callout-nodes";
import { $createShowHideNode } from "../../src/forms/content/details-node";
import { formNodes } from "../helpers/default-form";

const newEditor = () =>
  createEditor({
    nodes: [...formNodes, HeadingNode, LinkNode, MentionNode],
    onError: (e) => {
      throw e;
    },
  });

const $settle = () => {
  $normalizeDepths($getRoot());
  $shareQuestionSettings($getRoot());
  $ensureBlockIds($getRoot());
  $ensureQuestionFields($getRoot());
  $normalizePages($getRoot());
};

const run = (editor: ReturnType<typeof newEditor>, fn: () => void) =>
  editor.update(
    () => {
      fn();
      $settle();
    },
    { discrete: true },
  );

const migrate = (editor: ReturnType<typeof newEditor>) =>
  editor.update($migrateLegacyConditions, { discrete: true });

const blocks = (schema: FormSchema) => schema.pages.flatMap((page) => page.blocks);

const questions = (schema: FormSchema) =>
  blocks(schema).filter((block) => block.type === "question");

const $text = <T extends ElementNode>(node: T, text: string) => node.append($createTextNode(text));

const $top = <T extends LexicalNode>(node: T) => $setDepth(node, 0);

test("lists compile once with rich text and each item's hidden state", () => {
  const editor = newEditor();
  run(editor, () =>
    $getRoot().append(
      $createFormTitleNode(),
      $createBulletNode().append($createTextNode("one").toggleFormat("bold")),
      $setSettings($text($createBulletNode(), "two"), { hidden: true }),
      $text($createBulletNode(), "three"),
    ),
  );
  const list = blocks(compileForm(editor.getEditorState()))[0]!;
  expect(list.type).toBe("list");

  if (list.type !== "list") throw new Error("Expected a list");
  expect(list.ordered).toBe(false);
  expect(list.id).toBe(list.items[0]!.id);
  expect(list.items.map(({ markdown, hidden }) => ({ markdown, hidden }))).toEqual([
    { markdown: "**one**", hidden: undefined },
    { markdown: "two", hidden: true },
    { markdown: "three", hidden: undefined },
  ]);
  expect(blocks(compileForm(editor.getEditorState()))).toHaveLength(1);
});

test("dropdown and checkbox follow-ups use the right condition and lone-checkbox rail", () => {
  for (const [kind, count, operator, value, indent] of [
    ["dropdown", 2, "equal", "yes", undefined],
    ["checkboxes", 2, "in", ["yes"], undefined],
    ["checkboxes", 1, "in", ["yes"], true],
  ] as const) {
    const editor = newEditor();
    run(editor, () =>
      $getRoot().append(
        $createFormTitleNode(),
        $text($createQuestionNode(), "Permission"),
        $text($createOptionNode(kind), "Yes"),
        $text($setDepth($createParagraphNode(), 1), "Follow-up"),
        ...(count === 2 ? [$text($top($createOptionNode(kind)), "No")] : []),
      ),
    );
    migrate(editor);
    const [question, followUp] = blocks(compileForm(editor.getEditorState()));
    expect(question!.type).toBe("question");

    if (question!.type !== "question") throw new Error("Expected a question");
    expect(followUp!.under).toBe(question!.options[0]!.id);
    expect(followUp!.shownWhen).toEqual([
      {
        type: "fieldConditionalOn",
        targetFieldId: "permission",
        operator,
        value: value === "yes" ? value : [...value],
      },
    ]);
    expect(followUp!.indent).toBe(indent);
  }
});

test("an option inside a show-hide carries the option then section condition and an indent", () => {
  const editor = newEditor();
  run(editor, () =>
    $getRoot().append(
      $createFormTitleNode(),
      $text($createShowHideNode(), "Extra questions"),
      $text($setDepth($createQuestionNode(), 1), "Permission"),
      $text($setDepth($createOptionNode("multiple-choice"), 1), "Yes"),
      $text($setDepth($createParagraphNode(), 2), "Follow-up"),
      $text($setDepth($createOptionNode("multiple-choice"), 1), "No"),
    ),
  );
  migrate(editor);
  const [, question, followUp] = blocks(compileForm(editor.getEditorState()));
  expect(question!.shownWhen).toEqual([
    {
      type: "fieldConditionalOn",
      targetFieldId: "extra-questions",
      operator: "equal",
      value: true,
    },
  ]);
  expect(followUp!.shownWhen).toEqual([
    {
      type: "fieldConditionalOn",
      targetFieldId: "permission",
      operator: "equal",
      value: "yes",
    },
    {
      type: "fieldConditionalOn",
      targetFieldId: "extra-questions",
      operator: "equal",
      value: true,
    },
  ]);
  expect(followUp!.indent).toBe(true);
});

test("a migrated deeper reveal carries every ancestor answer condition", () => {
  const editor = newEditor();
  run(editor, () =>
    $getRoot().append(
      $createFormTitleNode(),
      $text($createQuestionNode(), "First"),
      $text($createOptionNode("multiple-choice"), "Yes"),
      $text($setDepth($createQuestionNode(), 1), "Second"),
      $text($setDepth($createOptionNode("multiple-choice"), 1), "Yes"),
      $text($setDepth($createQuestionNode(), 2), "Third"),
      $text($setDepth($createOptionNode("multiple-choice"), 2), "Yes"),
      $text($setDepth($createParagraphNode(), 3), "Deepest"),
    ),
  );
  migrate(editor);

  const last = blocks(compileForm(editor.getEditorState())).find(
    (block) => block.type === "text" && block.markdown === "Deepest",
  )!;

  expect(last.depth).toBe(3);
  expect(last.shownWhen).toEqual(
    ["first", "second", "third"].map((targetFieldId) => ({
      type: "fieldConditionalOn",
      targetFieldId,
      operator: "equal",
      value: "yes",
    })),
  );
  expect(last.indent).toBeUndefined();
});

test("preflight reports empty summaries, disclosures and callouts", () => {
  const editor = newEditor();
  run(editor, () =>
    $getRoot().append(
      $createFormTitleNode(),
      $createShowHideNode(),
      $text($createShowHideNode(), "No content"),
      $createWarningNode(),
      $createInsetNode(),
    ),
  );
  const issues = preflight(compileForm(editor.getEditorState()));
  expect(
    issues.filter(({ code }) => code === "section-summary").map(({ message }) => message),
  ).toEqual(["Write the show/hide’s summary: name what it reveals, like ‘What is a parish?’"]);
  expect(issues.filter(({ code }) => code === "section-empty")).toHaveLength(2);
  expect(
    issues.filter(({ code }) => code === "callout-empty").map(({ message }) => message),
  ).toEqual(["Write the warning, or delete it", "Write the inset text, or delete it"]);
});

test("preflight traces a nested disclosure through an option and its owning question", () => {
  const editor = newEditor();
  run(editor, () =>
    $getRoot().append(
      $createFormTitleNode(),
      $text($createShowHideNode(), "Outer"),
      $text($setDepth($createQuestionNode(), 1), "Permission"),
      $text($setDepth($createOptionNode("multiple-choice"), 1), "Yes"),
      $text($setDepth($createShowHideNode(), 2), "Inner"),
      $text($setDepth($createParagraphNode(), 3), "Contents"),
    ),
  );
  expect(
    preflight(compileForm(editor.getEditorState())).filter(
      ({ code }) => code === "nested-show-hide",
    ),
  ).toHaveLength(1);
});

test("preflight validates content field IDs against questions and other content blocks", () => {
  const editor = newEditor();
  run(editor, () =>
    $getRoot().append(
      $createFormTitleNode(),
      $text($createQuestionNode(), "Question"),
      $createInputNode(),
      $text($createInsetNode(), "A note"),
      $text($createWarningNode(), "A warning"),
    ),
  );
  const schema = compileForm(editor.getEditorState());
  const callouts = blocks(schema).filter((block) => block.type === "callout");
  callouts[0]!.fieldId = questions(schema)[0]!.fieldId;
  callouts[1]!.fieldId = "Invalid ID";
  expect(
    preflight(schema)
      .filter(({ code }) => code === "field-id")
      .map(({ message }) => message),
  ).toEqual([
    "Another block already uses this ID",
    "Use lowercase letters, numbers, and hyphens only (e.g. birth-registration)",
  ]);
});

test("logic can target nested questions, hints, options and list items without competing ownership", () => {
  const editor = newEditor();
  run(editor, () => {
    const host = $text($createOptionNode("multiple-choice"), "Yes");
    const title = $text($setDepth($createQuestionNode(), 1), "Follow-up");
    const hint = $text($setDepth($createParagraphNode(), 1), "Help");
    const answer = $text($setDepth($createOptionNode(), 1), "Confirm");
    const item = $text($setDepth($createBulletNode(), 1), "Document");
    const logic = $top($createWidgetNode("conditional-logic"));
    $getRoot().append(
      $createFormTitleNode(),
      $text($createQuestionNode(), "Permission"),
      host,
      title,
      hint,
      answer,
      item,
      logic,
    );
    $settle();
    const key = $questionKey(answer);

    const ids = [
      key,
      `${key}:${key}`,
      $blockId(title),
      $blockId(hint),
      $blockId(answer),
      $blockId(item),
    ];

    $setSettings(logic, {
      actions: ids.map((id, i) => ({
        id: String(i),
        type: i % 2 ? "HIDE_BLOCKS" : "SHOW_BLOCKS",
        ...(i % 2 ? { hideBlocks: [id] } : { showBlocks: [id] }),
      })),
    });
  });
  const schema = compileForm(editor.getEditorState());
  const logic = blocks(schema).find((block) => block.type === "logic")!;

  if (logic.type !== "logic") throw new Error("Expected logic");

  for (const action of logic.actions) {
    const one = {
      ...schema,
      pages: schema.pages.map((page) => ({
        ...page,
        blocks: page.blocks.map((block) =>
          block === logic ? { ...logic, actions: [action] } : block,
        ),
      })),
    };

    expect(preflight(one).filter(({ code }) => code === "logic-owned-block")).toEqual([]);
    expect(logicIssues(one).filter(({ code }) => code === "missing-reference")).toEqual([]);
  }
});
