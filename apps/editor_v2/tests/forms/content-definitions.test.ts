import { expect, test } from "vitest";
import { ElementNode } from "lexical";
import { defineContent } from "../../src/forms/content/define-content";
import { defineFormEditor } from "../../src/forms/definition";
import { createFormRuntime } from "../../src/forms/canvas/form-runtime";
import { createFormSourceDialect } from "../../src/forms/formats/markdown/dialect";
import { govbbFormModules } from "../../src/presets/govbb-form";
import { formMarkdownToLexical } from "../../src/converters/form-markdown-to-lexical";
import { createFormDraftCodec, DraftStore } from "../helpers/default-form";
import type { ContentSourceHandler } from "../../src/forms/formats/markdown/content";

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

const notice = defineContent({
  kind: "notice",
  label: "Notice",
  fieldId: () => "notice",
  source: {
    storage: { type: "notice-block" },
    syntax: { type: "directive", name: "notice" },
  },
});

const configured = () =>
  defineFormEditor({
    modules: [...govbbFormModules, { key: "notice", nodes: [nodeDefinition], contents: [notice] }],
  });

const source =
  '---\nformat: govbb-form\nformatVersion: 2\ntitle: Notices\n---\n\n# Read this\n\n::page{#notices}\n\n::notice[Keep **these details**.]\n\n---\n\n# Declaration\n\n::page{#declaration type="declaration"}\n\n::checkboxes[Declaration]{#legal required}\n- I confirm the information I have given is correct\n\n---\n\n# Complete\n\n::page{#complete type="confirmation"}\n';

test("content syntax ownership rejects duplicate, reserved and invalid directives", () => {
  const make = (kind: string, syntax: ContentSourceHandler["syntax"]) =>
    defineContent({
      kind,
      label: kind,
      source: { storage: { type: "notice-block", property: "kind", value: kind }, syntax },
    });

  for (const pair of [
    [
      make("first", { type: "directive", name: "notice" }),
      make("second", { type: "json", name: "notice" }),
    ],
    [make("first", { type: "heading", level: 2 }), make("second", { type: "heading", level: 2 })],
    [
      make("first", { type: "list", ordered: true }),
      make("second", { type: "list", ordered: true }),
    ],
  ])
    for (const contents of [pair, [...pair].reverse()]) {
      expect(() =>
        defineFormEditor({ modules: [{ key: "notice", nodes: [nodeDefinition], contents }] }),
      ).toThrow("Overlapping content syntax");
    }

  for (const name of [
    "page",
    "repeat-page",
    "hint",
    "error",
    "question",
    "option",
    "source-state",
    "state",
    "form",
    "repeat",
    "Upper",
    "two words",
  ])
    expect(() =>
      defineFormEditor({
        modules: [
          {
            key: "notice",
            nodes: [nodeDefinition],
            contents: [make("custom", { type: "directive", name })],
          },
        ],
      }),
    ).toThrow("Reserved content syntax");
});

test("content definitions freeze detached source metadata and keep converter callbacks", () => {
  const storage = { type: "notice-block" },
    syntax = { type: "directive" as const, name: "notice" },
    properties = ["authored"];

  const declaration = {
    kind: "notice",
    label: "Notice",
    source: {
      storage,
      syntax,
      properties,
      fromNode: (
        _node: Parameters<NonNullable<ContentSourceHandler["fromNode"]>>[0],
        content: Parameters<NonNullable<ContentSourceHandler["fromNode"]>>[1],
      ) => ({ ...content, text: "Original" }),
    },
  };

  const resolved = defineContent(declaration);
  storage.type = "changed";
  syntax.name = "changed";
  properties[0] = "changed";
  declaration.source.fromNode = (_node, content) => ({ ...content, text: "Changed" });
  expect(resolved.source.storage.type).toBe("notice-block");
  expect(resolved.source.syntax).toEqual({ type: "directive", name: "notice" });
  expect(resolved.source.properties).toEqual(["authored"]);
  expect(Object.isFrozen(resolved.source.properties)).toBe(true);
  expect(
    resolved.source.fromNode!(
      { type: "notice-block" },
      { type: "content", kind: "notice", text: "Input" },
    ).text,
  ).toBe("Original");
});

test("a separately declared content node owns Markdown without central kind edits", () => {
  const codec = createFormDraftCodec(createFormRuntime(configured())),
    prepared = codec.prepare(source);

  expect(prepared.state.root.children.some((node) => node.type === "notice-block")).toBe(true);
  const canonical = codec.encode(prepared.state);
  expect(canonical).toContain("::notice[Keep **these details**.]");
  expect(codec.encode(codec.prepare(canonical).state)).toBe(canonical);
});

test("removing a content module retains canonical and working source for recovery", () => {
  const full = configured(),
    runtime = createFormRuntime(full),
    codec = createFormDraftCodec(runtime);

  const canonical = codec.encode(codec.prepare(source).state),
    working = canonical + "\nUnapplied edit\n";

  const absent = defineFormEditor({ modules: govbbFormModules }),
    absentRuntime = createFormRuntime(absent);

  const store = new DraftStore(canonical, createFormDraftCodec(absentRuntime));
  store.edit(working);
  const loaded = store.getSnapshot();
  expect(loaded.valid).toBe(false);
  expect(loaded.state).toBeUndefined();
  expect(loaded.recovery?.original).toBe(canonical);
  expect(loaded.source).toBe(working);
  const restored = new DraftStore(canonical, codec);
  restored.edit(working);
  expect(restored.getSnapshot()).toMatchObject({ valid: true, source: working, dirty: true });
});

test("retained NodeState cannot conceal an unavailable content subtype", () => {
  const base = govbbFormModules
    .filter((module) => !module.registry)
    .map((module) => ({
      ...module,
      contents: module.contents?.filter((content) => content.kind !== "logic"),
    }));

  const definition = defineFormEditor({ modules: base });

  const hidden =
    '---\nformat: govbb-form\nformatVersion: 2\ntitle: Rules\n---\n\n# Rules\n\n::page{#rules}\n\n:::calculated-fields{#calculated}\n```json\n{}\n```\n:::\n\n:::source-state\n```json\n{"nodes":{"calculated":{"state":{"widget":"conditional-logic"}}}}\n```\n:::\n';

  const dialect = createFormSourceDialect(
    definition.fields.map((field) => field.source),
    definition.contents.map((content) => content.source),
  );

  const parsed = dialect.readMarkdown(hidden);
  expect(parsed.diagnostics).toEqual([]);
  const raw = dialect.toEditor(parsed.document!);
  expect(raw.root.children.find((node) => node.type === "widget")).toMatchObject({
    widget: "calculated-fields",
    $: { widget: "conditional-logic" },
  });
  expect(() => definition.validateDocument(raw)).toThrow("conditional-logic");
  const recovered = formMarkdownToLexical(hidden, definition);
  expect(recovered.state).toBeUndefined();
  expect(recovered.original).toBe(hidden);
  expect(
    recovered.diagnostics.some(
      (issue) => issue.severity === "fatal" && issue.message.includes("conditional-logic"),
    ),
  ).toBe(true);
});

test("content directives cannot capture an installed answer's syntax", () => {
  for (const name of ["text", "file-upload"]) {
    const content = defineContent({
      kind: "notice",
      label: "Notice",
      source: { storage: { type: "notice-block" }, syntax: { type: "directive", name } },
    });

    expect(() =>
      defineFormEditor({
        modules: [
          ...govbbFormModules,
          { key: "notice", nodes: [nodeDefinition], contents: [content] },
        ],
      }),
    ).toThrow();
  }
});
