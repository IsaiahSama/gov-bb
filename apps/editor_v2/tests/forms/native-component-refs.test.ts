import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { $createTextNode, $getRoot, $isElementNode, UNDO_COMMAND, type LexicalNode } from "lexical";
import { v2 } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { registerEditorHistory } from "../../src/editor/core/history";
import { govbbFormCodec, govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { lexicalToFormMarkdown } from "../../src/converters/lexical-to-form-markdown";
import { formMarkdownToLexical } from "../../src/converters/form-markdown-to-lexical";
import { prepareNativeImport } from "../../src/host/native-form-io";
import { $native, type NativeNodeData } from "../../src/forms/formats/native/native-state";
import { $deepCopy, $setSettings, $updateSettings } from "../../src/forms/canvas/form-nodes";
import { $remapCopies } from "../../src/forms/mentions/mention-editor";
import { $renameNativeIds } from "../../src/forms/formats/native/native-copy";
import {
  $duplicateBlocks,
  $duplicateQuestion,
} from "../../src/forms/canvas/structure/structure-blocks";

/*
 * Component refs in the canvas (#74). The #88 worked example places 18 refs with overrides. The canvas shows each as
 * the question it places, and export writes the ref back with the overrides the question needs, never the copy.
 */

/** The worked example. */
const form = (): v2.FormDefinition =>
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../packages/form-types/src/v2/fixtures/apply-for-offensive-matter-licence.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );

const refs = (definition: { steps: readonly { elements: readonly object[] }[] } | null) =>
  definition!.steps.flatMap(({ elements }) => elements).filter((element) => "ref" in element);

/** The ref with this id. */
const refOf = (definition: Parameters<typeof refs>[0], id: string) =>
  // SAFETY: every ref in the worked example has an explicit id (#88).
  refs(definition).find((element) => "id" in element && element.id === id) as v2.ComponentRef;

function imported(definition: v2.FormDefinition = form()) {
  const result = formSchemaToLexical(definition, govbbFormEditor);

  if (result.status !== "ready") throw Error(JSON.stringify(result.diagnostics));

  return createHeadlessEditor(govbbFormEditor, result.state);
}

/** Import the worked example, change the question with this id as the canvas would, and export it. */
function edited(id: string, change: (node: LexicalNode, native: NativeNodeData) => void) {
  const editor = imported();

  try {
    editor.update(
      () => {
        for (const node of $getRoot().getChildren())
          if ($native(node).owner === id) change(node, $native(node));
      },
      { discrete: true },
    );

    return lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
  } finally {
    editor.dispose();
  }
}

const text = (value: string) => (node: LexicalNode) => {
  if ($isElementNode(node)) node.clear().append($createTextNode(value));
};

test("the worked example's refs import, show the questions they place, and export as the same refs and overrides", () => {
  const editor = imported();

  try {
    editor.read(() => {
      const label = $getRoot()
        .getChildren()
        .find((node) => $native(node).owner === "applicant-middle-name");

      // The component's label, as the ref's override changes it
      expect(label?.getTextContent()).toBe("Middle name or names");
    });

    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

    expect(exported.diagnostics).toEqual([]);
    expect(refs(exported.schema)).toHaveLength(18);
    expect(refs(exported.schema)).toEqual(refs(form()));
    expect(exported.schema).toEqual(form());
    expect(v2.validateDefinition(exported.schema, REGISTRY_COMPONENTS_V2)).toEqual([]);
  } finally {
    editor.dispose();
  }
});

test("logic that shows a ref question stays form logic, and its override carries none", () => {
  const exported = edited("person-address-line-1", () => {});

  expect(exported.schema!.logic).toEqual(form().logic);
  expect(JSON.stringify(exported.schema!.logic)).toContain("person-address-line-1");
  expect(refOf(exported.schema, "person-address-line-1")).toEqual(
    refOf(form(), "person-address-line-1"),
  );
});

test("changing a ref question's label writes only that override", () => {
  const exported = edited("applicant-first-name", (node, native) => {
    if (native.part === "label") text("Given name")(node);
  });

  expect(exported.diagnostics).toEqual([]);
  expect(refOf(exported.schema, "applicant-first-name").overrides).toEqual({
    required: { value: true, message: "Enter your first name." },
    label: "Given name",
  });
});

test("changing a ref question's hint writes only that override", () => {
  const exported = edited("applicant-middle-name", (node, native) => {
    if (native.part === "hint") text("List every middle name.")(node);
  });

  expect(exported.diagnostics).toEqual([]);
  expect(refOf(exported.schema, "applicant-middle-name").overrides).toEqual({
    label: "Middle name or names",
    hint: "List every middle name.",
  });
});

test("changing a ref question's required message keeps the value written beside it", () => {
  const exported = edited("applicant-first-name", (node, native) => {
    if (native.part === "input")
      $updateSettings(node, { errors: { required: "Tell us your first name" } });
  });

  expect(exported.diagnostics).toEqual([]);
  expect(refOf(exported.schema, "applicant-first-name").overrides).toEqual({
    required: { value: true, message: "Tell us your first name" },
  });
});

test("changing one validation rule patches only that rule, by its id", () => {
  const exported = edited("applicant-last-name", (node, native) => {
    if (native.part === "input")
      $updateSettings(node, {
        minCharacters: 3,
        errors: { minLength: "Last name must be at least 3 characters" },
      });
  });

  expect(exported.diagnostics).toEqual([]);
  expect(refOf(exported.schema, "applicant-last-name").overrides).toEqual({
    required: { value: true, message: "Enter your last name." },
    validation: {
      minLength: { value: 3, message: "Last name must be at least 3 characters" },
    },
  });
});

test("removing an inherited validation rule writes null for its id", () => {
  const exported = edited("applicant-last-name", (node, native) => {
    if (native.part === "input") $updateSettings(node, { hasMinCharacters: false });
  });

  expect(exported.diagnostics).toEqual([]);
  expect(refOf(exported.schema, "applicant-last-name").overrides).toEqual({
    required: { value: true, message: "Enter your last name." },
    validation: { minLength: null },
  });
  // The component's other rule stays inherited
  expect(
    v2.applyOverrides(
      REGISTRY_COMPONENTS_V2["components/last-name"]!,
      refOf(exported.schema, "applicant-last-name"),
    ),
  ).toMatchObject({ validation: [{ id: "pattern" }] });
});

test("an edit that matches the component removes its override", () => {
  const exported = edited("applicant-middle-name", (node, native) => {
    if (native.part === "label") text("Middle name")(node);
  });

  expect(exported.diagnostics).toEqual([]);
  expect(refOf(exported.schema, "applicant-middle-name").overrides).toEqual({
    hint: "Enter all middle names in order.",
  });
});

test("an edit back to the component removes an override the canvas added", () => {
  const exported = edited("applicant-first-name", (node, native) => {
    if (native.part === "label") {
      text("Given name")(node);
      text("First name")(node);
    }
  });

  expect(refOf(exported.schema, "applicant-first-name").overrides).toEqual({
    required: { value: true, message: "Enter your first name." },
  });
});

test("undoing an edit removes the override it added", async () => {
  const editor = imported(),
    stopHistory = registerEditorHistory(editor);

  try {
    editor.update(
      () => {
        for (const node of $getRoot().getChildren())
          if ($native(node).owner === "applicant-first-name" && $native(node).part === "label")
            text("Given name")(node);
      },
      { discrete: true },
    );
    expect(
      refOf(
        lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor).schema,
        "applicant-first-name",
      ).overrides,
    ).toHaveProperty("label", "Given name");

    editor.dispatchCommand(UNDO_COMMAND, undefined);
    await Promise.resolve();

    expect(
      refOf(
        lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor).schema,
        "applicant-first-name",
      ).overrides,
    ).toEqual({ required: { value: true, message: "Enter your first name." } });
  } finally {
    stopHistory();
    editor.dispose();
  }
});

test("removing a component's own hint, which no override can say, blocks export at the question", () => {
  const exported = edited("applicant-telephone", (node, native) => {
    if (native.part === "hint") node.remove();
  });

  expect(exported.status).toBe("blocked");
  expect(exported.diagnostics).toContainEqual(
    expect.objectContaining({ code: "native-binding", blockId: "applicant-telephone" }),
  );
});

test("an unknown ref blocks import where it is, and keeps the original JSON", () => {
  const definition = form();
  Object.assign(refOf(definition, "applicant-first-name"), { ref: "components/given-name" });

  const result = formSchemaToLexical(definition, govbbFormEditor);

  expect(result.status).toBe("blocked");
  expect(result.diagnostics).toEqual([
    expect.objectContaining({
      code: "unknown-component",
      path: ["steps", 1, "elements", 0, "ref"],
    }),
  ]);
  expect(result.status === "blocked" && result.recovery.original).toBe(definition);
  // The JSON dialog refuses it too
  expect(
    prepareNativeImport(JSON.stringify(definition), govbbFormEditor, govbbFormCodec).status,
  ).toBe("blocked");
});

test("a rule added to a ref exports with a worded message, never a blank one", () => {
  const exported = edited("applicant-first-name", (node, native) => {
    if (native.part === "input")
      $updateSettings(node, { hasMaxCharacters: true, maxCharacters: 40 });
  });

  expect(exported.diagnostics).toEqual([]);
  // The canvas names a rule it adds
  expect(
    Object.values(refOf(exported.schema, "applicant-first-name").overrides?.validation ?? {}),
  ).toEqual([{ type: "maxLength", value: 40, message: expect.stringMatching(/\S/) }]);
});

test("a cleared required message on a ref exports worded, never blank", () => {
  const exported = edited("applicant-first-name", (node, native) => {
    if (native.part === "input") $updateSettings(node, { errors: { required: "" } });
  });

  expect(exported.diagnostics).toEqual([]);
  expect(
    v2.applyOverrides(
      REGISTRY_COMPONENTS_V2["components/first-name"]!,
      refOf(exported.schema, "applicant-first-name"),
    ),
  ).toMatchObject({ required: { value: true, message: expect.stringMatching(/\S/) } });
});

test("a ref that writes its default id or key keeps it", () => {
  const definition = form();

  const added: v2.ComponentRef[] = [
    { type: "question", ref: "components/nationality", id: "nationality" },
    {
      type: "question",
      ref: "components/country",
      id: "country-of-birth",
      key: "country-of-birth",
    },
  ];

  // SAFETY: page 1 asks questions, so it places refs.
  (definition.steps[1]!.elements as v2.Element[]).push(...added);

  const editor = imported(definition);

  try {
    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

    expect(exported.diagnostics).toEqual([]);
    expect(exported.schema).toEqual(definition);
  } finally {
    editor.dispose();
  }
});

test("a Markdown draft naming a component the registry lacks blocks export at the question", () => {
  const editor = imported();
  let markdown: string;

  try {
    markdown = lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor);
  } finally {
    editor.dispose();
  }

  expect(markdown).toContain("components/first-name");

  const parsed = formMarkdownToLexical(
    markdown.replaceAll("components/first-name", "components/given-name"),
    govbbFormEditor,
  );

  const reopened = createHeadlessEditor(govbbFormEditor, parsed.state!);

  try {
    const exported = lexicalToFormSchema(reopened.getEditorState(), govbbFormEditor, reopened);

    expect(exported.status).toBe("blocked");
    expect(exported.diagnostics).toContainEqual(
      expect.objectContaining({ code: "native-binding", blockId: "applicant-first-name" }),
    );
  } finally {
    reopened.dispose();
  }
});

test("a copied ref keeps its component's option ids, and exports the same overrides under its new id", () => {
  const editor = imported();

  try {
    editor.update(
      () => {
        const originals = $getRoot()
          .getChildren()
          .filter((node) => $native(node).owner === "applicant-parish");

        const copies = originals.map($deepCopy);

        originals.at(-1)!.insertAfter(copies[0]!);
        copies.slice(1).forEach((copy, at) => copies[at]!.insertAfter(copy));
        $remapCopies(originals.map((original, at) => [original, copies[at]!]));
      },
      { discrete: true },
    );

    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
    const before = new Set(refs(form()).map((element) => "id" in element && element.id));

    const copied = refs(exported.schema).filter(
      (element) => !before.has("id" in element && element.id),
    );

    expect(exported.diagnostics).toEqual([]);
    expect(copied).toEqual([{ ...refOf(form(), "applicant-parish"), id: expect.any(String) }]);
  } finally {
    editor.dispose();
  }
});

test("a copied ref writes no key that only the original wrote", () => {
  const definition = form();

  refOf(definition, "applicant-email").key = "applicant-email";
  const editor = imported(definition);

  try {
    editor.update(
      () =>
        $duplicateQuestion(
          $getRoot()
            .getChildren()
            .find((node) => $native(node).owner === "applicant-email")!,
        ),
      { discrete: true },
    );

    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

    const emails = refs(exported.schema).filter(
      (element) => "ref" in element && element.ref === "components/email",
    );

    expect(exported.diagnostics).toEqual([]);
    expect(emails).toEqual([
      refOf(definition, "applicant-email"),
      expect.not.objectContaining({ key: expect.anything() }),
    ]);
  } finally {
    editor.dispose();
  }
});

/** The worked example with a ref writing its default id, and one writing its default key, renamed and exported. */
function renamed(from: string, to: string) {
  const definition = form();

  const nationality: v2.ComponentRef = {
    type: "question",
    ref: "components/nationality",
    id: "nationality",
  };

  // SAFETY: page 1 asks questions, so it places refs.
  (definition.steps[1]!.elements as v2.Element[]).push(nationality);
  refOf(definition, "applicant-email").key = "applicant-email";
  const editor = imported(definition);

  try {
    editor.update(() => $renameNativeIds(new Map([[from, to]])), { discrete: true });

    return lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);
  } finally {
    editor.dispose();
  }
}

test("renaming another question keeps the id and key a ref wrote", () => {
  const exported = renamed("business-name", "company-name");

  expect(exported.diagnostics).toEqual([]);
  expect(refOf(exported.schema, "nationality")).toEqual({
    type: "question",
    ref: "components/nationality",
    id: "nationality",
  });
  expect(refOf(exported.schema, "applicant-email")).toHaveProperty("key", "applicant-email");
});

test("renaming a ref moves a written key that matched its id to the new id", () => {
  const exported = renamed("applicant-email", "contact-email");

  expect(exported.diagnostics).toEqual([]);
  expect(refOf(exported.schema, "contact-email")).toHaveProperty("key", "contact-email");
});

test("an edit whose merge isn't a question blocks export at the ref's overrides", () => {
  // Two parishes submitting the same value: each override is valid, the merged question isn't
  const exported = edited("applicant-parish", (node, native) => {
    if (native.option?.id === "st-lucy") $setSettings(node, { optionValue: "christ-church" });
  });

  expect(exported.status).toBe("blocked");
  expect(exported.diagnostics).toContainEqual(
    expect.objectContaining({
      code: "invalid-override",
      path: ["steps", 1, "elements", 8, "overrides"],
    }),
  );
});

test("a duplicated option on the declaration ref is refused in the canvas's words (#242)", () => {
  const editor = imported();

  try {
    editor.update(
      () =>
        $duplicateBlocks([
          $getRoot()
            .getChildren()
            .find(
              (node) => $native(node).owner === "declaration-confirmed" && $native(node).option,
            )!,
        ]),
      { discrete: true },
    );

    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

    expect(exported.status).toBe("blocked");
    expect(exported.diagnostics).toContainEqual(
      expect.objectContaining({
        message: "A declaration has one checkbox. Use Checkboxes for more.",
        blockId: "declaration-confirmed",
      }),
    );
  } finally {
    editor.dispose();
  }
});

/** The parish question's option with this id, changed as the canvas would. */
const parishOption = (id: string, change: (node: LexicalNode) => void) =>
  edited("applicant-parish", (node, native) => {
    if (native.option?.id === id) change(node);
  });

test("relabelling an inherited option patches only it, by its id", () => {
  const exported = parishOption("st-lucy", text("Saint Lucy"));

  expect(exported.diagnostics).toEqual([]);
  expect(refOf(exported.schema, "applicant-parish").overrides?.options).toEqual({
    "st-lucy": { label: "Saint Lucy" },
  });
});

test("removing an inherited option writes null for its id", () => {
  const exported = parishOption("st-lucy", (node) => node.remove());

  expect(exported.diagnostics).toEqual([]);
  expect(refOf(exported.schema, "applicant-parish").overrides?.options).toEqual({
    "st-lucy": null,
  });
});

test("moving an option writes the whole list, since a patch can't move one", () => {
  const exported = parishOption("christ-church", (node) =>
    $getRoot()
      .getChildren()
      .findLast((other) => $native(other).owner === "applicant-parish")!
      .insertAfter(node),
  );

  const list = refOf(exported.schema, "applicant-parish").overrides?.options;

  expect(exported.diagnostics).toEqual([]);
  expect(Array.isArray(list) && list.map(({ id }) => id).at(-1)).toBe("christ-church");
  expect(Array.isArray(list) && list).toHaveLength(11);
});

test("an edited message keeps a restated rule's other fields", () => {
  const definition = form();
  const lastName = refOf(definition, "applicant-last-name");

  lastName.overrides = {
    ...lastName.overrides,
    validation: { minLength: { type: "minLength", value: 2, message: "Too short" } },
  };

  const editor = imported(definition);

  try {
    editor.update(
      () => {
        for (const node of $getRoot().getChildren())
          if ($native(node).owner === "applicant-last-name" && $native(node).part === "input")
            $updateSettings(node, { errors: { minLength: "Last name is too short" } });
      },
      { discrete: true },
    );

    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

    expect(exported.diagnostics).toEqual([]);
    expect(refOf(exported.schema, "applicant-last-name").overrides?.validation).toEqual({
      minLength: { type: "minLength", value: 2, message: "Last name is too short" },
    });
  } finally {
    editor.dispose();
  }
});

test("ref questions round-trip through Markdown", () => {
  const editor = imported();
  let markdown: string;

  try {
    markdown = lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor);
  } finally {
    editor.dispose();
  }

  const parsed = formMarkdownToLexical(markdown, govbbFormEditor);
  expect(parsed.diagnostics.filter((issue) => issue.severity === "fatal")).toEqual([]);

  const reopened = createHeadlessEditor(govbbFormEditor, parsed.state!);

  try {
    const exported = lexicalToFormSchema(reopened.getEditorState(), govbbFormEditor, reopened);

    expect(exported.diagnostics).toEqual([]);
    expect(exported.schema).toEqual(form());
  } finally {
    reopened.dispose();
  }
});
