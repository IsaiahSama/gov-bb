import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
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
import pension from "../fixtures/forms/v2/pension.json";

/*
 * The canvas imports and exports the engine's v2 definition (#65), checked with the contract. The #88 worked example
 * is a real form: the canvas refuses, where they are, the parts it can't keep yet (component refs, #74; the CAMS
 * processor, #69; the hidden coordinates no installed module shows, and the polyclinic contact list), and keeps the
 * rest unchanged in meaning.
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

/**
 * The worked example without what the canvas can't keep yet: each ref placed as the question #74 will show, and
 * none of the declaration's one-option checkbox that submits one value (#84), which no installed module claims.
 */
function keepable(declaration = false): v2.FormDefinition {
  const form = worked();

  for (const step of form.steps)
    step.elements = step.elements.flatMap((element): v2.Element[] => {
      if (element.type === "question" && "ref" in element) {
        const question = v2.applyOverrides(registry[element.ref]!, element);

        // An address lookup's targets name the hidden coordinates, which go too
        if (question.kind === "address-lookup") delete question.config?.targets;

        return question.kind === "choice" &&
          question.config.selection === "single" &&
          question.config.presentation === "checkboxes" &&
          !declaration
          ? []
          : [question];
      }

      if (element.type === "question" && element.kind === "hidden") return [];

      return element.type === "content" &&
        element.kind === "list" &&
        !Array.isArray(element.config.items)
        ? []
        : [element];
    });
  form.processors = form.processors!.filter(({ type }) => type !== "cams");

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
      "unsupported processors.1",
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
      "missing-module steps.4.elements.3",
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
  // The applicant's notification email, the polyclinic reference and the vehicle repeat come back as written
  expect(exported.schema!.processors).toEqual([
    {
      type: "email",
      config: {
        recipient: { answer: "applicant-email" },
        subject:
          "Your application for an offensive matter licence to move sewage and other harmful waste has been received",
      },
    },
  ]);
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
  // Each email sends on its own, so export writes the applicant's first
  expect(roundTrip(form).schema!.processors).toEqual([form.processors![1], form.processors![0]]);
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

test("the declaration's one-option checkbox that submits one value has no installed module yet (#65)", () => {
  expect(formSchemaToLexical(keepable(true), govbbFormEditor).diagnostics).toEqual([
    expect.objectContaining({ code: "missing-module", path: ["steps", 7, "elements", 0] }),
  ]);
});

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
