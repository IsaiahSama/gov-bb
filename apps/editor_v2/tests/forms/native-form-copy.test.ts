import { expect, test } from "vitest";
import {
  $createTextNode,
  $getRoot,
  RootNode,
  UNDO_COMMAND,
  REDO_COMMAND,
  type LexicalNode,
} from "lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { registerEditorHistory } from "../../src/editor/core/history";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { lexicalToFormMarkdown } from "../../src/converters/lexical-to-form-markdown";
import { formMarkdownToLexical } from "../../src/converters/form-markdown-to-lexical";
import {
  $duplicateBlocks,
  $duplicateQuestion,
  $removeBlocks,
  $restoreCopiedOptionValues,
} from "../../src/forms/canvas/structure/structure-blocks";
import { $native } from "../../src/forms/formats/native/native-state";
import {
  $blockGroup,
  $deepCopy,
  $isQuestionNode,
  $setSettings,
} from "../../src/forms/canvas/form-nodes";
import { $remapCopies, $updateMentions } from "../../src/forms/mentions/mention-editor";
import { $mentionField, $mentionsIn } from "../../src/forms/mentions/mention-node";
import { $nativeTargets } from "../../src/forms/conditional-logic/logic-native-authoring";
import { $renameNativeIds } from "../../src/forms/formats/native/native-copy";
import {
  nativeBlocks,
  remapNativeForm,
  type AnyFormDefinition,
  type QuestionBase,
} from "../../src/forms/formats/native/schema";
import repeat from "../fixtures/forms/v2/examples/repeat-example.json";

function example(): AnyFormDefinition {
  return {
    schemaVersion: 2,
    id: "copy-test",
    title: "Copy",
    mode: "application",
    locale: "en-BB",
    timeZone: "America/Barbados",
    settings: { visibility: "draft", hiddenAnswers: "retain" },
    steps: [
      {
        id: "page",
        type: "page",
        role: "questions",
        title: "Details",
        elements: [
          {
            id: "choice",
            type: "question",
            kind: "choice",
            key: "choice",
            label: "Choice",
            hint: [{ id: "hint", type: "content", kind: "paragraph", content: "Helpful text" }],
            config: { selection: "single" },
            options: [
              { id: "first", value: 0, label: "Zero" },
              { id: "second", value: 5, label: "Five" },
            ],
          },
        ],
      },
    ],
  };
}

function setup(form: AnyFormDefinition | typeof repeat = example()) {
  const result = formSchemaToLexical(form, govbbFormEditor);
  expect(result.diagnostics).toEqual([]);

  if (result.status !== "ready") throw Error("Import failed");

  return createHeadlessEditor(govbbFormEditor, result.state);
}

function exported(editor: ReturnType<typeof setup>) {
  const result = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
  expect(result.diagnostics).toEqual([]);

  if (result.status !== "ready") throw Error("Export failed");

  return result.schema;
}

const questions = (form: AnyFormDefinition) =>
  nativeBlocks(form).filter((block): block is QuestionBase => block.type === "question");

test("native whole-question copies preserve typed values and hints, with one undo and stable Markdown reload", async () => {
  const editor = setup(),
    unregister = registerEditorHistory(editor);

  try {
    editor.update(() => $duplicateQuestion($getRoot().getChildren().find($isQuestionNode)!), {
      discrete: true,
    });

    const form = exported(editor),
      [original, copy] = questions(form);

    // A copy takes its original's id with the next free suffix; its key follows that id (#41)
    expect(original?.id).toBe("choice");
    expect(copy?.id).toBe("choice-2");
    expect(copy).not.toHaveProperty("key");
    expect(copy?.options?.map((option) => option.value)).toEqual([0, 5]);
    expect(copy?.hint).toMatchObject([{ content: "Helpful text" }]);
    const hint = copy?.hint;

    if (!Array.isArray(hint) || !hint[0] || typeof hint[0] === "string" || !("id" in hint[0]))
      throw Error("Expected copied block hint");
    expect(hint[0].id).toBe("hint-2");
    editor.dispatchCommand(UNDO_COMMAND, undefined);
    await Promise.resolve();
    expect(questions(exported(editor))).toHaveLength(1);
    editor.dispatchCommand(REDO_COMMAND, undefined);
    await Promise.resolve();
    expect(questions(exported(editor))[1]).toEqual(copy);

    const markdown = lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor),
      parsed = formMarkdownToLexical(markdown, govbbFormEditor);

    expect(parsed.state).toBeDefined();
    const reloaded = createHeadlessEditor(govbbFormEditor, parsed.state!);

    try {
      expect(questions(exported(reloaded))).toEqual([original!, copy!]);
    } finally {
      reloaded.dispose();
    }
  } finally {
    unregister();
    editor.dispose();
  }
});

test("renaming ids rewrites logic, mentions, calculated references and layout, and undoes in one step (#41)", async () => {
  const form = example();
  form.steps[0]!.elements.push(
    {
      id: "detail",
      type: "question",
      kind: "text",
      label: "Detail",
      visible: false,
      layout: { under: { question: "choice", option: "second" } },
    },
    { id: "name", type: "question", kind: "text", label: "Name" },
    { id: "greeting", type: "content", kind: "paragraph", content: ["Hello ", { answer: "name" }] },
    { id: "email", type: "question", kind: "email", label: "Email" },
  );
  form.steps.push({ id: "next", type: "page", role: "questions", title: "Next", elements: [] });
  form.calculated = [
    {
      id: "shout",
      valueType: "string",
      expression: { op: "concat", args: [{ answer: "name" }, "!"] },
    },
  ];
  form.logic = [
    {
      id: "show",
      when: { op: "eq", left: { answer: "name" }, right: { value: "shout" } },
      actions: [
        { type: "setVisible", targets: ["detail", "greeting"], value: true },
        { type: "goTo", from: "page", target: "next" },
      ],
    },
  ];
  form.settings.notifications = { applicant: { enabled: true, recipient: { answer: "email" } } };

  const renamed = new Map([
    ["choice", "colour"],
    ["name", "full-name"],
    ["greeting", "hello"],
    ["shout", "loud-name"],
    ["email", "contact-email"],
    ["next", "more"],
  ]);

  const editor = setup(form),
    unregister = registerEditorHistory(editor),
    before = exported(editor);

  try {
    editor.update(() => $renameNativeIds(renamed), { discrete: true });
    const after = exported(editor);
    expect(after).not.toEqual(before);
    expect(after).toEqual(remapNativeForm(before, { blocks: renamed }));

    editor.dispatchCommand(UNDO_COMMAND, undefined);
    await Promise.resolve();
    expect(exported(editor)).toEqual(before);
    editor.dispatchCommand(REDO_COMMAND, undefined);
    await Promise.resolve();
    expect(exported(editor)).toEqual(after);

    const markdown = lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor),
      reloaded = createHeadlessEditor(
        govbbFormEditor,
        formMarkdownToLexical(markdown, govbbFormEditor).state!,
      );

    try {
      expect(exported(reloaded)).toEqual(after);
    } finally {
      reloaded.dispose();
    }

    // A mention keeps its text in step with its question's label, found by its field
    editor.registerNodeTransform(RootNode, (root) => $updateMentions(root, new Set()));
    editor.update(
      () => {
        const label = $getRoot()
          .getChildren()
          .find((node) => $isQuestionNode(node) && $native(node).owner === "full-name")!;

        if ($isQuestionNode(label)) label.clear().append($createTextNode("Your full name"));
      },
      { discrete: true },
    );
    editor.read(() => {
      const [mention] = $mentionsIn($getRoot());
      expect($mentionField(mention!)).toBe("full-name");
      expect(mention!.getTextContent()).toContain("Your full name");
    });
  } finally {
    unregister();
    editor.dispose();
  }
});

test("a copy pasted above its original takes the next id, and a cut question pasted back keeps its own (#41)", () => {
  const editor = setup();

  const paste = (cut: boolean) =>
    editor.update(
      () => {
        const label = $getRoot()
          .getChildren()
          .find((node) => $isQuestionNode(node) && $native(node).owner === "choice")!;

        const group = $blockGroup(label),
          pairs = group.map((node): [LexicalNode, LexicalNode] => [node, $deepCopy(node)]);

        for (const [, copy] of pairs) label.insertBefore(copy);

        if (cut) for (const node of group) node.remove();
        $restoreCopiedOptionValues(pairs);
        $remapCopies(pairs);
      },
      { discrete: true },
    );

  try {
    paste(false);
    expect(questions(exported(editor)).map((question) => question.id)).toEqual([
      "choice-2",
      "choice",
    ]);
    paste(true);
    expect(questions(exported(editor)).map((question) => question.id)).toEqual([
      "choice-2",
      "choice",
    ]);
  } finally {
    editor.dispose();
  }
});

test("a question pasted onto another page keeps its submitted key; a copy on its own page takes the next (#42)", () => {
  const form = example();
  form.steps.push({
    id: "other",
    type: "page",
    role: "questions",
    title: "Other",
    elements: [{ id: "email", type: "question", kind: "email", label: "Email" }],
  });

  // Pastes a copy of the choice question before its label, or after the other page's email question
  const paste = (onOtherPage: boolean) => {
    const editor = setup(form);

    try {
      editor.update(
        () => {
          const nodes = $getRoot().getChildren(),
            label = nodes.find(
              (node) => $isQuestionNode(node) && $native(node).owner === "choice",
            )!,
            pairs = $blockGroup(label).map((node): [LexicalNode, LexicalNode] => [
              node,
              $deepCopy(node),
            ]);

          let at = nodes.find((node) => $native(node).question?.id === "email")!;

          for (const [, copy] of pairs)
            if (onOtherPage) at = at.insertAfter(copy);
            else label.insertBefore(copy);
          $restoreCopiedOptionValues(pairs);
          $remapCopies(pairs);
        },
        { discrete: true },
      );

      return questions(exported(editor)).map((question) => [question.id, question.key]);
    } finally {
      editor.dispose();
    }
  };

  // Keys are unique per page, so another page can submit the same name
  expect(paste(true)).toEqual([
    ["choice", undefined],
    ["email", undefined],
    ["choice-2", "choice"],
  ]);
  // On its own page the key moves on with the id
  expect(paste(false)).toEqual([
    ["choice-2", undefined],
    ["choice", undefined],
    ["email", undefined],
  ]);
});

test("a copied keyless calculated value's id, its submitted key too, avoids other values' keys (#42)", () => {
  const form = example();
  form.calculated = [
    { id: "total", valueType: "number", expression: 1 },
    { id: "other", valueType: "number", key: "total-2", expression: 2 },
  ];
  const editor = setup(form);

  try {
    editor.update(
      () =>
        $duplicateBlocks([
          $getRoot()
            .getChildren()
            .find((node) => $native(node).calculated?.id === "total")!,
        ]),
      { discrete: true },
    );
    expect(
      nativeBlocks(exported(editor)).flatMap((block) =>
        block.type === "calculated" ? [[block.id, block.key]] : [],
      ),
    ).toEqual([
      ["total", undefined],
      ["total-3", undefined],
      ["other", "total-2"],
    ]);
  } finally {
    editor.dispose();
  }
});

test("a copied keyless calculated value on a repeating page avoids that page's question keys too (#43)", () => {
  // Its key shares the page's scope with the questions there, as v2's checkIdsAndKeys holds it
  const form = example();
  form.steps.push({
    id: "members",
    type: "page",
    role: "questions",
    title: "Members",
    repeat: { key: "members", min: 1, addLabel: "Add another" },
    elements: [{ id: "count", type: "question", kind: "number", key: "total-2", label: "Count" }],
  });
  form.calculated = [{ id: "total", valueType: "number", expression: 1, scope: "members" }];
  const editor = setup(form);

  try {
    editor.update(
      () =>
        $duplicateBlocks([
          $getRoot()
            .getChildren()
            .find((node) => $native(node).calculated?.id === "total")!,
        ]),
      { discrete: true },
    );
    expect(exported(editor).calculated).toEqual([
      { id: "total", valueType: "number", expression: 1, scope: "members" },
      { id: "total-3", valueType: "number", expression: 1, scope: "members" },
    ]);
  } finally {
    editor.dispose();
  }
});

test("a single copied option stays in its question and allocates a distinct value of the same type", () => {
  const editor = setup();

  try {
    editor.update(
      () =>
        $duplicateBlocks([
          $getRoot()
            .getChildren()
            .find((node) => $native(node).option?.id === "first")!,
        ]),
      { discrete: true },
    );

    const form = exported(editor),
      [question] = questions(form);

    expect(questions(form)).toHaveLength(1);
    expect(question?.id).toBe("choice");
    expect(question).not.toHaveProperty("key");
    expect(question?.options?.map((option) => option.value)).toEqual([0, 1, 5]);
    expect(new Set(question?.options?.map((option) => option.id)).size).toBe(3);
  } finally {
    editor.dispose();
  }
});

test("pasting an option into another question adopts its identity and allocates a value against its options", async () => {
  const form = example();
  form.steps[0]!.elements.push({
    id: "destination",
    type: "question",
    kind: "choice",
    key: "destination",
    label: "Destination",
    config: { selection: "single" },
    options: [
      { id: "destination-first", value: 0, label: "Zero" },
      { id: "destination-second", value: 1, label: "One" },
    ],
  });

  const editor = setup(form),
    unregister = registerEditorHistory(editor),
    before = exported(editor);

  try {
    editor.update(
      () => {
        const nodes = $getRoot().getChildren(),
          original = nodes.find((node) => $native(node).option?.id === "first")!,
          destination = nodes.find((node) => $native(node).option?.id === "destination-second")!,
          copy = $deepCopy(original);

        destination.insertAfter(copy);
        $restoreCopiedOptionValues([[original, copy]]);
        $remapCopies([[original, copy]]);
        expect($native(copy).question?.id).toBe("destination");
        expect($native(copy).question).not.toHaveProperty("key");
        expect($native(copy).owner).toBe("destination");
        expect($native(copy).option?.id).not.toBe("first");
        expect($native(copy).option?.value).toBe(2);
      },
      { discrete: true },
    );

    const after = exported(editor),
      [original, destination] = questions(after);

    expect(questions(after)).toHaveLength(2);
    expect(original).toEqual(questions(before)[0]);
    expect(destination?.id).toBe("destination");
    expect(destination).not.toHaveProperty("key");
    expect(destination?.options?.map((option) => option.value)).toEqual([0, 1, 2]);
    expect(destination?.options?.slice(0, 2)).toEqual(questions(before)[1]?.options);
    editor.dispatchCommand(UNDO_COMMAND, undefined);
    await Promise.resolve();
    expect(exported(editor)).toEqual(before);
    editor.dispatchCommand(REDO_COMMAND, undefined);
    await Promise.resolve();
    expect(exported(editor)).toEqual(after);

    const markdown = lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor),
      parsed = formMarkdownToLexical(markdown, govbbFormEditor);

    expect(parsed.state).toBeDefined();
    const reloaded = createHeadlessEditor(govbbFormEditor, parsed.state!);

    try {
      expect(exported(reloaded)).toEqual(after);
    } finally {
      reloaded.dispose();
    }
  } finally {
    unregister();
    editor.dispose();
  }
});

test("deleting the first option keeps logical question identity and metadata on remaining options", () => {
  const editor = setup();

  try {
    editor.update(
      () =>
        $removeBlocks([
          $getRoot()
            .getChildren()
            .find((node) => $native(node).option?.id === "first")!,
        ]),
      { discrete: true },
    );
    expect(questions(exported(editor))[0]).toMatchObject({
      id: "choice",
      options: [{ id: "second", value: 5 }],
    });
  } finally {
    editor.dispose();
  }
});

test("repeated page copies keep local answer keys while remapping local and preserving explicit form references", () => {
  const editor = setup(repeat);

  try {
    editor.update(
      () => {
        const page = $getRoot()
          .getChildren()
          .find((node) => $native(node).page?.id === "household-members-page")!;

        $setSettings(page, { folded: true });
        $duplicateBlocks([page]);
      },
      { discrete: true },
    );

    const form = exported(editor),
      blocks = nativeBlocks(form),
      pages = blocks.filter((block) => block.type === "page" && block.repeat);

    expect(pages).toHaveLength(2);
    expect(pages[1]).toMatchObject({ repeat: { key: "members-2" } });

    const originalIndex = blocks.indexOf(pages[0]!),
      copiedIndex = blocks.indexOf(pages[1]!);

    const originalNames = blocks
      .slice(originalIndex + 1, copiedIndex)
      .filter((block): block is QuestionBase => block.type === "question")
      .map((block) => block.key);

    const copiedQuestions = blocks
      .slice(copiedIndex + 1)
      .filter((block): block is QuestionBase => block.type === "question");

    expect(copiedQuestions.map((block) => block.key)).toEqual(originalNames);
    expect(
      copiedQuestions.every(
        (block) =>
          !["member-name", "member-no-national-id", "member-national-id", "member-phones"].includes(
            block.id,
          ),
      ),
    ).toBe(true);
    const copiedLogic = blocks.slice(copiedIndex + 1).find((block) => block.type === "logic");
    expect(JSON.stringify(copiedLogic)).toContain(
      '"answer":"include-phone-numbers","scope":"form"',
    );
    expect(JSON.stringify(copiedLogic)).not.toContain('"answer":"member-no-national-id"');
  } finally {
    editor.dispose();
  }
});

test("accordion copies remap inline options and expose them to conditional targets", () => {
  const form = example();
  const question = questions(form)[0]!;
  question.config = {
    selection: "multiple",
    presentation: "accordion",
    groups: [{ id: "group", label: "Group", higherRisk: false, optionIds: ["first", "second"] }],
  };
  const editor = setup(form);

  try {
    editor.update(() => $duplicateQuestion($getRoot().getChildren().find($isQuestionNode)!), {
      discrete: true,
    });
    const [original, copy] = questions(exported(editor));
    expect(copy?.options?.map((option) => option.value)).toEqual([0, 5]);
    expect(copy?.options?.map((option) => option.id)).not.toEqual(
      original?.options?.map((option) => option.id),
    );
    expect(copy?.config).toMatchObject({
      groups: [{ higherRisk: false, optionIds: copy?.options?.map((option) => option.id) }],
    });
    editor.getEditorState().read(
      () => {
        const targets = $nativeTargets();
        expect(
          targets.questions
            .find((target) => target.value === copy?.id)
            ?.options.map((option) => option.value),
        ).toEqual(copy?.options?.map((option) => option.id));
      },
      { editor },
    );
  } finally {
    editor.dispose();
  }
});
