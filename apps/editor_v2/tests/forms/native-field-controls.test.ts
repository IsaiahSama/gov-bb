import { expect, test } from "vitest";
import { $getRoot, UNDO_COMMAND } from "lexical";
import { registerEditorHistory } from "../../src/editor/core/history";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { draftImport, draftExport } from "../helpers/native-form";
import { lexicalToFormMarkdown } from "../../src/converters/lexical-to-form-markdown";
import { formMarkdownToLexical } from "../../src/converters/form-markdown-to-lexical";
import {
  $setNativeErrorMessage,
  nativeErrorMessages,
  optionValueError,
  parseOptionValue,
} from "../../src/forms/formats/native/native-field-controls";
import { $native } from "../../src/forms/formats/native/native-state";
import { $describe, $setFieldId } from "../../src/forms/canvas/form-gutter";
import { $isInput, $updateSettings } from "../../src/forms/canvas/form-nodes";
import { $pageButtons, $setPageId } from "../../src/forms/form-pages/form-page-buttons";
import { remapNativeForm } from "../../src/forms/formats/native/schema";
import { $setFormSettings } from "../../src/forms/formats/native/native-settings";
import type { AnyFormDefinition, QuestionBase } from "../../src/forms/formats/native/schema/types";
import { nativeBlocks } from "../../src/forms/formats/native/schema/references";
import { checkId, RESERVED_PAGE_IDS } from "../../src/forms/model/identities";
import { nativeDefinition } from "../helpers/native-definition";
import repeat from "../fixtures/forms/v2/examples/repeat-example.json";

function setup(question: QuestionBase) {
  const form: AnyFormDefinition = {
    schemaVersion: 2,
    id: "field-controls",
    title: "Field controls",
    mode: "application",
    locale: "en-BB",
    timeZone: "America/Barbados",
    settings: { visibility: "draft", hiddenAnswers: "retain" },
    steps: [{ id: "page", role: "questions", title: "Details", elements: [question] }],
  };

  const imported = draftImport(form, govbbFormEditor);
  expect(imported.diagnostics).toEqual([]);

  if (imported.status !== "ready") throw Error("Import failed");

  return createHeadlessEditor(govbbFormEditor, imported.state);
}

function exported(editor: ReturnType<typeof setup>) {
  const result = draftExport(editor.getEditorState(), govbbFormEditor, editor);
  expect(result.diagnostics).toEqual([]);

  if (result.status !== "ready") throw Error("Export failed");
  const question = nativeBlocks(result.schema).find((block) => block.type === "question");

  if (!question || question.type !== "question") throw Error("Missing question");

  return question;
}

test("native message controls read and edit by rule ID, including separate date rules of the same type", () => {
  const question: QuestionBase = {
    id: "date",
    type: "question",
    kind: "date",
    key: "date",
    label: "Date of birth",
    required: { value: true, message: "Give your birth date" },
    validation: [
      {
        id: "required",
        type: "dateBefore",
        value: { context: "today" },
        message: "Use a past date",
      },
      {
        id: "cutoff",
        type: "dateBefore",
        value: "2026-01-01",
        inclusive: true,
        message: "Use the cutoff date",
      },
      {
        id: "oldest",
        type: "dateAfter",
        value: "1900-01-01",
        inclusive: true,
        message: "Use a recent date",
      },
    ],
  };

  const editor = setup(question);

  try {
    editor.update(
      () => {
        const node = $getRoot()
          .getChildren()
          .find((member) => $native(member).question)!;

        const errors = nativeErrorMessages($native(node).question!, {
          kind: "date",
          label: "Date of birth",
          optionCount: 0,
        });

        expect(errors.map((error) => error.message)).toEqual([
          "Give your birth date",
          "Use a past date",
          "Use the cutoff date",
          "Use a recent date",
        ]);
        expect($describe(node.getKey())!.menu.errors).toEqual(errors);
        $setNativeErrorMessage(node, errors[2]!, "Choose a date before the deadline");
      },
      { discrete: true },
    );
    const result = exported(editor);
    expect(result.required).toEqual(question.required);
    expect(result.validation).toEqual(
      question.validation!.map((rule) =>
        rule.id === "cutoff" ? { ...rule, message: "Choose a date before the deadline" } : rule,
      ),
    );

    const source = lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor);
    const parsed = formMarkdownToLexical(source, govbbFormEditor);
    expect(parsed.diagnostics).toEqual([]);

    if (!parsed.state) throw Error("Missing parsed state");
    const reopened = createHeadlessEditor(govbbFormEditor, parsed.state);

    try {
      expect(exported(reopened)).toEqual(result);
    } finally {
      reopened.dispose();
    }
  } finally {
    editor.dispose();
  }
});

test("clearing required and minimum messages stores their displayed defaults in native JSON", () => {
  const editor = setup({
    id: "amount",
    type: "question",
    kind: "number",
    key: "amount",
    label: "Amount",
    required: { value: true, message: "Custom required" },
    validation: [
      { id: "ten", type: "minimum", value: 10, inclusive: true, message: "Custom minimum" },
    ],
  });

  try {
    editor.update(
      () => {
        const node = $getRoot()
          .getChildren()
          .find((member) => $native(member).question)!;

        const errors = nativeErrorMessages($native(node).question!, {
          kind: "number",
          label: "Amount",
          optionCount: 0,
        });

        for (const error of errors) $setNativeErrorMessage(node, error, undefined);
        expect(
          nativeErrorMessages($native(node).question!, {
            kind: "number",
            label: "Amount",
            optionCount: 0,
          }).map((error) => error.pinned),
        ).toEqual([false, false]);
      },
      { discrete: true },
    );
    expect(exported(editor)).toMatchObject({
      required: { value: true, message: "Enter amount" },
      validation: [
        {
          id: "ten",
          type: "minimum",
          value: 10,
          inclusive: true,
          message: "Amount must be 10 or more",
        },
      ],
    });
  } finally {
    editor.dispose();
  }
});

test("choice message edits synchronize all options without changing values or validation IDs", () => {
  const editor = setup({
    id: "choice",
    type: "question",
    kind: "choice",
    key: "choice",
    label: "Choices",
    config: { selection: "multiple", presentation: "checkboxes" },
    validation: [{ id: "pick-two", type: "minSelections", value: 2, message: "Pick a pair" }],
    options: [
      { id: "one", value: 1, label: "One" },
      { id: "two", value: 2, label: "Two" },
    ],
  });

  try {
    editor.update(
      () => {
        const node = $getRoot()
          .getChildren()
          .find((member) => $native(member).question)!;

        const errors = nativeErrorMessages($native(node).question!, {
          kind: "checkboxes",
          label: "Choices",
          optionCount: 2,
        });

        $setNativeErrorMessage(node, errors[0]!, "Choose both answers");
      },
      { discrete: true },
    );
    expect(exported(editor).validation).toEqual([
      { id: "pick-two", type: "minSelections", value: 2, message: "Choose both answers" },
    ]);
    expect(exported(editor).options?.map((option) => option.value)).toEqual([1, 2]);
  } finally {
    editor.dispose();
  }
});

test("reset messages describe exclusive numeric limits without including the boundary", () => {
  const editor = setup({
    id: "amount",
    type: "question",
    kind: "number",
    key: "amount",
    label: "Amount",
    validation: [
      { id: "min", type: "minimum", value: 10, inclusive: false, message: "Custom minimum" },
      { id: "max", type: "maximum", value: 20, inclusive: false, message: "Custom maximum" },
    ],
  });

  try {
    editor.update(
      () => {
        const node = $getRoot()
          .getChildren()
          .find((member) => $native(member).question)!;

        for (const error of nativeErrorMessages($native(node).question!, {
          kind: "number",
          label: "Amount",
          optionCount: 0,
        }))
          $setNativeErrorMessage(node, error, undefined);
      },
      { discrete: true },
    );
    expect(exported(editor).validation?.map((rule) => rule.message)).toEqual([
      "Amount must be more than 10",
      "Amount must be less than 20",
    ]);
  } finally {
    editor.dispose();
  }
});

test("option menu uses native scalar values and typed edits survive JSON export", () => {
  for (const values of [
    [0, 5, 2],
    [false, true, false],
    ["0", "5", "2"],
  ] as const) {
    const editor = setup({
      id: "choice",
      type: "question",
      kind: "choice",
      key: "choice",
      label: "Choice",
      config: { selection: "single", presentation: "radio" },
      options: [
        { id: "first", value: values[0], label: "First" },
        { id: "second", value: values[1], label: "Second" },
      ],
    });

    try {
      editor.update(
        () => {
          const node = $getRoot()
            .getChildren()
            .find((member) => $native(member).option?.id === "first")!;

          expect($describe(node.getKey())!.menu.optionValues.map((option) => option.value)).toEqual(
            values.slice(0, 2),
          );
          $setFormSettings(node, { optionValue: parseOptionValue(String(values[2]), values[0]) });
        },
        { discrete: true },
      );
      expect(exported(editor).options?.map((option) => option.value)).toEqual([
        values[2],
        values[1],
      ]);
    } finally {
      editor.dispose();
    }
  }
});

test("option text parsing retains scalar types and rejects invalid or blank replacements", () => {
  expect(parseOptionValue("0.05", 0)).toBe(0.05);
  expect(parseOptionValue("-1.5", 0)).toBe(-1.5);
  expect(parseOptionValue("5.0", 0)).toBe(5);
  expect(parseOptionValue("false", true)).toBe(false);
  expect(parseOptionValue("true", false)).toBe(true);
  expect(parseOptionValue("2", "0")).toBe("2");
  expect(parseOptionValue("false", "true")).toBe("false");
  expect(optionValueError("Infinity", 0)).toBe("Enter a number");
  expect(optionValueError("maybe", true)).toBe("Enter true or false");
  expect(optionValueError("", 0)).toBe("Enter an option value");
  expect(optionValueError("  ", "value")).toBe("Enter an option value");
});

test("email and phone retain editable format messages before an explicit native rule exists", () => {
  for (const kind of ["email", "phone"] as const) {
    const editor = setup({
      id: "contact",
      type: "question",
      kind,
      key: "contact",
      label: "Contact",
    });

    try {
      editor.update(
        () => {
          const node = $getRoot()
            .getChildren()
            .find((member) => $native(member).question)!;

          const error = nativeErrorMessages($native(node).question!, {
            kind,
            label: "Contact",
            optionCount: 0,
          })[0]!;

          expect(error.format).toBe(kind);
          expect(error.pinned).toBe(false);
          $setNativeErrorMessage(node, error, "Check");
          $setNativeErrorMessage(node, error, "Check your contact details");
        },
        { discrete: true },
      );
      expect(exported(editor).validation).toEqual([
        { id: `contact-${kind}`, type: kind, message: "Check your contact details" },
      ]);
      editor.read(() => {
        const node = $getRoot()
          .getChildren()
          .find((member) => $native(member).question)!;

        const errors = nativeErrorMessages($native(node).question!, {
          kind,
          label: "Contact",
          optionCount: 0,
        });

        expect(errors).toHaveLength(1);
        expect(errors[0]!.message).toBe("Check your contact details");
        expect(errors[0]!.format).toBeUndefined();
      });
    } finally {
      editor.dispose();
    }
  }
});

/** Field ID and Page ID on native blocks (#41). */
function idForm(visibility: AnyFormDefinition["settings"]["visibility"] = "draft") {
  const imported = draftImport(
    {
      schemaVersion: 2,
      id: "ids",
      title: "Ids",
      mode: "application",
      locale: "en-BB",
      timeZone: "America/Barbados",
      settings: { visibility, hiddenAnswers: "retain" },
      steps: [
        {
          id: "details",
          role: "questions",
          title: "Details",
          elements: [
            { id: "price", type: "question", kind: "number", label: "Price" },
            {
              id: "colour",
              type: "question",
              kind: "text",
              key: "favourite-colour",
              label: "Colour",
            },
          ],
        },
        {
          id: "more",
          role: "questions",
          title: "More",
          elements: [{ id: "notes", type: "question", kind: "text", label: "Notes" }],
        },
      ],
      logic: [
        {
          id: "skip",
          when: { op: "gt", left: { answer: "price" }, right: 5 },
          actions: [{ type: "goTo", from: "details", target: "more" }],
        },
      ],
      calculated: [
        {
          id: "total-cost",
          valueType: "number",
          key: "total",
          submit: true,
          expression: { answer: "price" },
        },
      ],
    },
    govbbFormEditor,
  );

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  return createHeadlessEditor(govbbFormEditor, imported.state);
}

function definition(editor: ReturnType<typeof idForm>) {
  const result = draftExport(editor.getEditorState(), govbbFormEditor, editor);
  expect(result.diagnostics).toEqual([]);

  if (result.status !== "ready") throw Error("Export failed");

  return result.schema;
}

const idsAndKeys = (editor: ReturnType<typeof idForm>) =>
  nativeBlocks(definition(editor)).flatMap((block) =>
    block.type === "question" ? [[block.id, block.key]] : [],
  );

const $input = (id: string) =>
  $getRoot()
    .getChildren()
    .find((node) => $isInput(node) && $native(node).question?.id === id)!;

test("Field ID renames a native question in one undo step and refuses another id or a key its own would meet (#41)", async () => {
  const editor = idForm(),
    unregister = registerEditorHistory(editor),
    before = definition(editor);

  try {
    editor.read(() => {
      const price = $describe($input("price").getKey())!.menu.fieldId!;
      expect(price).toMatchObject({ id: "price", pinned: true });
      expect(price).not.toHaveProperty("key");
      // Its key moves with its id, so the calculated value's key "total" is refused as well as every id
      expect([...price.taken].sort()).toEqual(
        [
          "colour",
          "details",
          "favourite-colour",
          "more",
          "notes",
          "details-logic",
          "total",
          "total-cost",
        ].sort(),
      );
      expect($describe($input("colour").getKey())!.menu.fieldId).toMatchObject({
        id: "colour",
        key: "favourite-colour",
      });
    });

    editor.update(() => $setFieldId($input("price"), "cost"), { discrete: true });
    expect(definition(editor)).toEqual(
      remapNativeForm(before, { blocks: new Map([["price", "cost"]]) }),
    );
    editor.dispatchCommand(UNDO_COMMAND, undefined);
    await Promise.resolve();
    expect(definition(editor)).toEqual(before);
  } finally {
    unregister();
    editor.dispose();
  }
});

test("Field ID moves an implicit key on a draft, keeps the submitted name on a published form, and never moves an explicit key (#41)", () => {
  for (const [visibility, price] of [
    ["draft", ["cost", undefined]],
    ["preview", ["cost", undefined]],
    ["public", ["cost", "price"]],
    ["maintenance", ["cost", "price"]],
  ] as const) {
    const editor = idForm(visibility);

    try {
      // A published question's key stays put, so only ids are refused
      if (visibility === "public")
        editor.read(() =>
          expect($describe($input("price").getKey())!.menu.fieldId!.taken).not.toContain("total"),
        );
      editor.update(
        () => {
          $setFieldId($input("price"), "cost");
          $setFieldId($input("colour"), "hue");
        },
        { discrete: true },
      );
      expect(idsAndKeys(editor), visibility).toEqual([
        price,
        ["hue", "favourite-colour"],
        ["notes", undefined],
      ]);
    } finally {
      editor.dispose();
    }
  }
});

test("a key that comes to equal its id is dropped, so it moves with the next rename on a draft (#41)", () => {
  const editor = idForm();

  try {
    // Renamed to its own key
    editor.update(() => $setFieldId($input("colour"), "favourite-colour"), { discrete: true });
    editor.update(() => $setFieldId($input("favourite-colour"), "hue"), { discrete: true });
    // Its key set to its id, as a Markdown source's fieldId can
    editor.update(() => $updateSettings($input("price"), { fieldId: "amount" }), {
      discrete: true,
    });
    editor.update(() => $updateSettings($input("price"), { fieldId: "price" }), {
      discrete: true,
    });
    editor.update(() => $setFieldId($input("price"), "cost"), { discrete: true });
    expect(idsAndKeys(editor)).toEqual([
      ["cost", undefined],
      ["hue", undefined],
      ["notes", undefined],
    ]);
  } finally {
    editor.dispose();
  }
});

test("Page ID refuses another page's repeat key: a page's id is its submitted key too (#42)", () => {
  const imported = draftImport(nativeDefinition(repeat), govbbFormEditor);

  if (imported.status !== "ready") throw Error("Import failed");
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    editor.read(() => {
      const button = $pageButtons().find((button) => button.pageId.id === "requester-page")!;
      expect(checkId("members", new Set(button.takenIds), RESERVED_PAGE_IDS, "page")).toBe(
        "Another page already uses this ID",
      );
      expect(checkId("members-list", new Set(button.takenIds), RESERVED_PAGE_IDS, "page")).toBe(
        null,
      );
    });
  } finally {
    editor.dispose();
  }
});

test("Page ID renames a native page with the logic that goes to it (#41)", () => {
  const editor = idForm();

  try {
    editor.read(() => {
      const button = $pageButtons().find((button) => button.pageId.id === "more")!;
      expect(button.pageId).toMatchObject({ id: "more", pinned: true });
      expect(button.takenIds).toContain("price");
    });
    editor.update(
      () =>
        $setPageId(
          $getRoot()
            .getChildren()
            .find((node) => $native(node).page?.id === "more")!,
          "extra",
        ),
      { discrete: true },
    );
    const blocks = nativeBlocks(definition(editor));
    expect(blocks.some((block) => block.type === "page" && block.id === "extra")).toBe(true);
    expect(blocks.find((block) => block.type === "logic")).toMatchObject({
      rules: [{ actions: [{ type: "goTo", target: "extra" }] }],
    });
  } finally {
    editor.dispose();
  }
});

test("only a kept blank message notes why it is empty: not a default, the author's own or a kept placeholder (#346)", () => {
  const question: QuestionBase = {
    id: "amount",
    type: "question",
    kind: "number",
    label: "Amount",
    // Nobody wrote it: the default from the label
    required: { value: true, message: "" },
    validation: [
      { id: "minimum", type: "minimum", value: 0, message: "Enter 0 or more" },
      // Kept, as nativeKeptMessages holds a converted recipe's messages
      { id: "maximum", type: "maximum", value: 9, message: ["Enter an answer"] },
      { id: "integer", type: "integer", message: [""] },
    ],
  };

  expect(
    nativeErrorMessages(question, { kind: "number", label: "Amount", optionCount: 0 }).map(
      ({ rule, note }) => [rule, note],
    ),
  ).toEqual([
    ["required", undefined],
    ["minimum", undefined],
    ["maximum", undefined],
    ["integer", "Empty, as the opened file has it"],
  ]);
});
