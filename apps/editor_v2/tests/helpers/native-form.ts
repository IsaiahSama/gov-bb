import { $createParagraphNode, $getRoot, type EditorState, type LexicalEditor } from "lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import type { FormEditorDefinition } from "../../src/forms/definition";
import type { NativeImportResult } from "../../src/converters/form-schema-to-lexical";
import { readFormState } from "../../src/forms/canvas/form-context";
import { closedForm } from "../../src/forms/form-registry/validation";
import {
  validateFormDefinition,
  type AnyFormDefinition,
  type NativeDiagnostic,
  type NativeValidationResult,
} from "../../src/forms/formats/native/schema";
import {
  $withDefaultFormMessages,
  NativeBindingError,
  nativeFormToSerialized,
  serializedToNativeForm,
} from "../../src/forms/formats/native/native-bindings";
import { govbbFormEditor } from "../../src/presets/govbb-form";

/*
 * Editing tests work on unfinished drafts: a form that lacks its review or confirmation page, which the JSON import
 * and export refuse (#65). These open and read a draft as the canvas holds it, and hold it to the contract once
 * closed with those pages (`closedForm`), as registry insertion does.
 */

/** An unfinished draft: one questions page. */
export const emptyNativeForm: AnyFormDefinition = {
  schemaVersion: 2,
  id: "application",
  title: "Application",
  mode: "application",
  locale: "en-BB",
  timeZone: "America/Barbados",
  settings: { visibility: "draft", hiddenAnswers: "retain" },
  steps: [{ id: "details", role: "questions", title: "Details", elements: [] }],
};

/** `formSchemaToLexical` for a draft. */
export function draftImport(
  form: AnyFormDefinition,
  definition: FormEditorDefinition = govbbFormEditor,
): NativeImportResult {
  const blocked = (diagnostics: NativeDiagnostic[]): NativeImportResult => ({
    status: "blocked",
    diagnostics,
    recovery: { kind: "form-schema", original: form },
  });

  const checked = validateFormDefinition(closedForm(form), definition.nativeCapabilities);

  if (checked.status === "blocked") return blocked(checked.diagnostics);
  let serialized;

  try {
    serialized = nativeFormToSerialized(form, definition);
  } catch (error) {
    if (error instanceof NativeBindingError) return blocked([error.diagnostic]);
    throw error;
  }

  const editor = createHeadlessEditor(definition, definition.validateDocument(serialized));

  try {
    return { status: "ready", state: editor.getEditorState().toJSON(), diagnostics: [] };
  } finally {
    editor.dispose();
  }
}

/** `lexicalToFormSchema` for a draft. */
export function draftExport(
  state: EditorState,
  definition: FormEditorDefinition = govbbFormEditor,
  editor?: LexicalEditor,
): NativeValidationResult {
  const diagnostics: NativeDiagnostic[] = [];
  let output: AnyFormDefinition;

  try {
    output = readFormState(
      state,
      definition,
      () =>
        $withDefaultFormMessages(
          serializedToNativeForm(state.toJSON(), definition, diagnostics),
          definition,
        ),
      editor,
    );
  } catch (error) {
    if (error instanceof NativeBindingError)
      return { status: "blocked", schema: null, diagnostics: [error.diagnostic] };
    throw error;
  }

  if (diagnostics.length) return { status: "blocked", schema: null, diagnostics };
  const checked = validateFormDefinition(closedForm(output), definition.nativeCapabilities);

  return checked.status === "ready" ? { ...checked, schema: output } : checked;
}

/** A canvas editing a draft of `form`, with a paragraph to insert after. */
export function nativeHost(definition = govbbFormEditor, form = emptyNativeForm) {
  const prepared = draftImport(form, definition);

  if (prepared.status !== "ready")
    throw Error(prepared.diagnostics.map((issue) => issue.message).join("\n"));
  const editor = createHeadlessEditor(definition, prepared.state);
  editor.update(() => $getRoot().append($createParagraphNode()), { discrete: true });

  return editor;
}

/** A form as export words it: each message nobody wrote, from its question's label. */
export function withDefaultMessages(
  form: AnyFormDefinition,
  definition: FormEditorDefinition = govbbFormEditor,
) {
  const editor = createHeadlessEditor(definition, undefined, { prepare: false });

  try {
    return editor.read(() => $withDefaultFormMessages(form, definition));
  } finally {
    editor.dispose();
  }
}

/** The definition a draft exports. */
export function nativeOutput(
  editor: LexicalEditor,
  definition: FormEditorDefinition = govbbFormEditor,
): AnyFormDefinition {
  const output = draftExport(editor.getEditorState(), definition, editor);

  if (!output.schema) throw Error(output.diagnostics.map((issue) => issue.message).join("\n"));

  return output.schema;
}
