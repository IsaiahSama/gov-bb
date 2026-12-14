// The legacy-ssb projection, moved out of tests/compatibility/field-modules.test.ts (#432). #40 deletes this file.
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { defineFormEditor } from "../../src/forms/definition";
import { defineField } from "../../src/forms/field";
import { createFormRuntime } from "../../src/forms/canvas/form-runtime";
import { govbbFormEditor, govbbFormModules } from "../../src/presets/govbb-form";
import { lexicalToLegacySsb } from "../../src/converters/lexical-to-legacy-ssb";
import { createFormDraftCodec } from "../helpers/default-form";

test("an installed field without a legacy SSB adapter saves source and reports unavailable output explicitly", () => {
  const custom = defineField({
    kind: "account-code",
    label: "Account code",
    untitled: "Untitled account code",
    gutterOffset: 11,
    source: {
      storage: { type: "input", property: "kind", value: "account-code" },
    },
    settings: {
      defaults: {},
      read: (raw) => ({ code: String(raw.code ?? "") }),
    },
    capabilities: {
      hideLabel: true,
      repeat: false,
      comparisons: [],
      formula: false,
    },
  });

  const definition = defineFormEditor({
    modules: [...govbbFormModules, { key: "field:account-code", fields: [custom] }],
  });

  const source =
    "---\nformat: govbb-form\nformatVersion: 2\ntitle: Accounts\n---\n\n# Account\n\n::page{#account-page}\n\n::account-code[Account code]{#account}\n";

  const runtime = createFormRuntime(definition),
    codec = createFormDraftCodec(runtime);

  const prepared = codec.prepare(source),
    editor = createHeadlessEditor(definition, prepared.state, {
      prepare: false,
    });

  try {
    expect(codec.encode(prepared.state)).toContain("::account-code[Account code]");
    const result = lexicalToLegacySsb(editor.getEditorState(), definition, editor);
    expect(result.schema).toBeNull();
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "unsupported-field-output",
        where: "account",
        message: expect.stringContaining("Account code"),
      }),
    ]);
    expect(editor.getEditorState().toJSON()).toEqual(prepared.state);
  } finally {
    editor.dispose();
  }
});

test("the demo's legacy projection matches its baseline", async () => {
  const source = await readFile(
    new URL("../fixtures/forms/demo.canonical.md", import.meta.url),
    "utf8",
  );

  const baseline = JSON.parse(
    await readFile(new URL("../fixtures/forms/demo.legacy-ssb.json", import.meta.url), "utf8"),
  );

  const codec = createFormDraftCodec(createFormRuntime(govbbFormEditor));

  const editor = createHeadlessEditor(govbbFormEditor, codec.prepare(source).state, {
    prepare: false,
  });

  try {
    const result = lexicalToLegacySsb(editor.getEditorState(), govbbFormEditor, editor);
    expect(result.diagnostics).toEqual([]);
    expect(JSON.parse(JSON.stringify(result.schema))).toEqual(baseline.schema);
  } finally {
    editor.dispose();
  }
});
