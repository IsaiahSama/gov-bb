import { $isElementNode } from "lexical";
import { expect, test } from "vitest";
import { $getRoot, $getNodeByKey, $createTextNode, UNDO_COMMAND, REDO_COMMAND } from "lexical";
import { v2 } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { registerEditorHistory } from "../../src/editor/core/history";
import { govbbFormCodec, govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { nativeSemanticEqual } from "../../src/forms/formats/native/schema";
import { DraftStore } from "../../src/persistence/draft-store";
import { draftEditorConnection } from "../../src/host/draft-editor";
import {
  prepareNativeImport,
  beginNativeImport,
  applyNativeImport,
  exportNativeForm,
  $refusedBlockName,
} from "../../src/host/native-form-io";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { $setFormSettings } from "../../src/forms/formats/native/native-settings";
import { $native, $setNative } from "../../src/forms/formats/native/native-state";
import { $createWidgetNode } from "../../src/forms/canvas/answer-nodes";
import form from "../fixtures/forms/v2/pension.json";
import birth from "../fixtures/forms/v2/get-birth-certificate.json";

function setup(start: typeof form | typeof birth = form) {
  const imported = formSchemaToLexical(start, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  return setupFrom(govbbFormCodec.encode(imported.state));
}

/** A canvas on a saved Markdown draft. */
function setupFrom(markdown: string) {
  const store = new DraftStore(markdown, govbbFormCodec);
  const editor = createHeadlessEditor(govbbFormEditor, store.initial.state);
  const removeHistory = registerEditorHistory(editor);
  const disconnect = store.connect(draftEditorConnection(editor));

  return {
    store,
    editor,
    close: () => {
      disconnect();
      removeHistory();
      editor.dispose();
    },
  };
}

test("native upload preparation retains exact bytes for parse/version/reference failures and never touches the draft", () => {
  const h = setup();

  try {
    const state = h.editor.getEditorState(),
      saved = h.store.getSnapshot();

    for (const source of [
      "  bad JSON \n",
      JSON.stringify({ ...form, schemaVersion: 3 }),
      JSON.stringify({
        ...form,
        steps: [
          {
            id: "p",
            role: "questions",
            title: "Bad",
            elements: [
              {
                id: "c",
                type: "calculated",
                valueType: "number",
                expression: { answer: "missing" },
              },
            ],
          },
        ],
      }),
    ]) {
      const pending = prepareNativeImport(source, govbbFormEditor, govbbFormCodec);
      expect(pending.status).toBe("blocked");
      expect(pending.source).toBe(source);
      expect(pending.diagnostics.length).toBeGreaterThan(0);
    }

    expect(h.editor.getEditorState()).toBe(state);
    expect(h.store.getSnapshot()).toBe(saved);
  } finally {
    h.close();
  }
});

test("native application uses one undo step and exports the visible form without storage", async () => {
  const h = setup();

  try {
    const pending = prepareNativeImport(JSON.stringify(birth), govbbFormEditor, govbbFormCodec);
    expect(pending.diagnostics).toEqual([]);
    const token = beginNativeImport(h.store, h.editor).token!;
    expect(applyNativeImport(pending, token, h.store, h.editor).status).toBe("committed");
    await Promise.resolve();
    expect(
      nativeSemanticEqual(
        JSON.parse(exportNativeForm(h.store, h.editor, govbbFormEditor).source!),
        birth,
      ),
    ).toBe(true);
    h.editor.dispatchCommand(UNDO_COMMAND, undefined);
    await Promise.resolve();
    expect(
      nativeSemanticEqual(
        JSON.parse(exportNativeForm(h.store, h.editor, govbbFormEditor).source!),
        form,
      ),
    ).toBe(true);
    h.editor.dispatchCommand(REDO_COMMAND, undefined);
    await Promise.resolve();
    expect(
      nativeSemanticEqual(
        JSON.parse(exportNativeForm(h.store, h.editor, govbbFormEditor).source!),
        birth,
      ),
    ).toBe(true);

    const reloaded = new DraftStore(h.store.getSnapshot().committed, govbbFormCodec);
    expect(reloaded.getSnapshot().valid).toBe(true);
  } finally {
    h.close();
  }
});

test("dirty source, asynchronous intervening edits and host read-only cannot replace the live form", () => {
  const h = setup();

  try {
    const pending = prepareNativeImport(JSON.stringify(birth), govbbFormEditor, govbbFormCodec);
    const token = beginNativeImport(h.store, h.editor).token!;
    h.editor.update(
      () => {
        const title = $getRoot().getFirstChild();

        if ($isElementNode(title)) title.clear().append($createTextNode("Edited while file read"));
      },
      { discrete: true },
    );
    expect(applyNativeImport(pending, token, h.store, h.editor).status).toBe("rejected");
    const saved = h.store.getSnapshot().committed;
    h.store.edit(saved + "\n");
    expect(beginNativeImport(h.store, h.editor).token).toBeUndefined();
    expect(exportNativeForm(h.store, h.editor, govbbFormEditor).source).toBeUndefined();
    h.store.discard();
    const nextToken = beginNativeImport(h.store, h.editor).token!;
    const state = h.editor.getEditorState();
    h.editor.setEditable(false);
    expect(applyNativeImport(pending, nextToken, h.store, h.editor).status).toBe("rejected");
    expect(h.editor.getEditorState()).toBe(state);
    expect(h.store.getSnapshot().committed).toBe(saved);
  } finally {
    h.close();
  }
});

test("a Markdown round trip that loses a property names where (#281)", () => {
  const pending = prepareNativeImport(JSON.stringify(birth), govbbFormEditor, {
    ...govbbFormCodec,
    encode: (state) =>
      govbbFormCodec.encode(state).replace("Place of baptism", "Lost the question"),
  });

  expect(pending.status).toBe("blocked");
  expect(pending.diagnostics).toEqual([
    {
      code: "native-storage-preservation",
      severity: "error",
      message: "Markdown conversion cannot preserve every property of this form",
      path: ["steps", 6, "elements", 2, "label"],
      blockId: "place-of-baptism",
    },
  ]);
});

test("an optional question's empty required message in a v2 file is worded once the question is required (#359)", () => {
  const pending = prepareNativeImport(JSON.stringify(form), govbbFormEditor, govbbFormCodec);

  expect(pending.diagnostics).toEqual([]);

  const editor = createHeadlessEditor(govbbFormEditor, pending.prepared!.state),
    months = () =>
      $getRoot()
        .getChildren()
        .find((node) => $native(node).question?.id === "nopay-months")!;

  try {
    editor.update(() => $setFormSettings(months(), { required: true }), { discrete: true });

    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

    expect(
      exported.schema!.steps[0]!.elements.find((element) => element.id === "nopay-months"),
    ).toMatchObject({
      required: { value: true, message: "Enter months of no-pay leave (optional)" },
    });
  } finally {
    editor.dispose();
  }
});

test("an unfinished form saves as Markdown and reopens the same, and export names each problem's block until it's fixed (#120)", async () => {
  const h = setup(birth);

  let reopened,
    added = "";

  try {
    // A label left blank, two rules reading a question that's gone, and a new rule with no action yet
    h.editor.update(
      () => {
        const nodes = $getRoot().getChildren(),
          widget = $createWidgetNode("conditional-logic");

        for (const node of nodes) {
          const { owner, part } = $native(node);

          if (owner === "passport-toggle") node.remove();

          if (owner === "applicant-email" && part === "label" && $isElementNode(node)) node.clear();
        }

        nodes
          .findLast((node) => $native(node).owner === "applicant-telephone")!
          .insertAfter(widget);
        added = widget.getKey();
      },
      { discrete: true },
    );
    await Promise.resolve();
    // The canvas gives the new block its logic, and its id, as it saves
    added = h.editor.read(() => $native($getNodeByKey(added)!).logic!.id);

    const saved = h.store.getSnapshot(),
      refused = exportNativeForm(h.store, h.editor, govbbFormEditor),
      // Each problem as the JSON dialog lists it: its code and path, and the canvas block it is on, by id and name
      listed = (result: typeof refused) =>
        h.editor.read(() =>
          result.diagnostics.map((issue) => [
            issue.code,
            issue.path,
            issue.blockId,
            $refusedBlockName(issue),
          ]),
        );

    expect(saved).toMatchObject({ status: "ready", dirty: false, valid: true });
    // No definition, and the v2 validator's reason. It accepts a blank label, as live recipes have them, and checks
    // references once every rule parses.
    expect(refused.source).toBeUndefined();
    expect(listed(refused)).toEqual([
      ["schema", ["logic", 0, "actions"], added, "Conditional logic"],
    ]);

    // The saved Markdown reopens as the same form, refused the same way
    reopened = setupFrom(saved.committed);
    expect(govbbFormCodec.encode(reopened.store.initial.state!)).toBe(saved.committed);
    expect(exportNativeForm(reopened.store, reopened.editor, govbbFormEditor)).toEqual(refused);

    // The new rule given an action, export names the rules on the question that's gone
    h.editor.update(
      () => {
        for (const node of $getRoot().getChildren()) {
          const { logic } = $native(node);

          if (logic && !logic.rules[0]!.actions.length)
            $setNative(node, {
              logic: {
                ...logic,
                rules: [
                  {
                    ...logic.rules[0]!,
                    actions: [{ type: "setVisible", targets: ["applicant-email"], value: true }],
                  },
                ],
              },
            });
        }
      },
      { discrete: true },
    );
    await Promise.resolve();

    const dangling = exportNativeForm(h.store, h.editor, govbbFormEditor);
    expect(dangling.source).toBeUndefined();
    expect(listed(dangling)).toEqual(
      [1, 2].map((rule) => [
        "unknown-reference",
        ["logic", rule, "when", "left"],
        "page-applicant-details-logic",
        "Conditional logic",
      ]),
    );

    // Fixed: those rules removed and the label written
    h.editor.update(
      () => {
        for (const node of $getRoot().getChildren()) {
          const { owner, part, logic } = $native(node);

          if (owner === "applicant-email" && part === "label" && $isElementNode(node))
            node.append($createTextNode("Email address"));

          if (logic?.id === "page-applicant-details-logic") node.remove();
        }
      },
      { discrete: true },
    );
    await Promise.resolve();

    const fixed = exportNativeForm(h.store, h.editor, govbbFormEditor);
    expect(fixed.diagnostics).toEqual([]);
    const definition = JSON.parse(fixed.source!);
    expect(v2.validateDefinition(definition, REGISTRY_COMPONENTS_V2)).toEqual([]);
    // Its processors come through unchanged (#69)
    expect(definition.processors).toEqual(birth.processors);
  } finally {
    reopened?.close();
    h.close();
  }
});

test("a calculated value reading a question that's gone is refused on its block (#120)", () => {
  const h = setup();

  try {
    h.editor.update(
      () => {
        for (const node of $getRoot().getChildren())
          if ($native(node).owner === "nopay-months") node.remove();
      },
      { discrete: true },
    );

    const refused = exportNativeForm(h.store, h.editor, govbbFormEditor);

    expect(refused.source).toBeUndefined();
    expect(refused.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "unknown-reference",
        path: ["calculated", 1, "expression", "args", 0],
        blockId: "no-pay",
      }),
    );
  } finally {
    h.close();
  }
});
