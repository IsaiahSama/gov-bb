import { expect, test } from "vitest";
import { $getRoot, UNDO_COMMAND, type LexicalEditor, type LexicalNode } from "lexical";
import { v2 } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { registerEditorHistory } from "../../src/editor/core/history";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { lexicalToFormMarkdown } from "../../src/converters/lexical-to-form-markdown";
import { formMarkdownToLexical } from "../../src/converters/form-markdown-to-lexical";
import { $native, type NativeNodeData } from "../../src/forms/formats/native/native-state";
import { $turnInto, $updateSettings } from "../../src/forms/canvas/form-nodes";
import { $settings } from "../../src/forms/canvas/block-state";
import { $renameNativeIds } from "../../src/forms/formats/native/native-copy";
import { $duplicateBlocks } from "../../src/forms/canvas/structure/structure-blocks";
import {
  $setNativeErrorMessage,
  nativeErrorMessages,
} from "../../src/forms/formats/native/native-field-controls";
import { $expressionBoundNotes } from "../../src/forms/fields/number-controls";
import type { AnyFormDefinition, QuestionBase } from "../../src/forms/formats/native/schema";

/*
 * Validation features the canvas holds (#272): rich-text messages, the maxDecimalPlaces and maxTotalFileSize rules,
 * and expression bounds on minimum, maximum and equals. Each imports, is edited where the canvas edits its rule, and
 * exports as it came in. The form follows JobStart Plus (an end year after its start year, with a message that shows
 * it), money-bds (decimal places) and the licence forms' uploads (a total size).
 */

const endYearMessage: v2.RichText = ["Must be greater than ", { answer: "start-year" }];

function form(): v2.FormDefinition {
  return {
    schemaVersion: 2,
    id: "example",
    title: "Example",
    mode: "application",
    locale: "en-BB",
    timeZone: "America/Barbados",
    settings: { visibility: "preview", hiddenAnswers: "retain" },
    steps: [
      {
        id: "education",
        role: "questions",
        title: "Your education",
        elements: [
          {
            id: "start-year",
            type: "question",
            kind: "number",
            label: "Start year",
            required: { value: true, message: "Enter the start year" },
            validation: [
              {
                id: "maximum",
                type: "maximum",
                value: { op: "year", args: [{ context: "today" }] },
                message: "The start year can't be in the future",
              },
            ],
          },
          {
            id: "end-year",
            type: "question",
            kind: "number",
            label: "End year",
            required: { value: true, message: ["Enter the year after ", { answer: "start-year" }] },
            validation: [
              {
                id: "gt",
                type: "minimum",
                value: { answer: "start-year" },
                inclusive: false,
                message: endYearMessage,
              },
              {
                id: "decimals",
                type: "maxDecimalPlaces",
                value: 0,
                message: "Enter a whole year",
              },
            ],
          },
          {
            id: "name",
            type: "question",
            kind: "text",
            label: "Your name",
            required: { value: true, message: "Enter your name" },
          },
          {
            id: "name-again",
            type: "question",
            kind: "text",
            label: "Your name again",
            required: { value: true, message: "Enter your name again" },
            validation: [
              {
                id: "same",
                type: "equals",
                value: { answer: "name" },
                message: ["Enter ", { answer: "name" }, " again"],
              },
            ],
          },
          {
            id: "documents",
            type: "question",
            kind: "file",
            label: "Your documents",
            required: { value: true, message: "Upload your documents" },
            config: { multiple: true },
            validation: [
              {
                id: "fileTypes",
                type: "fileTypes",
                value: ["application/pdf"],
                message: "Upload a PDF",
              },
              {
                id: "maxSize",
                type: "maxTotalFileSize",
                value: 20,
                unit: "MB",
                message: "The files must be 20MB or smaller in total",
              },
            ],
          },
          {
            type: "question",
            ref: "components/money-bds",
            id: "fee",
          },
          {
            type: "question",
            ref: "components/upload-document",
            id: "licence",
            overrides: {
              validation: {
                fileTypes: {
                  type: "fileTypes",
                  value: ["application/pdf"],
                  message: "Upload a PDF",
                },
                maxSize: {
                  type: "maxTotalFileSize",
                  value: 5,
                  unit: "MB",
                  message: "The file must be 5MB or smaller",
                },
              },
            },
          },
        ],
      },
      { id: "review", role: "review", title: "Check your answers", elements: [] },
      { id: "confirmation", role: "confirmation", title: "Submitted", elements: [] },
    ],
  };
}

function imported(definition: v2.FormDefinition = form()) {
  const result = formSchemaToLexical(definition, govbbFormEditor);

  if (result.status !== "ready") throw Error(JSON.stringify(result.diagnostics));

  return createHeadlessEditor(govbbFormEditor, result.state);
}

const exported = (editor: LexicalEditor) =>
  lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

/** The element with this id in an exported form. */
const element = (definition: AnyFormDefinition | null, id: string) =>
  definition!.steps
    .flatMap(({ elements }) => elements)
    .find((item) => "id" in item && item.id === id);

const question = (definition: AnyFormDefinition | null, id: string) =>
  // SAFETY: the tests only ask for inline questions with this.
  element(definition, id) as QuestionBase;

/** The input of the question with this id, in an update. */
const $input = (id: string): LexicalNode =>
  $getRoot()
    .getChildren()
    .find((node) => $native(node).owner === id && $native(node).part === "input")!;

const $question = (id: string): NonNullable<NativeNodeData["question"]> =>
  $getRoot()
    .getChildren()
    .map((node) => $native(node).question)
    .find((item) => item?.id === id)!;

/** Imports the form, makes a change as the canvas would, and exports it. */
function edited(change: () => void, definition = form()) {
  const editor = imported(definition);

  try {
    editor.update(change, { discrete: true });

    return exported(editor);
  } finally {
    editor.dispose();
  }
}

test("each feature imports with no diagnostic and exports as it came in", () => {
  const editor = imported();

  try {
    const result = exported(editor);

    expect(result.diagnostics).toEqual([]);
    expect(result.schema).toEqual(form());
    expect(v2.validateDefinition(result.schema, REGISTRY_COMPONENTS_V2)).toEqual([]);
  } finally {
    editor.dispose();
  }
});

test("edits to a question's other settings keep its rich-text messages and expression bounds", () => {
  const result = edited(() => {
    $updateSettings($input("end-year"), { required: false });
    $updateSettings($input("end-year"), { required: true });
    $updateSettings($input("end-year"), { hasMaxNumber: true, maxNumber: 2100 });
    $updateSettings($input("name-again"), { hasMaxCharacters: true, maxCharacters: 40 });
    $updateSettings($input("start-year"), { hasMaxNumber: true, maxNumber: 2100 });
  });

  expect(result.diagnostics).toEqual([]);
  expect(question(result.schema, "end-year")).toMatchObject({
    required: { value: true, message: ["Enter the year after ", { answer: "start-year" }] },
    validation: [
      question(form(), "end-year").validation![0],
      expect.objectContaining({ type: "maxDecimalPlaces", value: 0 }),
      expect.objectContaining({ type: "maximum", value: 2100 }),
    ],
  });
  expect(question(result.schema, "name-again").validation![0]).toEqual(
    question(form(), "name-again").validation![0],
  );
  // A literal maximum is a rule of its own: the expression bound stays as it was
  expect(question(result.schema, "start-year").validation).toEqual([
    question(form(), "start-year").validation![0],
    expect.objectContaining({ type: "maximum", value: 2100 }),
  ]);
});

test("a cleared plain message is worded again, and a rich-text message never is", () => {
  const result = edited(() => {
    for (const id of ["end-year", "documents"]) {
      const node = $input(id);

      for (const error of nativeErrorMessages($question(id), {
        kind: id === "documents" ? "file-upload" : "number",
        label: "",
        optionCount: 0,
      }))
        // A fixed (rich-text) message is never typed over, so only plain ones are cleared
        if (!error.fixed) $setNativeErrorMessage(node, error, undefined);
    }
  });

  expect(result.diagnostics).toEqual([]);
  expect(question(result.schema, "end-year")).toMatchObject({
    required: { message: ["Enter the year after ", { answer: "start-year" }] },
    validation: [{ message: endYearMessage }, { message: "End year must be a whole number" }],
  });
  expect(question(result.schema, "documents").validation![1]).toMatchObject({
    message: "The files must be smaller than 20MB in total",
  });
});

test("the menu shows a rich-text message as it reads, fixed, and an expression bound as a note", () => {
  const editor = imported();

  try {
    editor.read(() => {
      const errors = nativeErrorMessages($question("end-year"), {
        kind: "number",
        label: "End year",
        optionCount: 0,
      });

      expect(errors.map(({ label, message, fixed }) => ({ label, message, fixed }))).toEqual([
        { label: "Required", message: "Enter the year after {start-year}", fixed: true },
        // v1's default wording, as export writes it: the default, so it can be typed over
        { label: "Minimum value", message: "Must be greater than {start-year}", fixed: undefined },
        { label: "Decimal places", message: "Enter a whole year", fixed: undefined },
      ]);
      expect(errors[1]).toMatchObject({
        default: "Must be greater than {start-year}",
        pinned: false,
      });
      expect($expressionBoundNotes("end-year")).toEqual([
        "Min number: more than the answer to “Start year”. The canvas keeps it, but can’t change it yet. Turning on Min number adds a second limit, and both apply.",
      ]);
      expect($expressionBoundNotes("start-year")).toEqual([
        "Max number: at most a calculation. The canvas keeps it, but can’t change it yet. Turning on Max number adds a second limit, and both apply.",
      ]);
      expect($expressionBoundNotes("name")).toEqual([]);
      // The Min number setting shows a literal bound only
      expect($settings($input("end-year"))).not.toHaveProperty("hasMinNumber");
      expect($settings($input("end-year"))).toMatchObject({
        hasMaxDecimalPlaces: true,
        maxDecimalPlaces: 0,
      });
      expect($settings($input("documents"))).toMatchObject({
        hasMaxTotalFileSize: true,
        maxTotalFileSize: 20,
      });
    });
  } finally {
    editor.dispose();
  }
});

test("resetting a rich-text message to its default replaces it with the default wording", () => {
  const result = edited(() => {
    for (const [id, rule] of [
      ["end-year", "gt"],
      ["start-year", "maximum"],
      ["name-again", "same"],
    ]) {
      const error = nativeErrorMessages($question(id!), {
        kind: "text",
        label: "",
        optionCount: 0,
      }).find((item) => item.rule === rule)!;

      $setNativeErrorMessage($input(id!), error, undefined);
    }
  });

  expect(result.diagnostics).toEqual([]);
  // A bound on another answer names it, as v1 does; a calculation can't be named, so its wording holds either way
  expect(question(result.schema, "end-year").validation![0]).toMatchObject({
    value: { answer: "start-year" },
    message: ["Must be greater than ", { answer: "start-year" }],
  });
  expect(question(result.schema, "start-year").validation![0]).toMatchObject({
    message: "Start year is too high",
  });
  expect(question(result.schema, "name-again").validation![0]).toMatchObject({
    value: { answer: "name" },
    message: ["Must equal ", { answer: "name" }],
  });
});

test("an expression bound's default wording follows v1's for each comparison, and the menu reads rich text", () => {
  const bound = (type: "minimum" | "maximum", inclusive: boolean, value: v2.Expression) =>
    ({ id: `${type}-${inclusive}`, type, value, inclusive, message: "" }) as const;

  const defaults = nativeErrorMessages(
    {
      id: "end",
      type: "question",
      kind: "number",
      validation: [
        bound("minimum", true, { answer: "start" }),
        bound("minimum", false, { answer: "start" }),
        bound("maximum", true, { answer: "start" }),
        bound("maximum", false, { answer: "start" }),
        bound("minimum", false, { op: "year", args: [{ context: "today" }] }),
        { id: "same", type: "equals", value: { answer: "start" }, message: "" },
        {
          id: "set",
          type: "maxDecimalPlaces",
          value: 0,
          message: [{ text: "Whole", marks: ["bold"] }, { break: true }, "years"],
        },
      ],
    },
    { kind: "number", label: "End", optionCount: 0 },
  ).map((error) => error.message);

  expect(defaults).toEqual([
    "Must be at least {start}",
    "Must be greater than {start}",
    "Must be at most {start}",
    "Must be less than {start}",
    "End is too low",
    "Must equal {start}",
    // A line break reads as a space, as it does in a description
    "Whole years",
  ]);
});

test("Turn into keeps a question's rich-text messages and its bound on another answer", () => {
  const again = {
    ...question(form(), "name-again"),
    required: { value: true, message: ["Enter ", { answer: "name" }] },
    validation: [
      {
        id: "max",
        type: "maxLength",
        value: 20,
        message: ["Max for ", { answer: "name" }],
      },
      ...question(form(), "name-again").validation!,
    ],
  };

  const definition = form();
  // SAFETY: name-again with a rich required message and one more text rule, which the contract allows.
  definition.steps[0]!.elements[3] = again as v2.Question;

  const long = edited(() => $turnInto($input("name-again"), "long-answer"), definition);

  expect(long.diagnostics).toEqual([]);
  expect(question(long.schema, "name-again")).toEqual({ ...again, kind: "long-text" });

  // Email has no character limits, so its own question
  const email = edited(() => $turnInto($input("name-again"), "email"));

  expect(email.diagnostics).toEqual([]);
  expect(question(email.schema, "name-again")).toEqual({
    ...question(form(), "name-again"),
    kind: "email",
  });

  // A ref turned into another kind is an inline question: no override changes a component's kind
  const withRef = form();
  const [page] = withRef.steps;

  if (page?.role === "questions")
    page.elements.push({ type: "question", ref: "components/address", id: "home" });

  const inline = edited(() => $turnInto($input("home"), "long-answer"), withRef);

  expect(inline.diagnostics).toEqual([]);
  expect(element(inline.schema, "home")).toMatchObject({
    type: "question",
    kind: "long-text",
    label: "Address",
    validation: [{ type: "minLength", value: 5 }],
  });
  expect(element(inline.schema, "home")).not.toHaveProperty("ref");
});

test("a plain-text message edit by rule type leaves a rich-text message alone", () => {
  const result = edited(() =>
    $updateSettings($input("end-year"), {
      errors: {
        required: "Enter the end year",
        minimum: "Too early",
        maxDecimalPlaces: "Whole",
      },
    }),
  );

  expect(question(result.schema, "end-year")).toMatchObject({
    required: { message: ["Enter the year after ", { answer: "start-year" }] },
    validation: [{ message: endYearMessage }, { message: "Whole" }],
  });
});

test("decimal places and a total file size are set, changed and removed in the settings", () => {
  const set = edited(() => {
    $updateSettings($input("name-again"), {});
    $updateSettings($input("start-year"), { hasMaxDecimalPlaces: true, maxDecimalPlaces: 2 });
    $updateSettings($input("end-year"), { maxDecimalPlaces: 1 });
    $updateSettings($input("documents"), { maxTotalFileSize: 25 });
  });

  expect(set.diagnostics).toEqual([]);
  expect(question(set.schema, "start-year").validation![1]).toEqual({
    id: "start-year-maxDecimalPlaces",
    type: "maxDecimalPlaces",
    value: 2,
    message: "Start year must have 2 decimal places or fewer",
  });
  expect(question(set.schema, "end-year").validation![1]).toEqual({
    id: "decimals",
    type: "maxDecimalPlaces",
    value: 1,
    message: "Enter a whole year",
  });
  expect(question(set.schema, "documents").validation![1]).toEqual({
    id: "maxSize",
    type: "maxTotalFileSize",
    value: 25,
    unit: "MB",
    message: "The files must be 20MB or smaller in total",
  });

  const removed = edited(() => {
    $updateSettings($input("end-year"), { hasMaxDecimalPlaces: false });
    $updateSettings($input("documents"), { hasMaxTotalFileSize: false });
  });

  expect(removed.diagnostics).toEqual([]);
  expect(question(removed.schema, "end-year").validation!.map((rule) => rule.type)).toEqual([
    "minimum",
  ]);
  expect(question(removed.schema, "documents").validation!.map((rule) => rule.type)).toEqual([
    "fileTypes",
  ]);
});

test("a limit turned on beside an expression bound with the limit's usual id gets an id of its own", () => {
  const definition = form();
  question(definition, "end-year").validation![0]!.id = "end-year-minimum";

  const result = edited(
    () =>
      $updateSettings($input("end-year"), {
        hasMinNumber: true,
        minNumber: 1990,
      }),
    definition,
  );

  expect(result.diagnostics).toEqual([]);
  expect(question(result.schema, "end-year").validation).toEqual([
    expect.objectContaining({
      id: "end-year-minimum",
      value: { answer: "start-year" },
    }),
    expect.objectContaining({ id: "decimals" }),
    expect.objectContaining({
      id: "end-year-minimum-2",
      type: "minimum",
      value: 1990,
    }),
  ]);
});

test("on a ref, the rules patch by id through its overrides", () => {
  const result = edited(() => {
    $updateSettings($input("fee"), { maxDecimalPlaces: 3 });
    $updateSettings($input("licence"), { maxTotalFileSize: 10 });
  });

  expect(result.diagnostics).toEqual([]);
  expect(element(result.schema, "fee")).toEqual({
    type: "question",
    ref: "components/money-bds",
    id: "fee",
    overrides: { validation: { pattern: { value: 3 } } },
  });
  expect(element(result.schema, "licence")).toMatchObject({
    overrides: { validation: { maxSize: { type: "maxTotalFileSize", value: 10, unit: "MB" } } },
  });

  const removed = edited(() => $updateSettings($input("fee"), { hasMaxDecimalPlaces: false }));

  expect(element(removed.schema, "fee")).toMatchObject({
    overrides: { validation: { pattern: null } },
  });
});

test("undo brings back the rules and messages an edit changed", async () => {
  const editor = imported(),
    stopHistory = registerEditorHistory(editor);

  try {
    editor.update(
      () => {
        $updateSettings($input("end-year"), { hasMaxDecimalPlaces: false });
        $updateSettings($input("documents"), { maxTotalFileSize: 30 });
        $updateSettings($input("fee"), { maxDecimalPlaces: 4 });

        const error = nativeErrorMessages($question("end-year"), {
          kind: "number",
          label: "End year",
          optionCount: 0,
        }).find((item) => item.rule === "gt")!;

        $setNativeErrorMessage($input("end-year"), error, undefined);
      },
      { discrete: true },
    );
    expect(exported(editor).schema).not.toEqual(form());

    editor.dispatchCommand(UNDO_COMMAND, undefined);
    await Promise.resolve();

    expect(exported(editor).schema).toEqual(form());
  } finally {
    stopHistory();
    editor.dispose();
  }
});

test("each feature round-trips through Markdown", () => {
  const editor = imported();
  let markdown: string;

  try {
    markdown = lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor);
  } finally {
    editor.dispose();
  }

  const parsed = formMarkdownToLexical(markdown, govbbFormEditor);
  expect(parsed.diagnostics.filter((issue) => issue.severity === "fatal")).toEqual([]);
  const reopened = createHeadlessEditor(govbbFormEditor, parsed.state!);

  try {
    const result = exported(reopened);

    expect(result.diagnostics).toEqual([]);
    expect(result.schema).toEqual(form());
  } finally {
    reopened.dispose();
  }
});

test("renaming a question renames it in the bounds and messages that read it", () => {
  const result = edited(() => $renameNativeIds(new Map([["start-year", "first-year"]])));

  expect(result.diagnostics).toEqual([]);
  expect(question(result.schema, "end-year")).toMatchObject({
    required: { message: ["Enter the year after ", { answer: "first-year" }] },
    validation: [
      {
        value: { answer: "first-year" },
        message: ["Must be greater than ", { answer: "first-year" }],
      },
      {},
    ],
  });
});

test("a copied pair of questions bounds the copy by the copy, and a copy on its own by the original", () => {
  const both = edited(() =>
    $duplicateBlocks(
      $getRoot()
        .getChildren()
        .filter((node) => ["start-year", "end-year"].includes($native(node).owner ?? "")),
    ),
  );

  expect(both.diagnostics).toEqual([]);
  const ids = both.schema!.steps[0]!.elements.flatMap((item) => ("id" in item ? [item.id] : []));
  // The copies follow the originals: start, end, then their copies
  const [, , startCopy, endCopy] = ids;
  expect(question(both.schema, endCopy!)).toMatchObject({
    required: { message: ["Enter the year after ", { answer: startCopy }] },
    validation: [
      { value: { answer: startCopy }, message: ["Must be greater than ", { answer: startCopy }] },
      { type: "maxDecimalPlaces" },
    ],
  });

  const one = edited(() =>
    $duplicateBlocks(
      $getRoot()
        .getChildren()
        .filter((node) => $native(node).owner === "end-year"),
    ),
  );

  expect(one.diagnostics).toEqual([]);
  const copy = one.schema!.steps[0]!.elements[2]!;
  expect(copy).toMatchObject({
    validation: [{ value: { answer: "start-year" }, message: endYearMessage }, {}],
  });
});
