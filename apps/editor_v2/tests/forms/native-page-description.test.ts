import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { $getRoot, $isTextNode } from "lexical";
import { v2 } from "@govtech-bb/form-types";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { $isPageDescriptionNode } from "../../src/forms/canvas/form-nodes";
import { nativeSemanticEqual } from "../../src/forms/formats/native/schema";

/*
 * A page description written as a list of plain strings (#292). They are inline parts of one line of text (v2
 * rich-text.ts): form-runtime renders them with nothing between (resolveRichText, then segmentsToHtml or
 * segmentsToText), so the canvas shows them as one description, "a" and "b" reading "ab". A page title is the same.
 */

const worked = (): v2.FormDefinition =>
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../packages/form-types/src/v2/fixtures/apply-for-offensive-matter-licence.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );

/** The worked example, its operator-address page described by `description`. */
function described(description: v2.RichText): v2.FormDefinition {
  const form = worked();

  form.steps[4]!.description = description;
  expect(v2.formDefinitionSchema.safeParse(form).success).toBe(true);

  return form;
}

test.each([
  [["Words"], "Words"],
  [["Bring ", "your licence."], "Bring your licence."],
])("a description of %j imports, shows as %j, and exports equal (#292)", (description, shown) => {
  const form = described(description),
    imported = formSchemaToLexical(form, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    const text = editor
      .getEditorState()
      .read(() => $getRoot().getChildren().filter($isPageDescriptionNode))
      .map((node) => editor.getEditorState().read(() => node.getTextContent()));

    expect(text).toContain(shown);

    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

    expect(exported.diagnostics).toEqual([]);
    expect(exported.schema!.steps[4]!.description).toBe(shown);
    expect(nativeSemanticEqual(exported.schema, form)).toBe(true);
  } finally {
    editor.dispose();
  }
});

test("a page title written as a list of strings imports and exports equal (#292)", () => {
  const form = worked();

  form.steps[4]!.title = ["Operator ", "address"];
  expect(v2.formDefinitionSchema.safeParse(form).success).toBe(true);

  const imported = formSchemaToLexical(form, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

    expect(exported.diagnostics).toEqual([]);
    expect(exported.schema!.steps[4]!.title).toBe("Operator address");
    expect(nativeSemanticEqual(exported.schema, form)).toBe(true);
  } finally {
    editor.dispose();
  }
});

test("an edited array description exports the new words, and differs from the old (#292)", () => {
  const form = described(["Bring ", "your licence."]),
    imported = formSchemaToLexical(form, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    editor.update(
      () => {
        const description = $getRoot()
          .getChildren()
          .filter($isPageDescriptionNode)
          .find((node) => node.getTextContent() === "Bring your licence.")!;

        // One run of text, as the forms app shows it
        const [words, ...more] = description.getChildren();

        expect(more).toEqual([]);

        if (!$isTextNode(words)) throw Error("expected text");
        words.setTextContent("Bring your old licence.");
      },
      { discrete: true },
    );

    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

    expect(exported.diagnostics).toEqual([]);
    expect(exported.schema!.steps[4]!.description).toBe("Bring your old licence.");
    expect(nativeSemanticEqual(exported.schema, form)).toBe(false);
    expect(nativeSemanticEqual(exported.schema, described(["Bring your old licence."]))).toBe(true);
  } finally {
    editor.dispose();
  }
});

test("semantic equality joins a description's strings, and tells a dropped or reordered one apart (#292)", () => {
  const form = described(["a", "b"]);

  expect(nativeSemanticEqual(form, described("ab"))).toBe(true);
  expect(nativeSemanticEqual(form, described(["ab"]))).toBe(true);
  expect(nativeSemanticEqual(form, described(["a"]))).toBe(false);
  expect(nativeSemanticEqual(form, described(["b", "a"]))).toBe(false);
  expect(nativeSemanticEqual(form, described("a b"))).toBe(false);
});
