/** @vitest-environment jsdom */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { v2 } from "@govtech-bb/form-types";
import { Menu } from "../../src/ui/menu";
import { $getRoot, type LexicalNode } from "lexical";
import { ErrorMessages, Store, type Patch } from "../../src/forms/canvas/settings-controls";
import type { BlockMenuActions, BlockMenuModel } from "../../src/forms/canvas/block-settings";
import type { Settings } from "../../src/forms/model/settings";
import { NumberControls } from "../../src/forms/fields/number-controls";
import { FileUploadControls } from "../../src/forms/fields/file-upload-controls";
import { EditorComposer } from "../../src/editor/react/composer";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { $native } from "../../src/forms/formats/native/native-state";
import {
  $setNativeErrorMessage,
  nativeErrorMessages,
} from "../../src/forms/formats/native/native-field-controls";
import { govbbFormEditor } from "../../src/presets/govbb-form";

/* The settings controls for #272's features: an expression bound's note, and the decimal places and total size switches. */

const definition: v2.FormDefinition = {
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
        },
        {
          id: "end-year",
          type: "question",
          kind: "number",
          label: "End year",
          validation: [
            {
              id: "gt",
              type: "minimum",
              value: { answer: "start-year" },
              inclusive: false,
              message: ["Enter a year after ", { answer: "start-year" }],
            },
          ],
        },
      ],
    },
    { id: "review", role: "review", title: "Check your answers", elements: [] },
    {
      id: "confirmation",
      role: "confirmation",
      title: "Submitted",
      elements: [],
    },
  ],
};

let host: HTMLDivElement;

let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

// SAFETY: the controls read only the model's fields given here, and call no action but the store's set.
const actions = {} as BlockMenuActions;

const imported = formSchemaToLexical(definition, govbbFormEditor);

/** A question's settings menu, open, with its controls reading these settings. */
const opened = (settings: Settings, set: (patch: Patch) => void, controls: ReactNode) =>
  act(async () =>
    root.render(
      <EditorComposer definition={govbbFormEditor} initialState={imported.state}>
        <Menu.Root defaultOpen>
          <Menu.Trigger>Settings</Menu.Trigger>
          <Menu.Content aria-label="Settings">
            <Store settings={settings} set={set}>
              {controls}
            </Store>
          </Menu.Content>
        </Menu.Root>
      </EditorComposer>,
    ),
  );

const model = (kind: string, id: string, settings: Settings): BlockMenuModel => ({
  kind,
  fieldId: { id, pinned: true, taken: [] },
  errors: [],
  optionValues: [],
  settings,
});

const item = (role: string, text: string) =>
  [...document.querySelectorAll<HTMLElement>(`[role="${role}"]`)].find((element) =>
    element.textContent?.startsWith(text),
  );

test("a number's settings read out its expression bound, and switch its decimal places", async () => {
  const settings = { hasMaxDecimalPlaces: true, maxDecimalPlaces: 0 },
    set = vi.fn();

  await opened(
    settings,
    set,
    <NumberControls m={model("number", "end-year", settings)} a={actions} />,
  );

  const note = item("menuitem", "Min number: more than the answer to “Start year”");
  expect(note?.getAttribute("aria-disabled")).toBe("true");

  const decimals = item("menuitemcheckbox", "Max decimal places")!;
  expect(decimals.getAttribute("aria-checked")).toBe("true");
  await act(async () => decimals.click());
  expect(set).toHaveBeenCalledWith({ hasMaxDecimalPlaces: false });

  // A question with no such bound has no note
  await opened(settings, set, <NumberControls m={model("number", "start-year", {})} a={actions} />);
  expect(item("menuitem", "Min number:")).toBeUndefined();
});

test("a file upload's settings switch its total size", async () => {
  const settings = { hasMaxTotalFileSize: false },
    set = vi.fn();

  await opened(
    settings,
    set,
    <FileUploadControls m={model("file-upload", "documents", settings)} a={actions} />,
  );

  const total = item("menuitemcheckbox", "Max total size (MB)")!;
  expect(total.getAttribute("aria-checked")).toBe("false");
  await act(async () => total.click());
  expect(set).toHaveBeenCalledWith({ hasMaxTotalFileSize: true });
});

test("a rich message reset to its default, exported and imported again, can be typed over", async () => {
  const context = { kind: "number", label: "End year", optionCount: 0 };

  const $input = (): LexicalNode =>
    $getRoot()
      .getChildren()
      .find((node) => $native(node).owner === "end-year" && $native(node).part === "input")!;

  const $errors = () => nativeErrorMessages($native($input()).question!, context);

  const editor = createHeadlessEditor(govbbFormEditor, imported.state);
  let schema: v2.FormDefinition;

  try {
    editor.update(() => $setNativeErrorMessage($input(), $errors()[0]!, undefined), {
      discrete: true,
    });
    // SAFETY: the form exports with no diagnostic; the next lines read the rule it reset.
    schema = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor)
      .schema as v2.FormDefinition;
  } finally {
    editor.dispose();
  }

  // Export writes v1's default wording, which shows the start year
  expect(JSON.stringify(schema)).toContain(
    '"message":["Must be greater than ",{"answer":"start-year"}]',
  );

  const reopened = createHeadlessEditor(
    govbbFormEditor,
    formSchemaToLexical(schema, govbbFormEditor).state,
  );

  let errors: ReturnType<typeof $errors>;

  try {
    errors = reopened.read($errors);
  } finally {
    reopened.dispose();
  }

  const onChange = vi.fn();

  await act(async () =>
    root.render(
      <Menu.Root defaultOpen>
        <Menu.Trigger>Settings</Menu.Trigger>
        <Menu.Content aria-label="Settings">
          <ErrorMessages errors={errors} onChange={onChange} />
        </Menu.Content>
      </Menu.Root>,
    ),
  );
  await act(async () => item("menuitem", "Error messages")!.click());

  const field = document.querySelector<HTMLInputElement>("input")!;
  expect(field.value).toBe("Must be greater than {start-year}");
  expect(field.readOnly).toBe(false);

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      field,
      "Enter a later year",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(onChange).toHaveBeenCalledWith(
    expect.objectContaining({ rule: "gt" }),
    "Enter a later year",
  );
});
