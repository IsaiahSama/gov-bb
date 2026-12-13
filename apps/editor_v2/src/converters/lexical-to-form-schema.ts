import { $getRoot, type EditorState, type LexicalEditor } from "lexical";
import type { FormEditorDefinition } from "../forms/definition";
import { readFormState } from "../forms/canvas/form-context";
import {
  $withDefaultFormMessages,
  hintNamed,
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
import { v2 } from "../forms/formats/native/schema/engine";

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

        // A question export refused is left out, and its hint's blocks with it, as is the hint of a question that has
        // gone, a label with no answer, and a block moved into a hint that a rule names: what names them isn't reported
        // as well, so the author sees why once (#376, #390)
        const kept = new Set(schema.steps.flatMap((step) => step.elements.map(v2.effectiveId))),
          refused = new Set<unknown>(),
          nodes = $getRoot().getChildren();

        for (const node of nodes) {
          const { question, hintOwner, content } = $native(node);

          if (question && !kept.has(question.id)) refused.add(question.id);

          if (hintOwner && content && !kept.has(hintOwner)) refused.add(content.id);

          if (content?.kind === "question-label" || hintNamed(nodes, node, $native))
            refused.add(content!.id);
        }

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
