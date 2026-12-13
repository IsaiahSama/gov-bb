/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { $getRoot, $isElementNode, type LexicalNode } from "lexical";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { EditorComposer } from "../../src/editor/react/composer";
import { Menu } from "../../src/ui/menu";
import {
  BlockMenu,
  type BlockMenuActions,
  type BlockMenuModel,
} from "../../src/forms/canvas/block-menu";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { $native } from "../../src/forms/formats/native/native-state";
import { $describe } from "../../src/forms/canvas/form-gutter";
import { $turnInto, $updateSettings } from "../../src/forms/canvas/form-nodes";
import { strayLabel } from "../../src/forms/formats/native/native-bindings";
import { $insertionGroups } from "../helpers/insertion";
import { nativeDefinition } from "../helpers/native-definition";
import { prepareSource } from "../helpers/default-form";

/*
 * v2 has no choice default, no dropdown placeholder, no question-label content and no expandable in an expandable
 * (#84, #127). The canvas no longer offers them (#193), and a draft that still holds one is told why at the block,
 * in the same words export uses, with a way to remove it.
 */

const form = () =>
  nativeDefinition({
    schemaVersion: 2,
    id: "unheld",
    title: "Unheld",
    mode: "application",
    locale: "en-BB",
    timeZone: "America/Barbados",
    settings: { visibility: "preview", hiddenAnswers: "retain" },
    steps: [
      {
        id: "about",
        role: "questions",
        title: "About you",
        elements: [
          {
            id: "colour",
            type: "question",
            kind: "choice",
            label: "Colour",
            hint: "Pick one",
            config: { selection: "single", presentation: "dropdown" },
            options: [
              { id: "red", value: "red", label: "Red" },
              { id: "blue", value: "blue", label: "Blue" },
            ],
          },
          {
            id: "more",
            type: "content",
            kind: "expandable",
            content: "More",
            config: {
              blocks: [
                { id: "more-1", type: "content", kind: "paragraph", content: "First" },
                { id: "more-2", type: "content", kind: "paragraph", content: "Second" },
              ],
            },
          },
        ],
      },
      {
        id: "check",
        role: "review",
        title: "Check your answers",
        elements: [{ id: "check-p", type: "content", kind: "paragraph", content: "Check" }],
      },
      {
        id: "done",
        role: "confirmation",
        title: "Sent",
        elements: [{ id: "done-p", type: "content", kind: "paragraph", content: "Done" }],
      },
    ],
  });

const find = (test: (node: LexicalNode) => boolean) => $getRoot().getChildren().find(test)!;

const answer = (id: string) => find((node) => $native(node).question?.id === id);

const content = (id: string) => find((node) => $native(node).content?.id === id);

function imported() {
  const result = formSchemaToLexical(form(), govbbFormEditor);

  if (result.status !== "ready") throw Error(JSON.stringify(result.diagnostics));

  return createHeadlessEditor(govbbFormEditor, result.state);
}

/** Runs each change as its own edit, then reads every block's menu problem and fix, and the export. */
function exported(...changes: (() => void)[]) {
  const editor = imported();
  const menus: Record<string, Pick<BlockMenuModel, "problem" | "fix">> = {};

  try {
    for (const change of changes) editor.update(change, { discrete: true });

    editor.read(() => {
      for (const node of $getRoot().getChildren()) {
        const { problem, fix } = $describe(node.getKey())!.menu;

        if (problem) menus[node.getTextContent()] = { problem, fix };
      }
    });

    return { ...lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor), menus };
  } finally {
    editor.dispose();
  }
}

const element = (schema: ReturnType<typeof exported>["schema"], id: string) =>
  schema!.steps.flatMap((step) => step.elements).find((item) => item.id === id)!;

// An older draft's settings, as the dropdown's settings panel or a default answer once wrote them
test.each([
  [
    "default answer",
    { hasDefaultAnswer: true, defaultAnswer: "red" },
    "A choice can't have a default answer. Remove it to save this question.",
    "Remove default answer",
  ],
  [
    "placeholder",
    { placeholder: "Choose a colour" },
    "A dropdown can't have placeholder text. Remove it to save this question.",
    "Remove placeholder",
  ],
])(
  "a draft's choice with a %s is refused at the question, and its menu removes it (#193)",
  (_, setting, problem, action) => {
    const held = exported(() => $updateSettings(answer("colour"), setting));

    // Export says so once, at the question, in the menu's words
    expect(held.schema).toBeNull();
    expect(held.diagnostics).toEqual([
      expect.objectContaining({ code: "native-binding", blockId: "colour", message: problem }),
    ]);
    // Its label and each option say it, with the action that removes it
    expect(Object.keys(held.menus)).toEqual(["Colour", "Red", "Blue"]);

    for (const menu of Object.values(held.menus))
      expect(menu).toEqual({ problem, fix: expect.objectContaining({ action }) });

    const fix = held.menus.Colour!.fix!;

    const removed = exported(
      () => $updateSettings(answer("colour"), setting),
      () => $updateSettings(answer("colour"), fix.patch),
    );

    expect(removed.diagnostics).toEqual([]);
    expect(removed.menus).toEqual({});
    expect(element(removed.schema, "colour")).toEqual(element(exported().schema, "colour"));
  },
);

// An older draft's label on a page that can't ask, refused as a label with no answer (#363), with Delete in its menu
test("a draft's question label on the confirmation page is refused by name at the block", () => {
  const held = exported(() => $turnInto(content("done-p"), "question"));

  expect(held.schema).toBeNull();
  expect(held.diagnostics).toContainEqual(expect.objectContaining({ message: strayLabel }));
  expect(held.menus.Done).toEqual({ problem: strayLabel, fix: undefined });
});

test("a question label isn't offered where no answer can follow it (#193)", () => {
  const editor = imported();

  editor.update(
    () => {
      const offered = (id: string) =>
        $insertionGroups(content(id)).flatMap(([, entries]) => entries.map((entry) => entry.id));

      const turnable = (id: string) => {
        content(id).selectEnd();

        return govbbFormEditor.turnInto!.$choices()!.choices.map((choice) => choice.label);
      };

      // On the Check your answers and confirmation pages, neither inserted nor turned into
      for (const id of ["check-p", "done-p"]) {
        expect(offered(id)).not.toContain("TITLE");
        expect(offered(id)).toContain("TEXT");
        expect(turnable(id)).not.toContain("Question label");
        expect(
          $describe(content(id).getKey())!.menu.turnInto!.options.map(([kind]) => kind),
        ).not.toContain("question");
      }

      // A page that asks questions still offers it, as the start of a question
      expect(offered("more")).toContain("TITLE");
      expect(turnable("more")).toContain("Question label");
    },
    { discrete: true },
  );
  editor.dispose();
});

test("a Details block isn't offered inside another (#193)", () => {
  const editor = imported();

  editor.update(
    () => {
      const offered = (node: LexicalNode) =>
        $insertionGroups(node).flatMap(([, entries]) => entries.map((entry) => entry.id));

      const turnable = (node: LexicalNode) => {
        if ($isElementNode(node)) node.selectEnd();

        return govbbFormEditor.turnInto!.$choices()!.choices.map((choice) => choice.label);
      };

      // Inserted on its summary line goes inside it, as on a held line
      for (const node of [content("more"), content("more-1"), content("more-2")])
        expect(offered(node)).not.toContain("SHOW_HIDE");

      for (const node of [content("more-1"), content("more-2")]) {
        expect(turnable(node)).not.toContain("Details");
        expect(
          $describe(node.getKey())!.menu.turnInto!.options.map(([kind]) => kind),
        ).not.toContain("show-hide");
      }

      // Outside it, both still are
      expect(offered(content("check-p"))).toContain("SHOW_HIDE");
      expect(turnable(content("check-p"))).toContain("Details");
    },
    { discrete: true },
  );
  editor.dispose();
});

// A draft's Details already between another's held lines is refused there, with Delete in its menu (#273)
test("a draft's Details inside another is refused by name at the block", () => {
  const held = exported(() => $turnInto(content("more-1"), "show-hide"));

  expect(held.schema).toBeNull();
  expect(held.diagnostics).toContainEqual(
    expect.objectContaining({
      blockId: "more-1",
      message: "Details can't hold another details block. Move it below the details' last block.",
    }),
  );
  expect(held.menus.First?.problem).toBe(
    "Details can't hold another details block. Move it below the details' last block.",
  );
});

test("a choice's settings offer no default answer or placeholder; a fix removes what the problem names (#193)", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onSettings = vi.fn();

  // SAFETY: only onSettings is clicked; every other action is a spy, as in block-menu-problem.test.tsx
  const actions = new Proxy(
    {},
    {
      get: (_, key) => (key === "onSettings" ? onSettings : vi.fn()),
    },
  ) as BlockMenuActions;

  const menu = (model: Partial<BlockMenuModel> & { kind: string }) =>
    act(async () =>
      root.render(
        <EditorComposer
          definition={govbbFormEditor}
          initialState={
            prepareSource(
              '---\nformat: "govbb-form"\nformatVersion: 2\ntitle: "Menu"\n---\n\n# Menu\n',
            ).state
          }
        >
          <Menu.Root defaultOpen>
            <BlockMenu
              model={{
                header: { name: "Colour", icon: null },
                errors: [],
                optionValues: [],
                settings: {},
                ...model,
              }}
              actions={actions}
            />
          </Menu.Root>
        </EditorComposer>,
      ),
    );

  const text = () => document.querySelector('[aria-label="Block actions"]')!.textContent;

  // A yes-or-no question still has a default answer, so its absence below is the choice's
  await menu({ kind: "boolean" });
  expect(text()).toContain("Default answer");

  for (const kind of ["dropdown", "multiple-choice", "checkboxes"]) {
    await menu({ kind });
    expect(text()).toContain("Option values");
    expect(text()).not.toContain("Default answer");
    expect(text()).not.toContain("Placeholder");
  }

  const patch = { placeholder: undefined };

  await menu({
    kind: "dropdown",
    problem: "A dropdown can't have placeholder text. Remove it to save this question.",
    fix: { action: "Remove placeholder", patch },
  });

  const remove = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent === "Remove placeholder",
  )!;

  await act(async () => remove.click());
  expect(onSettings).toHaveBeenCalledWith(patch);

  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
