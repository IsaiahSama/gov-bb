import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { $createTextNode, $getRoot, $isElementNode, type LexicalNode } from "lexical";
import { v2 } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { registerEditorHistory } from "../../src/editor/core/history";
import { govbbFormCodec, govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import {
  nativeFormFromBlocks,
  nativePlacedForm,
  nativeSemanticEqual,
  type AnyPlacedForm,
} from "../../src/forms/formats/native/schema";
import { DraftStore } from "../../src/persistence/draft-store";
import { draftEditorConnection } from "../../src/host/draft-editor";
import {
  applyNativeImport,
  beginNativeImport,
  exportNativeForm,
  prepareNativeImport,
} from "../../src/host/native-form-io";
import { $native, type NativeNodeData } from "../../src/forms/formats/native/native-state";
import { $setSettings, $updateSettings } from "../../src/forms/canvas/form-nodes";
import { $createChoiceInput, $createFieldLabel } from "../../src/forms/canvas/field-nodes";
import { declarationInsertion } from "../../src/forms/fields/declaration";
import { $fillingLookup } from "../../src/forms/fields/hidden";
import { $canHide } from "../../src/forms/canvas/form-nodes";
import { $setFieldId } from "../../src/forms/canvas/form-gutter";
import { $duplicateBlocks } from "../../src/forms/canvas/structure/structure-blocks";
import { $nativeTargets } from "../../src/forms/conditional-logic/logic-native-authoring";
import pension from "../fixtures/forms/v2/pension.json";

/*
 * The canvas imports and exports the engine's v2 definition (#65), checked with the contract. The #88 worked example
 * is a real form: the canvas refuses, where they are, the parts it can't keep yet (component refs, #74, and the
 * polyclinic contact list), and keeps the rest unchanged in meaning, its hidden coordinates and processors included
 * (#69, #191).
 */

const registry: v2.Registry = REGISTRY_COMPONENTS_V2;

const worked = (): v2.FormDefinition =>
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../packages/form-types/src/v2/fixtures/apply-for-offensive-matter-licence.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );

/** The worked example without what the canvas can't keep yet: each ref placed as the question #74 will show. */
function keepable(): v2.FormDefinition {
  const form = worked();

  for (const step of form.steps)
    step.elements = step.elements.flatMap((element): v2.Element[] => {
      if (element.type === "question" && "ref" in element)
        return [v2.applyOverrides(registry[element.ref]!, element)];

      return element.type === "content" &&
        element.kind === "list" &&
        !Array.isArray(element.config.items)
        ? []
        : [element];
    });

  return form;
}

const roundTrip = (form: v2.FormDefinition) => {
  const imported = formSchemaToLexical(form, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    return lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
  } finally {
    editor.dispose();
  }
};

test("the worked example is refused at each part the canvas can't keep yet, and only there (#65)", () => {
  const imported = formSchemaToLexical(worked(), govbbFormEditor);

  expect(imported.status).toBe("blocked");
  expect(imported.diagnostics.map(({ code, path }) => `${code} ${path.join(".")}`).sort()).toEqual(
    [
      ...[
        "1.elements.0",
        "1.elements.1",
        "1.elements.2",
        "1.elements.3",
        "1.elements.4",
        "1.elements.6",
        "1.elements.7",
        "1.elements.8",
        "2.elements.0",
        "2.elements.1",
        "2.elements.2",
        "2.elements.4",
        "2.elements.5",
        "2.elements.6",
        "4.elements.0",
        "4.elements.1",
        "4.elements.2",
        "7.elements.0",
      ].map((at) => `unsupported steps.${at}`),
      "unsupported steps.8.elements.9.config.items",
    ].sort(),
  );
  // The contract itself accepts it: each refusal is the canvas's
  expect(v2.validateDefinition(worked(), REGISTRY_COMPONENTS_V2)).toEqual([]);
});

test("the rest of the worked example imports and exports unchanged in meaning, as a v2 definition (#65)", () => {
  const form = keepable(),
    exported = roundTrip(form);

  expect(exported.diagnostics).toEqual([]);
  expect(exported.status).toBe("ready");
  expect(nativeSemanticEqual(exported.schema, form)).toBe(true);
  expect(v2.validateDefinition(exported.schema, REGISTRY_COMPONENTS_V2)).toEqual([]);
  // The applicant's notification email and the CAMS processor come back as written, in their order (#69)
  expect(exported.schema!.processors).toEqual(form.processors);
  expect(exported.schema!.processors!.map(({ type }) => type)).toEqual(["email", "cams"]);
});

test("the department's notification email may come before the applicant's (#65)", () => {
  const form = keepable();
  form.processors!.unshift({
    type: "email",
    config: { recipient: { context: "departmentEmail" } },
  });

  expect(formSchemaToLexical(form, govbbFormEditor).status).toBe("ready");
  expect(prepareNativeImport(JSON.stringify(form), govbbFormEditor, govbbFormCodec).status).toBe(
    "ready",
  );
  // Export writes each processor back where it was, so the definition round-trips as written (#69)
  expect(roundTrip(form).schema!.processors).toEqual(form.processors);
});

test("a definition the contract refuses is refused at the place it names (#65)", () => {
  const form = keepable();
  // A key v2 refuses, and a review page out of order
  Object.assign(form.steps[0]!.elements[0]!, { key: "applyingFor" });
  form.steps.push(form.steps.splice(6, 1)[0]!);

  const imported = formSchemaToLexical(form, govbbFormEditor);
  expect(imported.status).toBe("blocked");
  expect(imported.diagnostics).toContainEqual(
    expect.objectContaining({ code: "schema", path: ["steps", 0, "elements", 0, "key"] }),
  );
});

/** The worked example's declaration: one checkbox that submits its option's value, as a string (#84). */
function declarationOf(
  form: { steps: readonly { id: string; elements: readonly object[] }[] } | null,
) {
  const element = form!.steps.find(({ id }) => id === "declaration")!.elements[0];

  // SAFETY: the worked example's declaration page holds one question, its one-option checkbox (#88).
  return element as Extract<v2.Question, { kind: "choice" }>;
}

/** Import the worked example, change it as the canvas would, and export it. */
function edited(change: (node: LexicalNode, native: NativeNodeData) => void) {
  const imported = formSchemaToLexical(keepable(), govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    editor.update(
      () => {
        for (const node of $getRoot().getChildren())
          if ($native(node).owner === "declaration-confirmed") change(node, $native(node));
      },
      { discrete: true },
    );

    return lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
  } finally {
    editor.dispose();
  }
}

test("the declaration's one-option checkbox imports and exports unchanged in meaning (#190)", () => {
  const form = keepable();
  expect(declarationOf(form)).toMatchObject({
    kind: "choice",
    config: { selection: "single", presentation: "checkboxes" },
    options: [{ value: "confirmed" }],
  });

  const exported = roundTrip(form);
  expect(exported.diagnostics).toEqual([]);
  expect(declarationOf(exported.schema)).toEqual(declarationOf(form));
});

test("an optional declaration with a hint and a hidden label round-trips too, as recipes have them (#190)", () => {
  const form = keepable();
  Object.assign(declarationOf(form), {
    hint: "Tick if it applies",
    parts: { label: { visible: false } },
  });
  delete declarationOf(form).required;

  const exported = roundTrip(form);
  expect(exported.diagnostics).toEqual([]);
  expect(nativeSemanticEqual(exported.schema, form)).toBe(true);
  expect(declarationOf(exported.schema)).not.toHaveProperty("required");
});

test("the canvas edits the declaration's label, option label and required message (#190)", () => {
  const exported = edited((node, native) => {
    if (native.part === "label" && $isElementNode(node))
      node.clear().append($createTextNode("Your declaration"));

    if (native.part === "option" && $isElementNode(node)) {
      node.clear().append($createTextNode("I agree"));
      $updateSettings(node, { errors: { required: "Tick the box to agree" } });
    }
  });

  expect(exported.diagnostics).toEqual([]);
  const form = keepable();
  Object.assign(declarationOf(form), {
    label: "Your declaration",
    required: { value: true, message: "Tick the box to agree" },
  });
  declarationOf(form).options[0]!.label = "I agree";
  expect(nativeSemanticEqual(exported.schema, form)).toBe(true);
});

test("the canvas hides the declaration's label, makes it optional and changes its option value (#190)", () => {
  const exported = edited((node, native) => {
    if (native.part === "option") {
      $updateSettings(node, { required: false, hideLabel: true });
      $setSettings(node, { optionValue: "agreed" });
    }
  });

  expect(exported.diagnostics).toEqual([]);
  const form = keepable();
  Object.assign(declarationOf(form), { parts: { label: { visible: false } } });
  // Turned off, Required keeps its message, as it does on every question
  declarationOf(form).required!.value = false;
  declarationOf(form).options[0]!.value = "agreed";
  expect(nativeSemanticEqual(exported.schema, form)).toBe(true);
});

test("the Declaration insertion makes a required one-option declaration that exports (#190)", () => {
  const imported = formSchemaToLexical(keepable(), govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  const editor = createHeadlessEditor(govbbFormEditor, imported.state);
  let exported;

  try {
    editor.update(
      () => {
        // After the first question's answer: a label, then what the slash menu's Declaration places
        let at: LexicalNode = $getRoot()
          .getChildren()
          .find((node) => $native(node).part === "input")!;

        for (const node of [
          $createFieldLabel().append($createTextNode("Your agreement")),
          ...declarationInsertion.create(),
        ])
          at = at.insertAfter(node);
      },
      { discrete: true },
    );

    exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
  } finally {
    editor.dispose();
  }

  expect(exported.diagnostics).toEqual([]);

  const placed = exported
    .schema!.steps.flatMap(({ elements }) => elements)
    .find((element) => "label" in element && element.label === "Your agreement");

  expect(placed).toMatchObject({
    kind: "choice",
    config: { selection: "single", presentation: "checkboxes" },
    options: [
      {
        label:
          "I confirm that the information I have provided is true and correct to the best of my knowledge.",
      },
    ],
    required: { value: true, message: "You must confirm the declaration to continue." },
  });
  expect(placed).toHaveProperty("options.length", 1);
});

test("a declaration given a second option is refused at export: only one checkbox may submit one value (#190)", () => {
  const exported = edited((node, native) => {
    if (native.part === "option") node.insertAfter($createChoiceInput("declaration")[0]!);
  });

  expect(exported.status).toBe("blocked");
  expect(exported.diagnostics).toEqual([
    expect.objectContaining({ code: "schema", path: ["steps", 7, "elements", 0] }),
  ]);
});

/** The worked example's hidden question: the coordinates its operator address lookup fills (#84). */
const coordinates = (form: { steps: readonly { elements: readonly object[] }[] } | null) =>
  form!.steps
    .flatMap(({ elements }) => elements)
    .find((element) => "id" in element && element.id === "operator-address-coordinates");

/** The worked example's operator address lookup, which names the hidden coordinates as its target. */
const lookup = (form: { steps: readonly { elements: readonly object[] }[] } | null) =>
  // SAFETY: the operator address page's first question is its address lookup (#88).
  form!.steps
    .flatMap(({ elements }) => elements)
    .find((element) => "kind" in element && element.kind === "address-lookup") as Extract<
    v2.Question,
    { kind: "address-lookup" }
  >;

test("the hidden coordinates and the lookup's targets import and export unchanged (#191)", () => {
  const form = keepable();
  expect(coordinates(form)).toEqual({
    type: "question",
    id: "operator-address-coordinates",
    kind: "hidden",
    label: "Business or operator location coordinates",
  });

  const exported = roundTrip(form);
  expect(exported.diagnostics).toEqual([]);
  expect(coordinates(exported.schema)).toEqual(coordinates(form));
  expect(lookup(exported.schema).config).toEqual(lookup(form).config);
});

test("the canvas edits a hidden question's label and id, and the lookup and CAMS follow the id (#191)", () => {
  const imported = formSchemaToLexical(keepable(), govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  const editor = createHeadlessEditor(govbbFormEditor, imported.state);
  let exported;

  try {
    editor.update(
      () => {
        for (const node of $getRoot().getChildren())
          if ($native(node).owner === "operator-address-coordinates" && $isElementNode(node)) {
            if ($native(node).part === "label")
              node.clear().append($createTextNode("Operator location"));
            else if ($native(node).part === "input") $setFieldId(node, "operator-location");
          }
      },
      { discrete: true },
    );
    exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
  } finally {
    editor.dispose();
  }

  expect(exported.diagnostics).toEqual([]);
  const form = keepable();
  Object.assign(coordinates(form)!, { id: "operator-location", label: "Operator location" });
  lookup(form).config!.targets!.coordinates = "operator-location";

  for (const processor of form.processors!)
    if (processor.type === "cams")
      processor.config.catchmentRouting!.coordinates = "operator-location";
  expect(nativeSemanticEqual(exported.schema, form)).toBe(true);
});

test("a hidden question can't be hidden, isn't optional and isn't inserted: it is never shown (#191)", () => {
  const imported = formSchemaToLexical(keepable(), govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    editor.read(() => {
      const members = $getRoot()
        .getChildren()
        .filter((node) => $native(node).owner === "operator-address-coordinates");

      expect(members.map((node) => $native(node).part)).toEqual(["label", "input"]);
      expect(members.map($canHide)).toEqual([false, false]);

      // Nor does logic offer to show or hide it, though a condition may still read it
      const offered = $nativeTargets();

      expect(JSON.stringify(offered.visibility)).not.toContain("operator-address-coordinates");
      expect(offered.questions.map(({ value }) => value)).toContain("operator-address-coordinates");
      // The question before it still can
      expect($canHide(members[0]!.getPreviousSibling()!)).toBe(true);
      // Which lookup fills it, as the menu tells the author
      expect($fillingLookup("operator-address-coordinates")).toBe("Address line 1");
    });
  } finally {
    editor.dispose();
  }

  expect(govbbFormEditor.actions.filter(({ id }) => /hidden/i.test(id))).toEqual([]);
});

test.each([
  ["alone", ["operator-address-line-1"]],
  ["with its hidden coordinates", ["operator-address-line-1", "operator-address-coordinates"]],
])(
  "a copied address lookup, %s, still fills the original's questions, so export refuses it (#191)",
  (_, owners) => {
    const imported = formSchemaToLexical(keepable(), govbbFormEditor);

    if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

    const editor = createHeadlessEditor(govbbFormEditor, imported.state);
    let exported;

    try {
      editor.update(
        () =>
          $duplicateBlocks(
            $getRoot()
              .getChildren()
              .filter((node) => owners.includes($native(node).owner!)),
          ),
        { discrete: true },
      );
      exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
    } finally {
      editor.dispose();
    }

    expect(exported.status).toBe("blocked");
    expect(exported.diagnostics.map(({ code }) => code)).toContain("address-target");
  },
);

test("the JSON dialog round-trips the worked example (#65)", async () => {
  const start = formSchemaToLexical(pension, govbbFormEditor);

  if (start.status !== "ready") throw Error(JSON.stringify(start.diagnostics));

  const store = new DraftStore(govbbFormCodec.encode(start.state), govbbFormCodec),
    editor = createHeadlessEditor(govbbFormEditor, store.initial.state),
    removeHistory = registerEditorHistory(editor),
    disconnect = store.connect(draftEditorConnection(editor));

  try {
    const form = keepable(),
      pending = prepareNativeImport(JSON.stringify(form), govbbFormEditor, govbbFormCodec);

    expect(pending.diagnostics).toEqual([]);
    const token = beginNativeImport(store, editor).token!;
    expect(applyNativeImport(pending, token, store, editor).status).toBe("committed");
    await Promise.resolve();

    const source = exportNativeForm(store, editor, govbbFormEditor).source!;
    expect(nativeSemanticEqual(JSON.parse(source), form)).toBe(true);
    // The download uploads again as it is
    expect(prepareNativeImport(source, govbbFormEditor, govbbFormCodec).status).toBe("ready");
  } finally {
    disconnect();
    removeHistory();
    editor.dispose();
  }
});

test("export leaves what only the editing document holds there, and import puts it back (#65)", () => {
  const placed: AnyPlacedForm = {
    schemaVersion: 2,
    id: "editing",
    title: "Editing",
    mode: "application",
    locale: "en-BB",
    timeZone: "America/Barbados",
    settings: {
      visibility: "draft",
      hiddenAnswers: "retain",
      notifications: {
        applicant: { enabled: true, recipient: { answer: "email" }, subject: "Received" },
        department: { enabled: false, recipient: { context: "departmentEmail" } },
      },
    },
    steps: [],
  };

  const lifted = nativeFormFromBlocks(placed, [
    {
      id: "people",
      type: "page",
      role: "questions",
      title: "People",
      repeat: { key: "members", min: 1, addLabel: "Add" },
    },
    { id: "email", type: "question", kind: "email", label: "Email" },
    {
      id: "pick",
      type: "question",
      kind: "choice",
      label: "Pick",
      config: { selection: "single" },
      options: [{ id: "a", label: "A", value: "a" }],
    },
    {
      id: "total",
      type: "calculated",
      name: "Total",
      visible: false,
      valueType: "number",
      expression: 1,
    },
    {
      id: "rules",
      type: "logic",
      rules: [
        {
          id: "3f2a1b9c-0000-4000-8000-000000000000",
          when: true,
          actions: [{ type: "setVisible", targets: ["email"], value: true }],
        },
        {
          id: "email-optionalIf-1",
          when: true,
          actions: [{ type: "setVisible", targets: ["email"], value: true }],
        },
      ],
    },
  ]);

  // A page has no type and keeps its key, a choice names its presentation, a calculated value has no name or
  // visibility, rule ids are kebab-case, and the notifications that are on are email processors
  expect(lifted.steps[0]).toMatchObject({
    id: "people",
    key: "members",
    repeat: { min: 1, addLabel: "Add" },
  });
  expect(lifted.steps[0]).not.toHaveProperty("type");
  expect(lifted.steps[0]!.repeat).not.toHaveProperty("key");
  expect(lifted.steps[0]!.elements[1]).toMatchObject({
    config: { selection: "single", presentation: "radio" },
  });
  expect(lifted.calculated).toEqual([
    { id: "total", valueType: "number", expression: 1, scope: "people" },
  ]);
  expect(lifted.logic!.map(({ id }) => id)).toEqual([
    "rule-3f2a1b9c-0000-4000-8000-000000000000",
    "email-optional-if-1",
  ]);
  expect(lifted.settings).toEqual({ visibility: "draft", hiddenAnswers: "retain" });
  expect(lifted.processors).toEqual([
    { type: "email", config: { recipient: { answer: "email" }, subject: "Received" } },
  ]);

  // Import places the page back with its key in its repeat, and the email as the applicant's notification
  const back = nativePlacedForm(lifted);
  expect(back.steps[0]).toMatchObject({ type: "page", repeat: { key: "members", min: 1 } });
  expect(back.settings.notifications).toEqual({
    applicant: { enabled: true, recipient: { answer: "email" }, subject: "Received" },
  });
});
