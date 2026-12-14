import { $setState, type EditorState, type LexicalEditor } from "lexical";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { compileForm as compile } from "../../src/forms/canvas/form-compile";
import { preflight as check } from "../../src/forms/formats/legacy-ssb/projection/validation";
import { legacyFieldAdapter } from "../../src/forms/formats/legacy-ssb/legacy-mappings";
import {
  capabilityWarnings,
  logicIssues,
} from "../../src/forms/formats/legacy-ssb/legacy-ssb-capabilities";
import {
  rulesFor as rules,
  messagesFor as messages,
} from "../../src/forms/formats/legacy-ssb/legacy-ssb-rules";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { pageEntries } from "../../src/forms/form-pages/form-page-insertion";
import { choiceKindState } from "../../src/forms/canvas/answer-nodes";
import { prepareSource } from "./default-form";
import { createFormEditor } from "./form-editor";

/*
 * The legacy-ssb projection, for the tests that check it. #40 deletes this file with the adapter; tests of canvas
 * behaviour read native export or node state instead (#432).
 */

export const compileForm = (state: EditorState, editor?: LexicalEditor) =>
  compile(state, govbbFormEditor, editor);

/**
 * The Declaration page with a Checkboxes option, as it was before #242, for the legacy SSB compile: legacy SSB has no
 * Declaration mapping, and #40 removes it.
 */
export function $legacyDeclarationPage() {
  const blocks = pageEntries.find(({ id }) => id === "DECLARATION_PAGE")!.create();
  $setState(blocks.at(-1)!, choiceKindState, "checkboxes");

  return blocks;
}

export const preflight = (schema: Parameters<typeof check>[0]) =>
  check(schema, {
    ...govbbFormEditor,
    fields: govbbFormEditor.fields.map((field) => ({
      ...field,
      legacySsb: legacyFieldAdapter(field),
    })),
  });

function readDefault<T>(read: () => T) {
  const editor = createHeadlessEditor(govbbFormEditor, undefined, {
    prepare: false,
  });

  try {
    return editor.read(read);
  } finally {
    editor.dispose();
  }
}

export const rulesFor = (...args: Parameters<typeof rules>) => readDefault(() => rules(...args));

export const messagesFor = (...args: Parameters<typeof messages>) =>
  readDefault(() => messages(...args));

export { $toMarkdown } from "../../src/forms/canvas/form-compile";

export * from "../../src/forms/formats/legacy-ssb/projection/schema";

export type { LegacySsbFormSchema as FormSchema } from "../../src/forms/formats/legacy-ssb/projection/schema";

export function inspectFormSource(source: string) {
  const prepared = prepareSource(source);
  const editor = createFormEditor(prepared.state);

  try {
    const state = editor.getEditorState();
    const schema = compileForm(state);

    return {
      source: prepared.source,
      // This is the existing SSB compatibility contract, not the future form schema.
      legacySsb: JSON.parse(
        JSON.stringify({
          schema,
          readiness: preflight(schema),
          logic: logicIssues(schema, state),
          compatibility: capabilityWarnings(schema, state),
        }),
      ),
    };
  } finally {
    editor.dispose();
  }
}
