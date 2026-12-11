import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { $getRoot } from "lexical";
import { v2 } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { govbbFormCodec, govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { prepareNativeImport } from "../../src/host/native-form-io";
import {
  nativePlacementOrder,
  nativeRoundTripDifference,
  type AnyFormDefinition,
  type ContentBlock,
  type Layout,
} from "../../src/forms/formats/native/schema";
import { $native } from "../../src/forms/formats/native/native-state";
import { $hostOf } from "../../src/forms/canvas/nesting";

/*
 * An element nested under an option, or placed under a block, that the form lists further down the page than right
 * after its host (#281). v1's buildFieldGroups nests it under its host wherever it is listed, and the recipe converter
 * keeps v1's order: on sports-training, `institution-name` sits between `employment-status` and
 * `employment-other-details`, which is nested under an option of `employment-status`. The canvas shows it under its
 * option and writes it right after it, which places every element the same.
 */

const worked = (): v2.FormDefinition =>
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../packages/form-types/src/v2/fixtures/apply-for-offensive-matter-licence.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );

const PERSON = 2;

const ids = (
  form: { steps: readonly { elements: readonly (v2.Element | object)[] }[] },
  page = PERSON,
) =>
  // SAFETY: every element a page holds is a v2 element or ref, which effectiveId names.
  form.steps[page]!.elements.map((element) => v2.effectiveId(element as v2.Element));

/** The worked example with `person-last-name` listed between `person-same-address` and the address it reveals. */
function nonAdjacent(): v2.FormDefinition {
  const form = worked(),
    elements = form.steps[PERSON]!.elements,
    [last] = elements.splice(2, 1);

  elements.splice(3, 0, last!);

  return form;
}

function open(form: v2.FormDefinition) {
  const imported = formSchemaToLexical(form, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  return createHeadlessEditor(govbbFormEditor, imported.state);
}

test("the fixture lists the address after an unrelated question", () => {
  const form = nonAdjacent();

  expect(ids(form)).toEqual([
    "person-first-name",
    "person-middle-name",
    "person-same-address",
    "person-last-name",
    "person-address-line-1",
    "person-address-line-2",
    "person-parish",
  ]);
  expect(v2.validateDefinition(form, REGISTRY_COMPONENTS_V2)).toEqual([]);
});

test("an option's question listed further down imports, shows under its option, and exports with the same placement", () => {
  const form = nonAdjacent(),
    editor = open(form);

  try {
    editor.read(() => {
      const lines = $getRoot().getChildren(),
        line1 = lines.find((node) => $native(node).question?.id === "person-address-line-1")!,
        host = $hostOf(line1)!;

      expect($native(host).question?.id).toBe("person-same-address");
      expect($native(host).option?.id).toBe("no");
    });

    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

    expect(exported.diagnostics).toEqual([]);
    // The address right after what it sits under, the unrelated question after it: the same placement
    expect(ids(exported.schema!)).toEqual([
      "person-first-name",
      "person-middle-name",
      "person-same-address",
      "person-address-line-1",
      "person-address-line-2",
      "person-parish",
      "person-last-name",
    ]);

    const byId = (definition: { steps: readonly { elements: readonly object[] }[] }) =>
      new Map(
        definition.steps
          .flatMap(({ elements }) => elements)
          .map((element) => [
            // SAFETY: every element a page holds is a v2 element or ref, which effectiveId names.
            v2.effectiveId(element as v2.Element),
            element,
          ]),
      );

    expect(byId(exported.schema!)).toEqual(byId(form));
    expect(exported.schema!.logic).toEqual(form.logic);
    expect(nativeRoundTripDifference(form, exported.schema!)).toBeUndefined();
  } finally {
    editor.dispose();
  }
});

test("it survives the canvas's Markdown", () => {
  const pending = prepareNativeImport(
    JSON.stringify(nonAdjacent()),
    govbbFormEditor,
    govbbFormCodec,
  );

  expect(pending.diagnostics).toEqual([]);
  expect(pending.status).toBe("ready");
});

test("elements under different options of one question keep their placement", () => {
  const form = worked(),
    elements = form.steps[PERSON]!.elements;

  // Listed after the address, which is under "no", a note under "yes": the canvas writes it before the address
  elements.push({
    id: "same-address-note",
    type: "content",
    kind: "paragraph",
    content: "We will use the address you gave for yourself.",
    layout: { under: { question: "person-same-address", option: "yes" } },
  });
  expect(v2.validateDefinition(form, REGISTRY_COMPONENTS_V2)).toEqual([]);

  const editor = open(form);

  try {
    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

    expect(exported.diagnostics).toEqual([]);
    expect(ids(exported.schema!).slice(3)).toEqual([
      "person-same-address",
      "same-address-note",
      "person-address-line-1",
      "person-address-line-2",
      "person-parish",
    ]);
    expect(nativeRoundTripDifference(form, exported.schema!)).toBeUndefined();
  } finally {
    editor.dispose();
  }
});

/** A one-page form holding these elements. */
const page = (...elements: AnyFormDefinition["steps"][number]["elements"]): AnyFormDefinition => ({
  schemaVersion: 2,
  id: "placement",
  title: "Placement",
  mode: "application",
  locale: "en-BB",
  timeZone: "America/Barbados",
  settings: { visibility: "draft", hiddenAnswers: "retain" },
  steps: [{ id: "page", role: "questions", title: "Page", elements }],
});

const text = (id: string, under?: Layout["under"]) => ({
  id,
  type: "question" as const,
  kind: "text",
  label: id,
  ...(under && { layout: { under } }),
});

const choice = (id: string) => ({
  ...text(id),
  kind: "choice",
  options: [
    { id: "a", label: "A", value: "a" },
    { id: "b", label: "B", value: "b" },
  ],
});

const order = (form: AnyFormDefinition) => ids(nativePlacementOrder(form), 0);

test("placement order puts each element right after its host, after the ones before it there", () => {
  expect(
    order(
      page(
        choice("status"),
        text("institution"),
        text("other", { question: "status", option: "b" }),
        text("also", { question: "status", option: "b" }),
        text("nested", { question: "other", option: "a" }),
        text("note", { block: "institution" }),
      ),
    ),
  ).toEqual(["status", "other", "nested", "also", "institution", "note"]);
});

test("placement order keeps each option's elements together, whichever is listed first", () => {
  const listed = (...under: ("a" | "b")[]) =>
    order(
      page(
        choice("status"),
        ...under.map((option, i) => text(`${option}${i}`, { question: "status", option })),
      ),
    );

  expect(listed("b", "a", "b")).toEqual(["status", "a1", "b0", "b2"]);
  expect(listed("a", "b", "b")).toEqual(["status", "a0", "b1", "b2"]);
});

test("placement order leaves a page with no layout as listed", () => {
  const form = page(text("one"), choice("two"), text("three"));

  expect(nativePlacementOrder(form)).toEqual(form);
});

test("placement order tells a different placement apart", () => {
  const before = page(
    choice("status"),
    text("one"),
    text("two", { question: "status", option: "a" }),
  );

  expect(order(before)).not.toEqual(
    order(page(text("one"), choice("status"), text("two", { question: "status", option: "a" }))),
  );
});

test("placement order names a ref by its effective id", () => {
  // A ref with no id is named by its component: an element under it follows it, and the rest don't
  expect(
    order(
      page(
        { type: "question", ref: "components/show-hide" },
        text("one"),
        text("revealed", { block: "show-hide" }),
      ),
    ),
  ).toEqual(["show-hide", "revealed", "one"]);
});

test("placement order keeps an element placed under itself", () => {
  expect(order(page(text("one"), text("loop", { block: "loop" })))).toEqual(["one", "loop"]);
});

test("a round trip that changes an element names it where the imported form lists it", () => {
  const before = page(
    choice("status"),
    text("one"),
    text("two", { question: "status", option: "a" }),
  );

  const after = page(
    choice("status"),
    text("two", { question: "status", option: "b" }),
    text("one"),
  );

  expect(nativeRoundTripDifference(before, after)).toEqual({
    path: ["steps", 0, "elements", 2, "layout", "under", "option"],
    blockId: "two",
  });
  expect(nativeRoundTripDifference(before, { ...before, title: "Other" })).toEqual({
    path: ["title"],
  });
});

/*
 * Logic is judged in element order (v2 logic.ts, "Order"): a rule judged before a question it reads, later on the
 * page, reads the raw answer; judged after it, an answer the question's hiding cleared. So a reorder that keeps every
 * placement can still change what a rule decides, and the canvas refuses it at the rule.
 */
const hideLastName: v2.LogicRule = {
  id: "hide-last-name",
  when: { op: "not", condition: { op: "empty", value: { answer: "person-address-line-1" } } },
  actions: [{ type: "setVisible", targets: ["person-last-name"], value: false }],
};

test("a reorder that moves a rule's target past what it reads, on its page, is refused at the rule", () => {
  const form = nonAdjacent();

  form.logic = [...(form.logic ?? []), hideLastName];
  expect(v2.validateDefinition(form, REGISTRY_COMPONENTS_V2)).toEqual([]);

  const imported = formSchemaToLexical(form, govbbFormEditor);

  expect(imported.status).toBe("blocked");
  expect(imported.diagnostics).toEqual([
    expect.objectContaining({
      code: "native-preservation",
      path: ["logic", form.logic.length - 1],
      blockId: "hide-last-name",
    }),
  ]);
  expect(imported.diagnostics[0]!.message).toContain('changes "person-last-name"');
  expect(imported.diagnostics[0]!.message).toContain('reads "person-address-line-1"');
});

test("the same rule is kept when the form already lists the address right after its host", () => {
  const form = worked();

  form.logic = [...(form.logic ?? []), hideLastName];
  expect(formSchemaToLexical(form, govbbFormEditor).diagnostics).toEqual([]);
});

/** A rule: `target` hidden when `read` is answered. */
const hides = (id: string, target: string, read: v2.Expression): v2.LogicRule => ({
  id,
  when: { op: "not", condition: { op: "empty", value: read } },
  actions: [{ type: "setVisible", targets: [target], value: false }],
});

/** Listed: status, one, then two under status's option a. Exported: status, two, one. */
const moved = (
  logic: v2.LogicRule[],
  calculated?: v2.Calculated[],
  one: AnyFormDefinition["steps"][number]["elements"][number] = text("one"),
) => {
  const form = (...elements: AnyFormDefinition["steps"][number]["elements"]) => ({
    ...page(...elements),
    logic,
    ...(calculated && { calculated }),
  });

  return nativeRoundTripDifference(
    form(choice("status"), one, text("two", { question: "status", option: "a" })),
    form(choice("status"), text("two", { question: "status", option: "a" }), one),
  );
};

test("a rule that reads what the reorder moves past its target is found, through calculated values and setValue", () => {
  expect(moved([hides("direct", "one", { answer: "two" })])).toMatchObject({
    path: ["logic", 0],
    blockId: "direct",
  });
  // A part target sits at its question
  expect(
    moved([
      {
        id: "part",
        when: { op: "not", condition: { op: "empty", value: { answer: "one" } } },
        actions: [
          { type: "setVisible", targets: [{ question: "two", part: "hint" }], value: false },
        ],
      },
    ]),
  ).toMatchObject({ blockId: "part" });
  // Through a calculated value's expression
  expect(
    moved(
      [hides("calculated", "one", { value: "copy" })],
      [{ id: "copy", valueType: "string", expression: { answer: "two" } }],
    ),
  ).toMatchObject({ blockId: "calculated" });
  // Through a calculated value that another one reads
  expect(
    moved(
      [hides("nested-value", "one", { value: "outer" })],
      [
        { id: "outer", valueType: "string", expression: { value: "copy" } },
        { id: "copy", valueType: "string", expression: { answer: "two" } },
      ],
    ),
  ).toMatchObject({ blockId: "nested-value" });
  // Through a setValue rule's condition
  expect(
    moved(
      [
        {
          id: "set",
          when: { op: "not", condition: { op: "empty", value: { answer: "two" } } },
          actions: [{ type: "setValue", target: "flag", value: "yes" }],
        },
        hides("through-set", "one", { value: "flag" }),
      ],
      [{ id: "flag", valueType: "string", expression: "no" }],
    ),
  ).toMatchObject({ blockId: "through-set" });
});

test("a rule that reads whether an option is selected is found", () => {
  // How v1's fieldConditionalOn converts
  expect(
    moved(
      [
        {
          id: "selected",
          when: { op: "selected", question: "one", option: "a" },
          actions: [{ type: "setVisible", targets: ["two"], value: false }],
        },
      ],
      undefined,
      choice("one"),
    ),
  ).toMatchObject({ blockId: "selected" });
});

test("a block held in a hint or an expandable, at any depth, sits where its holder is listed", () => {
  const paragraph = (id: string): Extract<ContentBlock, { kind: "paragraph" }> => ({
    id,
    type: "content",
    kind: "paragraph",
    content: id,
  });

  const expandable = (id: string, ...blocks: ReturnType<typeof paragraph>[]): ContentBlock => ({
    id,
    type: "content",
    kind: "expandable",
    content: id,
    config: { blocks },
  });

  const hinted = {
    ...text("one"),
    hint: [paragraph("hint"), expandable("hint-more", paragraph("deep"))],
  };

  const hidesWhenTwo = (target: string) => [hides(target, target, { answer: "two" })];

  expect(
    moved(hidesWhenTwo("inner"), undefined, expandable("one", paragraph("inner"))),
  ).toMatchObject({ blockId: "inner" });
  expect(moved(hidesWhenTwo("hint"), undefined, hinted)).toMatchObject({ blockId: "hint" });
  expect(moved(hidesWhenTwo("deep"), undefined, hinted)).toMatchObject({ blockId: "deep" });
});

const inner = {
  id: "more-inner",
  type: "content" as const,
  kind: "paragraph" as const,
  content: "Inner",
};

test.each<[string, v2.FormDefinition["steps"][number]["elements"][number]]>([
  [
    "an expandable",
    {
      id: "more",
      type: "content",
      kind: "expandable",
      content: "More",
      config: { blocks: [inner] },
    },
  ],
  [
    "a component ref's overridden hint",
    { type: "question", ref: "components/email", id: "more", overrides: { hint: [inner] } },
  ],
])(
  "a rule that hides a block in %s listed between the address and its host is refused",
  (_, holder) => {
    const form = worked();

    // first, middle and last name, same-address, then the holder, then the address under same-address's "no"
    form.steps[PERSON]!.elements.splice(4, 0, holder);
    form.logic = [
      ...(form.logic ?? []),
      {
        ...hideLastName,
        id: "hide-inner",
        actions: [{ type: "setVisible", targets: ["more-inner"], value: false }],
      },
    ];
    expect(v2.validateDefinition(form, REGISTRY_COMPONENTS_V2)).toEqual([]);
    expect(formSchemaToLexical(form, govbbFormEditor).diagnostics).toEqual([
      expect.objectContaining({ code: "native-preservation", blockId: "hide-inner" }),
    ]);
  },
);

test("a list item a rule changes sits at its list", () => {
  expect(
    moved(
      [
        {
          id: "item",
          when: { op: "not", condition: { op: "empty", value: { answer: "two" } } },
          actions: [
            { type: "setVisible", targets: [{ list: "one", item: "first" }], value: false },
          ],
        },
      ],
      undefined,
      {
        id: "one",
        type: "content",
        kind: "list",
        content: "",
        config: { items: [{ id: "first", content: "First" }] },
      } satisfies ContentBlock,
    ),
  ).toMatchObject({ blockId: "item" });
});

test("a rule whose target and reads keep their order is kept", () => {
  // The host comes before both either way, and a rule that reads its own target can't be reordered
  expect(moved([hides("host", "one", { answer: "status" })])).toBeUndefined();
  expect(moved([hides("host-two", "two", { answer: "status" })])).toBeUndefined();
  expect(moved([hides("itself", "one", { answer: "one" })])).toBeUndefined();
});

test("a rule that reads a question on another page is kept", () => {
  // "one" moves from 1 to 2 on its page; "other" is third on the next page, which logic judges after it either way
  const form = (...elements: AnyFormDefinition["steps"][number]["elements"]) => {
    const two = page(...elements);

    two.steps.push({
      id: "next",
      role: "questions",
      title: "Next",
      elements: [text("a"), text("b"), text("other")],
    });

    return { ...two, logic: [hides("next-page", "one", { answer: "other" })] };
  };

  expect(
    nativeRoundTripDifference(
      form(choice("status"), text("one"), text("two", { question: "status", option: "a" })),
      form(choice("status"), text("two", { question: "status", option: "a" }), text("one")),
    ),
  ).toBeUndefined();
});
