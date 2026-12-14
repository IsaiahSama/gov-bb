import { expect, test } from "vitest";
import { textareaField } from "../../src/forms/fields/textarea";
import { emailAddressField } from "../../src/forms/fields/email-address";
import { phoneNumberField } from "../../src/forms/fields/phone-number";
import { numberField } from "../../src/forms/fields/number";
import { dateInputField } from "../../src/forms/fields/date-input";
import { timeField } from "../../src/forms/fields/time";
import { radiosField } from "../../src/forms/fields/radios";
import { checkboxesField } from "../../src/forms/fields/checkboxes";
import { declarationField } from "../../src/forms/fields/declaration";
import { selectField } from "../../src/forms/fields/select";
import { addressLookupField } from "../../src/forms/fields/address-lookup";
import { defaultMessage } from "../helpers/default-form";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { DEFAULT_FILE_TYPES } from "../../src/forms/fields/file-upload-file-types";
import { isFieldless, type RuleName } from "../../src/forms/model/validation-messages";

test("written fields check their width", () => {
  for (const field of [textareaField, emailAddressField, phoneNumberField]) {
    expect(field.validate({ width: ["short"] }, "draft")).toEqual([
      { code: "field-width", message: "Field width must be short, medium or long", where: "draft" },
    ]);
    expect(field.validate({ width: "medium" }, "draft")).toEqual([]);
  }
});

test("email and phone keep their existing messages", () => {
  expect(
    defaultMessage("email", { kind: emailAddressField.kind, label: "Work email", optionCount: 0 }),
  ).toBe("Enter an email address in the correct format, like name@example.com");
  expect(
    defaultMessage("phone", { kind: phoneNumberField.kind, label: "Telephone", optionCount: 0 }),
  ).toBe("Enter a telephone number, like 246 123 4567");
});

test("number and time preserve absent increments, malformed drafts and their distinct native validation", () => {
  for (const field of [numberField, timeField]) {
    expect(field.defaults).toEqual({ required: true });
    expect(field.validate({ step: 0 }, "field")).toEqual([
      { code: "field-step", message: "Enter a number greater than 0", where: "field" },
    ]);
    expect(field.validate({ step: "unfinished" }, "field")).toEqual([
      { code: "field-step", message: "Enter a number greater than 0", where: "field" },
    ]);
  }

  expect(numberField.validate({ step: 0.25 }, "field")).toEqual([]);
  expect(timeField.validate({ step: 0.25 }, "field")).toEqual([
    { code: "field-step", message: "Enter a whole number of seconds", where: "field" },
  ]);
  expect(timeField.validate({ step: 1800 }, "field")).toEqual([]);
});

test("the date field doesn't repeat", () => {
  expect(dateInputField.capabilities.repeat).toBe(false);
});

test("choice modules retain declaration and question-shaped required wording", () => {
  expect(
    defaultMessage("required", { kind: checkboxesField.kind, label: "Agree?", optionCount: 1 }),
  ).toBe("You must confirm the declaration to continue");
  expect(
    defaultMessage("required", { kind: declarationField.kind, label: "Agree?", optionCount: 1 }),
  ).toBe("You must confirm the declaration to continue.");

  for (const field of [radiosField, checkboxesField, selectField]) {
    expect(
      defaultMessage("required", { kind: field.kind, label: "Where do you live?", optionCount: 2 }),
    ).toBe("Answer “Where do you live?”");
    expect(
      defaultMessage("required", { kind: field.kind, label: "An option", optionCount: 2 }),
    ).toBe("Answer “An option”");
    expect(
      defaultMessage("required", { kind: field.kind, label: "Services", optionCount: 2 }),
    ).toBe("Select services");
    expect(field.defaults).toEqual({ required: true });
    expect(field.capabilities.repeat).toBe(false);
  }

  expect(radiosField.choice!.multiple).toBe(false);
  expect(checkboxesField.choice!.multiple).toBe(true);
  expect(selectField.choice!.multiple).toBe(false);
});

test("address lookup retains its registry provenance and pinned messages", () => {
  const defaults = addressLookupField.defaults;
  expect(defaults).toEqual({
    width: "long",
    hasMinCharacters: true,
    minCharacters: 5,
    ref: "components/address-lookup",
    sourceFieldId: "address-lookup",
    sourceLabel: "Address",
    errors: { required: "Address is required", minLength: "Address must be at least 5 characters" },
    required: true,
  });
  expect(addressLookupField.capabilities.repeat).toBe(false);
  expect(addressLookupField.validate({ width: ["short"] }, "address")).toEqual([
    { code: "field-width", message: "Field width must be short, medium or long", where: "address" },
  ]);
});

// Moved from ssb.test.ts (#432): the wording export gives a message nobody wrote (#129).
test("default messages follow GovBB wording for every active rule", () => {
  const cases: [RuleName, string, Parameters<typeof defaultMessage>[1]["value"], string, string][] =
    [
      ["required", "text", undefined, "Enter event name", "Answer “Which parish is the event in?”"],
      [
        "required",
        "multiple-choice",
        undefined,
        "Select event name",
        "Answer “Which parish is the event in?”",
      ],
      [
        "required",
        "file-upload",
        undefined,
        "Upload event name",
        "Answer “Which parish is the event in?”",
      ],
      [
        "minLength",
        "text",
        3,
        "Event name must be 3 characters or more",
        "Your answer must be 3 characters or more",
      ],
      [
        "maxLength",
        "long-answer",
        10,
        "Event name must be 10 characters or less",
        "Your answer must be 10 characters or less",
      ],
      ["min", "number", 2, "Event name must be 2 or more", "Your answer must be 2 or more"],
      ["max", "number", 8, "Event name must be 8 or less", "Your answer must be 8 or less"],
      [
        "email",
        "email",
        undefined,
        "Enter an email address in the correct format, like name@example.com",
        "Enter an email address in the correct format, like name@example.com",
      ],
      [
        "phone",
        "phone",
        undefined,
        "Enter a telephone number, like 246 123 4567",
        "Enter a telephone number, like 246 123 4567",
      ],
      [
        "before",
        "date",
        "2026-03-27",
        "Event name must be before 27 March 2026",
        "The date must be before 27 March 2026",
      ],
      [
        "after",
        "date",
        "2026-03-27",
        "Event name must be after 27 March 2026",
        "The date must be after 27 March 2026",
      ],
      [
        "onOrAfter",
        "date",
        { from: "2026-03-27", to: "2026-04-03" },
        "Event name must be between 27 March 2026 and 3 April 2026",
        "The date must be between 27 March 2026 and 3 April 2026",
      ],
      [
        "onOrBefore",
        "date",
        { from: "2026-03-27", to: "2026-04-03" },
        "Event name must be between 27 March 2026 and 3 April 2026",
        "The date must be between 27 March 2026 and 3 April 2026",
      ],
      ["minSelection", "checkboxes", 2, "Select at least 2", "Select at least 2"],
      ["maxSelection", "checkboxes", 3, "Select no more than 3", "Select no more than 3"],
      [
        "fileTypes",
        "file-upload",
        DEFAULT_FILE_TYPES,
        "The file must be a .pdf, .jpg or .png",
        "The file must be a .pdf, .jpg or .png",
      ],
      [
        "itemMaxSize",
        "file-upload",
        10,
        "The file must be smaller than 10MB",
        "The file must be smaller than 10MB",
      ],
      ["minItems", "file-upload", 2, "Upload at least 2 files", "Upload at least 2 files"],
      ["maxItems", "file-upload", 4, "Upload no more than 4 files", "Upload no more than 4 files"],
    ];

  for (const [rule, kind, value, noun, question] of cases) {
    expect(
      defaultMessage(rule, {
        kind,
        value,
        optionCount: 2,
        label: "Event name",
      }),
    ).toBe(noun);
    expect(
      defaultMessage(rule, {
        kind,
        value,
        optionCount: 2,
        label: "Which parish is the event in?",
      }),
    ).toBe(question);
  }

  for (const label of ["Declaration", "Do you confirm?"])
    expect(defaultMessage("required", { kind: "checkboxes", label, optionCount: 1 })).toBe(
      "You must confirm the declaration to continue",
    );
  expect(
    defaultMessage("required", {
      kind: "text",
      label: "VAT number:",
      optionCount: 0,
    }),
  ).toBe("Enter VAT number");
});

test("required defaults name titled, question-shaped and untitled inputs of every kind", () => {
  for (const entry of govbbFormEditor.fields) {
    for (const label of ["Event name", "Which parish is the event in?", ""]) {
      const message = defaultMessage("required", {
        kind: entry.kind!,
        label,
        optionCount: 2,
      });

      expect(message.trim()).not.toBe("");
      expect(isFieldless(message)).toBe(false);
    }
  }

  for (const label of ["Yes or no", "An option", "An answer", "At least one option"]) {
    for (const kind of ["multiple-choice", "dropdown", "checkboxes"]) {
      const message = defaultMessage("required", {
        kind,
        label,
        optionCount: 2,
      });

      expect(message).toBe(`Answer “${label}”`);
      expect(isFieldless(message)).toBe(false);
    }
  }

  expect(defaultMessage("required", { kind: "text", label: ":", optionCount: 0 })).toBe(
    "Enter text input",
  );
  expect(
    defaultMessage("minLength", {
      kind: "text",
      label: "?",
      optionCount: 0,
      value: 3,
    }),
  ).toBe("Your answer must be 3 characters or more");

  for (const text of [
    "This field is required",
    "Select an option",
    "Select an answer",
    "Select yes or no",
    "Select at least one option",
  ])
    expect(isFieldless(`  ${text.toUpperCase()}.!!  `)).toBe(true);
  expect(isFieldless("Select your parish")).toBe(false);
});
