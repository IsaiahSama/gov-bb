/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { EditorComposer } from "../../src/editor/react/composer";
import { Menu } from "../../src/ui/menu";
import {
  BlockMenu,
  type BlockMenuActions,
  type BlockMenuModel,
} from "../../src/forms/canvas/block-menu";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { prepareSource } from "../helpers/default-form";

// The block menu shows why export refuses a block, so the author sees it before saving (#368)
test("the block menu shows the reason a block won't save", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);

  const model: BlockMenuModel = {
    kind: "question",
    problem: "This question has no answer right under it. Put one there, or undo your change.",
    errors: [],
    optionValues: [],
    settings: {},
  };

  // SAFETY: the menu is only rendered, never clicked, so every action can be the same spy
  const actions = new Proxy({}, { get: () => vi.fn() }) as BlockMenuActions;

  await act(async () =>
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
          <BlockMenu model={model} actions={actions} />
        </Menu.Root>
      </EditorComposer>,
    ),
  );

  const menu = document.querySelector('[aria-label="Block actions"]')!;

  expect(menu.textContent).toContain(model.problem);
  // Announced with the menu, not only seen (WCAG 1.3.1)
  expect(document.getElementById(menu.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
    model.problem,
  );

  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
