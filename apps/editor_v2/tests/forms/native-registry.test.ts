import {
  jsonSettings,
  settingsArray,
  settingsObject,
  settingText,
} from "../helpers/serialized-test-data";
import { expect, test } from "vitest";
import { $createParagraphNode, $getRoot } from "lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { executeAction, $availableActions } from "../../src/editor/core/actions";
import { defineFormEditor } from "../../src/forms/definition";
import {
  defineFormRegistry,
  defineFormRegistryEntry,
} from "../../src/forms/form-registry/definition";
import { FormRegistryModule } from "../../src/forms/canvas/form-registry-module";
import {
  prepareRegistryEntry,
  $instantiateRegistryEntry,
  createRegistryForm,
} from "../../src/forms/canvas/form-registry-insertion";
import { $insertBlocks } from "../../src/forms/canvas/form-insertion";
import { question, content, option, rule } from "../../src/forms/form-registry/builders";
import { validateFormDefinition } from "../../src/forms/formats/native/schema";
import type { Expression } from "../../src/forms/formats/native/schema/types";
import { validateRegistryEntry } from "../../src/forms/form-registry/validation";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { govbbFormEditor, govbbFormModules } from "../../src/presets/govbb-form";
import { demoForm, demoFormEntry } from "../../src/presets/form-registry/demo";
import { emptyNativeForm, nativeHost, nativeOutput } from "../helpers/native-form";
import { nativeBlocks } from "../../src/forms/formats/native/schema/references";

const fragment = (
  blocks: Parameters<typeof prepareRegistryEntry>[0]["blocks"],
  externalReferences?: string[],
) =>
  defineFormRegistryEntry({
    scope: "fragment",
    key: "native/test",
    version: 1,
    title: "Native test",
    description: "Native copy",
    blocks,
    ...(externalReferences && { externalReferences }),
  });

const choice = (id: string) =>
  question({
    id,
    key: id,
    kind: "choice",
    label: id,
    config: { selection: "single", presentation: "radio" },
    options: [
      option({ id: "yes", label: "Yes", value: false }),
      option({ id: "no", label: "No", value: true }),
    ],
  });

test("option identities are scoped by question, and literal false, strings, keys and explicit scopes survive copying", () => {
  const entry = fragment([
    choice("one"),
    choice("two"),
    rule({
      id: "rule",
      rules: [
        {
          id: "when",
          when: { op: "selected", question: "two", option: "yes", scope: "form" },
          actions: [
            { type: "setVisible", targets: [{ question: "one", option: "yes" }], value: false },
          ],
        },
      ],
    }),
  ]);

  const copied = prepareRegistryEntry(entry, govbbFormEditor).blocks;

  const one = copied[0]!,
    two = copied[1]!,
    logic = copied[2]!;

  expect(one.type).toBe("question");
  expect(two.type).toBe("question");
  expect(logic.type).toBe("logic");

  if (one.type !== "question" || two.type !== "question" || logic.type !== "logic") return;
  expect(one.options![0]!.id).not.toBe(two.options![0]!.id);
  expect(one.options!.map((option) => option.value)).toEqual([false, true]);
  expect(logic.rules[0]!.when).toEqual({
    op: "selected",
    question: two.id,
    option: two.options![0]!.id,
    scope: "form",
  });
  expect(logic.rules[0]!.actions[0]).toEqual({
    type: "setVisible",
    targets: [{ question: one.id, option: one.options![0]!.id }],
    value: false,
  });
  const deleted = structuredClone(entry);
  const deletedQuestion = deleted.blocks[1];

  if (deletedQuestion?.type !== "question") throw Error("Expected copied question");
  deletedQuestion.options!.shift();
  expect(() => prepareRegistryEntry(deleted, govbbFormEditor)).toThrow(`"two" has no option "yes"`);
});

test("structured hint and list-item identities remap without changing rich literal text", () => {
  const entry = fragment([
    question({
      id: "answer",
      key: "answer",
      kind: "text",
      label: "answer",
      hint: [{ id: "help", type: "content", kind: "paragraph", content: "answer" }],
    }),
    content({
      id: "list",
      kind: "list",
      config: { ordered: false, items: [{ id: "same", content: "help" }] },
    }),
    rule({
      id: "logic",
      rules: [
        {
          id: "show",
          when: true,
          actions: [
            { type: "setVisible", targets: ["help", { list: "list", item: "same" }], value: true },
          ],
        },
      ],
    }),
  ]);

  const prepared = prepareRegistryEntry(entry, govbbFormEditor);

  const q = prepared.blocks[0]!,
    list = prepared.blocks[1]!,
    logic = prepared.blocks[2]!;

  if (q.type !== "question" || list.type !== "content" || logic.type !== "logic")
    throw Error("Bad copy");

  const hint = settingsObject(settingsArray(jsonSettings({ hint: q.hint }).hint)[0]);
  const items = settingsArray(jsonSettings(list.config).items).map(settingsObject);

  expect(hint.content).toBe("answer");
  expect(logic.rules[0]!.actions[0]).toEqual({
    type: "setVisible",
    targets: [settingText(hint.id), { list: list.id, item: settingText(items[0]!.id) }],
    value: true,
  });
});

test("an item's own item gets a new id its logic follows, and a context's items copy as they are (#271)", () => {
  const entry = fragment([
    content({
      id: "list",
      kind: "list",
      config: {
        items: [{ id: "parent", content: "Parent", items: [{ id: "child", content: "Child" }] }],
      },
    }),
    content({ id: "contacts", kind: "list", config: { items: { context: "polyclinicContact" } } }),
    rule({
      id: "logic",
      rules: [
        {
          id: "show",
          when: true,
          actions: [
            { type: "setVisible", targets: [{ list: "list", item: "child" }], value: true },
          ],
        },
      ],
    }),
  ]);

  const [list, contacts, logic] = prepareRegistryEntry(entry, govbbFormEditor).blocks;

  if (list?.type !== "content" || contacts?.type !== "content" || logic?.type !== "logic")
    throw Error("Bad copy");

  const [parent] = settingsArray(jsonSettings(list.config).items).map(settingsObject);
  const child = settingsObject(settingsArray(parent!.items)[0]);

  expect(settingText(child.id)).not.toBe("child");
  expect(child.content).toBe("Child");
  expect(logic.rules[0]!.actions[0]).toEqual({
    type: "setVisible",
    targets: [{ list: list.id, item: settingText(child.id) }],
    value: true,
  });
  expect(contacts.config).toEqual({ items: { context: "polyclinicContact" } });
});

test("an explicitly bound external reference stays external and is rechecked against the destination", () => {
  const destination = {
    ...structuredClone(emptyNativeForm),
    steps: [
      {
        ...emptyNativeForm.steps[0]!,
        elements: [question({ id: "outside", key: "outside", kind: "text", label: "Existing" })],
      },
    ],
  };

  const entry = fragment(
    [
      content({
        id: "summary",
        kind: "paragraph",
        content: ["Existing: ", { answer: "outside", scope: "form" }],
      }),
    ],
    ["outside"],
  );

  const editor = nativeHost(govbbFormEditor, destination);

  try {
    const prepared = prepareRegistryEntry(entry, govbbFormEditor);
    editor.update(
      () => $insertBlocks($instantiateRegistryEntry(prepared), $getRoot().getLastChild()),
      { discrete: true },
    );
    expect(nativeBlocks(nativeOutput(editor)).at(-1)).toMatchObject({
      content: ["Existing: ", { answer: "outside", scope: "form" }],
    });
    const missing = nativeHost();

    try {
      missing.update(
        () =>
          expect(() =>
            $instantiateRegistryEntry(prepareRegistryEntry(entry, govbbFormEditor)),
          ).toThrow("no longer exists"),
        { discrete: true },
      );
    } finally {
      missing.dispose();
    }
  } finally {
    editor.dispose();
  }

  expect(() => prepareRegistryEntry(fragment(entry.blocks), govbbFormEditor)).toThrow(
    `"outside" names no question`,
  );
});

// Only the id a reference names is external: a local question's option is not, though its id is declared (#200)
test("a declared external id doesn't excuse a local question's missing option", () => {
  const logic = (rules: Parameters<typeof rule>[0]["rules"]) =>
    fragment([choice("local-choice"), rule({ id: "logic", rules })], ["outside"]);

  expect(() =>
    prepareRegistryEntry(
      logic([
        {
          id: "when",
          when: { op: "selected", question: "local-choice", option: "outside" },
          actions: [{ type: "setVisible", targets: ["local-choice"], value: true }],
        },
      ]),
      govbbFormEditor,
    ),
  ).toThrow(`"local-choice" has no option "outside"`);

  expect(() =>
    prepareRegistryEntry(
      logic([
        {
          id: "show",
          when: true,
          actions: [
            {
              type: "setVisible",
              targets: [{ question: "local-choice", option: "outside" }],
              value: true,
            },
          ],
        },
      ]),
      govbbFormEditor,
    ),
  ).toThrow(`"local-choice" has no option "outside"`);
});

test("an entry with an external reference still gets the canvas's own checks (#200)", () => {
  const entry = fragment(
    [
      content({
        id: "summary",
        kind: "paragraph",
        content: [{ answer: "outside", scope: "form" }],
      }),
      rule({
        id: "logic",
        rules: [
          {
            id: "ordered",
            when: { op: "gt", left: "b", right: "a" },
            actions: [{ type: "setVisible", targets: ["summary"], value: true }],
          },
        ],
      }),
    ],
    ["outside"],
  );

  expect(() => prepareRegistryEntry(entry, govbbFormEditor)).toThrow(
    "Ordered comparisons require numbers, dates or times",
  );
});

test("an external question, option, value, list item and block register when declared (#200)", () => {
  const entry = fragment(
    [
      content({
        id: "summary",
        kind: "paragraph",
        content: [
          { answer: "outside", scope: "form" },
          { value: "outside-value", scope: "form" },
        ],
      }),
      rule({
        id: "logic",
        rules: [
          {
            id: "show",
            when: {
              op: "all",
              conditions: [
                { op: "selected", question: "outside", option: "yes", scope: "form" },
                { op: "contains", left: { answer: "outside-text", scope: "form" }, right: "x" },
              ],
            },
            actions: [
              {
                type: "setVisible",
                targets: [
                  { question: "outside", option: "yes" },
                  { list: "outside-list", item: "first" },
                  "outside-block",
                ],
                value: true,
              },
            ],
          },
        ],
      }),
    ],
    ["outside", "outside-text", "outside-value", "outside-list", "outside-block"],
  );

  expect(prepareRegistryEntry(entry, govbbFormEditor).blocks).toHaveLength(2);
});

// The text check skips only what reads an external id, through an operation too (#200)
const textComparison = (
  left: Expression,
  right: Expression = "x",
  blocks: Parameters<typeof fragment>[0] = [],
) =>
  fragment(
    [
      ...blocks,
      content({ id: "summary", kind: "paragraph", content: "Summary" }),
      rule({
        id: "logic",
        rules: [
          {
            id: "text",
            when: { op: "contains", left, right },
            actions: [{ type: "setVisible", targets: ["summary"], value: true }],
          },
        ],
      }),
    ],
    ["outside", "outside-value"],
  );

test("a text comparison over an operation on an external read registers (#200)", () => {
  for (const read of [
    { answer: "outside", scope: "form" },
    { value: "outside-value", scope: "form" },
  ] as const)
    expect(
      prepareRegistryEntry(textComparison({ op: "coalesce", args: [read, ""] }), govbbFormEditor)
        .blocks,
    ).toHaveLength(2);
});

test("a text comparison over a local number is refused (#200)", () => {
  const entry = textComparison({ answer: "count" }, 5, [
    question({ id: "count", key: "count", kind: "number", label: "Count" }),
  ]);

  expect(() => prepareRegistryEntry(entry, govbbFormEditor)).toThrow(
    "Text comparisons require text operands",
  );
});

test("a block placed under a declared external block passes registry validation (#200)", () => {
  const entry = fragment(
    [
      content({
        id: "note",
        kind: "paragraph",
        content: "Note",
        layout: { under: { block: "outside-block" } },
      }),
    ],
    ["outside-block"],
  );

  expect(() => validateRegistryEntry(entry, govbbFormEditor)).not.toThrow();
  expect(() =>
    validateRegistryEntry({ ...entry, externalReferences: ["outside"] }, govbbFormEditor),
  ).toThrow(`"outside-block" names no question or content block`);
});

test("page entries insert at page boundaries and permit matching submitted keys in separate repeat scopes", () => {
  const page = defineFormRegistryEntry({
    scope: "page",
    key: "repeat-page",
    version: 1,
    title: "Members",
    description: "Repeated members",
    blocks: [
      {
        id: "members",
        type: "page",
        role: "questions",
        title: "Members",
        repeat: { key: "members", min: 1, max: 3, addLabel: "Add member" },
      },
      question({ id: "name", key: "name", kind: "text", label: "Name" }),
      content({ id: "echo", kind: "paragraph", content: [{ answer: "name", scope: "current" }] }),
    ],
  });

  const definition = defineFormEditor({
    modules: [
      ...govbbFormModules,
      FormRegistryModule(defineFormRegistry([page]), { key: "page-examples" }),
    ],
  });

  const editor = nativeHost(definition);

  try {
    for (let index = 0; index < 2; index++) {
      const targetKey = editor.read(() => $getRoot().getLastChild()!.getKey());
      expect(executeAction(editor, definition, page.key, { targetKey }).executed).toBe(true);
      editor.update(() => $getRoot().append($createParagraphNode()), { discrete: true });
    }

    // Ids are unique across the form; the second page's own scope keeps the key "name" (#41)
    const output = nativeOutput(editor, definition);
    expect(
      nativeBlocks(output)
        .filter((block) => block.type === "question")
        .map((block) => [block.id, block.type === "question" && block.key]),
    ).toEqual([
      ["name", undefined],
      ["name-2", "name"],
    ]);
    expect(
      nativeBlocks(output)
        .filter((block) => block.type === "page" && block.repeat)
        .map((block) => (block.type === "page" ? block.repeat?.key : undefined)),
    ).toEqual(["members", "members-2"]);
    editor.read(() => {
      const targetKey = $getRoot()
        .getChildren()
        .find((node) => node.getType() === "question")!
        .getKey();

      expect(
        $availableActions(editor, definition, { targetKey }).some(
          (action) => action.id === page.key,
        ),
      ).toBe(false);
    });
  } finally {
    editor.dispose();
  }
});

test("native complete-form registry creation keeps the entry's readable block ids while ordinary JSON import preserves them", () => {
  const first = createRegistryForm(demoFormEntry, govbbFormEditor),
    second = createRegistryForm(demoFormEntry, govbbFormEditor);

  expect(first.id).not.toBe(demoForm.id);
  expect(first.id).not.toBe(second.id);
  // A new form has nothing to clash with, so its blocks keep the entry's ids (#41)
  expect(nativeBlocks(first).map((block) => block.id)).toEqual(
    nativeBlocks(demoForm).map((block) => block.id),
  );
  expect(validateFormDefinition(first, govbbFormEditor.nativeCapabilities).status).toBe("ready");
  expect(govbbFormEditor.actions.some((action) => action.id === demoFormEntry.key)).toBe(false);
  const loaded = formSchemaToLexical(demoForm, govbbFormEditor);
  expect(loaded.status).toBe("ready");

  if (loaded.status !== "ready") return;
  const editor = createHeadlessEditor(govbbFormEditor, loaded.state);

  try {
    expect(nativeOutput(editor)).toEqual(demoForm);
  } finally {
    editor.dispose();
  }
});

test("a fragment inserted on another plain page keeps a key an earlier page submits (#42)", () => {
  const destination = {
    ...structuredClone(emptyNativeForm),
    steps: [
      {
        ...emptyNativeForm.steps[0]!,
        elements: [question({ id: "name", key: "name", kind: "text", label: "Name" })],
      },
      {
        id: "more",
        role: "questions" as const,
        title: "More",
        elements: [],
      },
    ],
  };

  const editor = nativeHost(govbbFormEditor, destination),
    entry = fragment([question({ id: "name", key: "name", kind: "text", label: "Name" })]);

  try {
    // The host's trailing paragraph is on the second page
    editor.update(
      () =>
        $getRoot().append(
          ...$instantiateRegistryEntry(prepareRegistryEntry(entry, govbbFormEditor)),
        ),
      { discrete: true },
    );
    expect(
      nativeOutput(editor).steps.map((step) => [
        step.id,
        step.elements.flatMap((block) =>
          block.type === "question" ? [[block.id, block.key]] : [],
        ),
      ]),
    ).toEqual([
      ["details", [["name", undefined]]],
      ["more", [["name-2", "name"]]],
    ]);
  } finally {
    editor.dispose();
  }
});

test("an inserted keyless calculated value's id, its key too, avoids the form-level keys (#42)", () => {
  const destination = {
    ...structuredClone(emptyNativeForm),
    calculated: [{ id: "score", valueType: "number" as const, key: "total", expression: 0 }],
  };

  const editor = nativeHost(govbbFormEditor, destination),
    entry = fragment([{ id: "total", type: "calculated", valueType: "number", expression: 1 }]);

  try {
    editor.update(
      () =>
        $getRoot().append(
          ...$instantiateRegistryEntry(prepareRegistryEntry(entry, govbbFormEditor)),
        ),
      { discrete: true },
    );
    expect(
      nativeBlocks(nativeOutput(editor)).flatMap((block) =>
        block.type === "calculated" ? [[block.id, block.key]] : [],
      ),
    ).toEqual([
      ["score", "total"],
      ["total-2", undefined],
    ]);
  } finally {
    editor.dispose();
  }
});

test("multiple copies created in one editor update allocate keys from pending live insertions", () => {
  const editor = nativeHost(),
    entry = fragment([question({ id: "name", key: "name", kind: "text", label: "Name" })]);

  try {
    editor.update(
      () => {
        $getRoot().append(
          ...$instantiateRegistryEntry(prepareRegistryEntry(entry, govbbFormEditor)),
        );
        $getRoot().append(
          ...$instantiateRegistryEntry(prepareRegistryEntry(entry, govbbFormEditor)),
        );
      },
      { discrete: true },
    );
    expect(
      nativeBlocks(nativeOutput(editor))
        .filter((block) => block.type === "question")
        .map((block) => [block.id, block.type === "question" && block.key]),
    ).toEqual([
      ["name", undefined],
      ["name-2", undefined],
    ]);
  } finally {
    editor.dispose();
  }
});

test("a configured handler that drops its native question is rejected before any insertion", () => {
  const field = govbbFormEditor.fields.find((field) => field.kind === "text")!;

  const definition = defineFormEditor({
    modules: govbbFormModules
      .filter((module) => !module.registry)
      .map((module) => ({
        ...module,
        fields: module.fields?.map((candidate) =>
          candidate.kind === "text"
            ? { ...field, native: { ...field.native!, import: () => [] } }
            : candidate,
        ),
      })),
  });

  const entry = fragment([question({ id: "name", key: "name", kind: "text", label: "Name" })]);
  expect(() => prepareRegistryEntry(entry, definition)).toThrow(
    "cannot preserve this native definition",
  );
});

test("native fragment validation does not reserve its internal semantic page identity", () => {
  const entry = fragment([
    question({ id: "registry-envelope", key: "name", kind: "text", label: "Name" }),
  ]);

  expect(prepareRegistryEntry(entry, govbbFormEditor).blocks).toHaveLength(1);
});
