import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { lexicalToFormMarkdown } from "../../src/converters/lexical-to-form-markdown";
import { formMarkdownToLexical } from "../../src/converters/form-markdown-to-lexical";
import { nativeSemanticEqual } from "../../src/forms/formats/native/schema/semantics";
import { $renameNativeIds } from "../../src/forms/formats/native/native-copy";
import pension from "../fixtures/forms/v2/pension.json";
import identity from "../fixtures/forms/v2/examples/passport-example.json";
import { nativeBlocks } from "../../src/forms/formats/native/schema/references";

for (const [name, form] of Object.entries({ pension, identity }))
  test(`${name}: native bindings survive the Markdown codec`, () => {
    const imported = formSchemaToLexical(form, govbbFormEditor);
    expect(imported.diagnostics).toEqual([]);
    expect(imported.status).toBe("ready");

    if (imported.status !== "ready") return;
    const markdown = lexicalToFormMarkdown(imported.state, govbbFormEditor);
    expect(markdown).not.toContain('"blocks": [\n      {\n        "id":');
    const parsed = formMarkdownToLexical(markdown, govbbFormEditor);
    expect(parsed.diagnostics.filter((issue) => issue.severity === "fatal")).toEqual([]);
    expect(parsed.state).toBeDefined();

    if (!parsed.state) return;
    const editor = createHeadlessEditor(govbbFormEditor, parsed.state);

    try {
      const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
      expect(exported.diagnostics).toEqual([]);
      expect(nativeSemanticEqual(exported.schema, form)).toBe(true);
    } finally {
      editor.dispose();
    }
  });

test("existing Markdown v2 upgrades once with stable bindings and retains the exact original for backup", async () => {
  const { govbbFormCodec } = await import("../../src/presets/govbb-form");

  const original = await readFile(
    new URL("../fixtures/forms/native-upgrade-v2.md", import.meta.url),
    "utf8",
  );

  const prepared = govbbFormCodec.prepare(original);
  expect(prepared.migrated).toBe(true);
  expect(prepared.migrationOriginal).toBe(original);
  const editor = createHeadlessEditor(govbbFormEditor, prepared.state);

  try {
    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
    expect(exported.diagnostics).toEqual([]);
    expect(exported.status).toBe("ready");
    const reloaded = govbbFormCodec.prepare(prepared.source);
    expect(reloaded.migrated).toBeUndefined();
    expect(reloaded.migrationOriginal).toBeUndefined();
    expect(reloaded.source).toBe(prepared.source);
    expect(reloaded.state).toEqual(prepared.state);
    // The key equals the id, so export leaves it out (#41)
    expect(nativeBlocks(exported.schema!).find((block) => block.id === "name")).toMatchObject({
      label: "Name",
    });
    expect(nativeBlocks(exported.schema!).find((block) => block.id === "name")).not.toHaveProperty(
      "key",
    );
    expect(JSON.stringify(exported.schema)).toContain('"op":"add"');
  } finally {
    editor.dispose();
  }
});

test("legacy accumulator and unknown authoring properties remain editable without pretending they are native", async () => {
  const { govbbFormCodec } = await import("../../src/presets/govbb-form");

  const original = await readFile(
    new URL("../fixtures/forms/native-upgrade-v2.md", import.meta.url),
    "utf8",
  );

  for (const source of [
    original.replace(
      '"operator":"FORMULA","expression":"{{employees}} + 1"',
      '"operator":"ADDITION","value":1',
    ),
    original.replace('"logicalOperator":"AND"', '"opaque":false,"logicalOperator":"AND"'),
  ]) {
    const prepared = govbbFormCodec.prepare(source);
    expect(prepared.migrated).toBeUndefined();
    expect(prepared.diagnostics.some((issue) => issue.code === "native-preparation")).toBe(true);
    const editor = createHeadlessEditor(govbbFormEditor, prepared.state);

    try {
      expect(lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor).status).toBe(
        "blocked",
      );
    } finally {
      editor.dispose();
    }

    expect(prepared.source).toContain(
      source.includes('"ADDITION"') ? '"ADDITION"' : '"opaque": false',
    );
  }
});

test("a saved draft holding ids v2 refuses opens with readable ids, as a migration that keeps the original (#41)", async () => {
  const { govbbFormCodec } = await import("../../src/presets/govbb-form");

  const imported = formSchemaToLexical(
    {
      schemaVersion: 2,
      id: "saved-draft",
      title: "Saved draft",
      mode: "application",
      locale: "en-BB",
      timeZone: "America/Barbados",
      settings: { visibility: "draft", hiddenAnswers: "retain" },
      steps: [
        {
          id: "details",
          type: "page",
          role: "questions",
          title: "Details",
          elements: [
            { id: "first", type: "question", kind: "number", key: "staff", label: "Staff" },
            {
              id: "total",
              type: "calculated",
              valueType: "number",
              expression: { op: "add", args: [{ answer: "first" }, 1] },
            },
            {
              id: "rules",
              type: "logic",
              rules: [
                {
                  id: "require",
                  when: { op: "gt", left: { value: "total" }, right: 5 },
                  actions: [{ type: "setRequired", target: "first", value: true }],
                },
              ],
            },
          ],
        },
      ],
    },
    govbbFormEditor,
  );

  if (imported.status !== "ready") throw new Error("Draft did not import");
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    // Before #41 a canvas question's id was a UUID, and the legacy upgrade wrote calculated ids like "total:staff"
    editor.update(
      () =>
        $renameNativeIds(
          new Map([
            ["details", "61a55826-df3a-4f24-984e-c5b76e501821"],
            ["first", "3f2a1b9c-0000-4000-8000-000000000000"],
            ["total", "total:staff"],
          ]),
        ),
      { discrete: true },
    );
    const saved = lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor);
    expect(saved).toContain('"id": "total:staff"');

    const prepared = govbbFormCodec.prepare(saved);
    expect(prepared.migrated).toBe(true);
    expect(prepared.migrationOriginal).toBe(saved);
    const opened = createHeadlessEditor(govbbFormEditor, prepared.state);

    try {
      const exported = lexicalToFormSchema(opened.getEditorState(), govbbFormEditor, opened);
      expect(exported.diagnostics).toEqual([]);
      // The page takes its title; the question its submitted key, so the key it submits doesn't change
      expect(nativeBlocks(exported.schema!)[0]).toMatchObject({ id: "details", type: "page" });
      expect(nativeBlocks(exported.schema!).slice(1, 4)).toMatchObject([
        { id: "staff", type: "question" },
        { id: "total-staff", expression: { args: [{ answer: "staff" }, 1] } },
        {
          rules: [
            {
              when: { left: { value: "total-staff" } },
              actions: [{ target: "staff" }],
            },
          ],
        },
      ]);
      expect(nativeBlocks(exported.schema!)[1]).not.toHaveProperty("key");
      expect(govbbFormCodec.prepare(prepared.source).migrated).toBeUndefined();
    } finally {
      opened.dispose();
    }
  } finally {
    editor.dispose();
  }
});

test("a refused page id renamed from its title avoids the form-level keys, a calculated one bar its own (#42)", async () => {
  const { govbbFormCodec } = await import("../../src/presets/govbb-form");

  const imported = formSchemaToLexical(
    {
      schemaVersion: 2,
      id: "saved-draft",
      title: "Saved draft",
      mode: "application",
      locale: "en-BB",
      timeZone: "America/Barbados",
      settings: { visibility: "draft", hiddenAnswers: "retain" },
      steps: [
        {
          id: "details",
          type: "page",
          role: "questions",
          title: "Details",
          elements: [
            {
              id: "total",
              type: "calculated",
              valueType: "number",
              key: "total-staff",
              submit: true,
              expression: 1,
            },
          ],
        },
        {
          id: "household",
          type: "page",
          role: "questions",
          title: "Household",
          repeat: { key: "members", min: 1, addLabel: "Add another member" },
          elements: [{ id: "member", type: "question", kind: "text", label: "Member" }],
        },
        { id: "extra", type: "page", role: "questions", title: "Members", elements: [] },
      ],
    },
    govbbFormEditor,
  );

  if (imported.status !== "ready") throw new Error("Draft did not import");
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    // Ids from before #41: the page titled "Members" and the calculated value get readable ones on opening
    editor.update(
      () =>
        $renameNativeIds(
          new Map([
            ["extra", "61a55826-df3a-4f24-984e-c5b76e501821"],
            ["total", "total:staff"],
          ]),
        ),
      { discrete: true },
    );

    const prepared = govbbFormCodec.prepare(
      lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor),
    );

    expect(prepared.migrated).toBe(true);
    const opened = createHeadlessEditor(govbbFormEditor, prepared.state);

    try {
      const exported = lexicalToFormSchema(opened.getEditorState(), govbbFormEditor, opened);
      expect(exported.diagnostics).toEqual([]);
      // "members" is the household page's key; "total-staff" is the calculated value's own
      expect(exported.schema!.steps.map((step) => step.id)).toEqual([
        "details",
        "household",
        "members-2",
      ]);
      expect(exported.schema!.steps[0]!.elements[0]).toMatchObject({
        id: "total-staff",
        key: "total-staff",
      });
    } finally {
      opened.dispose();
    }
  } finally {
    editor.dispose();
  }
});

test("native confirmation Markdown retains the form IDs and content", () => {
  const imported = formSchemaToLexical(identity, govbbFormEditor);

  if (imported.status !== "ready") throw new Error("Native fixture did not import");
  const canonical = lexicalToFormMarkdown(imported.state, govbbFormEditor);
  expect(canonical).toContain('type="confirmation"');
  const parsed = formMarkdownToLexical(canonical, govbbFormEditor);
  expect(parsed.diagnostics.filter((issue) => issue.severity === "fatal")).toEqual([]);

  if (!parsed.state) throw new Error("Confirmation page did not import");
  const reopened = createHeadlessEditor(govbbFormEditor, parsed.state);

  try {
    const exported = lexicalToFormSchema(reopened.getEditorState(), govbbFormEditor, reopened);
    expect(exported.status).toBe("ready");
    expect(nativeSemanticEqual(exported.schema, identity)).toBe(true);
    expect(lexicalToFormMarkdown(reopened.getEditorState().toJSON(), govbbFormEditor)).toBe(
      canonical,
    );
  } finally {
    reopened.dispose();
  }
});

test("unsupported native Markdown page types are rejected without changing the source or imported state", () => {
  const imported = formSchemaToLexical(identity, govbbFormEditor);

  if (imported.status !== "ready") throw new Error("Native fixture did not import");
  const canonical = lexicalToFormMarkdown(imported.state, govbbFormEditor);

  const original = canonical.replace(
    /^(::page\{[^\n}]*\btype=)"confirmation"/gm,
    '$1"unsupported-page"',
  );

  expect(original).not.toBe(canonical);
  const before = structuredClone(imported.state);
  const parsed = formMarkdownToLexical(original, govbbFormEditor);
  expect(parsed.state).toBeUndefined();
  expect(parsed.document).toBeUndefined();
  expect(parsed.original).toBe(original);
  expect(parsed.diagnostics).toMatchObject([{ severity: "fatal", message: "Unknown page type" }]);
  expect(imported.state).toEqual(before);
});
