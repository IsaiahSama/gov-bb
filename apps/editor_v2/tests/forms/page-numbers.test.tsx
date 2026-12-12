/** @vitest-environment jsdom */
import { $getClipboardDataFromSelection, type LexicalClipboardData } from "@lexical/clipboard";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { $getNodeByKey, $selectAll, type LexicalEditor, type LexicalNode } from "lexical";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { EditorComposer } from "../../src/editor/react/composer";
import { FormEditor } from "../../src/forms/canvas/form-editor";
import { $createWidgetNode, $formBlocks, $isPageBreak } from "../../src/forms/canvas/form-nodes";
import { closedForm } from "../../src/forms/form-registry/validation";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { emptyNativeForm } from "../helpers/native-form";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const page = (id: string, title: string) => ({
  id,
  role: "questions" as const,
  title,
  elements: [
    { id: `${id}-text`, type: "content" as const, kind: "paragraph", content: `${title} text` },
  ],
});

/** Each page break's label as shown, checking its number is a text node the author can't edit. */
const labels = () =>
  [...document.querySelectorAll<HTMLElement>("[aria-label='Form'] *")].flatMap((label) => {
    if (label.firstChild?.nodeValue !== "Page ") return [];
    expect(label.childNodes[1]!.nodeType).toBe(Node.TEXT_NODE);
    expect(label.closest("[contenteditable]")!.getAttribute("contenteditable")).toBe("false");

    return [label.textContent];
  });

test("each page's number is real text that renumbers as pages are added, merged and moved, and never leaves the canvas (#325)", async () => {
  const imported = formSchemaToLexical(
    closedForm({
      ...emptyNativeForm,
      steps: [page("about", "About you"), page("contact", "Contact"), page("address", "Address")],
    }),
    govbbFormEditor,
  );

  if (imported.status !== "ready") throw Error(imported.diagnostics[0]?.message);
  let editor!: LexicalEditor;

  function Capture() {
    [editor] = useLexicalComposerContext();

    return null;
  }

  const root = createRoot(document.body.appendChild(document.createElement("div")));

  await act(async () =>
    root.render(
      <EditorComposer definition={govbbFormEditor} initialState={imported.state}>
        <FormEditor />
        <Capture />
      </EditorComposer>,
    ),
  );

  const change = (update: () => void) => act(async () => editor.update(update, { discrete: true }));

  /** The page break that starts the page holding this text. */
  const $breakBefore = (text: string) => {
    const blocks = $formBlocks();

    return blocks
      .slice(
        0,
        blocks.findIndex((block) => block.getTextContent() === text),
      )
      .findLast($isPageBreak)!;
  };

  const pages = [
    "Page 2 · Contact",
    "Page 3 · Address",
    "Page 4 · Check your answers",
    "Page 5 · Submitted",
  ];

  // The form's first page has no break, so the first break is page 2, as the CSS counter counted
  expect(labels()).toEqual(pages);
  expect(
    document.querySelector(
      "[class*='counter(page'], [class*='counter-reset:page'], [class*='counter-increment:page']",
    ),
  ).toBeNull();

  // A page added after the first renumbers every page after it
  let added = "";

  await change(() => {
    const node = $createWidgetNode("page-break");
    $breakBefore("Contact text").insertBefore(node);
    added = node.getKey();
  });
  expect(labels()).toEqual([
    "Page 2",
    "Page 3 · Contact",
    "Page 4 · Address",
    "Page 5 · Check your answers",
    "Page 6 · Submitted",
  ]);

  // Deleting it merges its page into the one before, and the numbers go back
  await change(() => $getNodeByKey(added)!.remove());
  expect(labels()).toEqual(pages);

  // Moving Address, its break and its blocks, before Contact swaps their numbers
  await change(() => {
    const address = $breakBefore("Address text");
    const blocks: LexicalNode[] = [address];

    for (let next = address.getNextSibling(); !$isPageBreak(next); next = next!.getNextSibling())
      blocks.push(next!);

    const contact = $breakBefore("Contact text");

    for (const block of blocks) contact.insertBefore(block);
  });
  expect(labels()).toEqual(["Page 2 · Address", "Page 3 · Contact", ...pages.slice(2)]);

  // The number is the canvas's alone: export and copy, as text, HTML or blocks, hold none
  const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
  expect(exported.diagnostics).toEqual([]);
  expect(JSON.stringify(exported.schema)).toContain("Address text");
  expect(JSON.stringify(exported.schema)).not.toMatch(/Page \d/);

  const copied: Partial<LexicalClipboardData> = {};

  await change(() => {
    $selectAll();
    Object.assign(copied, $getClipboardDataFromSelection());
  });
  expect(Object.keys(copied).sort()).toEqual([
    "application/x-lexical-editor",
    "text/html",
    "text/plain",
  ]);

  for (const data of Object.values(copied)) {
    expect(data).toContain("Address text");
    expect(data).not.toMatch(/Page \d/);
  }

  await act(async () => root.unmount());
});
