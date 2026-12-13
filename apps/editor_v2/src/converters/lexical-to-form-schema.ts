import { $getRoot, type EditorState, type LexicalEditor } from "lexical";
import type { FormEditorDefinition } from "../forms/definition";
import { readFormState } from "../forms/canvas/form-context";
import {
  $withDefaultFormMessages,
  NativeBindingError,
  serializedToNativeForm,
} from "../forms/formats/native/native-bindings";
import { $native } from "../forms/formats/native/native-state";
import {
  nativePathValues,
  validateFormDefinition,
  type NativeValidationResult,
  type NativeDiagnostic,
} from "../forms/formats/native/schema";

/**
 * Export reads the owning editor without normalizing or allocating identities. A message nobody wrote is worded from
 * its question's label here, so drafts keep none.
 */
export function lexicalToFormSchema(
  state: EditorState,
  definition: FormEditorDefinition,
  editor?: LexicalEditor,
): NativeValidationResult {
  try {
    return readFormState(
      state,
      definition,
      () => {
        const diagnostics: NativeDiagnostic[] = [];

        const schema = $withDefaultFormMessages(
          serializedToNativeForm(state.toJSON(), definition, diagnostics),
          definition,
        );

        const validated = validateFormDefinition(schema, definition.nativeCapabilities);

        if (!diagnostics.length) return validated;

        // A question export refused is left out, so what names it isn't reported as well: the author sees why once (#376)
        const kept = new Set(schema.steps.flatMap((step) => step.elements.map(({ id }) => id))),
          refused = new Set<unknown>(
            $getRoot()
              .getChildren()
              .flatMap((node) => {
                const id = $native(node).question?.id;

                return id && !kept.has(id) ? [id] : [];
              }),
          );

        return {
          status: "blocked",
          schema: null,
          diagnostics: [
            ...diagnostics,
            ...validated.diagnostics.filter(
              (issue) =>
                !(
                  issue.code === "unknown-reference" &&
                  nativePathValues(schema, issue.path).some((id) => refused.has(id))
                ),
            ),
          ],
        };
      },
      editor,
    );
  } catch (error) {
    if (error instanceof NativeBindingError)
      return { status: "blocked", schema: null, diagnostics: [error.diagnostic] };
    throw error;
  }
}
