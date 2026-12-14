// The legacy-ssb projection, moved out of tests/forms/content-definitions.test.ts (#432). #40 deletes this file.
import type { ContentReadContext } from "../../src/forms/legacy";
import { defineLegacyContent } from "../../src/forms/legacy";
import { expect, test } from "vitest";
import { ElementNode, type LexicalNode } from "lexical";
import { defineFormEditor } from "../../src/forms/definition";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { createFormRuntime } from "../../src/forms/canvas/form-runtime";
import { govbbFormModules } from "../../src/presets/govbb-form";
import { lexicalToLegacySsb } from "../../src/converters/lexical-to-legacy-ssb";
import { createFormDraftCodec } from "../helpers/default-form";

class NoticeNode extends ElementNode {
  override $config() {
    return this.config("notice-block", { extends: ElementNode });
  }
  override createDOM() {
    return document.createElement("aside");
  }
  override updateDOM() {
    return false;
  }
}

const nodeDefinition = { type: "notice-block", node: NoticeNode };

const notice = (legacy = true) => {
  const declaration: Parameters<typeof defineLegacyContent>[0] = {
    kind: "notice",
    label: "Notice",
    fieldId: () => "notice",
    source: {
      storage: { type: "notice-block" },
      syntax: { type: "directive", name: "notice" },
    },
  };

  const legacySsb: NonNullable<Parameters<typeof defineLegacyContent>[0]["legacySsb"]> = (
    node: LexicalNode,
    context: ContentReadContext,
  ) => ({
    entry: {
      type: "callout",
      id: context.id,
      fieldId: context.fieldId!,
      variant: "inset",
      markdown: context.markdown,
      hidden: context.hidden,
    },
    covers: [node],
  });

  return defineLegacyContent(legacy ? { ...declaration, legacySsb } : declaration);
};

const configured = (legacy = true) =>
  defineFormEditor({
    modules: [
      ...govbbFormModules,
      { key: "notice", nodes: [nodeDefinition], contents: [notice(legacy)] },
    ],
  });

const source =
  '---\nformat: govbb-form\nformatVersion: 2\ntitle: Notices\n---\n\n# Read this\n\n::page{#notices}\n\n::notice[Keep **these details**.]\n\n---\n\n# Declaration\n\n::page{#declaration type="declaration"}\n\n::checkboxes[Declaration]{#legal required}\n- I confirm the information I have given is correct\n\n---\n\n# Complete\n\n::page{#complete type="confirmation"}\n';

test("a separately declared content node owns Markdown and legacy output without central kind edits", () => {
  const definition = configured(),
    runtime = createFormRuntime(definition),
    codec = createFormDraftCodec(runtime);

  const prepared = codec.prepare(source),
    editor = createHeadlessEditor(definition, prepared.state, {
      prepare: false,
    });

  try {
    expect(prepared.state.root.children.some((node) => node.type === "notice-block")).toBe(true);
    const canonical = codec.encode(prepared.state);
    expect(canonical).toContain("::notice[Keep **these details**.]");
    expect(codec.encode(codec.prepare(canonical).state)).toBe(canonical);

    const before = editor.getEditorState().toJSON(),
      output = lexicalToLegacySsb(editor.getEditorState(), definition, editor);

    expect(output.diagnostics).toEqual([]);
    expect(output.schema!.pages[0]!.blocks).toEqual([
      expect.objectContaining({
        type: "callout",
        variant: "inset",
        fieldId: "notice",
        markdown: "Keep **these details**.",
      }),
    ]);
    expect(editor.getEditorState().toJSON()).toEqual(before);
  } finally {
    editor.dispose();
  }
});

test("content with no output adapter saves and reloads but reports unsupported legacy output", () => {
  const definition = configured(false),
    runtime = createFormRuntime(definition),
    codec = createFormDraftCodec(runtime);

  const prepared = codec.prepare(source),
    editor = createHeadlessEditor(definition, prepared.state, {
      prepare: false,
    });

  try {
    expect(codec.encode(prepared.state)).toContain("::notice[");
    const result = lexicalToLegacySsb(editor.getEditorState(), definition, editor);
    expect(result.schema).toBeNull();
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "unsupported-content-output",
        message: expect.stringContaining("Notice"),
      }),
    ]);
    expect(result.diagnostics[0]!.where).toBeTruthy();
    expect(editor.getEditorState().toJSON()).toEqual(prepared.state);
  } finally {
    editor.dispose();
  }
});
