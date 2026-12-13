/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  type TextNode,
} from "lexical";
import { $enter } from "../../src/forms/canvas/structure/structure-editing";
import { $normalizeDepths } from "../../src/forms/canvas/nesting";
import { $createLinkNode, $isLinkNode } from "@lexical/link";
import { v2 } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { lexicalToFormMarkdown } from "../../src/converters/lexical-to-form-markdown";
import { formMarkdownToLexical } from "../../src/converters/form-markdown-to-lexical";
import {
  nativeSemanticEqual,
  remapNativeForm,
  validateFormDefinition,
  type AnyFormDefinition,
} from "../../src/forms/formats/native/schema";
import { $native } from "../../src/forms/formats/native/native-state";
import { $depth, $turnInto } from "../../src/forms/canvas/form-nodes";
import { $setDepth } from "../../src/forms/canvas/block-state";
import { $duplicateQuestion } from "../../src/forms/canvas/structure/structure-blocks";

/*
 * A callout's further paragraphs (`config.blocks`) and a link to the landing site (`{ context: "landingUrl", path }`)
 * (#273). The canvas shows each further paragraph one level under its callout, as it shows an expandable's blocks, and
 * a landing-site link as its path from the site's root, as an author types one.
 */

// A path, not a URL: jsdom's URL, which this file runs with, isn't one node:fs reads
const worked = (): v2.FormDefinition =>
  JSON.parse(
    readFileSync(
      `${import.meta.dirname}/../../../../packages/form-types/src/v2/fixtures/apply-for-offensive-matter-licence.json`,
      "utf8",
    ),
  );

const landing = (path: string, content: string) => ({
  link: { context: "landingUrl" as const, path },
  content,
});

const otherLinks = [
  " or ",
  { link: "https://www.gov.bb/contact", content: "contact us" },
  " or ",
  { link: "mailto:info@gov.bb", content: "email us" },
  " or ",
  { link: "tel:+12465351000", content: "call us" },
  // Paths kept exactly as written, a trailing slash, a query and a fragment included
  " or ",
  landing("/x/", "this section"),
  " or ",
  landing("/q?x=1#a", "search"),
];

/**
 * The worked example with a warning of three paragraphs on the vehicle page, a rule that shows its third, an inset
 * of two revealed under an option, and a paragraph with a link of each kind.
 */
function withCallouts(): v2.FormDefinition {
  const form = worked(),
    vehicles = form.steps[5]!.elements,
    person = form.steps[2]!.elements;

  vehicles.push(
    {
      id: "renewal-warning",
      type: "content",
      kind: "callout",
      content: "Bring your old licence.",
      config: {
        tone: "warning",
        blocks: [
          {
            id: "renewal-warning-2",
            type: "content",
            kind: "paragraph",
            content: ["See ", landing("/business-trade/renew", "how to renew"), "."],
          },
          {
            id: "renewal-warning-3",
            type: "content",
            kind: "paragraph",
            content: [{ text: "It must be signed.", marks: ["bold"] }],
            visible: false,
          },
        ],
      },
    },
    {
      id: "links",
      type: "content",
      kind: "paragraph",
      content: [landing("/", "GOV.BB"), ...otherLinks],
    },
  );

  person.splice(
    person.findIndex((e) => v2.effectiveId(e) === "person-address-line-1"),
    0,
    {
      id: "address-note",
      type: "content",
      kind: "callout",
      content: "We post the licence here.",
      layout: { under: { question: "person-same-address", option: "no" } },
      config: {
        blocks: [
          {
            id: "address-note-2",
            type: "content",
            kind: "paragraph",
            content: "Use a postal address.",
          },
        ],
      },
    },
  );

  form.logic!.push({
    id: "show-renewal-signature",
    scope: "vehicle-details",
    when: { op: "eq", left: { answer: "application-type" }, right: "renew" },
    actions: [{ type: "setVisible", targets: ["renewal-warning-3"], value: true }],
  });

  return form;
}

const open = (form: v2.FormDefinition) => {
  const imported = formSchemaToLexical(form, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  return createHeadlessEditor(govbbFormEditor, imported.state);
};

const save = (editor: ReturnType<typeof open>) =>
  lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

const element = (form: { steps: readonly { elements: readonly object[] }[] } | null, id: string) =>
  form!.steps.flatMap(({ elements }) => elements).find((e) => "id" in e && e.id === id);

const content = (id: string) =>
  $getRoot()
    .getChildren()
    .find((node) => $native(node).content?.id === id)!;

/** Export the form after a change made as the canvas would. */
function edited(change: () => void, form = withCallouts()) {
  const editor = open(form);

  try {
    editor.update(change, { discrete: true });

    return save(editor);
  } finally {
    editor.dispose();
  }
}

test("a callout's further paragraphs and landing-site links import, and export as they came in (#273)", () => {
  const form = withCallouts(),
    editor = open(form);

  expect(v2.validateDefinition(form, REGISTRY_COMPONENTS_V2)).toEqual([]);

  try {
    const exported = save(editor);

    expect(exported.diagnostics).toEqual([]);
    expect(nativeSemanticEqual(exported.schema, form)).toBe(true);

    for (const id of ["renewal-warning", "links", "address-note"])
      expect(element(exported.schema, id)).toEqual(element(form, id));
    expect(exported.schema!.logic).toEqual(form.logic);
    expect(exported.schema!.steps.map((step) => step.elements.map(v2.effectiveId))).toEqual(
      form.steps.map((step) => step.elements.map(v2.effectiveId)),
    );
  } finally {
    editor.dispose();
  }
});

test("each further paragraph shows one level under its callout, and a landing-site link as its path (#273)", () => {
  const editor = open(withCallouts());

  try {
    editor.read(() => {
      const warning = content("renewal-warning");

      for (const id of ["renewal-warning-2", "renewal-warning-3"])
        expect($depth(content(id))).toBe($depth(warning) + 1);
      expect(content("renewal-warning-2").getPreviousSibling()!.is(warning)).toBe(true);
      expect(
        content("renewal-warning-3").getPreviousSibling()!.is(content("renewal-warning-2")),
      ).toBe(true);
      expect($depth(content("address-note-2"))).toBe($depth(content("address-note")) + 1);

      const links = $getRoot()
        .getAllTextNodes()
        .map((text) => text.getParent())
        .filter($isLinkNode)
        .map((link) => link.getURL());

      expect(links).toEqual(
        expect.arrayContaining([
          "/business-trade/renew",
          "/",
          "https://www.gov.bb/contact",
          "mailto:info@gov.bb",
          "tel:+12465351000",
        ]),
      );
    });
  } finally {
    editor.dispose();
  }
});

test("a further paragraph's edited words export in its callout, with its id (#273)", () => {
  const exported = edited(() => {
    const second = content("renewal-warning-2");

    if ($isElementNode(second)) second.clear().append($createTextNode("Renew online."));
  });

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "renewal-warning")).toMatchObject({
    config: {
      tone: "warning",
      blocks: [
        { id: "renewal-warning-2", content: "Renew online." },
        { id: "renewal-warning-3", visible: false },
      ],
    },
  });
  expect(element(exported.schema, "renewal-warning-2")).toBeUndefined();
});

test("a duplicated callout copies its further paragraphs with new ids, and rules keep the originals (#273)", () => {
  const exported = edited(() => $duplicateQuestion(content("renewal-warning")));

  expect(exported.diagnostics).toEqual([]);

  const callouts = exported.schema!.steps[5]!.elements.filter(
    (e): e is v2.ContentBlock => e.type === "content" && e.kind === "callout",
  );

  expect(callouts).toHaveLength(2);
  const [original, copy] = callouts;

  expect(original).toEqual(element(withCallouts(), "renewal-warning"));
  expect(copy).toMatchObject({
    content: "Bring your old licence.",
    config: {
      tone: "warning",
      blocks: [
        {
          kind: "paragraph",
          content: ["See ", landing("/business-trade/renew", "how to renew"), "."],
        },
        { kind: "paragraph", content: [{ text: "It must be signed.", marks: ["bold"] }] },
      ],
    },
  });

  const ids = (block: v2.ContentBlock) => [
    block.id,
    ...(block.kind === "callout" ? (block.config?.blocks ?? []).map(({ id }) => id) : []),
  ];

  expect(ids(copy!).filter((id) => ids(original!).includes(id))).toEqual([]);
  expect(exported.schema!.logic).toEqual(withCallouts().logic);
});

test("a callout whose further paragraphs are all deleted exports without them (#273)", () => {
  const exported = edited(() => content("address-note-2").remove());

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "address-note")).toEqual({
    id: "address-note",
    type: "content",
    kind: "callout",
    content: "We post the licence here.",
    layout: { under: { question: "person-same-address", option: "no" } },
    config: {},
  });
});

test("a line the author adds after a further paragraph is placed under the callout, as under an expandable (#273)", () => {
  const exported = edited(() => {
    const last = content("address-note-2");

    last.insertAfter($setDepth($createParagraphNode().append($createTextNode("Or")), $depth(last)));
  });

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "address-note")).toEqual(element(withCallouts(), "address-note"));
  expect(exported.schema!.steps[2]!.elements).toContainEqual({
    id: "paragraph",
    type: "content",
    kind: "paragraph",
    content: "Or",
    layout: { under: { block: "address-note" } },
  });
});

/** The worked example with an expandable of two blocks as well, on the same page as the warning. */
function withExpandable() {
  const form = withCallouts();

  form.steps[5]!.elements.push({
    id: "more",
    type: "content",
    kind: "expandable",
    content: "More about renewals",
    config: {
      blocks: [
        { id: "more-1", type: "content", kind: "paragraph", content: "First." },
        { id: "more-2", type: "content", kind: "paragraph", content: "Second." },
      ],
    },
  });

  return form;
}

/** Enter as the canvas runs it: the canvas's own, else Lexical's split at the caret, then depths settle. */
const enter = (place: () => void, typed?: string) => () => {
  place();
  const selection = $getSelection();

  if (!$enter() && $isRangeSelection(selection)) selection.insertParagraph();
  $normalizeDepths($getRoot());

  if (typed) $getSelection()!.insertText(typed);
};

/** The words of each block a callout or an expandable holds, in order. */
const heldWords = (form: AnyFormDefinition | null, id: string) =>
  // SAFETY: every form here passed validateFormDefinition, so the content blocks are the contract's
  (form as v2.FormDefinition).steps.flatMap(({ elements }) =>
    elements.flatMap((e) =>
      e.id === id && e.type === "content" && (e.kind === "callout" || e.kind === "expandable")
        ? (e.config?.blocks ?? []).map((block) => JSON.stringify(block.content))
        : [],
    ),
  );

/** The blocks placed under another: a line the canvas failed to hold would be one more. */
const placedIds = (form: AnyFormDefinition | null) =>
  form!.steps.flatMap(({ elements }) =>
    elements.flatMap((e) => ("layout" in e && e.layout ? [e.id] : [])),
  );

/** The kind of each block a callout or an expandable holds, in order. */
const heldKinds = (form: AnyFormDefinition | null, id: string) =>
  // SAFETY: every form here passed validateFormDefinition, so the content blocks are the contract's
  (form as v2.FormDefinition).steps[5]!.elements.flatMap((e) =>
    e.id === id && e.type === "content" && (e.kind === "callout" || e.kind === "expandable")
      ? (e.config?.blocks ?? []).map((block) => block.kind)
      : [],
  );

test.each([
  ["a line", "callout", "renewal-warning", "renewal-warning-2", 1, undefined, "paragraph"],
  ["a line", "expandable", "more", "more-1", 1, undefined, "paragraph"],
  ["two lines", "callout", "renewal-warning", "renewal-warning-2", 2, undefined, "paragraph"],
  ["two lines", "expandable", "more", "more-1", 2, undefined, "paragraph"],
  ["a heading", "expandable", "more", "more-1", 1, "h2", "heading"],
  ["a list", "expandable", "more", "more-1", 1, "bullet", "list"],
] as const)(
  "%s the author adds between a %s's held blocks is held there, in its place (#273)",
  (_, __, holder, first, lines, turnInto, kind) => {
    const form = withExpandable();

    const exported = edited(() => {
      enter(() => {
        const block = content(first);

        if ($isElementNode(block)) block.selectEnd();
      }, "Typed")();

      if (lines === 2) enter(() => {}, "Typed")();

      if (turnInto) $turnInto(content(first).getNextSibling()!, turnInto);
    }, form);

    expect(exported.diagnostics).toEqual([]);

    const before = heldWords(form, holder);

    expect(heldKinds(exported.schema, holder)).toEqual([
      "paragraph",
      ...Array<string>(lines).fill(kind),
      "paragraph",
    ]);
    expect(heldWords(exported.schema, holder)[0]).toEqual(before[0]);
    expect(heldWords(exported.schema, holder).at(-1)).toEqual(before[1]);

    if (!turnInto)
      expect(heldWords(exported.schema, holder).slice(1, -1)).toEqual(
        Array<string>(lines).fill(JSON.stringify("Typed")),
      );
    expect(placedIds(exported.schema)).toEqual(placedIds(form));
  },
);

test.each([
  ["warning callout", "renewal-warning"],
  ["inset callout", "address-note"],
  ["expandable", "more"],
])(
  "a line the author adds with Enter at the end of a %s's own text is held first (#273)",
  (_, holder) => {
    const form = withExpandable();

    const exported = edited(
      enter(() => {
        const block = content(holder);

        if ($isElementNode(block)) block.selectEnd();
      }, "Typed"),
      form,
    );

    expect(exported.diagnostics).toEqual([]);
    expect(heldWords(exported.schema, holder)).toEqual([
      JSON.stringify("Typed"),
      ...heldWords(form, holder),
    ]);
    expect(placedIds(exported.schema)).toEqual(placedIds(form));
  },
);

test("a line added with Enter at the end of a callout with nothing under it stays on the page (#273)", () => {
  const form = withCallouts();

  form.steps[5]!.elements.push({
    id: "plain-note",
    type: "content",
    kind: "callout",
    content: "Plain.",
  });

  const exported = edited(
    enter(() => {
      const block = content("plain-note");

      if ($isElementNode(block)) block.selectEnd();
    }, "Typed"),
    form,
  );

  expect(exported.diagnostics).toEqual([]);
  expect(exported.schema!.steps[5]!.elements.slice(-2)).toEqual([
    element(form, "plain-note"),
    { id: "paragraph", type: "content", kind: "paragraph", content: "Typed" },
  ]);
});

test.each([
  ["callout", "renewal-warning", "renewal-warning-2", ['"Se"', '["e ",{"link"']],
  ["expandable", "more", "more-1", ['"Fi"', '"rst."']],
])(
  "a %s's held block split with Enter stays held, both halves in its place (#273)",
  (_, holder, first, halves) => {
    const form = withExpandable();

    const exported = edited(
      enter(() => {
        const block = content(first);

        if ($isElementNode(block)) block.getFirstDescendant<TextNode>()!.select(2, 2);
      }),
      form,
    );

    expect(exported.diagnostics).toEqual([]);
    const words = heldWords(exported.schema, holder);

    expect(words).toHaveLength(3);
    expect(words[0]).toBe(halves[0]);
    expect(words[1]!.startsWith(halves[1]!)).toBe(true);
    expect(words[2]).toEqual(heldWords(form, holder)[1]);
    expect(placedIds(exported.schema)).toEqual(placedIds(form));
  },
);

test.each([
  ["renewal-warning-2", "h2", "Inset and warning text hold only paragraphs. Move this heading"],
  ["renewal-warning-2", "bullet", "Inset and warning text hold only paragraphs. Move this list"],
  [
    "renewal-warning-2",
    "warning",
    "Inset and warning text hold only paragraphs. Move this inset or warning text",
  ],
  [
    "renewal-warning-2",
    "show-hide",
    "Inset and warning text hold only paragraphs. Move this details block",
  ],
  [
    "renewal-warning-2",
    "question",
    "Inset and warning text hold only paragraphs. Move this question",
  ],
  ["more-1", "show-hide", "Details can't hold another details block. Move it below"],
  ["more-1", "question", "Details can't hold this question. Move it below"],
])(
  "a block between %s and the next held block, turned into a %s it can't hold, is refused by name (#273)",
  (first, turnInto, message) => {
    const exported = edited(() => {
      enter(() => {
        const block = content(first);

        if ($isElementNode(block)) block.selectEnd();
      }, "Typed")();
      $turnInto(content(first).getNextSibling()!, turnInto);
    }, withExpandable());

    expect(exported.schema).toBeNull();
    // Named, and at the block the author moves
    expect(exported.diagnostics).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining(message),
        blockId: expect.stringMatching(/./),
      }),
    );
  },
);

test("a question dragged between a callout's further paragraphs is refused by name (#273)", () => {
  const exported = edited(() => {
    const third = content("renewal-warning-3"),
      depth = $depth(third);

    $getRoot()
      .getChildren()
      .filter(
        (node) =>
          $native(node).owner === "vehicle-registration-number" ||
          $native(node).question?.id === "vehicle-registration-number",
      )
      .forEach((node) => third.insertBefore($setDepth(node, depth)));
  });

  expect(exported.diagnostics).toContainEqual(
    expect.objectContaining({
      message:
        "Inset and warning text hold only paragraphs. Move this question below the last paragraph.",
      blockId: "vehicle-registration-number",
    }),
  );
});

test("a line one level under a further paragraph isn't held, and is refused by name as under it (#273, #340)", () => {
  const exported = edited(() => {
    const second = content("renewal-warning-2");

    second.insertAfter(
      $setDepth($createParagraphNode().append($createTextNode("Deeper")), $depth(second) + 1),
    );
  });

  expect(exported.diagnostics).toEqual([
    expect.objectContaining({
      message:
        "Inset and warning text can't hold a block under one of its paragraphs. Undo your change.",
    }),
  ]);
});

test("a heading after a callout's last further paragraph is placed under the callout, as before (#273)", () => {
  const exported = edited(() => {
    enter(() => {
      const block = content("renewal-warning-3");

      if ($isElementNode(block)) block.selectEnd();
    }, "Typed")();
    $turnInto(content("renewal-warning-3").getNextSibling()!, "h2");
  });

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "renewal-warning")).toEqual(
    element(withCallouts(), "renewal-warning"),
  );
});

test("a callout's further paragraphs and landing-site links survive the canvas's Markdown (#273)", () => {
  const editor = open(withCallouts());

  try {
    const restored = formMarkdownToLexical(
      lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor),
      govbbFormEditor,
    );

    expect(restored.diagnostics.filter(({ severity }) => severity === "fatal")).toEqual([]);
    const reloaded = createHeadlessEditor(govbbFormEditor, restored.state!);

    try {
      const exported = save(reloaded);

      expect(exported.diagnostics).toEqual([]);
      expect(nativeSemanticEqual(exported.schema, withCallouts())).toBe(true);
    } finally {
      reloaded.dispose();
    }
  } finally {
    editor.dispose();
  }
});

test("a callout with an empty list of further paragraphs exports it as it came in (#273)", () => {
  const form = withCallouts();

  form.steps[5]!.elements.push({
    id: "empty-note",
    type: "content",
    kind: "callout",
    content: "Nothing more.",
    config: { blocks: [] },
  });
  const editor = open(form);

  try {
    expect(element(save(editor).schema, "empty-note")).toEqual(element(form, "empty-note"));
  } finally {
    editor.dispose();
  }
});

test.each(["//www.gov.bb", "/\\www.gov.bb", "/my page"])(
  "a link to %s is not read as a landing-site link, and export refuses it (#273)",
  (url) => {
    const exported = edited(() => {
      const links = content("links");

      if ($isElementNode(links))
        links.append($createLinkNode(url).append($createTextNode("GOV.BB")));
    });

    expect(exported.schema).toBeNull();
    expect(exported.diagnostics).not.toEqual([]);
    expect(exported.diagnostics.map(({ path }) => path?.at(-1))).toEqual(["link"]);
  },
);

test("a link the author gives a path from the site's root exports as a landing-site link (#273)", () => {
  const exported = edited(() => {
    const paragraph = $createParagraphNode(),
      link = $createLinkNode("/business-trade");

    link.append($createTextNode("Business and trade"));
    content("links").insertAfter(paragraph.append(link));
  });

  expect(exported.diagnostics).toEqual([]);
  const added = exported.schema!.steps[5]!.elements.at(-1);

  expect(added).toMatchObject({
    type: "content",
    kind: "paragraph",
    content: [landing("/business-trade", "Business and trade")],
  });
});

test("an imported landing-site link given a full address exports as that address (#273)", () => {
  const exported = edited(() => {
    for (const node of $getRoot().getAllTextNodes()) {
      const link = node.getParent();

      if ($isLinkNode(link) && link.getURL() === "/") link.setURL("https://www.gov.bb");
    }
  });

  expect(exported.diagnostics).toEqual([]);
  expect(element(exported.schema, "links")).toEqual({
    ...element(withCallouts(), "links"),
    content: [{ link: "https://www.gov.bb", content: "GOV.BB" }, ...otherLinks],
  });
});

test("a block placed under a callout's further paragraph is refused, as under an expandable's block (#273)", () => {
  const form = withCallouts();

  form.steps[5]!.elements.push({
    id: "under-paragraph",
    type: "content",
    kind: "paragraph",
    content: "Under the further paragraph.",
    layout: { under: { block: "renewal-warning-2" } },
  });

  expect(validateFormDefinition(form).diagnostics.map(({ code }) => code)).toContain(
    "layout-order",
  );
});

test("renaming blocks renames a callout's further paragraph and the answers it shows (#273)", () => {
  const form = withCallouts();

  const held = form.steps[5]!.elements.flatMap((e) =>
    e.type === "content" && e.kind === "callout" ? (e.config?.blocks ?? []) : [],
  );

  held[0]!.content = ["For ", { answer: "application-type", format: { type: "choice-label" } }];

  const mapped = remapNativeForm(form, {
    blocks: new Map([
      ["renewal-warning-2", "renewal-note"],
      ["application-type", "application-kind"],
    ]),
  });

  expect(element(mapped, "renewal-warning")).toMatchObject({
    config: {
      blocks: [
        {
          id: "renewal-note",
          content: ["For ", { answer: "application-kind", format: { type: "choice-label" } }],
        },
        { id: "renewal-warning-3" },
      ],
    },
  });
});
