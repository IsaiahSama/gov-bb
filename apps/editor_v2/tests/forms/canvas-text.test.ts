/** @vitest-environment jsdom */
import { closedForm } from "../../src/forms/form-registry/validation";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { $getClipboardDataFromSelection, type LexicalClipboardData } from "@lexical/clipboard";
import { $getRoot, $isElementNode, $selectAll } from "lexical";
import { afterEach, expect, test } from "vitest";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { container, dismissTips } from "../../src/editor/react/block-dom";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import {
  $blockKind,
  $canHide,
  $formBlocks,
  $isOptionNode,
  $isQuestionNode,
  $setHidden,
  $settings,
  $toggleHidden,
} from "../../src/forms/canvas/form-nodes";
import { registerBehaviors } from "../../src/forms/canvas/structure";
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

/** The form's canvas DOM, as Lexical draws it, with block states projected, and with page heads (markPageHeads) too. */
function canvas(questions: AnyFormDefinition["steps"][number]["elements"], heads = false) {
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
  const stop = [markBlocks(editor), ...(heads ? [markPageHeads(editor)] : [])];
  editor.update(() => $getRoot().getLastChild()!.markDirty(), { discrete: true });
  cleanup.push(() => {
    for (const done of stop) done();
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

  // Shown beside a question label hidden on the page (data-label-hidden, from markPageHeads), in words of its own:
  // the label is still read out, so it isn't Hidden (#326)
  const label = root.querySelector<HTMLElement>("h2 > .state-tag")!;
  expect(label.firstChild?.textContent).toBe("Label not shown");
  expect(label.textContent).toContain("Not shown on the page. Screen readers");
  expect(label.textContent).not.toContain("Hidden");
  expect(label.getAttribute("aria-hidden")).toBe("false");

  // A block nobody sees yet keeps its contrast and says Hidden in real text (#304). Colour's title is hidden for its
  // label alone, which the label's tag says, not Hidden (#326)
  const hidden = [...root.querySelectorAll<HTMLElement>("[data-hidden]")];
  expect(hidden.map((block) => tagOf(block) && shownText(tagOf(block)!))).toEqual([null, "Hidden"]);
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

  // The file question's title stays shown, so its widget is the first hidden block of its group and says Hidden (#326)
  const hide = (hidden: boolean, kinds: (kind: string) => boolean) =>
    editor.update(
      () => {
        for (const block of $formBlocks())
          if ($canHide(block) && kinds($blockKind(block)) && block.getTextContent() !== "Documents")
            $setHidden(block, hidden);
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
  // Nor the HTML: neither a block's tag nor the tag a question's label carries (#326)
  expect(copied["text/html"]).toContain("Before you start today");

  for (const words of ["Hidden", "Label not shown", "Screen readers", "state-tag"])
    expect(copied["text/html"]).not.toContain(words);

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

  // A question's blocks after its first hidden one don't say it again (#326)
  const tagged = blocks.filter(([, dom]) => tagOf(dom));
  expect(new Set(tagged.map(([kind]) => kind))).toEqual(
    new Set([
      "page-title",
      "question",
      "paragraph",
      "file-upload",
      "h2",
      "warning",
      "bullet",
      "show-hide",
    ]),
  );

  for (const [kind, dom] of tagged) {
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

/** Each hidden block, or title with its label hidden, and what it says: Label not shown, Hidden, or nothing. */
const cues = ({ editor }: ReturnType<typeof canvas>) =>
  editor.read(() =>
    $formBlocks().flatMap((block) => {
      const dom = editor.getElementByKey(block.getKey())!;
      const label = dom.hasAttribute("data-label-hidden");

      return dom.hasAttribute("data-hidden") || label
        ? [
            [
              $blockKind(block),
              ...(label ? ["Label not shown"] : []),
              ...(tagOf(dom) ? [shownText(tagOf(dom)!)] : []),
            ],
          ]
        : [];
    }),
  );

/** Hide or show blocks from their own menus. */
const toggle = (
  { editor }: ReturnType<typeof canvas>,
  which: (block: ReturnType<typeof $formBlocks>[number]) => boolean,
) =>
  editor.update(
    () => {
      for (const block of $formBlocks().filter(which)) $toggleHidden(block);
    },
    { discrete: true },
  );

test("a hidden question says Hidden once, on its first block; a block on its own still says it (#326)", () => {
  const drawn = canvas(
    [
      { ...birth, visible: true, hint: "For example, 27 3 2007" },
      { ...colour, parts: { label: { visible: true } } },
      { id: "intro", type: "content", kind: "paragraph", content: "Before you start" },
      {
        id: "needs",
        type: "content",
        kind: "list",
        content: "",
        config: { items: [{ id: "id-card", content: "ID card" }] },
      },
    ],
    true,
  );

  // Hidden from each block's menu: a question's title takes its whole question, and isn't a label hidden on its own
  toggle(
    drawn,
    (block) =>
      $isQuestionNode(block) || ["Before you start", "ID card"].includes(block.getTextContent()),
  );

  // Title, hint and date; title and two options; the paragraph; the list's item
  expect(cues(drawn)).toEqual([
    ["question", "Hidden"],
    ["paragraph"],
    ["date"],
    ["question", "Hidden"],
    ["multiple-choice"],
    ["multiple-choice"],
    ["paragraph", "Hidden"],
    ["bullet", "Hidden"],
  ]);
  expect(drawn.root.textContent!.match(/Hidden/g)).toHaveLength(4);

  // Its hint shown again, the question is no longer wholly hidden: each hidden block says so
  toggle(drawn, (block) => block.getTextContent() === "For example, 27 3 2007");
  expect(cues(drawn).slice(0, 2)).toEqual([
    ["question", "Hidden"],
    ["date", "Hidden"],
  ]);
});

test("every hidden block has a gutter cue, and one without its tag says Hidden to a screen reader (#384)", () => {
  const drawn = canvas([
    { ...birth, visible: true, hint: "For example, 27 3 2007" },
    {
      id: "more",
      type: "content",
      kind: "expandable",
      content: "More",
      config: {
        blocks: [{ id: "more-text", type: "content", kind: "paragraph", content: "Details" }],
      },
    },
    colour,
  ]);

  const { editor } = drawn;

  // The title takes its question, and the show/hide its content
  toggle(drawn, (block) => ["Date of birth", "More"].includes(block.getTextContent()));

  // Each block that is hidden or says so: its kind, its own tag's words, and its description
  const said = () =>
    editor.read(() =>
      $formBlocks().flatMap((block) => {
        const dom = editor.getElementByKey(block.getKey())!;
        const description = dom.getAttribute("aria-description");

        return dom.hasAttribute("data-hidden") || description
          ? [[$blockKind(block), tagOf(dom) && shownText(tagOf(dom)!), description]]
          : [];
      }),
    );

  // The hint and the date input come after the question's tag: each says Hidden as a description, which reading
  // through the question skips, so it is read once. Colour's title, its label hidden alone, says Label not shown, not
  // Hidden (#326)
  expect(said()).toEqual([
    ["question", "Hidden", null],
    ["paragraph", null, "Hidden"],
    ["date", null, "Hidden"],
    ["show-hide", "Hidden", null],
    ["paragraph", "Hidden", null],
    ["question", null, null],
  ]);
  expect(drawn.root.textContent!.match(/Hidden/g)).toHaveLength(3);

  // Every hidden block, tagged or not, first in its group or not, draws a dashed rule in its gutter: a shape, so not a
  // colour alone, and no lighter text
  for (const dom of drawn.root.querySelectorAll<HTMLElement>("[data-hidden]"))
    for (const cue of ["data-hidden:after:border-dashed", "data-hidden:after:content-['']"])
      expect(dom.className).toContain(cue);

  // Shown again, the descriptions go
  toggle(drawn, (block) => ["Date of birth", "More"].includes(block.getTextContent()));
  expect(said()).toEqual([["question", null, null]]);
});

test("an item nested under a hidden item is hidden with it, which that item's tag says (#430)", () => {
  const drawn = canvas([
    {
      id: "needs",
      type: "content",
      kind: "list",
      content: "Bring:",
      config: {
        items: [
          { id: "id-card", content: "ID card", items: [{ id: "copy", content: "A copy" }] },
          { id: "fee", content: "The fee" },
        ],
      },
    },
  ]);

  // Each list line's text, gutter cue, tag and description
  const lines = () =>
    drawn.editor.read(() =>
      $formBlocks()
        .filter((block) =>
          ["Bring:", "ID card", "A copy", "The fee"].includes(block.getTextContent()),
        )
        .map((block) => {
          const dom = drawn.editor.getElementByKey(block.getKey())!;

          return [
            block.getTextContent(),
            dom.hasAttribute("data-hidden"),
            tagOf(dom) ? shownText(tagOf(dom)!) : null,
            dom.getAttribute("aria-description"),
          ];
        }),
    );

  toggle(drawn, (block) => block.getTextContent() === "ID card");
  expect(lines()).toEqual([
    ["Bring:", false, null, null],
    ["ID card", true, "Hidden", null],
    ["A copy", true, null, "Hidden"],
    ["The fee", false, null, null],
  ]);

  // Shown again, so is its nested item
  toggle(drawn, (block) => block.getTextContent() === "ID card");
  expect(lines().filter(([, hidden]) => hidden)).toEqual([]);
});

test("a list placed under a hidden list item isn't hidden with it (#430)", () => {
  const drawn = canvas([
    {
      id: "a",
      type: "content",
      kind: "list",
      content: "",
      config: {
        items: [
          { id: "first", content: "First" },
          { id: "last", content: "Last" },
        ],
      },
    },
    {
      id: "b",
      type: "content",
      kind: "list",
      content: "",
      layout: { under: { block: "a" } },
      config: { items: [{ id: "other", content: "Other" }] },
    },
  ]);

  toggle(drawn, (block) => block.getTextContent() === "Last");

  const other = drawn.editor.read(() =>
    drawn.editor.getElementByKey(
      $formBlocks()
        .find((block) => block.getTextContent() === "Other")!
        .getKey(),
    )!,
  );

  expect(other.hasAttribute("data-hidden")).toBe(false);
  expect(other.getAttribute("aria-description")).toBeNull();
});

test("a canvas tip stays open while pointed at, and Escape hides it until the pointer moves on (#384)", () => {
  const { editor, root } = canvas([email]);
  cleanup.push(dismissTips(editor));

  const trigger = root.querySelector<HTMLElement>("[data-disabled-tag]")!;
  const tip = trigger.querySelector<HTMLElement>(":scope > span")!;
  const point = (at: Element) => at.dispatchEvent(new Event("pointerover", { bubbles: true }));

  const press = (key: string) =>
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));

  const dismissed = () => root.hasAttribute("data-tips-dismissed");

  // Hidden, it stays out of the pointer's way; shown, it takes the pointer, and its after bridges the gap to its
  // trigger, so the pointer can cross onto it
  expect(tip.className).toContain("pointer-events-none invisible");
  expect(tip.className).toContain("group-hover/tip:pointer-events-auto");
  expect(tip.className).toContain("bottom-full mb-2.5 after:top-full");
  expect(tip.className).toContain("after:h-2.5");
  expect(tip.className).toContain("in-data-tips-dismissed:hidden");

  // Escape, wherever the focus is, hides it; other keys don't
  point(trigger);
  press("a");
  expect(dismissed()).toBe(false);
  press("Escape");
  expect(dismissed()).toBe(true);

  // Still on its trigger, or on the tip itself, it stays hidden
  point(tip);
  point(trigger);
  expect(dismissed()).toBe(true);

  // Off it, the next hover shows it again
  point(root.querySelector("p")!);
  expect(dismissed()).toBe(false);

  // Dismissed off any trigger, the next trigger the pointer reaches shows its tip
  press("Escape");
  point(root.querySelector("p")!);
  expect(dismissed()).toBe(true);
  point(trigger);
  expect(dismissed()).toBe(false);

  // Off it through something outside the canvas, such as the block rail, it shows again too
  press("Escape");
  point(trigger);
  expect(dismissed()).toBe(true);
  point(document.body);
  expect(dismissed()).toBe(false);
});

test("the canvas dismisses tips on Escape, even when a menu stops it, and stops listening once unregistered", () => {
  const editor = createHeadlessEditor(govbbFormEditor);
  const root = document.createElement("div");
  root.contentEditable = "true";
  document.body.append(root);
  editor.setRootElement(root);
  const stop = registerBehaviors(editor);
  const menu = document.body.appendChild(document.createElement("div"));
  cleanup.push(() => {
    editor.dispose();
    root.remove();
    menu.remove();
  });
  menu.addEventListener("keydown", (event) => event.stopPropagation());

  const press = () =>
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

  press();
  expect(root.hasAttribute("data-tips-dismissed")).toBe(true);
  stop();
  expect(root.hasAttribute("data-tips-dismissed")).toBe(false);
  press();
  expect(root.hasAttribute("data-tips-dismissed")).toBe(false);
});

/** Colour with a third option, Green. */
const colours = (question: Partial<QuestionBase> = {}): QuestionBase => ({
  ...colour,
  options: [...colour.options!, { id: "green", value: "green", label: "Green" }],
  ...question,
});

test("blocks hidden under a shown title each say Hidden (#326)", () => {
  const drawn = canvas(
    [
      { ...birth, visible: true, hint: "For example, 27 3 2007" },
      colours({ parts: { label: { visible: true } } }),
    ],
    true,
  );

  // Two of three options: the question is still asked
  toggle(
    drawn,
    (block) =>
      ["For example, 27 3 2007", "Red", "Green"].includes(block.getTextContent()) ||
      $blockKind(block) === "date",
  );
  expect(cues(drawn)).toEqual([
    ["paragraph", "Hidden"],
    ["date", "Hidden"],
    ["multiple-choice", "Hidden"],
    ["multiple-choice", "Hidden"],
  ]);
});

test("a choice imported hidden says Hidden once, on its first option (#326)", () => {
  // As the converter imports a question that logic shows: its title shown, every option hidden
  const drawn = canvas([colours({ parts: { label: { visible: true } }, visible: false })], true);

  expect(cues(drawn)).toEqual([
    ["multiple-choice", "Hidden"],
    ["multiple-choice"],
    ["multiple-choice"],
  ]);
});

test("a label-only choice with one option hidden still says Label not shown (#326)", () => {
  const drawn = canvas([colours()], true);

  toggle(drawn, (block) => block.getTextContent() === "Red");
  expect(cues(drawn)).toEqual([
    ["question", "Label not shown"],
    ["multiple-choice", "Hidden"],
  ]);
});

test("a file question with its label hidden says Hidden on its title, as it can't hide a label (#326)", () => {
  const drawn = canvas(
    [
      {
        id: "files",
        type: "question",
        kind: "file",
        key: "files",
        label: "Documents",
        config: { multiple: true },
        parts: { label: { visible: false } },
        validation: [
          { id: "types", type: "fileTypes", value: ["application/pdf"], message: "PDF" },
        ],
      },
    ],
    true,
  );

  expect(cues(drawn)).toEqual([["question", "Hidden"]]);
});

test("an answer without a title, wholly hidden, says Hidden once (#326)", () => {
  const drawn = canvas([{ ...colour, parts: { label: { visible: true } } }]);

  drawn.editor.update(() => $formBlocks().find($isQuestionNode)!.remove(), { discrete: true });
  toggle(drawn, $isOptionNode);
  expect(cues(drawn)).toEqual([["multiple-choice", "Hidden"], ["multiple-choice"]]);
});

test("a question with only its label hidden says Label not shown, once (#326)", () => {
  const drawn = canvas([colour], true);

  expect(cues(drawn)).toEqual([["question", "Label not shown"]]);
  expect(drawn.root.textContent!.match(/Hidden/g)).toBeNull();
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
