import { type SerializedEditorState } from "lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { govbbFormEditor as legacyFormDefinition } from "../../src/presets/govbb-form";

export function createFormEditor(state?: SerializedEditorState) {
  return createHeadlessEditor(legacyFormDefinition, state, { prepare: false });
}

/** Migration creates fresh row IDs; only those declarations vary between identical runs. */
export function normalizeMigrationRowIds(source: string) {
  let condition = 0,
    action = 0;

  const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

  return source.replace(
    /(:::logic[^\n]*\n```json\n)([\s\S]*?)(\n```\n:::)/g,
    (_, open: string, json: string, close: string) => {
      const settings = JSON.parse(json);

      const conditions = (rows: { id?: string; conditionals?: typeof rows }[]) =>
        rows.forEach((row) => {
          if (row.id && uuid.test(row.id)) row.id = `migration-condition-${++condition}`;

          if (row.conditionals) conditions(row.conditionals);
        });

      if (Array.isArray(settings.conditionals)) conditions(settings.conditionals);

      for (const row of settings.actions ?? [])
        if (typeof row.id === "string" && uuid.test(row.id))
          row.id = `migration-action-${++action}`;

      return open + JSON.stringify(settings, null, 2) + close;
    },
  );
}
