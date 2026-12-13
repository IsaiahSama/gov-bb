import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { v2 } from "@govtech-bb/form-types";
import { convertRecipe } from "@govtech-bb/recipe-converter";
import { $createTextNode, $getRoot, type ElementNode } from "lexical";
import { expect, test } from "vitest";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import {
  nativePlacementOrder,
  nativeSemanticDifference,
  nativeSemanticEqual,
} from "../../src/forms/formats/native/schema";
import { DraftStore } from "../../src/persistence/draft-store";
import { draftEditorConnection } from "../../src/host/draft-editor";
import {
  applyNativeImport,
  beginNativeImport,
  exportNativeForm,
  prepareNativeImport,
} from "../../src/host/native-form-io";
import { govbbFormCodec, govbbFormEditor } from "../../src/presets/govbb-form";
import {
  $setNativeErrorMessage,
  nativeErrorMessages,
} from "../../src/forms/formats/native/native-field-controls";
import { $native } from "../../src/forms/formats/native/native-state";
import type { AnyFormDefinition } from "../../src/forms/formats/native/schema/types";
import pension from "../fixtures/forms/v2/pension.json";

// A live recipe, as the API serves it today (#268)
const source = readFileSync(
  resolve("../api/src/forms/form-definitions/recipes/request-an-environmental-health-officer.json"),
  "utf8",
);

const recipe = JSON.parse(source);

const open = (source: string) => prepareNativeImport(source, govbbFormEditor, govbbFormCodec);

test("a live v1 recipe opens as its conversion, and exports the converter's v2 definition (#268)", async () => {
  const pending = open(source);

  expect(pending.diagnostics).toEqual([]);
  expect(pending.status).toBe("ready");
  expect(pending.source).toBe(source);
  expect(pending.converted).toEqual({ renames: convertRecipe(recipe).renames });

  const start = formSchemaToLexical(pension, govbbFormEditor);

  if (start.status !== "ready") throw Error(JSON.stringify(start.diagnostics));

  const store = new DraftStore(govbbFormCodec.encode(start.state), govbbFormCodec),
    editor = createHeadlessEditor(govbbFormEditor, store.initial.state),
    disconnect = store.connect(draftEditorConnection(editor));

  try {
    const token = beginNativeImport(store, editor).token!;
    expect(applyNativeImport(pending, token, store, editor).status).toBe("committed");
    await Promise.resolve();

    const exported = JSON.parse(exportNativeForm(store, editor, govbbFormEditor).source!);
    expect(v2.formDefinitionSchema.safeParse(exported).success).toBe(true);
    expect(nativeSemanticEqual(exported, convertRecipe(recipe).definition)).toBe(true);
  } finally {
    disconnect();
    editor.dispose();
  }
});

test("the offensive waste licence recipe opens, with a question under its choice question itself kept (#296)", () => {
  const waste = readFileSync(
      resolve("../api/src/forms/form-definitions/recipes/apply-for-offensive-waste-licence.json"),
      "utf8",
    ),
    converted = convertRecipe(JSON.parse(waste)).definition,
    pending = open(waste);

  expect(pending.diagnostics).toEqual([]);
  expect(pending.status).toBe("ready");

  const editor = createHeadlessEditor(govbbFormEditor, pending.prepared!.state);

  try {
    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor),
      relationship = (form: { steps: readonly { elements: readonly object[] }[] } | null) =>
        form!.steps[2]!.elements.find(
          (e) => "id" in e && e.id === "relationship-to-licence-holder",
        );

    expect(exported.diagnostics).toEqual([]);
    expect(relationship(exported.schema)).toEqual(relationship(converted));
    expect(relationship(converted)).toMatchObject({
      layout: { under: { block: "applying-for-question" } },
    });
    expect(exported.schema!.logic).toEqual(converted.logic);
    expect(nativeSemanticEqual(exported.schema, converted)).toBe(true);
  } finally {
    editor.dispose();
  }
});

test("a recipe the converter refuses keeps the file, and names the construct where it is (#268)", () => {
  const refused = JSON.stringify({ ...recipe, theme: "dark" });
  const pending = open(refused);

  expect(pending.status).toBe("blocked");
  expect(pending.source).toBe(refused);
  expect(pending.prepared).toBeUndefined();
  expect(pending.diagnostics).toEqual([
    {
      code: "unsupported-construct",
      severity: "error",
      message: `The v1 recipe can't be converted yet: it uses "theme"`,
      path: ["theme"],
    },
  ]);
});

test("a recipe whose conversion is invalid is refused, naming where (#268)", () => {
  // A choice question with no options, in the file's own layout, which the import keeps byte for byte
  const invalid = JSON.stringify(
    {
      ...recipe,
      steps: [
        { stepId: "a", title: "A", elements: [{ ref: "components/generic-radio" }] },
        recipe.steps.at(-1),
      ],
      processors: undefined,
      catchmentRouting: undefined,
    },
    null,
    2,
  );

  const pending = open(invalid);

  expect(pending.status).toBe("blocked");
  expect(pending.source).toBe(invalid);
  expect(pending.prepared).toBeUndefined();
  // Its path is in the converted definition, not the file, so the message names it
  expect(pending.diagnostics).toEqual([
    expect.objectContaining({
      code: "invalid-conversion",
      path: [],
      message: expect.stringMatching(
        /^The v1 recipe converts to an invalid form at steps\.0\.elements\.0\.options: /,
      ),
    }),
  ]);
});

test("the school uniform grant's receipt goes to an email question, so the canvas opens it (#295)", () => {
  const uniform = readFileSync(
    resolve("../api/src/forms/form-definitions/recipes/school-uniform-grant-barbados.json"),
    "utf8",
  );

  const pending = open(uniform);

  expect(pending.diagnostics).toEqual([]);
  expect(pending.status).toBe("ready");
});

const recipeFile = (formId: string) =>
  readFileSync(resolve(`../api/src/forms/form-definitions/recipes/${formId}.json`), "utf8");

test.each([
  "national-id-application",
  "project-dawn-application",
  "ydp-performing-arts-registration-2025-2026",
  "youth-cultural-training-registration-2025",
])("%s, with a field id on two steps, opens (#307)", (formId) => {
  const pending = open(recipeFile(formId));

  expect(pending.diagnostics).toEqual([]);
  expect(pending.status).toBe("ready");
});

test.each(["apply-to-the-barbados-youthadvance-corps", "temp-teacher-application-barbados"])(
  "%s, with year rules on a number, opens and exports its conversion (#309)",
  async (formId) => {
    const source = recipeFile(formId);
    const pending = open(source);

    expect(pending.diagnostics).toEqual([]);
    expect(pending.status).toBe("ready");

    const start = formSchemaToLexical(pension, govbbFormEditor);

    if (start.status !== "ready") throw Error(JSON.stringify(start.diagnostics));

    const store = new DraftStore(govbbFormCodec.encode(start.state), govbbFormCodec),
      editor = createHeadlessEditor(govbbFormEditor, store.initial.state),
      disconnect = store.connect(draftEditorConnection(editor));

    try {
      const token = beginNativeImport(store, editor).token!;
      expect(applyNativeImport(pending, token, store, editor).status).toBe("committed");
      await Promise.resolve();

      // youthadvance lists its no-ID notice before the question placed under the other option (#281)
      const exported = JSON.parse(exportNativeForm(store, editor, govbbFormEditor).source!);
      const converted = convertRecipe(JSON.parse(source)).definition;
      expect(
        nativeSemanticEqual(nativePlacementOrder(exported), nativePlacementOrder(converted)),
      ).toBe(true);
    } finally {
      disconnect();
      editor.dispose();
    }
  },
);

test("nhc-rental-application, with a scaled max and a whole-number age, opens and exports what it converts to (#311)", () => {
  const nhc = recipeFile("nhc-rental-application"),
    converted = convertRecipe(JSON.parse(nhc)).definition,
    pending = open(nhc);

  expect(pending.diagnostics).toEqual([]);
  expect(pending.status).toBe("ready");

  const editor = createHeadlessEditor(govbbFormEditor, pending.prepared!.state);

  try {
    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

    expect(exported.diagnostics).toEqual([]);
    expect(nativeSemanticEqual(exported.schema, converted)).toBe(true);
  } finally {
    editor.dispose();
  }
});

test("apply-for-lodging-barracks-licence, with a bound on another page's answer from a repeat, opens and exports what it converts to (#310)", () => {
  const lodging = recipeFile("apply-for-lodging-barracks-licence"),
    converted = convertRecipe(JSON.parse(lodging)).definition,
    pending = open(lodging);

  expect(pending.diagnostics).toEqual([]);
  expect(pending.status).toBe("ready");

  const editor = createHeadlessEditor(govbbFormEditor, pending.prepared!.state);

  try {
    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

    expect(exported.diagnostics).toEqual([]);
    expect(nativeSemanticEqual(exported.schema, converted)).toBe(true);

    // Each room size reads the property's number of rooms with scope "form"
    // SAFETY: a question's validation is a list of rules, each with an id
    const max = (form: { steps: readonly { elements: readonly object[] }[] } | null) =>
      form!.steps
        .flatMap(({ elements }) => elements)
        .flatMap((e) =>
          "id" in e && e.id === "rooms-of-this-size" && "validation" in e
            ? (e.validation as { id: string }[])
            : [],
        )
        .find(({ id }) => id === "max");

    expect(max(exported.schema)).toEqual(max(converted));
    expect(max(converted)).toMatchObject({
      value: { answer: "property-number-of-rooms", scope: "form" },
    });
  } finally {
    editor.dispose();
  }
});

test("driver-licence-renewal, its block's upload now listing its file types, opens and exports what it converts to (#312)", () => {
  const licence = recipeFile("driver-licence-renewal"),
    converted = convertRecipe(JSON.parse(licence)).definition,
    pending = open(licence);

  expect(pending.diagnostics).toEqual([]);
  expect(pending.status).toBe("ready");

  const editor = createHeadlessEditor(govbbFormEditor, pending.prepared!.state);

  try {
    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

    expect(exported.diagnostics).toEqual([]);
    expect(nativeSemanticEqual(exported.schema, converted)).toBe(true);

    // The upload keeps its types through the canvas
    // SAFETY: the documents page holds the block's one upload, a ref with overrides
    const upload = (form: { steps: readonly { elements: readonly object[] }[] } | null) =>
      form!.steps[2]!.elements[0] as { ref: string; overrides: unknown };

    expect(upload(exported.schema)).toEqual(upload(converted));
    expect(upload(converted)).toEqual({
      type: "question",
      ref: "components/upload-document",
      overrides: {
        validation: {
          fileTypes: {
            type: "fileTypes",
            value: ["application/pdf", "image/jpeg", "image/png"],
            message: "The file must be a PDF, JPG or PNG",
          },
        },
      },
    });
  } finally {
    editor.dispose();
  }
});

// The programme's first page holds three pattern rules whose message is empty, as v1 has them: the canvas keeps them
// empty (#346)
test.each([
  "apply-for-national-summer-camp-programme",
  "apply-for-national-summer-camp-programme-tropical-trails-and-tales-science-camp-2026",
])(
  "%s opens, and exports its declaration's bullets above the tick as it converts them (#294)",
  (formId) => {
    const source = recipeFile(formId),
      converted = convertRecipe(JSON.parse(source)).definition,
      pending = open(source);

    expect(pending.diagnostics).toEqual([]);
    expect(pending.status).toBe("ready");

    const editor = createHeadlessEditor(govbbFormEditor, pending.prepared!.state);

    try {
      const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

      expect(exported.diagnostics).toEqual([]);
      expect(
        nativeSemanticEqual(
          exported.schema!.steps.find(({ id }) => id === "declaration"),
          converted.steps.find(({ id }) => id === "declaration"),
        ),
      ).toBe(true);
      expect(
        nativeSemanticEqual(
          nativePlacementOrder(exported.schema!),
          nativePlacementOrder(converted),
        ),
      ).toBe(true);
    } finally {
      editor.dispose();
    }
  },
);

test("a v1 message that is empty stays empty through the canvas, and the menu shows it to type over (#346)", () => {
  const blank = structuredClone(recipe);

  // The expected number of patrons: its required and min messages are empty
  for (const rule of Object.values<{ error: string }>(
    blank.steps[2].elements[12].overrides.validations,
  ))
    rule.error = "";

  const converted = convertRecipe(blank).definition,
    pending = open(JSON.stringify(blank));

  expect(pending.diagnostics).toEqual([]);
  expect(pending.status).toBe("ready");

  const editor = createHeadlessEditor(govbbFormEditor, pending.prepared!.state);

  try {
    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor),
      // SAFETY: the event details page holds the patrons question, which the converter keeps as a question
      patrons = (form: AnyFormDefinition | null) =>
        form!.steps[2]!.elements.find((element) => v2.effectiveId(element) === "num-patrons");

    expect(exported.diagnostics).toEqual([]);
    expect(nativeSemanticEqual(exported.schema, converted)).toBe(true);
    expect(patrons(exported.schema)).toEqual(patrons(converted));
    expect(patrons(converted)).toMatchObject({
      required: { value: true, message: "" },
      validation: [{ type: "minimum", message: "" }],
    });

    const menu = editor.read(() => {
      const question = $getRoot()
        .getChildren()
        .map((node) => $native(node).question)
        .find((question) => question?.id === "num-patrons")!;

      return nativeErrorMessages(question, { kind: "number", label: "Patrons", optionCount: 0 });
    });

    // The author's own, empty, and plain text to type over: not fixed, with a note that says why it is empty
    const kept = {
      message: "",
      pinned: true,
      fixed: undefined,
      note: "Empty, as the opened file has it",
    };

    expect(
      menu.map(({ message, pinned, fixed, note }) => ({ message, pinned, fixed, note })),
    ).toEqual([kept, kept]);
  } finally {
    editor.dispose();
  }
});

/** A recipe opened on the canvas and exported, beside its conversion, each in placement order. */
function roundTrip(source: string) {
  const converted = convertRecipe(JSON.parse(source)).definition,
    pending = open(source);

  expect(pending.diagnostics).toEqual([]);

  const editor = createHeadlessEditor(govbbFormEditor, pending.prepared!.state);

  try {
    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

    expect(exported.diagnostics).toEqual([]);

    return {
      converted,
      equal: nativeSemanticEqual(
        nativePlacementOrder(exported.schema!),
        nativePlacementOrder(converted),
      ),
    };
  } finally {
    editor.dispose();
  }
}

test("a ref's empty v1 messages stay empty through the canvas (#346)", () => {
  const blank = structuredClone(recipe);

  // The vendor list, an upload a ref places: each of its messages is empty
  for (const rule of Object.values<{ error: string }>(
    blank.steps[5].elements[0].overrides.validations,
  ))
    rule.error = "";

  const { converted, equal } = roundTrip(JSON.stringify(blank));

  expect(
    converted.steps[5]!.elements.find((element) => v2.effectiveId(element) === "vendor-list"),
  ).toMatchObject({
    ref: "components/upload-document",
    overrides: { required: { message: "" } },
  });
  expect(equal).toBe(true);
});

test("a recipe's empty messages stay empty when its export is opened again as a v2 file (#359)", () => {
  const blank = structuredClone(recipe);

  // Patrons, an inline question, and the vendor list, a ref: each of their messages is empty
  for (const element of [blank.steps[2].elements[12], blank.steps[5].elements[0]])
    for (const rule of Object.values<{ error: string }>(element.overrides.validations))
      rule.error = "";

  const converted = convertRecipe(blank).definition,
    // SAFETY: each question is found by its id
    asked = (form: AnyFormDefinition, id: string) =>
      form.steps.flatMap(({ elements }) => elements).find((e) => v2.effectiveId(e) === id)!;

  expect(asked(converted, "num-patrons")).toMatchObject({
    required: { value: true, message: "" },
    validation: [{ type: "minimum", message: "" }],
  });
  expect(asked(converted, "vendor-list")).toMatchObject({
    overrides: { required: { message: "" } },
  });

  // The file opened on the canvas and exported, in placement order
  const reopen = (source: string) => {
    const pending = open(source);

    expect(pending.diagnostics).toEqual([]);

    const editor = createHeadlessEditor(govbbFormEditor, pending.prepared!.state);

    try {
      return nativePlacementOrder(
        lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor).schema!,
      );
    } finally {
      editor.dispose();
    }
  };

  // Opened as the recipe, then twice as the v2 file the canvas exported
  const once = reopen(JSON.stringify(blank)),
    twice = reopen(JSON.stringify(once)),
    thrice = reopen(JSON.stringify(twice));

  for (const exported of [once, twice, thrice])
    expect(nativeSemanticEqual(exported, nativePlacementOrder(converted))).toBe(true);
});

test.each(["Enter an answer", "Enter a valid answer"])(
  "a v1 message that is an old placeholder, %j, is kept as written (#346)",
  (placeholder) => {
    const { converted, equal } = roundTrip(
      recipeFile("apply-for-national-summer-camp-programme").replaceAll(
        '"error": ""',
        `"error": ${JSON.stringify(placeholder)}`,
      ),
    );

    expect(JSON.stringify(converted.steps[0])).toContain(JSON.stringify(placeholder));
    expect(equal).toBe(true);
  },
);

test("duties-performed-exam-claim's receipt goes to an email question, so the canvas opens it and exports its conversion (#322)", () => {
  const duties = recipeFile("duties-performed-exam-claim"),
    pending = open(duties);

  expect(pending.diagnostics).toEqual([]);
  expect(pending.status).toBe("ready");

  const editor = createHeadlessEditor(govbbFormEditor, pending.prepared!.state);

  try {
    const exported = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

    expect(exported.diagnostics).toEqual([]);
    expect(nativeSemanticEqual(exported.schema, convertRecipe(JSON.parse(duties)).definition)).toBe(
      true,
    );
  } finally {
    editor.dispose();
  }
});

test("a converted recipe the canvas can't hold shows the canvas's own diagnostic (#268)", () => {
  // The applicant's receipt goes to a text question
  const [email, ...processors] = recipe.processors;

  const pending = open(
    JSON.stringify({
      ...recipe,
      processors: [
        { ...email, config: { ...email.config, recipientField: "event-details.event-name" } },
        ...processors,
      ],
    }),
  );

  expect(pending.status).toBe("blocked");
  expect(pending.converted).toBeDefined();
  // Its place is in the converted definition, which has no `recipientField`, so the message names it
  expect(pending.diagnostics).toEqual([
    expect.objectContaining({
      code: "notification-recipient",
      path: [],
      message:
        "In the converted form at processors.0.config.recipient.answer: Applicant notifications must reference an email question.",
    }),
  ]);
});

test("a v1 recipe the recipe schema refuses is refused where it is (#268)", () => {
  const invalid = JSON.stringify({ ...recipe, title: 7 }, null, 2);
  const pending = open(invalid);

  expect(pending.status).toBe("blocked");
  expect(pending.source).toBe(invalid);
  expect(pending.prepared).toBeUndefined();
  expect(pending.diagnostics).toEqual([
    expect.objectContaining({ code: "invalid-recipe", path: ["title"] }),
  ]);
});

test("a v2 definition opens as itself (#268)", () => {
  const pending = open(JSON.stringify(pension));

  expect(pending.status).toBe("ready");
  expect(pending.converted).toBeUndefined();
});

test("only an object with steps reads as a v1 recipe; anything else gets the v2 import's message (#268)", () => {
  for (const source of ["[]", "{}", "null", '"steps"', "7"]) {
    const pending = open(source);

    expect(pending.converted).toBeUndefined();
    expect(pending.diagnostics).toEqual([
      expect.objectContaining({
        code: "schema-version",
        message:
          "This is not a v2 form definition. Import a JSON file exported from this form builder.",
      }),
    ]);
  }
});

/** A recipe imported onto the canvas as an author would, optionally edited there, then exported. */
async function canvasExport(source: string, edit?: () => void): Promise<AnyFormDefinition> {
  const pending = open(source);

  expect(pending.diagnostics).toEqual([]);
  expect(pending.status).toBe("ready");

  const start = formSchemaToLexical(pension, govbbFormEditor);

  if (start.status !== "ready") throw Error(JSON.stringify(start.diagnostics));

  const store = new DraftStore(govbbFormCodec.encode(start.state), govbbFormCodec),
    editor = createHeadlessEditor(govbbFormEditor, store.initial.state),
    disconnect = store.connect(draftEditorConnection(editor));

  try {
    const token = beginNativeImport(store, editor).token!;
    expect(applyNativeImport(pending, token, store, editor).status).toBe("committed");
    await Promise.resolve();

    if (edit) editor.update(edit, { discrete: true });

    const exported = exportNativeForm(store, editor, govbbFormEditor);

    expect(exported.diagnostics).toEqual([]);

    return JSON.parse(exported.source!);
  } finally {
    disconnect();
    editor.dispose();
  }
}

// The forms live on alpha.gov.bb, from the prod forms API's /form-definitions (#79)
const live = new Set([
  "apply-for-food-business-licence",
  "apply-for-funeral-director-licence",
  "apply-for-funeral-embalmer-licence",
  "apply-for-funeral-establishment-licence",
  "apply-for-hair-salon-licence",
  "apply-for-hairdresser-licence",
  "apply-for-restaurant-licence",
  "apply-for-temporary-restaurant-permit",
  "exit-survey",
  "get-birth-certificate",
  "get-death-certificate",
  "get-marriage-certificate",
  "jobstart-plus-programme",
  "nhc-land-property-application",
  "project-protege-mentor",
  "request-an-environmental-health-officer",
  "sell-goods-services-beach-park",
  "sports-training-programme-form-schema",
]);

// The expected gaps. Each lists a question nested under an option further down its page than right after its host;
// the canvas writes it right after its host, which the owner accepted (#281, decision (a)). Only the order of a page's
// elements differs, so each compares equal in placement order.
const reordered = new Set([
  "apply-for-food-business-licence", // live
  "apply-for-temporary-restaurant-permit", // live
  "sports-training-programme-form-schema", // live
  "apply-for-hotel-licence",
  "apply-for-national-summer-camp-programme",
  "apply-to-the-barbados-youthadvance-corps",
  "mohlm-application-use-state-land",
]);

const recipes = readdirSync(resolve("../api/src/forms/form-definitions/recipes")).flatMap((file) =>
  file.endsWith(".json") ? [file.slice(0, -".json".length)] : [],
);

test("every live form and every expected gap is a recipe (#79)", () => {
  expect(recipes).toEqual(expect.arrayContaining([...live, ...reordered]));
});

test.each(recipes.map((formId) => [formId, live.has(formId) ? " (live)" : ""]))(
  "%s%s opens on the canvas and, unedited, exports its conversion (#79)",
  async (formId) => {
    const source = recipeFile(formId),
      converted = convertRecipe(JSON.parse(source)).definition,
      exported = await canvasExport(source);

    expect(v2.formDefinitionSchema.safeParse(exported).success).toBe(true);

    if (reordered.has(formId)) {
      expect(nativeSemanticEqual(exported, converted)).toBe(false);
      expect(
        nativeSemanticDifference(nativePlacementOrder(exported), nativePlacementOrder(converted)),
      ).toBeUndefined();
    } else expect(nativeSemanticDifference(exported, converted)).toBeUndefined();
  },
);

test("a live recipe with a label and a message edited on the canvas exports its conversion changed only there (#79)", async () => {
  const exported = await canvasExport(source, () => {
    const blocks = $getRoot().getChildren(),
      // SAFETY: a question's label is a block of text
      label = blocks.find(
        (node) => $native(node).owner === "event-name" && $native(node).part === "label",
      ) as ElementNode,
      question = blocks.find((node) => $native(node).question?.id === "event-name")!;

    label.clear().append($createTextNode("Event name"));
    $setNativeErrorMessage(
      question,
      nativeErrorMessages($native(question).question!, {
        kind: "text",
        label: "Event name",
        optionCount: 0,
      }).find(({ required }) => required)!,
      "Tell us the event's name",
    );
  });

  const expected = structuredClone(convertRecipe(recipe).definition),
    // SAFETY: the event details page holds the event's name, which the converter keeps as a question
    named = expected.steps[2]!.elements.find((e) => v2.effectiveId(e) === "event-name") as {
      label: string;
      required: { message: string };
    };

  expect(named).toMatchObject({
    label: "Name of event",
    required: { message: "Enter the name of the event" },
  });
  named.label = "Event name";
  named.required.message = "Tell us the event's name";

  expect(nativeSemanticDifference(exported, expected)).toBeUndefined();
});
