/** @vitest-environment jsdom */
import { $getRoot } from "lexical";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { EditorComposer } from "../../src/editor/react/composer";
import { markBlocks } from "../../src/forms/canvas/structure/structure-projection";
import type { BlockMenuActions, BlockMenuModel } from "../../src/forms/canvas/block-settings";
import { HiddenControls, hiddenHelp } from "../../src/forms/fields/hidden";
import { $native } from "../../src/forms/formats/native/native-state";
import type { AnyFormDefinition } from "../../src/forms/formats/native/schema/types";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { Menu } from "../../src/ui/menu";
import { draftImport, emptyNativeForm } from "../helpers/native-form";

/** An optional address lookup and the hidden coordinates it fills (#84). */
const form: AnyFormDefinition = {
  ...emptyNativeForm,
  steps: [
    {
      ...emptyNativeForm.steps[0]!,
      elements: [
        {
          id: "address",
          type: "question",
          kind: "address-lookup",
          label: "Your address",
          config: { targets: { coordinates: "coordinates" } },
        },
        { id: "coordinates", type: "question", kind: "hidden", label: "Location" },
      ],
    },
  ],
};

/** The canvas holding that form, or, without its lookup, the hidden question left with no source. */
const state = (lookup = true) => {
  const imported = draftImport(form);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    if (!lookup)
      editor.update(
        () => {
          for (const node of $getRoot().getChildren())
            if ($native(node).owner === "address") node.remove();
        },
        { discrete: true },
      );

    return editor.getEditorState().toJSON();
  } finally {
    editor.dispose();
  }
};

const cleanup: (() => void)[] = [];

afterEach(() => {
  for (const done of cleanup.splice(0)) done();
  vi.unstubAllGlobals();
});

test("the canvas shows a hidden question's note, read out, and never marks it (optional) (#191)", () => {
  const editor = createHeadlessEditor(govbbFormEditor, state());
  const root = document.createElement("div");
  root.contentEditable = "true";
  document.body.append(root);
  editor.setRootElement(root);
  const stop = markBlocks(editor);
  editor.update(() => $getRoot().getLastChild()!.markDirty(), { discrete: true });
  cleanup.push(() => {
    stop();
    editor.dispose();
    root.remove();
  });

  const marks = (owner: string) =>
    editor.read(() =>
      $getRoot()
        .getChildren()
        .filter((node) => $native(node).owner === owner)
        .flatMap((node) => [
          ...editor
            .getElementByKey(node.getKey())!
            .querySelectorAll<HTMLElement>("[data-optional]"),
        ]),
    );

  // The optional lookup is marked, so the mark is drawn where it applies
  expect(marks("address").some((mark) => !mark.hidden)).toBe(true);
  expect(marks("coordinates").length).toBeGreaterThan(0);
  expect(marks("coordinates").every((mark) => mark.hidden)).toBe(true);

  const note = [...root.querySelectorAll("[data-drawn]")].find((drawn) =>
    drawn.textContent?.includes(hiddenHelp),
  );

  expect(note?.closest("[aria-hidden='true']")).toBeNull();
});

test.each([
  [true, "The address lookup “Your address” fills it"],
  [false, "No address lookup fills it, so you can’t save the form."],
])(
  "the settings menu says, where arrow keys reach it, what fills the hidden question (lookup: %s)",
  async (lookup, says) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    cleanup.push(() => {
      act(() => root.unmount());
      host.remove();
    });

    // SAFETY: HiddenControls reads only the question's field id.
    const m = { fieldId: { id: "coordinates" } } as BlockMenuModel;
    // SAFETY: HiddenControls calls no action.
    const a = {} as BlockMenuActions;

    await act(async () =>
      root.render(
        <EditorComposer definition={govbbFormEditor} initialState={state(lookup)}>
          <Menu.Root defaultOpen>
            <Menu.Trigger>Settings</Menu.Trigger>
            <Menu.Content aria-label="Block actions">
              <HiddenControls m={m} a={a} />
            </Menu.Content>
          </Menu.Root>
        </EditorComposer>,
      ),
    );

    const item = document.querySelector<HTMLElement>('[role="menuitem"]')!;

    expect(item.textContent).toContain(says);
    // Disabled only so it does nothing: it can still be focused
    expect(item.getAttribute("aria-disabled")).toBe("true");
  },
);
