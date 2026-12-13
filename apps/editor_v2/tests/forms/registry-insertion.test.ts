import { expect, test } from "vitest";
import {
  $createParagraphNode,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  REDO_COMMAND,
  UNDO_COMMAND,
} from "lexical";
import { registerEditorHistory } from "../../src/editor/core/history";
import { executeAction, type EditorAction } from "../../src/editor/core/actions";
import { defineFormEditor } from "../../src/forms/definition";
import {
  defineFormRegistryEntry,
  type FormRegistryFragment,
} from "../../src/forms/form-registry/definition";
import { question, content, rule } from "../../src/forms/form-registry/builders";
import {
  prepareRegistryEntry,
  $instantiateRegistryEntry,
} from "../../src/forms/canvas/form-registry-insertion";
import { $insertBlocks } from "../../src/forms/canvas/form-insertion";
import { govbbFormEditor, govbbFormModules } from "../../src/presets/govbb-form";
import {
  addressCountryEntry,
  govbbFormRegistryEntries,
} from "../../src/presets/form-registry/entries";
import { lexicalToFormMarkdown } from "../../src/converters/lexical-to-form-markdown";
import { formMarkdownToLexical } from "../../src/converters/form-markdown-to-lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { draftExport, emptyNativeForm, nativeHost, nativeOutput } from "../helpers/native-form";
import { nativeFormToSerialized } from "../../src/forms/formats/native/native-bindings";
import { nativeBlocks } from "../../src/forms/formats/native/schema/references";

const entry = (blocks: FormRegistryFragment["blocks"]) =>
  defineFormRegistryEntry({
    scope: "fragment",
    key: "test/fragment",
    version: 1,
    title: "Fragment",
    description: "Test",
    blocks,
  });

const basic = () => question({ id: "answer", key: "answer", kind: "text", label: "Answer" });

const insert = (
  editor: ReturnType<typeof nativeHost>,
  value: FormRegistryFragment,
  definition = govbbFormEditor,
) => {
  const prepared = prepareRegistryEntry(value, definition);
  editor.update(
    () => $insertBlocks($instantiateRegistryEntry(prepared), $getRoot().getLastChild()),
    { discrete: true },
  );

  return prepared;
};

test("every built-in prepares detached independent native fragments without editor envelope nodes", () => {
  for (const value of govbbFormRegistryEntries) {
    const before = JSON.stringify(value.blocks),
      first = prepareRegistryEntry(value, govbbFormEditor),
      second = prepareRegistryEntry(value, govbbFormEditor);

    expect(first.nodes.length).toBeGreaterThan(0);
    expect(
      first.nodes.some((node) => node.type === "form-title" || node.type === "page-title"),
    ).toBe(false);
    // A prepared copy keeps the entry's readable ids; insertion makes them unique in the form (#41)
    expect(first.identities).toEqual(second.identities);
    expect(JSON.stringify(value.blocks)).toBe(before);
    expect(Object.isFrozen(first.nodes)).toBe(true);
  }
});

test("an address group inserts refs that carry no logic, and its rule as form logic", () => {
  const editor = nativeHost();

  try {
    insert(editor, addressCountryEntry);

    const output = nativeOutput(editor),
      questions = output.steps
        .flatMap(({ elements }) => elements)
        .filter((element) => element.type === "question");

    // Each question is a ref: a ref can't carry logic, so the group's rule is the form's (#28)
    expect(questions.map((element) => "ref" in element && element.ref)).toEqual([
      "components/address",
      "components/address",
      "components/country",
      "components/parish",
      "components/postcode",
    ]);
    expect(output.logic).toEqual([
      {
        id: "show-barbados-address",
        when: { op: "selected", question: "country", option: "barbados" },
        actions: [{ type: "setVisible", targets: ["parish", "postcode"], value: true }],
      },
    ]);
  } finally {
    editor.dispose();
  }
});

test("two address groups have independent references and submitted keys through undo, redo and Markdown reload", () => {
  const editor = nativeHost(),
    stop = registerEditorHistory(editor);

  try {
    const baseline = editor.getEditorState().toJSON();

    const first = insert(editor, addressCountryEntry),
      one = editor.getEditorState().toJSON();

    const second = insert(editor, addressCountryEntry),
      two = editor.getEditorState().toJSON();

    expect(first.identities).toEqual(second.identities);

    // The second insertion's ids take the next suffix, and its keys follow them (#41)
    const output = nativeOutput(editor),
      countries = nativeBlocks(output).filter(
        (block) => block.type === "question" && block.id.startsWith("country"),
      );

    expect(countries.map((country) => country.type === "question" && country.id)).toEqual([
      "country",
      "country-2",
    ]);
    expect(countries.every((country) => !("key" in country))).toBe(true);
    // Each copy's rule keeps its id in its logic block; export makes the second unique in the form (#43)
    const rules = output.logic ?? [];
    expect(rules.map((rule) => rule.id)).toEqual([
      "show-barbados-address",
      "show-barbados-address-2",
    ]);
    countries.forEach((country, index) => {
      if (country.type !== "question") return;
      const option = country.options!.find((option) => option.value === "barbados")!;
      expect(rules[index]!.when).toEqual({
        op: "selected",
        question: country.id,
        option: option.id,
      });
      const original = addressCountryEntry.blocks.find((block) => block.id === "country");

      if (original?.type !== "question") throw Error("Missing registry country question");
      expect(country.options!.map((option) => option.value)).toEqual(
        original.options!.map((option) => option.value),
      );
    });
    editor.update(() => editor.dispatchCommand(UNDO_COMMAND, undefined), { discrete: true });
    expect(editor.getEditorState().toJSON()).toEqual(one);
    editor.update(() => editor.dispatchCommand(UNDO_COMMAND, undefined), { discrete: true });
    expect(editor.getEditorState().toJSON()).toEqual(baseline);
    editor.update(() => editor.dispatchCommand(REDO_COMMAND, undefined), { discrete: true });
    editor.update(() => editor.dispatchCommand(REDO_COMMAND, undefined), { discrete: true });
    expect(editor.getEditorState().toJSON()).toEqual(two);

    const source = lexicalToFormMarkdown(two, govbbFormEditor),
      parsed = formMarkdownToLexical(source, govbbFormEditor);

    expect(parsed.state).toBeDefined();
    const restored = createHeadlessEditor(govbbFormEditor, parsed.state!);

    try {
      expect(nativeOutput(restored)).toEqual(output);
    } finally {
      restored.dispose();
    }

    editor.update(
      () => expect(() => $instantiateRegistryEntry(first)).toThrow("prepare a new fragment"),
      { discrete: true },
    );
  } finally {
    stop();
    editor.dispose();
  }
});

test("failed preparation leaves slash trigger, selection, document and redo intact", () => {
  let value = entry([basic()]);
  let definition = govbbFormEditor;

  const action: EditorAction = {
    id: "test-registry",
    title: "Registry",
    group: "Test",
    $prepare: ({ target }) => {
      const nodes = $instantiateRegistryEntry(prepareRegistryEntry(value, definition), target);

      return () => {
        $insertBlocks(nodes, target);
      };
    },
  };

  definition = defineFormEditor({
    modules: [...govbbFormModules, { key: "test-action", actions: [action] }],
  });

  const editor = nativeHost(definition),
    stop = registerEditorHistory(editor);

  const cursor = () =>
    editor.read(() => {
      const s = $getSelection();

      return $isRangeSelection(s)
        ? [s.anchor.key, s.anchor.offset, s.focus.key, s.focus.offset]
        : null;
    });

  try {
    const targetKey = editor.read(() => $getRoot().getLastChild()!.getKey());
    expect(executeAction(editor, definition, action.id, { targetKey }).executed).toBe(true);
    const inserted = editor.getEditorState().toJSON();
    editor.update(() => editor.dispatchCommand(UNDO_COMMAND, undefined), { discrete: true });

    const before = editor.getEditorState().toJSON(),
      selection = cursor();

    for (const invalid of [
      entry([
        basic(),
        content({ id: "outside", kind: "paragraph", content: [{ answer: "outside" }] }),
      ]),
      entry([
        basic(),
        rule({
          id: "rule",
          rules: [{ id: "jump", when: true, actions: [{ type: "goTo", target: "outside-page" }] }],
        }),
      ]),
      entry([question({ ...basic(), config: { width: "invalid" } })]),
    ]) {
      value = invalid;
      let removed = false;

      const result = executeAction(editor, definition, action.id, { targetKey }, () => {
        removed = true;
        $getRoot().getLastChild()!.remove();
      });

      expect(result.executed).toBe(false);
      expect(result.error).toBeTruthy();
      expect(removed).toBe(false);
      expect(editor.getEditorState().toJSON()).toEqual(before);
      expect(cursor()).toEqual(selection);
    }

    editor.update(() => editor.dispatchCommand(REDO_COMMAND, undefined), { discrete: true });
    expect(editor.getEditorState().toJSON()).toEqual(inserted);
  } finally {
    stop();
    editor.dispose();
  }
});

test("an unfinished draft takes a component, and refuses one that adds a problem (#65, #120)", () => {
  // A show rule with no target yet fails the contract's shape parse; export, not insertion, refuses it
  const unfinished = createHeadlessEditor(
    govbbFormEditor,
    nativeFormToSerialized(
      {
        ...emptyNativeForm,
        logic: [
          { id: "show", when: true, actions: [{ type: "setVisible", targets: [], value: true }] },
        ],
      },
      govbbFormEditor,
    ),
  );

  unfinished.update(() => $getRoot().append($createParagraphNode()), { discrete: true });

  // A paragraph that shows the draft's email answer as a date
  const asDate = defineFormRegistryEntry({
    scope: "fragment",
    key: "test/email-as-date",
    version: 1,
    title: "Email as date",
    description: "Test",
    externalReferences: ["email"],
    blocks: [
      content({
        id: "sent",
        kind: "paragraph",
        content: [{ answer: "email", format: { type: "date" } }],
      }),
    ],
  });

  const draft = nativeHost(govbbFormEditor, {
    ...emptyNativeForm,
    steps: [
      {
        ...emptyNativeForm.steps[0]!,
        elements: [{ id: "email", type: "question", kind: "email", label: "Email" }],
      },
    ],
  });

  try {
    insert(unfinished, entry([basic()]));
    expect(draftExport(unfinished.getEditorState()).diagnostics).toContainEqual(
      expect.objectContaining({ code: "schema" }),
    );
    expect(() => insert(draft, asDate)).toThrow('A date format shows a date value, but "email"');
  } finally {
    unfinished.dispose();
    draft.dispose();
  }
});

test("prepared fragments cannot be forged, reused or moved to a different configured owner", () => {
  const prepared = prepareRegistryEntry(entry([basic()]), govbbFormEditor),
    editor = nativeHost();

  const otherDefinition = defineFormEditor({ modules: govbbFormModules }),
    other = nativeHost(otherDefinition);

  try {
    other.update(
      () => expect(() => $instantiateRegistryEntry(prepared)).toThrow("prepared editor definition"),
      { discrete: true },
    );
    editor.update(
      () =>
        expect(() => $instantiateRegistryEntry({ ...prepared })).toThrow("prepared registry copy"),
      { discrete: true },
    );
    editor.update(
      () => $insertBlocks($instantiateRegistryEntry(prepared), $getRoot().getLastChild()),
      { discrete: true },
    );
    const before = editor.getEditorState().toJSON();
    editor.update(
      () => expect(() => $instantiateRegistryEntry(prepared)).toThrow("prepare a new fragment"),
      { discrete: true },
    );
    expect(editor.getEditorState().toJSON()).toEqual(before);
  } finally {
    other.dispose();
    editor.dispose();
  }
});
