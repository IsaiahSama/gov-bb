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
  validateFormDefinition,
  type AnyFormDefinition,
  type NativeValidationResult,
  type NativeDiagnostic,
} from "../forms/formats/native/schema";
import { v2 } from "../forms/formats/native/schema/engine";

/**
 * Each refusal the contract doesn't place on a block, placed on the canvas block it is about (#120): a page's or
 * element's own id, a calculated value's block, or for a rule, the logic block that holds it. Export lists rules and
 * calculated values in canvas order, leaving out a malformed one, which it refuses.
 */
function $located(form: AnyFormDefinition, result: NativeValidationResult): NativeValidationResult {
  const nodes = $getRoot().getChildren().map($native),
    rules = nodes.flatMap(({ logic }) =>
      logic?.type === "logic" && Array.isArray(logic.rules) ? logic.rules.map(() => logic.id) : [],
    ),
    values = nodes.flatMap(({ calculated }) =>
      calculated?.type === "calculated" ? [calculated.id] : [],
    );

  return {
    ...result,
    diagnostics: result.diagnostics.map((issue) => {
      // Read as written: a ref the contract refused can't be placed as its question
      const [at, index, elements, element] = issue.path,
        step = at === "steps" ? form.steps[Number(index)] : undefined,
        placed = elements === "elements" ? step?.elements[Number(element)] : undefined;

      const blockId =
        issue.blockId ??
        (at === "logic"
          ? rules[Number(index)]
          : at === "calculated"
            ? values[Number(index)]
            : placed
              ? v2.effectiveId(placed)
              : step?.id);

      return blockId === undefined ? issue : { ...issue, blockId };
    }),
  };
}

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

        const validated = $located(
          schema,
          validateFormDefinition(schema, definition.nativeCapabilities),
        );

        if (!diagnostics.length) return validated;

        // A question export refused is left out, and its hint's blocks with it, as is the hint of a question that has
        // gone, a label with no answer, and a block moved into a hint that a rule names: what names them isn't reported
        // as well, so the author sees why once (#376, #390). So is any block export refused (#431)
        const kept = new Set(schema.steps.flatMap((step) => step.elements.map(v2.effectiveId))),
          refused = new Set<unknown>(diagnostics.flatMap(({ blockId }) => blockId ?? [])),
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
            // Only the id the reference names, not its option or item (#431, as #426 for the registry)
            ...validated.diagnostics.filter((issue) => {
              if (issue.code !== "unknown-reference") return true;

              const reference: unknown = issue.path.reduce<unknown>(
                (at, part) => Object(at)[part],
                schema,
              );

              const named = ["question", "answer", "value", "list", "block"].map(
                (key) => Object(reference)[key],
              );

              return ![reference, ...named].some((id) => refused.has(id));
            }),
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
