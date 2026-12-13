import {
  serviceContractRecipeSchema,
  v2,
  type ServiceContractRecipe,
} from "@govtech-bb/form-types";
import {
  convertRecipe,
  InvalidConversionError,
  UnsupportedConstructError,
  type Rename,
} from "@govtech-bb/recipe-converter";
import { $getRoot, type LexicalEditor } from "lexical";
import { createHeadlessEditor } from "@/editor";
import type { FormEditorDefinition } from "../forms/definition";
import { formSchemaToLexical } from "../converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../converters/lexical-to-form-schema";
import {
  nativeDiagnostic,
  nativeRoundTripDifference,
  validateFormDefinition,
  type AnyFormDefinition,
  type NativeDiagnostic,
} from "../forms/formats/native/schema";
import {
  $withDefaultFormMessages,
  nativeKeptMessages,
  nativeStatementDiagnostics,
} from "../forms/formats/native/native-bindings";
import { $native, nativeBlockId } from "../forms/formats/native/native-state";
import { $blockId, $blockKind } from "../forms/canvas/form-nodes";
import { kindTitle } from "../forms/conditional-logic/logic-queries";
import type { DraftStore } from "../persistence/draft-store";
import type {
  DraftCodec,
  DraftReplacementToken,
  VisualPreparedSource,
  ReplacementResult,
} from "../persistence/types";

export type PendingNativeImport = {
  kind: "form-schema-import";
  version: 1;
  source: string;
  diagnostics: NativeDiagnostic[];
  status: "ready" | "blocked";
  prepared?: VisualPreparedSource;
  summary?: { title: string; pages: number; questions: number };
  /** The file was a v1 recipe, opened as the converter's v2 definition (#268): the ids it changed. */
  converted?: { renames: Rename[] };
};

const issue = (message: string, code = "native-import"): NativeDiagnostic => ({
  code,
  severity: "error",
  message,
  path: [],
});

/** Preparation owns no live editor; exact uploaded bytes stay available after failure. */
export function prepareNativeImport(
  source: string,
  definition: FormEditorDefinition,
  codec: DraftCodec<VisualPreparedSource>,
): PendingNativeImport {
  const pending = prepare(source, definition, codec);

  // A converted form's places are in the converted definition, not the opened file, so the message names them (#268)
  return pending.converted
    ? {
        ...pending,
        diagnostics: pending.diagnostics.map(({ path, message, ...diagnostic }) => ({
          ...diagnostic,
          path: [],
          message: `In the converted form${path.length ? ` at ${path.join(".")}` : ""}: ${message}`,
        })),
      }
    : pending;
}

function prepare(
  source: string,
  definition: FormEditorDefinition,
  codec: DraftCodec<VisualPreparedSource>,
): PendingNativeImport {
  const original: PendingNativeImport = {
    kind: "form-schema-import",
    version: 1,
    source,
    diagnostics: [],
    status: "blocked",
  };

  let value: unknown;

  try {
    value = JSON.parse(source);
  } catch {
    return { ...original, diagnostics: [issue("This file is not valid JSON", "invalid-json")] };
  }

  try {
    // A v1 recipe, an object with `steps` and no `schemaVersion` (I1), opens as its conversion; a refusal keeps the
    // file (#268). Anything else reads as v2. `Object()` boxes a primitive, which owns no `steps`.
    if (Object.hasOwn(Object(value), "steps") && v2.formSchemaVersion(value) === 1) {
      const recipe = serviceContractRecipeSchema.safeParse(value);

      if (!recipe.success)
        return {
          ...original,
          diagnostics: recipe.error.issues.map(({ message, path }) =>
            nativeDiagnostic(
              "invalid-recipe",
              `This v1 recipe is invalid: ${message}`,
              path.map(String),
            ),
          ),
        };

      // The file as written, not the schema's parse, which adds defaults the recipe doesn't hold.
      // SAFETY: the recipe schema accepted this value just above.
      const conversion = convertRecipe(value as ServiceContractRecipe);
      value = conversion.definition;
      original.converted = { renames: conversion.renames };
    }

    // The canvas never exports a blank or placeholder message for one nobody wrote, so an opened form's is kept (#359)
    if (validateFormDefinition(value, definition.nativeCapabilities).status === "ready")
      // SAFETY: the check just above accepted this value as a native form definition.
      value = nativeKeptMessages(value as AnyFormDefinition);

    const imported = formSchemaToLexical(value, definition);

    if (imported.status === "blocked") return { ...original, diagnostics: imported.diagnostics };
    const source = codec.encode(imported.state);
    const prepared = codec.prepare(source);
    const editor = createHeadlessEditor(definition, prepared.state);

    try {
      const result = lexicalToFormSchema(editor.getEditorState(), definition, editor);

      if (result.status === "blocked") return { ...original, diagnostics: result.diagnostics };

      const expected = editor.getEditorState().read(
        // SAFETY: formSchemaToLexical validated this value as a native form definition before it was imported.
        () => $withDefaultFormMessages(value as AnyFormDefinition, definition),
        { editor },
      );

      const lost = nativeRoundTripDifference(expected, result.schema);

      if (lost)
        return {
          ...original,
          diagnostics: [
            {
              ...issue(
                "Markdown conversion cannot preserve every property of this form",
                "native-storage-preservation",
              ),
              ...lost,
            },
          ],
        };

      return {
        ...original,
        status: "ready",
        prepared,
        diagnostics: imported.diagnostics,
        summary: {
          title: result.schema.title,
          pages: result.schema.steps.length,
          questions: result.schema.steps
            .flatMap((step) => step.elements)
            .filter((block) => block.type === "question").length,
        },
      };
    } finally {
      editor.dispose();
    }
  } catch (error) {
    if (error instanceof UnsupportedConstructError)
      return {
        ...original,
        diagnostics: [
          nativeDiagnostic(
            "unsupported-construct",
            `The v1 recipe can't be converted yet: it uses "${error.construct}"`,
            error.path,
          ),
        ],
      };

    // Its paths are in the converted definition, not the file, so the message names them
    if (error instanceof InvalidConversionError)
      return {
        ...original,
        diagnostics: error.issues.map(({ message, path }) =>
          issue(
            `The v1 recipe converts to an invalid form at ${path.join(".")}: ${message}`,
            "invalid-conversion",
          ),
        ),
      };

    return {
      ...original,
      diagnostics: [issue(error instanceof Error ? error.message : String(error))],
    };
  }
}

export function nativeIOUnavailable(store: DraftStore, editor: LexicalEditor): string | undefined {
  const draft = store.getSnapshot();

  if (draft.recovery) return "Resolve the source error before importing or exporting JSON";

  if (draft.dirty)
    return "Apply or discard your Markdown changes before importing or exporting JSON";

  if (!draft.valid || !editor.isEditable()) return "This form is currently read only";

  if (draft.status === "error")
    return "Resolve the editor error before importing or exporting JSON";
}

/** Capture before asynchronous file reading; later intervening edits invalidate this token. */
export function beginNativeImport(
  store: DraftStore,
  editor: LexicalEditor,
): { token?: DraftReplacementToken; error?: string } {
  const error = nativeIOUnavailable(store, editor);

  return error ? { error } : { token: store.captureReplacementToken() };
}

export function applyNativeImport(
  pending: PendingNativeImport,
  token: DraftReplacementToken,
  store: DraftStore,
  editor: LexicalEditor,
): ReplacementResult {
  const unavailable = nativeIOUnavailable(store, editor);

  if (unavailable) return { status: "rejected", message: unavailable };

  if (pending.status !== "ready" || !pending.prepared)
    return {
      status: "rejected",
      message: "Correct the JSON import errors before applying this form",
    };

  return store.replacePrepared(pending.prepared, token, {
    canCommit: () => editor.isEditable(),
  });
}

export function exportNativeForm(
  store: DraftStore,
  editor: LexicalEditor,
  definition: FormEditorDefinition,
) {
  const unavailable = nativeIOUnavailable(store, editor);

  if (unavailable) return { diagnostics: [issue(unavailable, "draft-unavailable")] };

  const result = lexicalToFormSchema(editor.getEditorState(), definition, editor),
    statements = nativeStatementDiagnostics(editor.getEditorState().toJSON());

  return result.status === "ready" && !statements.length
    ? { source: JSON.stringify(result.schema, null, 2) + "\n", diagnostics: result.diagnostics }
    : { diagnostics: [...result.diagnostics, ...statements] };
}

/** Canvas kinds `kindTitle` has no installed name for. */
const kindNames = new Map([
  ["page-title", "Page title"],
  ["page-break", "Page"],
]);

/**
 * The canvas block an export refusal is about, in words the author can find there (#374): its first words, or its
 * kind when it has none. A question, page or list is found by its label, title or introduction, which carries its id
 * as `owner`; a list with no introduction by its first line.
 */
export function $refusedBlockName({ blockId }: NativeDiagnostic) {
  if (!blockId) return;
  const blocks = $getRoot().getChildren();

  const found =
    blocks.find((block) => $native(block).owner === blockId) ??
    blocks.find((block) => [nativeBlockId($native(block)), $blockId(block)].includes(blockId));

  if (!found) return;
  const { owner, part } = $native(found);

  const node =
    part === "list-content" && !found.getTextContent().trim()
      ? (blocks.find(
          (block) => $native(block).owner === owner && $native(block).part === "list-item",
        ) ?? found)
      : found;

  const text = node.getTextContent().trim(),
    kind = $blockKind(node);

  if (!text) return kindNames.get(kind) ?? kindTitle(kind);
  // At the last word that fits, unless that leaves too little of the text
  const cut = text.slice(0, 41).lastIndexOf(" ");

  return `“${text.length > 40 ? `${text.slice(0, cut >= 20 ? cut : 40).trimEnd()}…` : text}”`;
}
