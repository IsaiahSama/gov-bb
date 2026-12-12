/** @vitest-environment jsdom */
import { closedForm } from "../../src/forms/form-registry/validation";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { $getClipboardDataFromSelection, type LexicalClipboardData } from "@lexical/clipboard";
import { $getRoot, $isElementNode, $selectAll } from "lexical";
import { afterEach, expect, test } from "vitest";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { container } from "../../src/editor/react/block-dom";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import {
  $blockKind,
  $canHide,
  $formBlocks,
  $isOptionNode,
  $setHidden,
  $settings,
} from "../../src/forms/canvas/form-nodes";
import { markBlocks } from "../../src/forms/canvas/structure/structure-projection";
import { formTheme } from "../../src/forms/canvas/form-theme";
import { headingTheme } from "../../src/forms/content/headings";
import { markPageHeads } from "../../src/forms/form-pages/form-page-headings";
import type { QuestionBase } from "../../src/forms/formats/native/schema/types";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import type { AnyFormDefinition } from "../../src/forms/formats/native/schema";
import { emptyNativeForm } from "../helpers/native-form";
import { shownText } from "../helpers/shown-text";

const cleanup: (() => void)[] = [];

afterEach(() => {
  for (const done of cleanup.splice(0)) done();
});

/** The form's canvas DOM, as Lexical draws it, with block states projected. */
function canvas(questions: AnyFormDefinition["steps"][number]["elements"]) {
  const imported = formSchemaToLexical(
    closedForm({
      ...emptyNativeForm,
      steps: [{ ...emptyNativeForm.steps[0]!, elements: questions }],
    }),
    govbbFormEditor,
  );

  if (imported.status !== "ready") throw Error(imported.diagnostics[0]?.message);
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);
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

  return { editor, root };
}

const email: QuestionBase = {
  id: "email",
  type: "question",
  kind: "email",
  key: "email",
  label: "Email address",
  disabled: true,
};

const colour: QuestionBase = {
  id: "colour",
  type: "question",
  kind: "choice",
  key: "colour",
  label: "Colour",
  config: { selection: "single", presentation: "radio" },
  options: [
    { id: "red", value: "red", label: "Red" },
    { id: "blue", value: "blue", label: "Blue" },
  ],
  parts: { label: { visible: false } },
};

const birth: QuestionBase = {
  id: "birth",
  type: "question",
  kind: "date",
  key: "birth",
  label: "Date of birth",
  visible: false,
};

const answers = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>("[data-answer]")].flatMap((answer) =>
    answer.hidden ? [] : [[answer.textContent, answer.getAttribute("aria-hidden")]],
  );

test("each drawn answer says what it is to a screen reader, and a choice says it once", () => {
  const { editor, root } = canvas([email, colour, birth]);

  expect(answers(root)).toEqual([
    ["Answer: Email address", "false"],
    ["Answer: Radios", "false"],
    ["Answer: Date input", "false"],
  ]);

  // When the first option goes, the next one takes its place
  editor.update(() => $getRoot().getChildren().find($isOptionNode)!.remove(), { discrete: true });
  expect(answers(root)[1]).toEqual(["Answer: Radios", "false"]);
  expect(root.querySelectorAll("[data-option] > [data-answer]:not([hidden])")).toHaveLength(1);
});

test("Hidden and Disabled are words on the canvas, read out, with tips that open with the caret", () => {
  const { root } = canvas([email, colour, birth]);

  const disabled = root.querySelector<HTMLElement>("[data-disabled-tag]")!;
  expect(disabled.firstChild?.textContent).toBe("Disabled");
  expect(disabled.getAttribute("aria-hidden")).toBe("false");
  expect(disabled.hasAttribute("title")).toBe(false);
  expect(disabled.textContent).toContain("People cannot answer this field");

  // Shown beside a question label hidden on the page (data-label-hidden, from markPageHeads)
  const label = root.querySelector<HTMLElement>("h2 > .state-tag")!;
  expect(label.firstChild?.textContent).toBe("Hidden");
  expect(label.getAttribute("aria-hidden")).toBe("false");

  // A block nobody sees yet keeps its contrast and says Hidden in real text (#304)
  const hidden = root.querySelectorAll<HTMLElement>("[data-hidden]");
  expect(hidden.length).toBeGreaterThan(0);

  for (const block of hidden) expect(shownText(tagOf(block)!)).toBe("Hidden");
  expect(container).not.toContain("content-['Hidden']");
  expect(container).not.toContain("bg-white/70");

  // Every canvas tip opens on hover and while its block holds the caret
  const tips = [...root.querySelectorAll<HTMLElement>(".group\\/tip > span")];
  expect(tips.length).toBeGreaterThan(2);

  for (const tip of tips) expect(tip.className).toContain("in-data-current:visible");
});

/** A block's state tag as drawn (markBlocks), if it shows. */
const tagOf = (block: HTMLElement) =>
  block.querySelector<HTMLElement>(":scope > [data-block-tag]:not([hidden])");

test("a hidden block of every kind says Hidden in real text, which export and copy leave out (#304)", () => {
  const { editor, root } = canvas([
    { ...birth, visible: true, hint: "For example, 27 3 2007" },
    colour,
    {
      id: "files",
      type: "question",
      kind: "file",
      key: "files",
      label: "Documents",
      config: { multiple: true },
      validation: [{ id: "types", type: "fileTypes", value: ["application/pdf"], message: "PDF" }],
    },
    { id: "intro", type: "content", kind: "paragraph", content: "Before you start" },
    { id: "about", type: "content", kind: "heading", content: "About you", config: { level: 2 } },
    { id: "note", type: "content", kind: "callout", content: "Note", config: { tone: "warning" } },
    {
      id: "needs",
      type: "content",
      kind: "list",
      content: "",
      config: { items: [{ id: "id-card", content: "ID card" }] },
    },
    {
      id: "more",
      type: "content",
      kind: "expandable",
      content: "More",
      config: {
        blocks: [{ id: "more-text", type: "content", kind: "paragraph", content: "Details" }],
      },
    },
  ]);

  const hide = (hidden: boolean, kinds: (kind: string) => boolean) =>
    editor.update(
      () => {
        for (const block of $formBlocks())
          if ($canHide(block) && kinds($blockKind(block))) $setHidden(block, hidden);
      },
      { discrete: true },
    );

  // A page shows its title, or it doesn't export: its title is hidden after the export
  hide(true, (kind) => kind !== "page-title");

  // Typed at the end of a hidden line, text goes in before its tag
  editor.update(
    () => {
      const intro = $formBlocks().find((block) => block.getTextContent() === "Before you start");
      ($isElementNode(intro) ? intro : null)!.selectEnd().insertText(" today");
    },
    { discrete: true },
  );

  // Export and copy hold the typed text, not the tag
  const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
  expect(exported.diagnostics).toEqual([]);
  expect(JSON.stringify(exported.schema)).toContain("Before you start today");
  expect(JSON.stringify(exported.schema)).not.toContain("Hidden");

  const copied: Partial<LexicalClipboardData> = {};

  editor.update(
    () => {
      $selectAll();
      Object.assign(copied, $getClipboardDataFromSelection());
    },
    { discrete: true },
  );
  expect(copied["text/plain"]).toContain("Before you start today");
  expect(copied["text/plain"]).not.toContain("Hidden");
  expect(copied["application/x-lexical-editor"]).not.toContain("Hidden");

  hide(true, (kind) => kind === "page-title");

  const blocks = editor.getEditorState().read(
    () =>
      $formBlocks()
        .filter((block) => $settings(block).hidden)
        .map((block) => [$blockKind(block), editor.getElementByKey(block.getKey())!] as const),
    { editor },
  );

  expect(new Set(blocks.map(([kind]) => kind))).toEqual(
    new Set([
      "page-title",
      "question",
      "paragraph",
      "date",
      "multiple-choice",
      "file-upload",
      "h2",
      "warning",
      "bullet",
      "show-hide",
    ]),
  );

  for (const [kind, dom] of blocks) {
    const tag = tagOf(dom);

    // Words in the DOM, read out and out of the editor's reach, not CSS generated content
    expect([kind, tag && shownText(tag)]).toEqual([kind, "Hidden"]);
    expect(tag!.firstChild!.nodeType).toBe(Node.TEXT_NODE);
    expect(tag!.getAttribute("contenteditable")).toBe("false");
  }

  // React draws a widget's own after what its block holds, so the tag goes first there
  expect(blocks.find(([kind]) => kind === "file-upload")![1].firstElementChild).toHaveProperty(
    "dataset.blockTag",
  );

  // An emptied hidden heading or hint still says what it's for, before its tag
  editor.update(
    () => {
      for (const block of $formBlocks())
        if (["About you", "For example, 27 3 2007"].includes(block.getTextContent()))
          ($isElementNode(block) ? block : null)!.clear();
    },
    { discrete: true },
  );
  const emptied = [...root.querySelectorAll<HTMLElement>("h2[data-hidden], p[data-hint]")];
  expect(
    emptied.map((dom) =>
      dom.querySelector(":scope > br:first-child + [data-block-tag]:last-child"),
    ),
  ).toEqual(emptied.map(tagOf));
  expect(emptied).toHaveLength(2);

  for (const level of [1, 2, 3] as const)
    expect(headingTheme[`h${level}`]).toContain(
      `has-[>br:first-child+[data-block-tag]:last-child]:before:content-['Heading_${level}']`,
    );

  expect(formTheme.paragraph).toContain(
    'data-hint:has-[>br:first-child+[data-block-tag]:last-child]:before:content-["Hint_text"]!',
  );

  const intro = [...root.querySelectorAll("p")].find((p) => p.textContent?.startsWith("Before"))!;
  expect([intro.lastChild, intro.textContent]).toEqual([
    tagOf(intro),
    "Before you start todayHidden",
  ]);

  // Shown again, a block's tag goes
  hide(false, () => true);
  expect(blocks.filter(([, dom]) => tagOf(dom))).toEqual([]);
});

test("a disabled widget's tags read Disabled, Hidden, hidden at load or later (#304)", () => {
  const files = (visible: boolean): QuestionBase => ({
    id: "files",
    type: "question",
    kind: "file",
    key: "files",
    label: "Documents",
    disabled: true,
    visible,
    config: { multiple: true },
    validation: [{ id: "types", type: "fileTypes", value: ["application/pdf"], message: "PDF" }],
  });

  const tags = ({ root }: ReturnType<typeof canvas>) =>
    [
      ...root.querySelectorAll<HTMLElement>(
        "[data-hidden] > :is([data-disabled-tag], [data-block-tag])",
      ),
    ].map((tag) => tag.firstChild!.textContent);

  expect(tags(canvas([files(false)]))).toEqual(["Disabled", "Hidden"]);

  const later = canvas([files(true)]);

  later.editor.update(
    () => {
      for (const block of $formBlocks())
        if ($blockKind(block) === "file-upload") $setHidden(block, true);
    },
    { discrete: true },
  );
  expect(tags(later)).toEqual(["Disabled", "Hidden"]);
});

test("a declaration's question label can be hidden on the canvas, as 15 recipes hide it (#190)", () => {
  const { editor, root } = canvas([
    {
      id: "agree",
      type: "question",
      kind: "choice",
      key: "agree",
      label: "I agree",
      config: { selection: "single", presentation: "checkboxes" },
      options: [{ id: "agreed", value: "agreed", label: "I agree" }],
      parts: { label: { visible: false } },
    },
  ]);

  cleanup.unshift(markPageHeads(editor));
  editor.update(() => $getRoot().getLastChild()!.markDirty(), { discrete: true });

  expect(root.querySelector("[data-label-hidden]")?.textContent).toContain("I agree");
});

/** WCAG's relative luminance of a #rrggbb colour. */
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255;

    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });

  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

const contrast = (a: string, b: string) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);

  return (light! + 0.05) / (dark! + 0.05);
};

test("a selected block's edge stands out at 3:1 or more from the page and the highlight", () => {
  const tokens = readFileSync(
    createRequire(import.meta.url).resolve("@govtech-bb/frontend/tokens.css"),
    "utf8",
  );

  const token = (name: string) =>
    new RegExp(`--govbb-${name}:\\s*(#[0-9a-f]{6})`).exec(tokens)![1]!;

  expect(container).toContain("data-selected:shadow-");
  expect(container).toContain("-15px_0_0_var(--color-blue-40)");
  expect(contrast(token("blue-40"), "#ffffff")).toBeGreaterThanOrEqual(3);
  expect(contrast(token("blue-40"), token("blue-10"))).toBeGreaterThanOrEqual(3);
});
