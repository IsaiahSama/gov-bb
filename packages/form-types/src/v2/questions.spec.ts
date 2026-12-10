import { v2 } from "../index";

const ok =
  (schema: { safeParse: (value: unknown) => { success: boolean } }) =>
  (value: unknown) =>
    expect(schema.safeParse(value).success).toBe(true);
const bad =
  (schema: { safeParse: (value: unknown) => { success: boolean } }) =>
  (value: unknown) =>
    expect(schema.safeParse(value).success).toBe(false);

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
    { id: "yes", label: "Yes", value: "yes", visible: "no" },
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
      {
        type: "question",
        id: "applicant-id-number",
        kind: "text",
        label: "National Identification (ID) number",
        config: {
          width: "short",
          placeholder: "for example, 850101-0001",
          mask: "999999-9999",
        },
      },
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
      {
        type: "question",
        id: "applicant-passport-number",
        kind: "text",
        label: "Passport Number",
        visible: false,
        layout: { under: { block: "passport-toggle" } },
      },
    ],
    [
      "a field one option reveals",
      {
        type: "question",
        id: "supplier-details",
        kind: "long-text",
        label: "Supplier details",
        visible: false,
        layout: { under: { question: "food-source", option: "supplier" } },
      },
    ],
    [
      "isDisabled",
      {
        type: "question",
        id: "referring-service",
        kind: "text",
        label: "Service you are giving feedback about",
        disabled: true,
      },
    ],
    [
      "isHidden",
      {
        type: "question",
        id: "guardian-email",
        kind: "email",
        label: "Email address",
        visible: false,
      },
    ],
    [
      "checkbox with no options (owner decision: a one-option checkbox)",
      {
        type: "question",
        id: "previous-working-here",
        kind: "choice",
        label: "I am currently working here",
        parts: { label: { visible: false } },
        options: [
          option("currently-working-here", "I am currently working here"),
        ],
        config: { selection: "single", presentation: "checkboxes" },
      },
    ],
  ])("%s", (_, question) => ok(v2.questionSchema)(question));
});

describe("v2 questionSchema", () => {
  // Literals, so tsc holds the written-out `Question` type to every property
  // the schema takes.
  it.each<v2.Question>([
    {
      type: "question",
      id: "about-you",
      kind: "text",
      label: "About you",
      hint: [
        {
          id: "about-you-help",
          type: "content",
          kind: "list",
          content: "Tell us:",
          config: { items: [{ id: "name", content: "your name" }] },
        },
      ],
    },
    {
      type: "question",
      id: "survey-note",
      kind: "long-text",
      label: "Anything else?",
      submit: false,
      review: false,
    },
    {
      type: "question",
      id: "personal-first-name",
      key: "first-name",
      kind: "text",
      label: "First name",
      default: "Jo",
    },
    {
      type: "question",
      id: "parts",
      kind: "phone",
      label: "Telephone",
      parts: { label: {}, hint: { visible: false }, input: { visible: true } },
    },
    {
      type: "question",
      id: "copies",
      kind: "number",
      label: "Copies",
      config: { placeholder: "1" },
    },
    {
      type: "question",
      id: "opening-time",
      kind: "time",
      label: "Opening time",
      config: { placeholder: "09:00" },
    },
    {
      type: "question",
      id: "home-address",
      kind: "address-lookup",
      label: "Address",
      config: { placeholder: "Start typing your address" },
    },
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
    text("a", {
      kind: "address-lookup",
      config: { targets: { parish: "step.parish" } },
    }),
    text("a", {
      kind: "address-lookup",
      config: { targets: { coordinates: "address_coordinates" } },
    }),
    text("a", { config: { mask: "" } }),
    text("a", { config: { placeholder: "" } }),
    text("a", { kind: "number", config: { step: 0 } }),
    text("a", { kind: "number", config: { step: -0.01 } }),
    text("a", { kind: "time", config: { stepSeconds: 0.5 } }),
    text("a", { disabled: "yes" }),
    text("a", { submit: "no" }),
    text("a", { review: "no" }),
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
    text("Coordinates", { kind: "hidden" }),
    text("a", { kind: "hidden", key: "a.b" }),
    // Every question's own fields keep their types.
    text("a", { label: 42 }),
    text("a", { visible: "no" }),
    text("a", { validation: { required: true } }),
    text("a", { parts: { label: { visible: false, hidden: true } } }),
    text("a", { kind: "number", config: { mask: "999" } }),
    text("a", { kind: "number", config: { prefix: "" } }),
    text("a", { kind: "date", config: { width: "short" } }),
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
    choice({ selection: "multiple", presentation: "grid" }),
    choice({ selection: "some", presentation: "radio" }),
    // A one-option checkbox takes either selection, so only the enum stops this.
    choice({ selection: "some", presentation: "checkboxes" }, [
      option("asthma"),
    ]),
    choice({ selection: "multiple", presentation: "radio" }),
    choice({ selection: "multiple", presentation: "dropdown" }),
    choice({ selection: "single", presentation: "checkboxes" }),
    choice({ selection: "single", presentation: "radio", placeholder: "Pick" }),
    choice({ selection: "single", presentation: "radio" }, [
      option("yes"),
      option("yes"),
    ]),
    // One id, two values (A4).
    choice({ selection: "single", presentation: "radio" }, [
      option("yes"),
      { id: "yes", label: "Yes, please", value: "yes-please" },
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
      [
        "a group id that isn't kebab-case",
        accordion([group("Group_A", "yes", "no")]),
      ],
      [
        "a group label that isn't rich text",
        accordion([{ ...group("a", "yes", "no"), label: 42 }]),
      ],
      [
        "a higherRisk that isn't a boolean",
        accordion([{ ...group("a", "yes", "no"), higherRisk: "yes" }]),
      ],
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

describe("v2 Component", () => {
  // components/confirmation, as the registry (#71) would write it.
  const confirmation: v2.Component = {
    kind: "choice",
    label: "I confirm...",
    required: required("You must confirm the declaration to continue"),
    options: [option("confirmed", "I confirm")],
    config: { selection: "single", presentation: "checkboxes" },
  };

  it("is a question once a ref places it", () =>
    ok(v2.questionSchema)({
      type: "question",
      id: "confirmation",
      ...confirmation,
    }));
});

describe("v2 componentRefSchema", () => {
  // Parsing adds nothing, so a stored definition reads back as it was (#92).
  // A ref with no id takes its component's name through `effectiveId`.
  it.each<v2.ComponentRef>([
    { type: "question", ref: "components/email" },
    {
      type: "question",
      ref: "components/national-id-number",
      id: "personal-national-id-number",
      key: "national-id-number",
    },
  ])("parses %j unchanged", (ref) => {
    expect(v2.componentRefSchema.parse(ref)).toStrictEqual(ref);
  });

  it.each<v2.ComponentRef>([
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
    { type: "question", ref: "components/email", key: "a.b" },
    { type: "component", ref: "components/email" },
  ])("rejects %j", bad(v2.componentRefSchema));
});

describe("v2 overridesSchema", () => {
  it.each<v2.Overrides>([
    {},
    { label: ["Your ", { text: "work", marks: ["bold"] }, " email"] },
    {
      hint: [{ id: "hint", type: "content", kind: "paragraph", content: "A" }],
    },
    { required: { message: "Enter your email" } },
    {
      validation: {
        minLength: { value: 5 },
        pattern: null,
        "pattern-digits": {
          type: "pattern",
          pattern: "^\\d+$",
          flags: "u",
          message: "Enter digits only",
        },
      },
    },
    { options: [option("asthma", "Asthma")] },
    { options: { confirmed: { label: "I agree" }, other: null } },
    { config: { width: "short" }, parts: { label: { visible: false } } },
    { repeat: { min: 1, max: 4, addLabel: "Add another telephone number" } },
    { disabled: true, submit: false, review: false, default: 0 },
  ])("accepts %j", ok(v2.overridesSchema));

  it.each([
    // What places a question sits on the ref (#140), and the kind is fixed.
    { id: "contact-email" },
    { key: "email" },
    { visible: false },
    { layout: { under: { block: "passport-toggle" } } },
    { kind: "text" },
    // v1's keys. Logic is the form's (#72); the rest have v2 names.
    { fieldId: "contact-email" },
    { behaviours: [] },
    { conditionalLabel: {} },
    { validations: {} },
    { ui: { width: "short" } },
    { isHidden: true },
    // A patch's key is its id.
    { validation: { minLength: { id: "minLength", value: 5 } } },
    { options: { yes: { id: "yes" } } },
    { validation: { "Min-length": null } },
    { options: { Yes: null } },
    { options: { yes: { colour: "red" } } },
    { required: { error: "Enter your email" } },
    { label: 5 },
  ])("rejects %j", bad(v2.overridesSchema));
});

describe("v2 applyOverrides", () => {
  const rule = (
    id: string,
    rest: object = { type: id, value: 2 },
  ): v2.ValidationRule =>
    ({ id, ...rest, message: `${id} failed` }) as v2.ValidationRule;
  const name: v2.Component = {
    kind: "text",
    label: "Name",
    required: required("Enter your name"),
    validation: [
      rule("minLength"),
      rule("pattern", { type: "pattern", pattern: "^\\p{L}+$", flags: "u" }),
      rule("maxLength", { type: "maxLength", value: 100 }),
    ],
    config: { width: "medium", mask: "aaa" },
  };
  const school: v2.Component = {
    kind: "choice",
    label: "Primary school",
    options: [option("a-dacosta-edwards"), option("all-saints-primary")],
    config: { selection: "single", presentation: "dropdown", width: "long" },
  };
  // The merged question's rules and options, whatever its kind.
  const merge = (component: v2.Component, ref: v2.ComponentRef) =>
    v2.applyOverrides(component, ref) as {
      required?: v2.RequiredRule;
      validation?: v2.ValidationRule[];
      options?: v2.Option[];
    };
  const place = (
    ref: string,
    overrides?: v2.Overrides,
    rest: Partial<v2.ComponentRef> = {},
  ): v2.ComponentRef => ({
    type: "question",
    ref: `components/${ref}`,
    ...rest,
    ...(overrides && { overrides }),
  });

  it("places the component where the ref says", () => {
    expect(v2.applyOverrides(name, place("name"))).toStrictEqual(
      v2.questionSchema.parse({ type: "question", id: "name", ...name }),
    );
    const layout = { under: { block: "passport-toggle" } };
    expect(
      v2.applyOverrides(
        name,
        place("name", undefined, {
          id: "applicant-name",
          key: "name",
          visible: false,
          layout,
        }),
      ),
    ).toMatchObject({
      id: "applicant-name",
      key: "name",
      visible: false,
      layout,
    });
  });

  it("replaces scalars, rich text and a repeat whole", () => {
    const telephone: v2.Component = {
      kind: "phone",
      label: ["Telephone ", { text: "number", marks: ["bold"] }],
      hint: "For example, 421-1234",
      repeat: { min: 1, max: 4, addLabel: "Add another" },
    };
    expect(
      v2.applyOverrides(
        telephone,
        place("telephone", {
          label: "Work telephone",
          hint: [
            { id: "hint", type: "content", kind: "paragraph", content: "A" },
          ],
          repeat: { min: 2 },
          disabled: true,
          submit: false,
          review: false,
          default: "421-1234",
        }),
      ),
    ).toStrictEqual({
      type: "question",
      id: "telephone",
      kind: "phone",
      label: "Work telephone",
      hint: [{ id: "hint", type: "content", kind: "paragraph", content: "A" }],
      repeat: { min: 2 },
      disabled: true,
      submit: false,
      review: false,
      default: "421-1234",
    });
  });

  it("merges config, parts and required key by key", () => {
    expect(
      v2.applyOverrides(
        { ...school, parts: { hint: { visible: false } } },
        place("primary-school", {
          config: { width: "medium" },
          parts: { label: { visible: false } },
          required: required("Select your primary school"),
        }),
      ),
    ).toMatchObject({
      config: {
        selection: "single",
        presentation: "dropdown",
        width: "medium",
      },
      parts: { hint: { visible: false }, label: { visible: false } },
      required: required("Select your primary school"),
    });
    // A form can change only the message, or only the value.
    const patch = (required: v2.Overrides["required"]) =>
      merge(name, place("name", { required })).required;
    expect(patch({ message: "Enter the name" })).toEqual(
      required("Enter the name"),
    );
    expect(patch({ value: false })).toEqual({
      value: false,
      message: "Enter your name",
    });
  });

  describe("validation", () => {
    const patched = (validation: NonNullable<v2.Overrides["validation"]>) =>
      merge(name, place("name", { validation })).validation ?? [];

    it("merges a patch into its rule, which keeps its place", () =>
      expect(patched({ pattern: { message: "Use letters only" } })).toEqual([
        rule("minLength"),
        {
          ...rule("pattern", name.validation?.[1]),
          message: "Use letters only",
        },
        rule("maxLength", { type: "maxLength", value: 100 }),
      ]));

    it("removes a rule patched with null", () =>
      expect(patched({ pattern: null }).map(({ id }) => id)).toEqual([
        "minLength",
        "maxLength",
      ]));

    it("adds the rules the component lacks last, in the patch's order", () =>
      expect(
        patched({
          "pattern-digits": {
            type: "pattern",
            pattern: "^\\d+$",
            flags: "u",
            message: "Digits",
          },
          minLength: { value: 5 },
          pattern: null,
          email: { type: "email", message: "Email" },
        }),
      ).toEqual([
        { ...rule("minLength"), value: 5 },
        rule("maxLength", { type: "maxLength", value: 100 }),
        {
          id: "pattern-digits",
          type: "pattern",
          pattern: "^\\d+$",
          flags: "u",
          message: "Digits",
        },
        { id: "email", type: "email", message: "Email" },
      ]));

    // The validator (#90) reports it.
    it("changes nothing for a null on a rule the component lacks", () =>
      expect(patched({ email: null })).toEqual(name.validation));

    it("gives a component with no rules the ones added", () =>
      expect(
        merge(
          { kind: "file", label: "Upload document" },
          place("upload-document", {
            validation: {
              maxFiles: { type: "maxFiles", value: 2, message: "At most 2" },
            },
          }),
        ).validation,
      ).toEqual([
        { id: "maxFiles", type: "maxFiles", value: 2, message: "At most 2" },
      ]));

    it.each<[string, NonNullable<v2.Overrides["validation"]>]>([
      ["an added rule with fields missing", { email: { message: "Email" } }],
      ["a field its rule doesn't take", { minLength: { flags: "u" } }],
      ["a value its rule doesn't take", { minLength: { value: -1 } }],
    ])("throws on %s", (_, validation) =>
      expect(() =>
        v2.applyOverrides(name, place("name", { validation })),
      ).toThrow(),
    );
  });

  describe("options", () => {
    const options = (patch: NonNullable<v2.Overrides["options"]>) =>
      merge(school, place("primary-school", { options: patch })).options;

    it("replaces the list", () =>
      expect(options([option("asthma", "Asthma")])).toEqual([
        option("asthma", "Asthma"),
      ]));

    it("patches by option id: relabel in place, remove, add last", () =>
      expect(
        options({
          other: { label: "Other", value: "other" },
          "a-dacosta-edwards": { label: "A. DaCosta Edwards" },
          "all-saints-primary": null,
        }),
      ).toEqual([
        option("a-dacosta-edwards", "A. DaCosta Edwards"),
        option("other", "Other"),
      ]));

    it.each<[string, v2.Component, v2.Overrides]>([
      ["options on a text component", name, { options: [option("a")] }],
      [
        "an option patch on a text component",
        name,
        { options: { a: { label: "A", value: "a" } } },
      ],
      [
        "an added option with no value",
        school,
        { options: { a: { label: "A" } } },
      ],
    ])("throws on %s", (_, component, overrides) =>
      expect(() =>
        v2.applyOverrides(component, place("a-ref", overrides)),
      ).toThrow(),
    );
  });

  it.each<[string, v2.Component, v2.Overrides]>([
    [
      "a config key its kind doesn't take",
      name,
      { config: { prefix: "BDS $" } },
    ],
    ["a default of another type", name, { default: 5 }],
    [
      "a repeat on a hidden question",
      { kind: "hidden", label: "Coordinates" },
      { repeat: { min: 1 } },
    ],
  ])("throws on %s", (_, component, overrides) =>
    expect(() =>
      v2.applyOverrides(component, place("a-ref", overrides)),
    ).toThrow(),
  );

  // v1 clones the registry entry before merging, since an aliased one once
  // let a request corrupt the next (#6 on #8).
  it("shares no object with the component or the ref", () => {
    const ref = place("primary-school", {
      options: { other: { label: "Other", value: "other" } },
      config: { width: "medium" },
    });
    const before = JSON.parse(JSON.stringify({ school, ref }));
    const question = v2.applyOverrides(school, ref);
    if (question.kind !== "choice") throw new Error("not a choice");
    question.options.forEach((item) => (item.label = "changed"));
    question.config.width = "short";
    expect({ school, ref }).toStrictEqual(before);
  });
});

// The lines of the module's overrides table that leave an override, with a
// recipe's values (hint, multiple, placeholder and ui.indent work as label,
// ui.width and isHidden do). Each is the v2 component, the converted ref, and
// the question v1's hydrated field converts to. #8's PR checks the same over
// all 1728 refs.
describe("v1 overrides convert to v2 overrides", () => {
  const confirmation: v2.Component = {
    kind: "choice",
    label: "I confirm...",
    required: required("You must confirm the declaration to continue"),
    options: [option("confirmed", "I confirm")],
    config: { selection: "single", presentation: "checkboxes" },
  };
  const address: v2.Component = {
    kind: "text",
    label: "Address",
    required: required("Address is required"),
    validation: [
      {
        id: "minLength",
        type: "minLength",
        value: 5,
        message: "Address must be at least 5 characters",
      },
    ],
  };
  // The registry's list, shortened.
  const primarySchool = {
    kind: "choice",
    label: "Primary School",
    required: required("Primary School is required"),
    options: [option("workmans-primary", "Workman's Primary")],
    config: { selection: "single", presentation: "dropdown", width: "long" },
  } satisfies v2.Component;
  const placed = (id: string, component: v2.Component, rest: object) =>
    ({ type: "question", id, ...component, ...rest }) as v2.Question;

  it.each<[string, v2.Component, v2.ComponentRef, v2.Question]>([
    [
      "fieldId, label, required; options that relabel",
      confirmation,
      {
        type: "question",
        ref: "components/confirmation",
        id: "declaration-confirmed",
        overrides: {
          label: "Declaration",
          options: { confirmed: { label: "I confirm that it is true." } },
          required: required("You must confirm the declaration to continue."),
        },
      },
      placed("declaration-confirmed", confirmation, {
        label: "Declaration",
        options: [option("confirmed", "I confirm that it is true.")],
        required: required("You must confirm the declaration to continue."),
      }),
    ],
    [
      "another option list, and ui.hideLabel",
      confirmation,
      {
        type: "question",
        ref: "components/confirmation",
        id: "regulations-acknowledged",
        overrides: {
          options: [option("acknowledged", "I will follow the regulations.")],
          parts: { label: { visible: false } },
        },
      },
      placed("regulations-acknowledged", confirmation, {
        options: [option("acknowledged", "I will follow the regulations.")],
        parts: { label: { visible: false } },
      }),
    ],
    [
      "a rule the component has, patched by rule id and written whole",
      address,
      {
        type: "question",
        ref: "components/address",
        id: "home-address-1",
        overrides: {
          label: "Address line 1",
          required: required("Enter the first line of the home address"),
          validation: {
            minLength: {
              type: "minLength",
              value: 2,
              message: "Address must be at least 2 characters",
            },
          },
        },
      },
      placed("home-address-1", address, {
        label: "Address line 1",
        required: required("Enter the first line of the home address"),
        validation: [
          {
            id: "minLength",
            type: "minLength",
            value: 2,
            message: "Address must be at least 2 characters",
          },
        ],
      }),
    ],
    [
      "ui.width",
      address,
      {
        type: "question",
        ref: "components/address",
        id: "child-address-line-1",
        overrides: { config: { width: "long" } },
      },
      placed("child-address-line-1", address, { config: { width: "long" } }),
    ],
    [
      "options that append to the component's",
      primarySchool,
      {
        type: "question",
        ref: "components/primary-school",
        overrides: { options: { other: { label: "Other", value: "other" } } },
      },
      placed("primary-school", primarySchool, {
        options: [...primarySchool.options, option("other", "Other")],
      }),
    ],
    [
      "rules the component lacks, in the override's order",
      { kind: "file", label: "Upload document", config: { multiple: false } },
      {
        type: "question",
        ref: "components/upload-document",
        id: "staff-list-upload",
        overrides: {
          label: "Upload a list of your staff",
          required: required("Upload a list of your staff."),
          validation: {
            fileTypes: {
              type: "fileTypes",
              value: ["application/pdf", "image/jpeg", "image/png"],
              message: "The staff list must be a PDF, JPG or PNG.",
            },
            itemMaxSize: {
              type: "maxFileSize",
              value: 5,
              unit: "MB",
              message: "The staff list must be smaller than 5MB.",
            },
          },
        },
      },
      {
        type: "question",
        id: "staff-list-upload",
        kind: "file",
        label: "Upload a list of your staff",
        required: required("Upload a list of your staff."),
        validation: [
          {
            id: "fileTypes",
            type: "fileTypes",
            value: ["application/pdf", "image/jpeg", "image/png"],
            message: "The staff list must be a PDF, JPG or PNG.",
          },
          {
            id: "itemMaxSize",
            type: "maxFileSize",
            value: 5,
            unit: "MB",
            message: "The staff list must be smaller than 5MB.",
          },
        ],
        config: { multiple: false },
      },
    ],
    [
      "required { value: false } with no error, written whole",
      { kind: "text", label: "Name", required: required("Name is required") },
      {
        type: "question",
        ref: "components/name",
        overrides: {
          required: { value: false, message: "This field is required" },
        },
      },
      {
        type: "question",
        id: "name",
        kind: "text",
        label: "Name",
        required: { value: false, message: "This field is required" },
      },
    ],
    [
      "geocodeTargets",
      {
        kind: "address-lookup",
        label: "Address",
        config: { width: "long" },
      },
      {
        type: "question",
        ref: "components/address-lookup",
        id: "business-location-address-line-1",
        overrides: {
          label: "Address line 1",
          config: {
            targets: {
              line2: "business-location-address-line-2",
              parish: "business-location-parish",
              coordinates: "business-location-address-coordinates",
            },
          },
        },
      },
      {
        type: "question",
        id: "business-location-address-line-1",
        kind: "address-lookup",
        label: "Address line 1",
        config: {
          width: "long",
          targets: {
            line2: "business-location-address-line-2",
            parish: "business-location-parish",
            coordinates: "business-location-address-coordinates",
          },
        },
      },
    ],
    [
      "behaviours fieldArray",
      { kind: "phone", label: "Telephone number" },
      {
        type: "question",
        ref: "components/telephone",
        id: "applicant-phone",
        overrides: {
          repeat: { min: 1, max: 4, addLabel: "Add another telephone number" },
        },
      },
      {
        type: "question",
        id: "applicant-phone",
        kind: "phone",
        label: "Telephone number",
        repeat: { min: 1, max: 4, addLabel: "Add another telephone number" },
      },
    ],
    [
      "a block child, with isHidden",
      { kind: "date", label: "Date of birth" },
      {
        type: "question",
        ref: "components/date-of-birth",
        visible: false,
      },
      {
        type: "question",
        id: "date-of-birth",
        kind: "date",
        label: "Date of birth",
        visible: false,
      },
    ],
  ])("%s", (_, component, ref, question) => {
    ok(v2.componentRefSchema)(ref);
    expect(v2.applyOverrides(component, ref)).toEqual(question);
  });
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
