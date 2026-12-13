import { closedForm } from "../../src/forms/form-registry/validation";
import { expect, test } from "vitest";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import type { AnyFormDefinition, QuestionBase } from "../../src/forms/formats/native/schema/types";
import { govbbFormEditor, govbbFormModules } from "../../src/presets/govbb-form";
import { $createDrawnInput, defineFormEditor, fieldModule, nativeField } from "../../src/forms";
import { defineLegacyField } from "../../src/forms/legacy";
import { emptyNativeForm, nativeOutput, withDefaultMessages } from "../helpers/native-form";
import { messagesFor } from "../helpers/default-form";
import { nativeBlocks } from "../../src/forms/formats/native/schema/references";

const form = (questions: QuestionBase[]): AnyFormDefinition =>
  closedForm({
    ...emptyNativeForm,
    steps: [{ ...emptyNativeForm.steps[0]!, elements: questions }],
  });

/** A required question whose messages nobody wrote, so export words each one. */
const question = (
  id: string,
  kind: string,
  label: string,
  extra: Partial<QuestionBase> = {},
): QuestionBase => ({
  id,
  type: "question",
  kind,
  key: id,
  label,
  required: { value: true, message: "" },
  ...extra,
});

const options = (...labels: string[]) =>
  labels.map((label, index) => ({ id: `option-${index}`, label, value: label }));

/** Each exported question's messages: the required one first, then each rule's in order. */
const messages = (definition: AnyFormDefinition) =>
  Object.fromEntries(
    nativeBlocks(definition).flatMap((block) =>
      block.type === "question"
        ? [
            [
              block.id,
              [block.required?.message, ...(block.validation ?? []).map((rule) => rule.message)],
            ],
          ]
        : [],
    ),
  );

test("native export words the default messages each built-in type has of its own", () => {
  const imported = formSchemaToLexical(
    form([
      question("site-plan", "file", "Your site plan", {
        validation: [
          {
            id: "site-plan-types",
            type: "fileTypes",
            value: ["application/pdf", "image/jpeg"],
            message: "",
          },
          { id: "site-plan-size", type: "maxFileSize", value: 10, unit: "MB", message: "" },
          { id: "site-plan-fewest", type: "minFiles", value: 2, message: "" },
          { id: "site-plan-most", type: "maxFiles", value: 4, message: "" },
        ],
      }),
      // v2 asks a file question to say which types it takes (#90)
      question("has-plan", "file", "Do you have a site plan?", {
        validation: [
          {
            id: "has-plan-types",
            type: "fileTypes",
            value: ["application/pdf"],
            message: "Upload a PDF",
          },
        ],
      }),
      question("parish", "choice", "Your parish", {
        config: { selection: "single", presentation: "radio" },
        options: options("St Michael", "Christ Church"),
      }),
      question("services", "choice", "Services you need", {
        config: { selection: "multiple", presentation: "checkboxes" },
        options: options("Water", "Power"),
      }),
      question("district", "choice", "Your district", {
        config: { selection: "single", presentation: "dropdown" },
        options: options("North", "South"),
      }),
      question("documents", "choice", "Documents you have", {
        config: {
          selection: "multiple",
          presentation: "accordion",
          groups: [
            {
              id: "identity",
              label: "Identity",
              higherRisk: false,
              optionIds: ["option-0", "option-1"],
            },
          ],
        },
        options: options("Passport", "National ID"),
      }),
      question("declaration", "choice", "Declaration", {
        config: { selection: "multiple", presentation: "checkboxes" },
        options: options("I confirm the information I have given is correct"),
      }),
      question("email", "email", "Email address", {
        validation: [{ id: "email-format", type: "email", message: "" }],
      }),
      question("phone", "phone", "Telephone number", {
        validation: [{ id: "phone-format", type: "phone", message: "" }],
      }),
    ]),
    govbbFormEditor,
  );

  if (imported.status !== "ready") throw Error(imported.diagnostics[0]?.message);
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    expect(messages(nativeOutput(editor))).toEqual({
      "site-plan": [
        "Upload your site plan",
        "The file must be a .pdf or .jpg",
        "The file must be smaller than 10MB",
        "Upload at least 2 files",
        "Upload no more than 4 files",
      ],
      "has-plan": ["Answer “Do you have a site plan?”", "Upload a PDF"],
      parish: ["Select your parish"],
      services: ["Select services you need"],
      district: ["Select your district"],
      documents: ["Select documents you have"],
      declaration: ["You must confirm the declaration to continue"],
      email: [
        "Enter email address",
        "Enter an email address in the correct format, like name@example.com",
      ],
      phone: ["Enter telephone number", "Enter a telephone number, like 246 123 4567"],
    });
  } finally {
    editor.dispose();
  }
});

// #369: a label that already opens with the message's verb isn't given it twice ("Upload upload a site plan")
test("a label that starts with the message's verb keeps it once", () => {
  const imported = formSchemaToLexical(
    form([
      question("site-plan", "file", "Upload a site plan", {
        validation: [
          { id: "site-plan-types", type: "fileTypes", value: ["application/pdf"], message: "" },
        ],
      }),
      question("name", "text", "Enter your full name"),
      question("birth", "date", "Enter your date of birth"),
      question("parish", "choice", "Select your parish", {
        config: { selection: "single", presentation: "radio" },
        options: options("St Michael", "Christ Church"),
      }),
      question("district", "choice", "Select your district", {
        config: { selection: "single", presentation: "dropdown" },
        options: options("North", "South"),
      }),
      // Only the whole word counts
      question("uploaded", "file", "Uploaded documents", {
        validation: [
          { id: "uploaded-types", type: "fileTypes", value: ["application/pdf"], message: "" },
        ],
      }),
    ]),
    govbbFormEditor,
  );

  if (imported.status !== "ready") throw Error(imported.diagnostics[0]?.message);
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    expect(Object.values(messages(nativeOutput(editor))).map(([required]) => required)).toEqual([
      "Upload a site plan",
      "Enter your full name",
      "Enter your date of birth",
      "Select your parish",
      "Select your district",
      "Upload uploaded documents",
    ]);
  } finally {
    editor.dispose();
  }
});

/** The messages export words for each question, by id. */
const exported = (questions: QuestionBase[]) => {
  const imported = formSchemaToLexical(form(questions), govbbFormEditor);

  if (imported.status !== "ready") throw Error(imported.diagnostics[0]?.message);
  const editor = createHeadlessEditor(govbbFormEditor, imported.state);

  try {
    return messages(nativeOutput(editor));
  } finally {
    editor.dispose();
  }
};

// #372: the pattern default says "Enter" once, as the required default does (#369)
test("a pattern message keeps a label's own verb once", () => {
  expect(
    exported([
      question("nis", "text", "Enter your NIS number", {
        validation: [
          { id: "nis-format", type: "pattern", pattern: "^[0-9]{6}$", flags: "", message: "" },
        ],
      }),
    ]).nis,
  ).toEqual(["Enter your NIS number", "Enter your NIS number in the correct format"]);
});

// #372: an unlabelled dropdown is named by its kind, as an unlabelled file or text question is
test("an unlabelled dropdown's required message names the kind", () => {
  expect(
    exported([
      question("district", "choice", "", {
        config: { selection: "single", presentation: "dropdown" },
        options: options("North", "South"),
      }),
    ]).district,
  ).toEqual(["Select dropdown"]);
});

// Only the legacy-ssb path reaches this: native export writes a date's age limits as minAge and maxAge. Pinned
// until the adapter goes (#40).
test("a date's legacy minimum and maximum are worded as an age", () => {
  const limits = { hasMinAge: true, minAge: 18, hasMaxAge: true, maxAge: 65 };

  expect(messagesFor("date", limits, 0, "Date of birth").map(({ message }) => message)).toEqual([
    "Age must be 18 or over",
    "Age must be 65 or under",
  ]);
});

test("an extension field's required message takes the general wording", () => {
  const field = defineLegacyField({
    native: nativeField("account-code", { kind: "account-code", valueType: "string" }),
    kind: "account-code",
    label: "Account code",
    untitled: "Untitled account code",
    gutterOffset: 11,
    source: { storage: { type: "input", property: "kind", value: "account-code" } },
    settings: {
      defaults: { required: true },
      read: (raw) => ({ required: raw.required === true }),
    },
    capabilities: { hideLabel: true, repeat: false, comparisons: ["IS_EMPTY"], formula: false },
    legacySsb: { ref: "components/account-code", settings: () => ({}), rules: () => [] },
  });

  const definition = defineFormEditor({
    modules: [
      ...govbbFormModules,
      fieldModule({
        field,
        Controls: () => null,
        insertion: {
          id: "ACCOUNT_CODE",
          order: 50,
          create: () => [$createDrawnInput(field.kind, field.defaults)],
          question: { description: "Enter an account code.", label: "Account code" },
          answer: { description: "Account code input." },
        },
      }),
    ],
  });

  const exported = withDefaultMessages(
    form([question("code", "account-code", "Your account code")]),
    definition,
  );

  // legacySsb.message is gone, so an extension field takes the general wording
  expect(messages(exported)).toEqual({ code: ["Enter your account code"] });
});
