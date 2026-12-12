/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { $getRoot, UNDO_COMMAND } from "lexical";
import { v2 } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { registerEditorHistory } from "../../src/editor/core/history";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { lexicalToFormMarkdown } from "../../src/converters/lexical-to-form-markdown";
import { formMarkdownToLexical } from "../../src/converters/form-markdown-to-lexical";
import {
  nativeRoundTripDifference,
  nativeSemanticEqual,
} from "../../src/forms/formats/native/schema";
import { $native } from "../../src/forms/formats/native/native-state";
import { $depth, $isInput } from "../../src/forms/canvas/form-nodes";
import { $hostOf, $moveOut } from "../../src/forms/canvas/nesting";
import { $setFieldId } from "../../src/forms/canvas/form-gutter";
import { $duplicateQuestion } from "../../src/forms/canvas/structure/structure-blocks";
import { nativeDefinition } from "../helpers/native-definition";
import bindings from "../fixtures/forms/v2/bindings.json";

/*
 * A block placed under a question with `layout.under: { block }` (#280): how a show-hide places what it reveals, as
 * the recipe converter writes v1's passport-toggle. The canvas shows it nested under the question's input, as it nests
 * a follow-up, and exports it as it came in.
 */

// A path, not a URL: jsdom's URL, which this file runs with, isn't one node:fs reads
const worked = (): v2.FormDefinition =>
  JSON.parse(
    readFileSync(
      `${import.meta.dirname}/../../../../packages/form-types/src/v2/fixtures/apply-for-offensive-matter-licence.json`,
      "utf8",
    ),
  );

/** The worked example with a passport-toggle show-hide revealing the passport number, and a note under a question. */
function revealing(): v2.FormDefinition {
  const form = worked(),
    elements = form.steps[1]!.elements,
    after = (id: string, ...added: v2.Element[]) =>
      elements.splice(elements.findIndex((e) => v2.effectiveId(e) === id) + 1, 0, ...added);

  after(
    "applicant-last-name",
    {
      type: "question",
      ref: "components/show-hide",
      id: "passport-toggle",
      overrides: { label: "Use passport number instead" },
    },
    {
      type: "question",
      ref: "components/passport-number",
      id: "applicant-passport-number",
      visible: false,
      layout: { under: { block: "passport-toggle" } },
      overrides: { label: "Passport Number" },
    },
  );
  after("applicant-telephone", {
    id: "telephone-note",
    type: "content",
    kind: "paragraph",
    content: "We only call during office hours.",
    layout: { under: { block: "applicant-telephone" } },
  });
  form.logic!.push({
    id: "show-applicant-passport-number",
    when: { op: "eq", left: { answer: "passport-toggle" }, right: true },
    actions: [{ type: "setVisible", targets: ["applicant-passport-number"], value: true }],
  });

  return form;
}

const open = (form: v2.FormDefinition) => {
  const imported = formSchemaToLexical(form, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  return createHeadlessEditor(govbbFormEditor, imported.state);
};

const save = (editor: ReturnType<typeof open>) =>
  lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

const element = (form: { steps: readonly { elements: readonly object[] }[] } | null, id: string) =>
  form!.steps.flatMap(({ elements }) => elements).find((e) => "id" in e && e.id === id);

const inputOf = (id: string) =>
  $getRoot()
    .getChildren()
    .find((node) => $native(node).question?.id === id && $isInput(node))!;

/** Export the form after a change made as the canvas would. */
function edited(change: () => void) {
  const editor = open(revealing());

  try {
    editor.update(change, { discrete: true });

    return save(editor);
  } finally {
    editor.dispose();
  }
}

test("a question under a show-hide imports, shows nested under it, and exports as it came in (#280)", () => {
  const form = revealing(),
    editor = open(form);

  expect(v2.validateDefinition(form, REGISTRY_COMPONENTS_V2)).toEqual([]);

  try {
    editor.read(() => {
      const toggle = inputOf("passport-toggle"),
        passport = inputOf("applicant-passport-number");

      expect($depth(passport)).toBe($depth(toggle) + 1);
      expect($hostOf(passport)!.is(toggle)).toBe(true);

      const note = $getRoot()
        .getChildren()
        .find((node) => $native(node).content?.id === "telephone-note")!;

      expect($hostOf(note)!.is(inputOf("applicant-telephone"))).toBe(true);
    });

    const exported = save(editor);

    expect(exported.diagnostics).toEqual([]);
    expect(nativeSemanticEqual(exported.schema, form)).toBe(true);
    expect(element(exported.schema, "applicant-passport-number")).toEqual(
      element(form, "applicant-passport-number"),
    );
    expect(element(exported.schema, "telephone-note")).toEqual(element(form, "telephone-note"));
    expect(exported.schema!.logic).toEqual(form.logic);
  } finally {
    editor.dispose();
  }
});

test("a question under a show-hide survives the canvas's Markdown (#280)", () => {
  const editor = open(revealing());

  try {
    const restored = formMarkdownToLexical(
      lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor),
      govbbFormEditor,
    );

    expect(restored.diagnostics.filter(({ severity }) => severity === "fatal")).toEqual([]);
    const reloaded = createHeadlessEditor(govbbFormEditor, restored.state!);

    try {
      const exported = save(reloaded);

      expect(exported.diagnostics).toEqual([]);
      expect(nativeSemanticEqual(exported.schema, revealing())).toBe(true);
    } finally {
      reloaded.dispose();
    }
  } finally {
    editor.dispose();
  }
});

test("moving a revealed question out drops its anchor, and undo puts it back (#280)", async () => {
  const editor = open(revealing()),
    stopHistory = registerEditorHistory(editor);

  try {
    editor.update(() => $moveOut(inputOf("applicant-passport-number")), { discrete: true });
    const moved = save(editor);

    expect(moved.diagnostics).toEqual([]);
    expect(element(moved.schema, "applicant-passport-number")).not.toHaveProperty("layout");

    editor.dispatchCommand(UNDO_COMMAND, undefined);
    await Promise.resolve();

    expect(nativeSemanticEqual(save(editor).schema, revealing())).toBe(true);
  } finally {
    stopHistory();
    editor.dispose();
  }
});

test("a renamed show-hide keeps what it reveals under it, and its rule reads the new id (#280)", () => {
  const exported = edited(() => $setFieldId(inputOf("passport-toggle"), "use-passport"));

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "applicant-passport-number")).toMatchObject({
    layout: { under: { block: "use-passport" } },
  });
  expect(exported.schema!.logic!.at(-1)!.when).toEqual({
    op: "eq",
    left: { answer: "use-passport" },
    right: true,
  });
  expect(v2.validateDefinition(exported.schema!, REGISTRY_COMPONENTS_V2)).toEqual([]);
});

test("a copied show-hide reveals a copy of its question, under the copy (#280)", () => {
  const exported = edited(() => $duplicateQuestion(inputOf("passport-toggle")));

  expect(exported.diagnostics).toEqual([]);

  const elements = exported.schema!.steps[1]!.elements,
    toggles = elements.filter((e) => "ref" in e && e.ref === "components/show-hide"),
    passports = elements.filter((e) => "ref" in e && e.ref === "components/passport-number");

  expect(toggles).toHaveLength(2);
  expect(passports).toHaveLength(2);
  const copy = v2.effectiveId(toggles[1]!);

  expect(copy).not.toBe("passport-toggle");
  expect(passports[1]).toMatchObject({ visible: false, layout: { under: { block: copy } } });
  expect(v2.validateDefinition(exported.schema!, REGISTRY_COMPONENTS_V2)).toEqual([]);
});

// Every choice presentation whose options are its lines on the canvas; an accordion's are one input
test.each(["radio", "checkboxes", "declaration", "dropdown"])(
  "a block under a %s question itself opens, and exports as it came in (#296)",
  (host) => {
    const form = nativeDefinition(structuredClone(bindings)),
      elements = form.steps[0]!.elements,
      at = elements.findIndex((element) => element.id === host) + 1;

    elements.splice(at, 0, {
      id: "under-choice",
      type: "content",
      kind: "paragraph",
      content: "Under the question",
      layout: { under: { block: host } },
    });
    const imported = formSchemaToLexical(form, govbbFormEditor);

    if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));
    const editor = createHeadlessEditor(govbbFormEditor, imported.state);

    try {
      const exported = save(editor);

      expect(exported.diagnostics).toEqual([]);
      expect(element(exported.schema, "under-choice")).toEqual(elements[at]);
      // A follow-up under an option is written before it, which places every element the same
      expect(nativeRoundTripDifference(form, exported.schema!)).toBeUndefined();
    } finally {
      editor.dispose();
    }
  },
);
