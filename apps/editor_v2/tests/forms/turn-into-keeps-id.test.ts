import { expect, test } from "vitest";
import { $getRoot, type LexicalNode } from "lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import type { AnyFormDefinition } from "../../src/forms/formats/native/schema";
import { $native } from "../../src/forms/formats/native/native-state";
import { $turnInto } from "../../src/forms/canvas/form-nodes";
import { nativeDefinition } from "../helpers/native-definition";

/*
 * Turn into changes a content block's kind, not its identity (#291): the rule that hides it, and the block placed
 * under it, still name it once the form is saved.
 */

const form = (): AnyFormDefinition =>
  nativeDefinition({
    schemaVersion: 2,
    id: "turn-into",
    title: "Turn into",
    mode: "application",
    locale: "en-BB",
    timeZone: "America/Barbados",
    settings: { visibility: "preview", hiddenAnswers: "retain" },
    steps: [
      {
        id: "page",
        role: "questions",
        title: "Questions",
        elements: [
          { id: "name", type: "question", kind: "text", label: "Name" },
          { id: "p", type: "content", kind: "paragraph", content: "A paragraph" },
          {
            id: "under-p",
            type: "content",
            kind: "paragraph",
            content: "Under it",
            layout: { under: { block: "p" } },
          },
          {
            id: "w",
            type: "content",
            kind: "callout",
            content: "Read this",
            config: { tone: "warning" },
          },
          {
            id: "l",
            type: "content",
            kind: "list",
            content: "",
            config: {
              ordered: false,
              items: [
                { id: "one", content: "One" },
                { id: "two", content: "Two" },
              ],
            },
          },
        ],
      },
      { id: "check", role: "review", title: "Check your answers", elements: [] },
      { id: "done", role: "confirmation", title: "Confirmation", elements: [] },
    ],
    logic: [
      {
        id: "hide",
        when: { op: "empty", value: { answer: "name" } },
        actions: [
          {
            type: "setVisible",
            targets: ["p", "w", "l", { list: "l", item: "two" }],
            value: false,
          },
        ],
      },
    ],
  });

function turned(change: (block: (id: string) => LexicalNode) => void) {
  const imported = formSchemaToLexical(form(), govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    editor.update(
      () =>
        change((id) =>
          $getRoot()
            .getChildren()
            .find(
              (node) => $native(node).content?.id === id && $native(node).part !== "list-content",
            )!,
        ),
      { discrete: true },
    );

    return lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
  } finally {
    editor.dispose();
  }
}

const elements = (schema: AnyFormDefinition | null) => schema!.steps[0]!.elements;

test("the fixture saves unchanged", () => {
  const exported = turned(() => {});

  expect(exported.diagnostics).toEqual([]);
  expect(exported.schema).toEqual(form());
});

test.each<[string, string, string, object]>([
  ["callout", "inset", "w", { kind: "callout", content: "Read this", config: { tone: "inset" } }],
  ["callout", "paragraph", "w", { kind: "paragraph", content: "Read this" }],
  ["callout", "h2", "w", { kind: "heading", content: "Read this", config: { level: 2 } }],
  ["paragraph", "h2", "p", { kind: "heading", content: "A paragraph", config: { level: 2 } }],
  [
    "paragraph",
    "warning",
    "p",
    { kind: "callout", content: "A paragraph", config: { tone: "warning" } },
  ],
  [
    "paragraph",
    "show-hide",
    "p",
    { kind: "expandable", content: "A paragraph", config: { blocks: [] } },
  ],
])(
  "a %s turned into %s keeps its id, its rule and what sits under it (#291)",
  (_, kind, id, as) => {
    const exported = turned((block) => $turnInto(block(id), kind));

    expect(exported.diagnostics).toEqual([]);
    const after = elements(exported.schema);

    expect(after.find((element) => element.id === id)).toEqual({ id, type: "content", ...as });
    // Nothing else moved: the same blocks in the same order, and the same rule
    expect(after.map((element) => element.id)).toEqual(elements(form()).map((e) => e.id));
    expect(exported.schema!.logic).toEqual(form().logic);
    expect(after.find((element) => element.id === "under-p")).toMatchObject({
      layout: { under: { block: "p" } },
    });
  },
);

test.each(["number", "bullet"])(
  "a list turned into %s keeps its id and its items' ids (#291)",
  (kind) => {
    const exported = turned((block) => $turnInto(block("l"), kind));

    expect(exported.diagnostics).toEqual([]);
    expect(elements(exported.schema).find((element) => element.id === "l")).toEqual({
      id: "l",
      type: "content",
      kind: "list",
      content: "",
      config: {
        ordered: kind === "number",
        items: [
          { id: "one", content: "One" },
          { id: "two", content: "Two" },
        ],
      },
    });
    expect(exported.schema!.logic).toEqual(form().logic);
  },
);

// A list's id is its lines', so the rule isn't dropped: export refuses it, and the author can undo
test("a paragraph turned into a bullet takes a new id, and export reports the rule still naming the old one (#291)", () => {
  const exported = turned((block) => $turnInto(block("p"), "bullet"));

  expect(exported.diagnostics).toEqual([
    expect.objectContaining({
      code: "unknown-reference",
      path: ["logic", 0, "actions", 0, "targets", 0],
    }),
  ]);
});
