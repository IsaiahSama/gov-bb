import { expect, test } from "vitest";
import { $getRoot } from "lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { draftImport, draftExport } from "../helpers/native-form";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { $native } from "../../src/forms/formats/native/native-state";
import {
  validateFormDefinition,
  type AnyFormDefinition,
} from "../../src/forms/formats/native/schema";
import { nativeDefinition } from "../helpers/native-definition";
import repeat from "../fixtures/forms/v2/examples/repeat-example.json";

/** Imports a form and exports it again, noting the page each rule and calculated value sits on in the canvas. */
function roundTrip(form: AnyFormDefinition) {
  const imported = draftImport(form, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    const placed: string[] = [];
    editor.read(() => {
      let page = "";

      for (const node of $getRoot().getChildren()) {
        const native = $native(node);

        if (native.page) page = native.page.id;

        for (const rule of native.logic?.rules ?? []) placed.push(`${rule.id} on ${page}`);

        if (native.calculated) placed.push(`${native.calculated.id} on ${page}`);
      }
    });
    const exported = draftExport(editor.getEditorState(), govbbFormEditor, editor);
    expect(exported.diagnostics).toEqual([]);

    return { placed, exported: exported.schema! };
  } finally {
    editor.dispose();
  }
}

// A question a rule makes optional carries `required`, with its message (#90)
const question = (id: string) => ({
  id,
  type: "question" as const,
  kind: "text",
  label: id,
  required: { value: true, message: `Enter ${id}` },
});

function form(): AnyFormDefinition {
  return {
    schemaVersion: 2,
    id: "form-level",
    title: "Form-level logic",
    mode: "application",
    locale: "en-BB",
    timeZone: "America/Barbados",
    settings: { visibility: "draft", hiddenAnswers: "retain" },
    steps: [
      { id: "start", role: "questions", title: "Start", elements: [question("a")] },
      {
        id: "people",
        role: "questions",
        title: "Person",
        repeat: { min: 1, addLabel: "Add another person" },
        elements: [question("person-name")],
      },
      { id: "middle", role: "questions", title: "Middle", elements: [question("b")] },
      { id: "end", role: "questions", title: "End", elements: [question("c")] },
      { id: "check", role: "review", title: "Check your answers", elements: [] },
      { id: "sent", role: "confirmation", title: "Sent", elements: [] },
    ],
    logic: [
      {
        id: "always",
        when: true,
        actions: [
          { type: "setRequired", target: "a", value: false },
          { type: "setVisible", targets: ["people"], value: true },
        ],
      },
      {
        id: "per-person",
        when: { op: "empty", value: { answer: "person-name" } },
        actions: [{ type: "setRequired", target: "person-name", value: false }],
        scope: "people",
      },
      {
        id: "early-note",
        when: { op: "empty", value: { answer: "a" } },
        actions: [{ type: "setRequired", target: "c", value: false }],
      },
      {
        id: "skip",
        when: { op: "empty", value: { answer: "b" } },
        actions: [{ type: "goTo", from: "middle", target: "end" }],
      },
      {
        id: "end-note",
        when: { op: "empty", value: { answer: "b" } },
        actions: [{ type: "setRequired", target: "c", value: false }],
      },
      {
        id: "stop",
        when: { op: "empty", value: { answer: "c" } },
        actions: [{ type: "setCompletionEnabled", target: "end", value: false }],
      },
    ],
    calculated: [
      { id: "name-length", valueType: "string", expression: { answer: "a" } },
      {
        id: "person-label",
        valueType: "string",
        expression: { answer: "person-name" },
        scope: "people",
      },
    ],
  };
}

test("export writes the canvas's rules and calculated values at form level, and import places them back (#43)", () => {
  const { placed, exported } = roundTrip(form());

  // A rule with a scope or a page sits there, any other near what it changes, and the order survives: "early-note"
  // changes a question on "end", but "skip" after it leaves "middle", so it waits on the next page that doesn't repeat
  expect(placed).toEqual([
    "name-length on start",
    "always on start",
    "person-label on people",
    "per-person on people",
    "early-note on middle",
    "skip on middle",
    "end-note on end",
    "stop on end",
  ]);
  expect(exported).toEqual(form());
  expect(
    exported.steps.flatMap((step) => step.elements).map((element) => element.type),
  ).not.toContain("logic");
});

test("a rule on a repeating page keeps its scope through a round trip, so it still runs per entry (#43)", () => {
  const { placed, exported } = roundTrip(nativeDefinition(repeat));

  expect(placed).toEqual([
    "member-without-national-id on household-members-page",
    "member-contact-numbers on household-members-page",
  ]);
  expect(exported.logic).toEqual(repeat.logic);

  // Without its scope the rule would run once for the form, which can't reach into the entries
  const unscoped = structuredClone(nativeDefinition(repeat));
  delete unscoped.logic![0]!.scope;
  expect(validateFormDefinition(unscoped).diagnostics).toContainEqual(
    expect.objectContaining({
      // Moved: repeat scopes are the validator's (#90)
      code: "repeat-scope",
      path: ["logic", 0, "actions", 0, "targets", 0],
    }),
  );
});

test("import refuses a goTo that leaves a repeating page without its scope: the canvas can't author it (#43)", () => {
  const value = form();
  value.logic!.push({
    id: "leave",
    when: true,
    actions: [{ type: "goTo", from: "people", target: "end" }],
  });

  const imported = draftImport(value, govbbFormEditor);
  expect(imported.status).toBe("blocked");
  expect(imported.diagnostics).toContainEqual(
    expect.objectContaining({
      // Moved: the validator's (#90)
      code: "repeat-continue",
      path: ["logic", 6, "actions", 0, "from"],
    }),
  );
});

test("validation reads a rule's scope and pages from the rule, not from where it sits (#43)", () => {
  const rejects = (mutate: (value: AnyFormDefinition) => void, code: string, path: unknown[]) => {
    const value = form();
    mutate(value);
    expect(validateFormDefinition(value).diagnostics).toContainEqual(
      expect.objectContaining({ code, path }),
    );
  };

  // A scope names a repeating page
  rejects((value) => (value.logic![0]!.scope = "start"), "bad-scope", ["logic", 0, "scope"]);
  rejects((value) => (value.calculated![1]!.scope = "middle"), "bad-scope", [
    "calculated",
    1,
    "scope",
  ]);
  rejects((value) => (value.logic![0]!.scope = "missing"), "bad-scope", ["logic", 0, "scope"]);
  // The canvas shows a rule on one page, so its goTo and Continue actions name one
  rejects(
    (value) =>
      value.logic![3]!.actions.push({ type: "setCompletionEnabled", target: "end", value: true }),
    "rule-page",
    ["logic", 3, "actions", 1],
  );
  // Continue on a repeating page stays: v2 refuses it (#72)
  rejects(
    (value) =>
      value.logic!.push({
        id: "people-continue",
        when: true,
        actions: [{ type: "setCompletionEnabled", target: "people", value: false }],
      }),
    "repeat-continue",
    ["logic", 6, "actions", 0, "target"],
  );
  // v2's rule ids are unique across the form, and an error says something
  rejects((value) => (value.logic![1]!.id = "always"), "schema", ["logic"]);
  rejects(
    (value) => (value.logic![0]!.actions = [{ type: "error", target: "a", message: " " }]),
    "schema",
    ["logic", 0, "actions", 0, "message"],
  );
  // A page holds only questions and content
  rejects(
    (value) =>
      value.steps[0]!.elements.push(
        // @ts-expect-error -- the older shape, a calculated value among a page's elements
        { id: "old", type: "calculated", valueType: "number", expression: 1 },
      ),
    "schema",
    ["steps", 0, "elements", 1],
  );
});

test("import refuses an order the canvas can't show page by page, at the rule or value (#43)", () => {
  const refuses = (mutate: (value: AnyFormDefinition) => void, path: unknown[]) => {
    const value = form();
    mutate(value);
    const imported = draftImport(value, govbbFormEditor);
    expect(imported.status).toBe("blocked");
    expect(imported.diagnostics).toEqual([
      expect.objectContaining({
        code: "native-binding",
        message: "The canvas can't place this in its order: list rules and values in page order.",
        path,
      }),
    ]);
  };

  const pets = {
    id: "pets",
    role: "questions" as const,
    title: "Pet",
    repeat: { min: 1, addLabel: "Add another pet" },
    elements: [question("pet-name")],
  };

  // Two goTo rules, the later page's first
  refuses(
    (value) => {
      value.logic = [
        { id: "late", when: true, actions: [{ type: "goTo", from: "middle", target: "end" }] },
        { id: "early", when: true, actions: [{ type: "goTo", from: "start", target: "middle" }] },
      ];
    },
    ["logic", 0],
  );
  // A rule for the form between rules for two repeating pages in a row
  refuses(
    (value) => {
      value.steps.splice(2, 0, pets);
      value.logic = [
        value.logic![1]!,
        {
          id: "form-wide",
          when: true,
          actions: [{ type: "setRequired", target: "a", value: false }],
        },
        {
          id: "per-pet",
          when: true,
          actions: [{ type: "setRequired", target: "pet-name", value: false }],
          scope: "pets",
        },
      ];
    },
    ["logic", 1],
  );
  // Scoped calculated values, the later page's first
  refuses(
    (value) => {
      value.steps.splice(2, 0, pets);
      value.calculated = [
        { id: "pet-label", valueType: "string", expression: { answer: "pet-name" }, scope: "pets" },
        value.calculated![1]!,
      ];
    },
    ["calculated", 0],
  );
  // A value for the form after one for a repeating page that ends the form: it would run per entry
  refuses(
    (value) => {
      value.steps.splice(2);
      value.logic = [value.logic![1]!];
      value.calculated = value.calculated!.toReversed();
    },
    ["calculated", 1],
  );
});

test("a form with an empty logic or calculated list imports, as v2 allows (#43)", () => {
  for (const empty of [{ logic: [] }, { calculated: [] }]) {
    const imported = draftImport({ ...form(), ...empty }, govbbFormEditor);

    expect(imported.diagnostics).toEqual([]);
    expect(imported.status).toBe("ready");
  }
});
