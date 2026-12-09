import type { z } from "zod";
import { v2 } from "../index";

const ok =
  (schema: { safeParse: (value: unknown) => { success: boolean } }) =>
  (value: unknown) =>
    expect(schema.safeParse(value).success).toBe(true);
const bad =
  (schema: { safeParse: (value: unknown) => { success: boolean } }) =>
  (value: unknown) =>
    expect(schema.safeParse(value).success).toBe(false);

type RefInput = z.input<typeof v2.componentRefSchema>;

const option = (value: string, label = value): v2.Option => ({
  id: value,
  label,
  value,
});
const required = (message: string) => ({ value: true, message });
const text = (id: string, rest: object = {}) => ({
  type: "question" as const,
  id,
  kind: "text" as const,
  label: "A question",
  ...rest,
});
const choice = (config: object, options = [option("yes"), option("no")]) => ({
  type: "question",
  id: "a-choice",
  kind: "choice",
  label: "A choice",
  options,
  config,
});

describe("v2 optionSchema", () => {
  it.each<v2.Option>([
    option("confirmed", "I confirm"),
    option("christ-church", "Christ Church"),
    // A converted option whose value isn't kebab-case keeps its value (A4).
    { id: "two-bedroom", label: "2 bedroom", value: "2-bedroom" },
    { id: "non-attendance", label: "Non-attendance", value: "non_attendance" },
    { id: "five", label: [{ text: "Five", marks: ["bold"] }], value: 5 },
    { id: "yes", label: "Yes", value: true, visible: false },
  ])("accepts %j", ok(v2.optionSchema));

  it.each([
    { label: "Yes", value: "yes" },
    { id: "2-bedroom", label: "2 bedroom", value: "2-bedroom" },
    { id: "non_attendance", label: "Non-attendance", value: "non_attendance" },
    // "" reads as unanswered.
    { id: "none", label: "None", value: "" },
    { id: "none", label: "None", value: null },
    { id: "none", label: "None", value: ["a"] },
    // Labels are inline only (F5).
    {
      id: "confirmed",
      label: [{ id: "a", type: "content", kind: "paragraph", content: "A" }],
      value: "confirmed",
    },
    // v1's disabled: nothing reads it, so it goes.
    { id: "friend", label: "Friend", value: "friend", disabled: true },
  ])("rejects %j", bad(v2.optionSchema));
});

describe("v2 questionRepeatSchema", () => {
  it.each<v2.QuestionRepeat>([
    { min: 1, max: 4, addLabel: "Add another telephone number" },
    // No addAnotherLabel today: the renderer's default.
    { min: 1, max: 4 },
    { min: 2 },
  ])("accepts %j", ok(v2.questionRepeatSchema));

  it.each([
    { min: 0, max: 4 },
    { min: 3, max: 2 },
    { min: 1, max: 4, addLabel: "" },
    { min: 1, max: 4, addAnotherLabel: "Add another telephone number" },
    { type: "fieldArray", min: 1, max: 4 },
  ])("rejects %j", bad(v2.questionRepeatSchema));
});

// One row per line of the module's table, with the recipes' values.
describe("v1 fields convert to v2 questions", () => {
  it.each<[string, v2.Question]>([
    [
      "text, with validation",
      {
        type: "question",
        id: "applicant-first-name",
        kind: "text",
        label: "First name",
        required: required("Enter your first name"),
        validation: [
          {
            id: "minLength",
            type: "minLength",
            value: 2,
            message: "First name must be at least 2 characters",
          },
        ],
        config: { width: "medium" },
      },
    ],
    [
      "text with a mask and placeholder (components/national-id-number)",
      text("applicant-id-number", {
        label: "National Identification (ID) number",
        config: {
          width: "short",
          placeholder: "for example, 850101-0001",
          mask: "999999-9999",
        },
      }),
    ],
    [
      "textarea",
      {
        type: "question",
        id: "additional-details",
        kind: "long-text",
        label: "Additional details",
        config: { width: "long" },
      },
    ],
    [
      "tel with a fieldArray",
      {
        type: "question",
        id: "applicant-phone",
        kind: "phone",
        label: "Telephone number",
        repeat: { min: 1, max: 4, addLabel: "Add another telephone number" },
      },
    ],
    ["email", { type: "question", id: "email", kind: "email", label: "Email" }],
    [
      "number with a prefix (components/money-bds)",
      {
        type: "question",
        id: "income-amount",
        kind: "number",
        label: "How much do you receive?",
        hint: "In BDS dollars",
        config: { width: "short", step: 0.01, prefix: "BDS $" },
      },
    ],
    [
      "number with a defaultValue (get-birth-certificate)",
      {
        type: "question",
        id: "number-of-copies",
        kind: "number",
        label: "Number of copies",
        default: 1,
      },
    ],
    [
      "date",
      {
        type: "question",
        id: "date-of-birth",
        kind: "date",
        label: "Date of birth",
        hint: "For example, 27 3 2007",
      },
    ],
    [
      "time with a step",
      {
        type: "question",
        id: "event-start-time",
        kind: "time",
        label: "Start time",
        config: { width: "short", stepSeconds: 1800 },
      },
    ],
    [
      "file, multiple",
      {
        type: "question",
        id: "supporting-documents",
        kind: "file",
        label: "Upload your documents",
        config: { multiple: true },
      },
    ],
    [
      "opening-hours",
      {
        type: "question",
        id: "opening-hours",
        kind: "opening-hours",
        label: "Opening hours",
      },
    ],
    [
      "address-lookup with geocodeTargets (apply-for-hotel-licence)",
      {
        type: "question",
        id: "hotel-address-line-1",
        kind: "address-lookup",
        label: "Address line 1",
        required: required("Enter the hotel address."),
        config: {
          width: "long",
          targets: {
            line2: "hotel-address-line-2",
            parish: "hotel-parish",
            coordinates: "hotel-address-coordinates",
          },
        },
      },
    ],
    [
      "ui.hidden (the coordinates it fills)",
      {
        type: "question",
        id: "hotel-address-coordinates",
        kind: "hidden",
        label: "Hotel location coordinates",
      },
    ],
    [
      "radio",
      {
        type: "question",
        id: "swimming-pool-licence-applied",
        kind: "choice",
        label: "Have you applied for a swimming pool licence?",
        options: [option("yes", "Yes"), option("no", "No")],
        config: { selection: "single", presentation: "radio" },
      },
    ],
    [
      "select",
      {
        type: "question",
        id: "parish",
        kind: "choice",
        label: "Parish",
        options: [option("christ-church", "Christ Church")],
        config: {
          selection: "single",
          presentation: "dropdown",
          width: "long",
        },
      },
    ],
    [
      "checkbox with several options",
      {
        type: "question",
        id: "food-source",
        kind: "choice",
        label: "Where will the food come from?",
        options: [option("supplier", "A supplier"), option("caterer")],
        config: { selection: "multiple", presentation: "checkboxes" },
      },
    ],
    [
      "checkbox with one option, label hidden (a declaration)",
      {
        type: "question",
        id: "regulations-acknowledged",
        kind: "choice",
        label: "Temporary restaurant regulations",
        parts: { label: { visible: false } },
        required: required("You must confirm the declaration to continue"),
        options: [
          option(
            "acknowledged",
            "I will operate the temporary restaurant in accordance with the Health Services (Restaurants) Regulations, 1969.",
          ),
        ],
        config: { selection: "single", presentation: "checkboxes" },
      },
    ],
    [
      "checkbox-accordion",
      {
        type: "question",
        id: "food-served",
        kind: "choice",
        label: "Food and drink you will serve",
        options: [
          option("chicken", "Chicken"),
          option("lamb", "Lamb"),
          option("fish", "Fish"),
        ],
        config: {
          selection: "multiple",
          presentation: "accordion",
          groups: [
            {
              id: "meat-and-poultry",
              label: "Meat and poultry",
              higherRisk: true,
              optionIds: ["chicken", "lamb"],
            },
            {
              id: "seafood",
              label: "Seafood and fish products",
              optionIds: ["fish"],
            },
          ],
        },
      },
    ],
    [
      "show-hide (get-birth-certificate passport-toggle)",
      {
        type: "question",
        id: "passport-toggle",
        kind: "boolean",
        label: "Use passport number instead",
        hint: "If you don't have a Barbados National Identification (ID) number, you can use your passport number instead.",
        config: { presentation: "disclosure" },
        review: false,
      },
    ],
    [
      "a field a show-hide reveals",
      text("applicant-passport-number", {
        label: "Passport Number",
        visible: false,
        layout: { under: { block: "passport-toggle" } },
      }),
    ],
    [
      "a field one option reveals",
      text("other-food-description", {
        visible: false,
        layout: { under: { question: "food-source", option: "supplier" } },
      }),
    ],
    ["isDisabled", text("referring-service", { disabled: true })],
    ["isHidden", text("guardian-email", { visible: false })],
  ])("%s", (_, question) => ok(v2.questionSchema)(question));
});

describe("v2 questionSchema", () => {
  it.each<v2.Question>([
    text("about-you", {
      hint: [
        {
          id: "about-you-help",
          type: "content",
          kind: "list",
          content: "Tell us:",
          config: { items: [{ id: "name", content: "your name" }] },
        },
      ],
    }),
    text("survey-note", { submit: false, review: false }),
    text("a-key", { key: "first-name", default: "Jo" }),
    text("parts", {
      parts: { label: {}, hint: { visible: false }, input: { visible: true } },
    }),
    {
      type: "question",
      id: "start-date",
      kind: "date",
      label: "Start date",
      default: { context: "today" },
    },
    {
      type: "question",
      id: "start-date",
      kind: "date",
      label: "Start date",
      default: "2027-01-31",
    },
    {
      type: "question",
      id: "agree",
      kind: "boolean",
      label: "Do you agree?",
      default: false,
    },
    // A one-option checkbox may also be multiple, as in the canvas.
    {
      type: "question",
      id: "a-checklist",
      kind: "choice",
      label: "Conditions",
      options: [option("asthma", "Asthma")],
      config: { selection: "multiple", presentation: "checkboxes" },
    },
  ])("accepts %j", ok(v2.questionSchema));

  it.each([
    // v1 and canvas-only shapes.
    { fieldId: "first-name", htmlType: "text", label: "First name" },
    text("first-name", { htmlType: "text" }),
    ...["textarea", "tel", "radio", "select", "checkbox", "show-hide"].map(
      (kind) => text("a", { kind }),
    ),
    text("content", { kind: "content" }),
    text("a", { type: "content" }),
    text("a", { ui: { width: "short" } }),
    text("a", { isHidden: true }),
    text("a", { config: { provider: "google" } }),
    // Every question needs a label, a type and a kebab-case id.
    { type: "question", id: "a", kind: "text" },
    { id: "a", kind: "text", label: "A" },
    text("first_name"),
    text("a", { key: "a.b" }),
    // Options and config belong to their kinds.
    text("a", { options: [option("yes")] }),
    text("a", { config: { step: 1 } }),
    text("a", { config: { prefix: "BDS $" } }),
    text("a", { config: { width: "wide" } }),
    text("a", { default: 1 }),
    text("a", { kind: "number", default: "1" }),
    text("a", { kind: "date", default: "today" }),
    text("a", { kind: "date", default: "31/01/2027" }),
    text("a", { kind: "time", default: "09:00" }),
    text("a", { kind: "time", config: { step: 1800 } }),
    text("a", { kind: "file", config: { multiple: "yes" } }),
    text("a", { kind: "opening-hours", config: {} }),
    text("a", { kind: "boolean", config: { presentation: "toggle" } }),
    text("a", { kind: "boolean", default: "true" }),
    text("a", {
      kind: "address-lookup",
      config: { targets: { line2: "step.address-line-2" } },
    }),
    text("a", {
      kind: "address-lookup",
      config: { targets: { line2FieldId: "address-line-2" } },
    }),
    text("a", { kind: "address-lookup", config: { provider: "google" } }),
    // The hidden kind is never shown, cleared or reviewed.
    ...[
      { visible: false },
      { layout: { under: { block: "a" } } },
      { review: false },
      { submit: false },
      { hint: "Where it is" },
      { required: required("Enter it") },
    ].map((rest) => text("a", { kind: "hidden", ...rest })),
    text("a", { repeat: { min: 0, max: 4 } }),
    text("a", { parts: { legend: { visible: false } } }),
    text("a", { layout: { under: { question: "q", option: "Yes" } } }),
    text("a", { required: { value: true } }),
    // Choices.
    choice({ selection: "single", presentation: "radio" }, []),
    {
      ...choice({ selection: "single", presentation: "radio" }),
      options: undefined,
    },
    { ...choice({}), config: undefined },
    choice({ selection: "single" }),
    choice({ selection: "multiple", presentation: "radio" }),
    choice({ selection: "multiple", presentation: "dropdown" }),
    choice({ selection: "single", presentation: "checkboxes" }),
    choice({ selection: "single", presentation: "radio", placeholder: "Pick" }),
    choice({ selection: "single", presentation: "radio" }, [
      option("yes"),
      option("yes"),
    ]),
    choice({ selection: "single", presentation: "radio" }, [
      option("yes"),
      { id: "also-yes", label: "Yes", value: "yes" },
    ]),
    {
      ...choice({ selection: "single", presentation: "radio" }),
      default: "yes",
    },
  ])("rejects %j", bad(v2.questionSchema));

  describe("accordion groups", () => {
    const group = (id: string, ...optionIds: string[]) => ({
      id,
      label: id,
      optionIds,
    });
    const accordion = (groups?: object[], presentation = "accordion") =>
      choice({ selection: "multiple", presentation, groups });

    it("accepts every option in one group", () =>
      ok(v2.questionSchema)(accordion([group("a", "yes"), group("b", "no")])));

    it.each([
      ["no groups", accordion()],
      [
        "groups off an accordion",
        accordion([group("a", "yes", "no")], "checkboxes"),
      ],
      ["an option in no group", accordion([group("a", "yes")])],
      [
        "an option in two groups",
        accordion([group("a", "yes", "no"), group("b", "no")]),
      ],
      ["an unknown option", accordion([group("a", "yes", "no", "maybe")])],
      ["a group id twice", accordion([group("a", "yes"), group("a", "no")])],
      ["an empty group", accordion([group("a", "yes", "no"), group("b")])],
    ])("rejects %s", (_, question) => bad(v2.questionSchema)(question));
  });

  it("says why a presentation doesn't fit its selection", () => {
    expect(
      v2.questionSchema.safeParse(
        choice({ selection: "single", presentation: "checkboxes" }),
      ).error?.issues,
    ).toMatchObject([
      { message: expect.stringMatching(/^Radio and dropdown are single/) },
    ]);
  });
});

describe("v2 componentRefSchema", () => {
  it("defaults the id to the component's name (#8)", () => {
    expect(
      v2.componentRefSchema.parse({
        type: "question",
        ref: "components/email",
      }),
    ).toEqual({ type: "question", ref: "components/email", id: "email" });
  });

  it("keeps an id it sets", () => {
    expect(
      v2.componentRefSchema.parse({
        type: "question",
        ref: "components/national-id-number",
        id: "personal-national-id-number",
        key: "national-id-number",
      }).id,
    ).toBe("personal-national-id-number");
  });

  it.each<RefInput>([
    // The passport field under get-birth-certificate's toggle.
    {
      type: "question",
      ref: "components/passport-number",
      id: "applicant-passport-number",
      visible: false,
      layout: { under: { block: "passport-toggle" } },
      overrides: { label: "Passport Number" },
    },
    // An address lookup's targets go in its overrides (#8 owns their shape).
    {
      type: "question",
      ref: "components/address-lookup",
      id: "hotel-address-line-1",
      overrides: {
        config: {
          targets: {
            line2: "hotel-address-line-2",
            parish: "hotel-parish",
            coordinates: "hotel-address-coordinates",
          },
        },
      },
    },
  ])("accepts %j", ok(v2.componentRefSchema));

  it.each([
    { ref: "components/email" },
    { type: "question", ref: "blocks/personal-information" },
    // DB-backed custom components (G6).
    { type: "question", ref: "components/acme/widget" },
    { type: "question", ref: "components/Email" },
    { type: "question", ref: "email" },
    { type: "question", ref: "components/email", id: "Email" },
    // What the component says goes in overrides.
    { type: "question", ref: "components/email", label: "Your email" },
    { type: "question", ref: "components/email", kind: "email" },
    { type: "question", ref: "components/email", overrides: [] },
  ])("rejects %j", bad(v2.componentRefSchema));
});

describe("v2 elementSchema", () => {
  it.each([
    text("first-name"),
    { type: "question", ref: "components/first-name" },
    { id: "intro", type: "content", kind: "paragraph", content: "Hello" },
  ])("accepts %j", ok(v2.elementSchema));

  it.each([
    { id: "a", type: "page", role: "questions", title: "A", elements: [] },
    { stepId: "a", elements: [] },
    { ref: "components/first-name" },
  ])("rejects %j", bad(v2.elementSchema));
});
