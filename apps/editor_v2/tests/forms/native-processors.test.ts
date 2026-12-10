import { expect, test } from "vitest";
import { $createTextNode, $getRoot, $isElementNode, type LexicalEditor } from "lexical";
import { v2 } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { govbbFormCodec, govbbFormEditor } from "../../src/presets/govbb-form";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import { lexicalToFormSchema } from "../../src/converters/lexical-to-form-schema";
import { lexicalToFormMarkdown } from "../../src/converters/lexical-to-form-markdown";
import { formMarkdownToLexical } from "../../src/converters/form-markdown-to-lexical";
import { prepareNativeImport } from "../../src/host/native-form-io";
import { $native } from "../../src/forms/formats/native/native-state";
import { $formSettings, $setFormSettings } from "../../src/forms/canvas/form-metadata";
import { $createWidgetNode } from "../../src/forms/canvas/answer-nodes";
import { $createPageTitleNode, $createQuestionNode } from "../../src/forms/canvas/form-nodes";
import { $createDrawnInput } from "../../src/forms/canvas/field-nodes";

/*
 * The canvas keeps a definition's processors unchanged (#69): it neither shows nor edits them, and writes each back
 * where it was, since the API addresses a processor by its index. Its two notification settings are email
 * processors among them (C5).
 */

const processors: v2.Processor[] = [
  {
    type: "cams",
    config: {
      programmeCode: "TEST_PROGRAMME",
      mdaCode: "MOH",
      programmeShortCode: "TST",
      applicant: { name: ["full-name"], email: "email", phone: "telephone" },
      excludeSteps: ["check-your-answers"],
      groupByStep: true,
    },
  },
  // The applicant's notification
  {
    type: "email",
    config: { recipient: { answer: "email" }, subject: "We have your application" },
  },
  {
    type: "webhook",
    config: {
      endpoint: { env: "FORM_WEBHOOK_CASE_API_URL", path: "/cases" },
      method: "PUT",
      headers: { "X-Form": "processors" },
      auth: { scheme: "apiKey", header: "X-API-Key", secretEnv: "FORM_WEBHOOK_CASE_API_KEY" },
      timeoutMs: 5000,
    },
  },
  {
    type: "payment",
    config: {
      provider: "ezpay",
      department: "oag-registration",
      paymentCode: "awR2Da5z7K",
      amount: 5,
      description: "Certificate copy",
      customerEmail: { answer: "email" },
      customerName: { answer: "full-name" },
    },
  },
  // The department's notification
  { type: "email", config: { recipient: { context: "departmentEmail" } } },
  // Neither notification: it has a label
  {
    type: "email",
    config: {
      recipient: "records@example.gov.bb",
      subject: "New application",
      label: "Records office copy",
    },
  },
];

const form = (): v2.FormDefinition => ({
  schemaVersion: 2,
  id: "processors",
  title: "Apply for a certificate",
  mode: "application",
  locale: "en-BB",
  timeZone: "America/Barbados",
  settings: { visibility: "preview", hiddenAnswers: "retain" },
  steps: [
    {
      id: "details",
      role: "questions",
      title: "Your details",
      elements: [
        { id: "full-name", type: "question", kind: "text", label: "Full name" },
        { id: "email", type: "question", kind: "email", label: "Email address" },
        { id: "telephone", type: "question", kind: "text", label: "Telephone number" },
        { id: "notes", type: "question", kind: "text", label: "Notes" },
      ],
    },
    { id: "check-your-answers", role: "review", title: "Check your answers", elements: [] },
    {
      id: "submission-confirmation",
      role: "confirmation",
      title: "Application submitted",
      elements: [
        {
          id: "received",
          type: "content",
          kind: "paragraph",
          content: "We have received your application.",
        },
      ],
    },
  ],
  processors: structuredClone(processors),
});

function open(value: v2.FormDefinition = form()) {
  const imported = formSchemaToLexical(value, govbbFormEditor);

  if (imported.status !== "ready") throw Error(JSON.stringify(imported.diagnostics));

  return createHeadlessEditor(govbbFormEditor, imported.state);
}

function exported(editor: LexicalEditor) {
  const result = lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor);

  if (result.status !== "ready") throw Error(JSON.stringify(result.diagnostics));
  expect(v2.validateDefinition(result.schema, REGISTRY_COMPONENTS_V2)).toEqual([]);

  return result.schema;
}

test("the contract accepts the form, with one processor of each type", () => {
  expect(v2.validateDefinition(form(), REGISTRY_COMPONENTS_V2)).toEqual([]);
  expect(new Set(processors.map(({ type }) => type))).toEqual(
    new Set(["webhook", "cams", "payment", "email"]),
  );
});

test("each processor round-trips through JSON import and export unchanged, in its place (#69)", () => {
  const editor = open();

  try {
    expect(exported(editor)).toEqual(form());
  } finally {
    editor.dispose();
  }

  // The JSON dialog's import, which also round-trips the form through the draft's Markdown
  expect(
    prepareNativeImport(JSON.stringify(form()), govbbFormEditor, govbbFormCodec),
  ).toMatchObject({ status: "ready", diagnostics: [] });
});

test("each processor round-trips through Markdown unchanged (#69)", () => {
  const editor = open();
  let markdown: string;

  try {
    markdown = lexicalToFormMarkdown(editor.getEditorState().toJSON(), govbbFormEditor);
  } finally {
    editor.dispose();
  }

  const parsed = formMarkdownToLexical(markdown, govbbFormEditor);
  expect(parsed.diagnostics.filter((issue) => issue.severity === "fatal")).toEqual([]);

  const again = createHeadlessEditor(govbbFormEditor, parsed.state);

  try {
    expect(exported(again).processors).toEqual(processors);
  } finally {
    again.dispose();
  }
});

test("editing questions and pages leaves the processors alone (#69)", () => {
  const editor = open();

  try {
    editor.update(
      () => {
        const nodes = $getRoot().getChildren(),
          review = nodes.find((node) => $native(node).page?.id === "check-your-answers")!;

        // Relabel a question a processor reads, and remove one no processor reads
        const label = nodes.find(
          (node) => $native(node).owner === "email" && $native(node).part === "label",
        );

        if ($isElementNode(label)) label.clear().append($createTextNode("Your email address"));

        for (const node of nodes)
          if ($native(node).owner === "notes" || $native(node).question?.id === "notes")
            node.remove();

        // Add a question to the first page, then a page after it
        for (const node of [
          $createQuestionNode().append($createTextNode("Reference number")),
          $createDrawnInput("text"),
          $createWidgetNode("page-break"),
          $createPageTitleNode().append($createTextNode("More details")),
          $createQuestionNode().append($createTextNode("Occupation")),
          $createDrawnInput("text"),
        ])
          review.insertBefore(node);
      },
      { discrete: true },
    );

    const after = exported(editor);
    // The edits took
    expect(after.steps.map(({ id }) => id)).toEqual([
      "details",
      "more-details",
      "check-your-answers",
      "submission-confirmation",
    ]);
    expect(after.steps[0]!.elements.map(({ id }) => id)).toEqual([
      "full-name",
      "email",
      "telephone",
      "reference-number",
    ]);
    expect(after.processors).toEqual(processors);
  } finally {
    editor.dispose();
  }
});

test("removing a question a processor reads is refused at export, not mended (#69)", () => {
  const editor = open();

  try {
    editor.update(
      () => {
        for (const node of $getRoot().getChildren())
          if ($native(node).owner === "telephone" || $native(node).question?.id === "telephone")
            node.remove();
      },
      { discrete: true },
    );

    expect(lexicalToFormSchema(editor.getEditorState(), govbbFormEditor, editor)).toMatchObject({
      status: "blocked",
      diagnostics: [
        expect.objectContaining({
          code: "unknown-reference",
          path: ["processors", 0, "config", "applicant", "phone"],
        }),
      ],
    });
  } finally {
    editor.dispose();
  }
});

test("the notification settings are written as email processors in their own places (C5, #69)", () => {
  const editor = open();

  try {
    editor.update(
      () =>
        $setFormSettings({
          applicantEmail: { question: "email", subject: "Thank you" },
          departmentEmail: { off: true },
        }),
      { discrete: true },
    );

    // The applicant's changes where it is, the department's turned off goes, and nothing else changes
    const [cams, , webhook, payment, , records] = processors;
    expect(exported(editor).processors).toEqual([
      cams,
      { type: "email", config: { recipient: { answer: "email" }, subject: "Thank you" } },
      webhook,
      payment,
      records,
    ]);

    // Turned on again, it goes back where it was
    editor.update(() => $setFormSettings({ departmentEmail: {} }), { discrete: true });
    expect(exported(editor).processors).toEqual([
      cams,
      { type: "email", config: { recipient: { answer: "email" }, subject: "Thank you" } },
      webhook,
      payment,
      processors[4],
      records,
    ]);
  } finally {
    editor.dispose();
  }

  // One the definition didn't send goes last, so no other processor moves
  const withoutDepartment = form();
  withoutDepartment.processors!.splice(4, 1);
  const other = open(withoutDepartment);

  try {
    other.update(() => $setFormSettings({ departmentEmail: { to: "contactDetails.email" } }), {
      discrete: true,
    });
    other.update(() => $setFormSettings({ contactDetails: { email: "office@example.gov.bb" } }), {
      discrete: true,
    });
    expect(exported(other).processors).toEqual([
      ...withoutDepartment.processors!,
      { type: "email", config: { recipient: { contact: "email" } } },
    ]);
  } finally {
    other.dispose();
  }
});

test("no processor data appears in the canvas (#69)", () => {
  const editor = open();

  try {
    const [text, settings] = editor
      .getEditorState()
      .read(() => [$getRoot().getTextContent(), JSON.stringify($formSettings())]);

    // The canvas shows the notifications as settings only, and nothing else of any processor
    expect(JSON.parse(settings)).toEqual({
      formId: "processors",
      visibility: "preview",
      departmentEmail: {},
      applicantEmail: { question: "email", subject: "We have your application" },
    });

    for (const shown of [text, settings])
      for (const value of [
        "TEST_PROGRAMME",
        "FORM_WEBHOOK_",
        "/cases",
        "oag-registration",
        "awR2Da5z7K",
        "Certificate copy",
        "records@example.gov.bb",
        "Records office copy",
      ])
        expect(shown).not.toContain(value);
  } finally {
    editor.dispose();
  }
});
