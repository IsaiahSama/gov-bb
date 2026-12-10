import { expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createEditor } from "lexical";
import {
  LexicalComposerContext,
  createLexicalComposerContext,
} from "@lexical/react/LexicalComposerContext";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { lexicalToFormMarkdown } from "../../src/converters/lexical-to-form-markdown";
import { formMarkdownToLexical } from "../../src/converters/form-markdown-to-lexical";
import {
  nativeSemanticEqual,
  remapNativeForm,
  validateFormDefinition,
  type FormDefinitionV2,
  type FormLogicAction,
} from "../../src/forms/formats/native/schema";
import {
  actionKinds,
  newAction,
  type NativeTargets,
} from "../../src/forms/conditional-logic/logic-native-authoring";
import {
  NativeActionEditor,
  NativeActionRow,
} from "../../src/forms/conditional-logic/logic-native-controls";
import { evaluate } from "../helpers/native-fixture-interpreter";

/** Two rules change the property question's hint; both match when the owner is Ann (#44). */
function form(last: FormLogicAction = { type: "setHint", target: "property", value: "Second" }) {
  return {
    schemaVersion: 2,
    id: "set-hint",
    title: "Set hint",
    mode: "application",
    locale: "en-BB",
    timeZone: "America/Barbados",
    settings: { visibility: "draft", hiddenAnswers: "retain" },
    steps: [
      {
        id: "start",
        type: "page",
        role: "questions",
        title: "Start",
        elements: [
          { id: "owner", type: "question", kind: "text", label: "Owner" },
          { id: "property", type: "question", kind: "text", label: "Property", hint: "Your home" },
        ],
      },
      { id: "sent", type: "page", role: "confirmation", title: "Sent", elements: [] },
    ],
    logic: [
      {
        id: "any-owner",
        when: { op: "not", condition: { op: "empty", value: { answer: "owner" } } },
        actions: [
          { type: "setHint", target: "property", value: ["Land owned by ", { answer: "owner" }] },
        ],
      },
      {
        id: "ann",
        when: { op: "eq", left: { answer: "owner" }, right: "Ann" },
        actions: [last],
      },
    ],
  } satisfies FormDefinitionV2;
}

const validate = (definition: FormDefinitionV2) =>
  validateFormDefinition(definition, govbbFormEditor.nativeCapabilities);

test("setHint validates its target as a question and its value as rich text, like setLabel (#44)", () => {
  expect(validate(form()).diagnostics).toEqual([]);

  expect(validate(form({ type: "setHint", target: "start", value: "Second" })).diagnostics).toEqual(
    [
      expect.objectContaining({ code: "reference-kind" }),
      expect.objectContaining({ code: "action-target-kind" }),
    ],
  );

  // SAFETY: a number is deliberately not rich text, so the validator must refuse it
  const value = validate(form({ type: "setHint", target: "property", value: 5 as never }));
  expect(value.status).not.toBe("ready");
  expect(value.diagnostics).toEqual([
    expect.objectContaining({ path: ["logic", 1, "actions", 0, "value"] }),
  ]);
});

test("references inside a setHint value are checked and remapped (#44)", () => {
  expect(
    validate(form({ type: "setHint", target: "property", value: ["By ", { answer: "ghost" }] }))
      .diagnostics,
  ).toEqual([
    expect.objectContaining({
      code: "reference-missing",
      path: ["logic", 1, "actions", 0, "value", 1, "answer"],
    }),
  ]);

  expect(
    remapNativeForm(form(), { blocks: new Map([["owner", "owner-2"]]) }).logic[0]!.actions[0],
  ).toEqual({
    type: "setHint",
    target: "property",
    value: ["Land owned by ", { answer: "owner-2" }],
  });
});

test("setHint values compare by meaning, so split text runs equal one run (#44)", () => {
  expect(
    nativeSemanticEqual(
      form(),
      form({ type: "setHint", target: "property", value: ["Sec", "ond"] }),
    ),
  ).toBe(true);
});

test("setHint round-trips through native JSON and Markdown (#44)", () => {
  const imported = formSchemaToLexical(form(), govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
    expect(exported.diagnostics).toEqual([]);
    expect(nativeSemanticEqual(exported.schema, form())).toBe(true);

    const markdown = lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor);
    expect(markdown).toContain('"type": "setHint"');
    const restored = formMarkdownToLexical(markdown, govbbFormEditor);

    if (!restored.state) throw Error(JSON.stringify(restored.diagnostics));
    const reloaded = createHeadlessEditor(govbbFormEditor, restored.state);

    try {
      const result = lexicalToFormSchema(reloaded.getEditorState(), govbbFormEditor, reloaded);
      expect(result.diagnostics).toEqual([]);
      expect(nativeSemanticEqual(result.schema, form())).toBe(true);
    } finally {
      reloaded.dispose();
    }
  } finally {
    editor.dispose();
  }
});

test("the fixture interpreter applies setHint with last-match-wins (#44)", () => {
  expect(evaluate(form(), {}).hints.property).toBe("Your home");
  expect(evaluate(form(), { owner: "Bob" }).hints.property).toEqual([
    "Land owned by ",
    { answer: "owner" },
  ]);
  expect(evaluate(form(), { owner: "Ann" }).hints.property).toBe("Second");
});

const targets: NativeTargets = {
  questions: [{ value: "property", label: "Property", kind: "text", options: [] }],
  calculated: [],
  pages: [{ value: "start", label: "Start page" }],
  visibility: [],
};

test("authors can add a Change a question hint action, pick a question and write the hint (#44)", () => {
  expect(actionKinds).toContainEqual(["setHint", "Change a question hint"]);
  expect(newAction("setHint")).toEqual({ type: "setHint", target: "", value: "" });

  const action = { type: "setHint", target: "property", value: "Include land" } as const;

  for (const markup of [
    renderToStaticMarkup(
      <NativeActionEditor value={action} targets={targets} onChange={() => {}} />,
    ),
    // The canvas's compact row opens its text editor in a popover, which reads the editor
    renderToStaticMarkup(
      <LexicalComposerContext.Provider
        value={[createEditor(), createLexicalComposerContext(null, null)]}
      >
        <NativeActionRow value={action} targets={targets} onChange={() => {}} />
      </LexicalComposerContext.Provider>,
    ),
  ]) {
    expect(markup).toContain("Change a question hint");
    expect(markup).toContain("New question hint");
    // The selected question shows; a picker listing pages would show "Select target" instead
    expect(markup).toContain("Property");
    expect(markup).not.toContain("Start page");
  }
});
