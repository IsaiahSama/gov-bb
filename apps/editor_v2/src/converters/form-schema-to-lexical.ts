import type { SerializedEditorState } from "lexical";
import type { FormEditorDefinition } from "../forms/definition";
import { createHeadlessEditor } from "@/editor";
import {
  $withDefaultFormMessages,
  nativeFormToSerialized,
  NativeBindingError,
} from "../forms/formats/native/native-bindings";
import { lexicalToFormSchema } from "./lexical-to-form-schema";
import {
  validateFormDefinition,
  nativeRoundTripDifference,
  type NativeDiagnostic,
} from "../forms/formats/native/schema";

export type NativeImportResult =
  | { status: "ready"; state: SerializedEditorState; diagnostics: NativeDiagnostic[] }
  | {
      status: "blocked";
      state?: never;
      diagnostics: NativeDiagnostic[];
      recovery: { kind: "form-schema"; original: unknown };
    };

/** Validate and hydrate in isolation; reject any loss during configured preparation. */
export function formSchemaToLexical(
  value: unknown,
  definition: FormEditorDefinition,
): NativeImportResult {
  const blocked = (diagnostics: NativeDiagnostic[]): NativeImportResult => ({
    status: "blocked",
    diagnostics,
    recovery: { kind: "form-schema", original: value },
  });

  try {
    const validated = validateFormDefinition(value, definition.nativeCapabilities);

    if (validated.status === "blocked") return blocked(validated.diagnostics);
    const raw = definition.validateDocument(nativeFormToSerialized(validated.schema, definition));
    const editor = createHeadlessEditor(definition, raw);

    try {
      const exported = lexicalToFormSchema(editor.getEditorState(), definition, editor);

      if (exported.status === "blocked") return blocked(exported.diagnostics);

      // The editor keeps the file's messages; export words a blank or placeholder one from its label, so compare alike
      const expected = editor
        .getEditorState()
        .read(() => $withDefaultFormMessages(validated.schema, definition), { editor });

      const lost = nativeRoundTripDifference(expected, exported.schema);

      if (lost)
        return blocked([
          {
            code: "native-preservation",
            severity: "error",
            message: "This editor cannot preserve every property of this form",
            ...lost,
          },
        ]);

      return {
        status: "ready",
        state: editor.getEditorState().toJSON(),
        diagnostics: [...validated.diagnostics, ...exported.diagnostics],
      };
    } finally {
      editor.dispose();
    }
  } catch (error) {
    if (error instanceof NativeBindingError) return blocked([error.diagnostic]);

    return blocked([
      {
        code: "native-import",
        severity: "error",
        path: [],
        message: error instanceof Error ? error.message : "This form could not be imported",
      },
    ]);
  }
}
