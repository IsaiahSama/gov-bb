import { expect, test } from "vitest";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { formSchemaToLexical } from "../../src/converters/form-schema-to-lexical";
import type { AnyFormDefinition, QuestionBase } from "../../src/forms/formats/native/schema/types";
import { govbbFormEditor, govbbFormModules } from "../../src/presets/govbb-form";
import { $createDrawnInput, defineFormEditor, fieldModule, nativeField } from "../../src/forms";
import { defineLegacyField } from "../../src/forms/legacy";
import { emptyNativeForm, nativeOutput, withDefaultMessages } from "../helpers/native-form";

const form = (questions: QuestionBase[]): AnyFormDefinition => ({
  ...emptyNativeForm,
  blocks: [...emptyNativeForm.blocks, ...questions],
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
    definition.blocks.flatMap((block) =>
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
      question("has-plan", "file", "Do you have a site plan?"),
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
      "has-plan": ["Answer “Do you have a site plan?”"],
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

// The schema allows a minimum or maximum only on a number, so this is the wording export writes before it validates.
test("native export words a date's minimum and maximum as an age", () => {
  const exported = withDefaultMessages(
    form([
      question("birth", "date", "Date of birth", {
        validation: [
          { id: "birth-youngest", type: "minimum", value: 18, message: "" },
          { id: "birth-oldest", type: "maximum", value: 65, message: "" },
        ],
      }),
    ]),
  );

  expect(messages(exported)).toEqual({
    birth: ["Enter date of birth", "Age must be 18 or over", "Age must be 65 or under"],
  });
});

test("an extension field's legacy-ssb message no longer words its native default", () => {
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
    legacySsb: {
      ref: "components/account-code",
      settings: () => ({}),
      rules: () => [],
      message: () => "Give your account code",
    },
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

  // Export takes the general wording. legacySsb.message now words only the legacy-ssb path: its projection,
  // and the block menu for a question with no native data.
  expect(messages(exported)).toEqual({ code: ["Enter your account code"] });
});
