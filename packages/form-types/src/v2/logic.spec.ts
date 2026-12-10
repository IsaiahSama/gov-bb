import { v2 } from "../index";

const ok =
  (schema: { safeParse: (value: unknown) => { success: boolean } }) =>
  (value: unknown) =>
    expect(schema.safeParse(value).success).toBe(true);
const bad =
  (schema: { safeParse: (value: unknown) => { success: boolean } }) =>
  (value: unknown) =>
    expect(schema.safeParse(value).success).toBe(false);

const answer = (id: string): v2.Reference => ({ answer: id });
const selected = (question: string, option: string): v2.Condition => ({
  op: "selected",
  question,
  option,
});
const show = (...targets: string[]): v2.LogicAction => ({
  type: "setVisible",
  targets,
  value: true,
});

describe("v2 logicActionSchema", () => {
  it.each<v2.LogicAction>([
    show("event-details"),
    {
      type: "setVisible",
      targets: [
        { question: "services", option: "nursing" },
        { question: "applicant-nid", part: "hint" },
        { question: "applicant-nid", part: "input" },
        { list: "documents-you-need", item: "birth-certificate" },
      ],
      value: false,
    },
    { type: "setRequired", target: "applicant-nid", value: false },
    { type: "setLabel", target: "event-name", value: "Name of location" },
    {
      type: "setHint",
      target: "owns-property",
      value:
        "Include land or property you own on your own or with someone else.",
    },
    {
      type: "setTitle",
      target: "birth-details",
      value: [
        "Provide ",
        { answer: "first-name", fallback: "the" },
        " details",
      ],
    },
    {
      type: "setValue",
      target: "total-fee",
      value: { op: "multiply", args: [answer("room-count"), 25] },
    },
    {
      type: "error",
      target: "date-of-birth",
      message: "You must be 18 or over",
    },
    { type: "goTo", from: "eligibility", target: "not-eligible" },
    { type: "setCompletionEnabled", target: "eligibility", value: false },
  ])("accepts %j", ok(v2.logicActionSchema));

  it.each([
    { type: "setVisible", targets: [], value: true },
    // A step-qualified path: ids are form-unique (#64).
    {
      type: "setVisible",
      targets: ["child-details.relationship"],
      value: true,
    },
    {
      type: "setVisible",
      targets: [{ question: "applicant-nid", part: "options" }],
      value: true,
    },
    {
      type: "setVisible",
      targets: [{ question: "services", option: "" }],
      value: true,
    },
    { type: "setVisible", target: "event-details", value: true },
    { type: "setRequired", target: "applicant-nid", value: "false" },
    { type: "setRequired", targets: ["applicant-nid"], value: false },
    { type: "setHint", target: "owns-property" },
    { type: "setDescription", target: "event-details", value: "About" },
    { type: "error", target: "date-of-birth", message: "" },
    // The canvas's shapes: at form level these name their page.
    { type: "goTo", target: "not-eligible" },
    { type: "setCompletionEnabled", value: false },
    { type: "goTo", from: "eligibility", target: "not-eligible", value: true },
  ])("rejects %j", bad(v2.logicActionSchema));

  // Every field that names an element is an id (#64), and every value has
  // its own type.
  it.each([
    { type: "setRequired", target: "applicant.nid", value: false },
    { type: "setCompletionEnabled", target: "eligibility_page", value: false },
    { type: "setLabel", target: "event.name", value: "Name of location" },
    { type: "setHint", target: "owns_property", value: "Include land" },
    { type: "setTitle", target: "event-organiser.details", value: "About" },
    { type: "setValue", target: "total_fee", value: 1 },
    { type: "error", target: "date_of_birth", message: "You must be 18" },
    { type: "goTo", from: "eligibility.check", target: "not-eligible" },
    { type: "goTo", from: "eligibility", target: "not_eligible" },
    {
      type: "setVisible",
      targets: [{ question: "applicant.nid", part: "hint" }],
      value: true,
    },
    {
      type: "setVisible",
      targets: [{ question: "services.type", option: "nursing" }],
      value: true,
    },
    // Option ids are kebab-case too (#84).
    {
      type: "setVisible",
      targets: [{ question: "services", option: "Nursing" }],
      value: true,
    },
    {
      type: "setVisible",
      targets: [{ list: "documents_you_need", item: "birth-certificate" }],
      value: true,
    },
    {
      type: "setVisible",
      targets: [{ list: "documents-you-need", item: "birth_certificate" }],
      value: true,
    },
    {
      type: "setValue",
      target: "total-fee",
      value: { op: "add", args: [1] },
    },
    { type: "setLabel", target: "event-name", value: 5 },
    { type: "setVisible", targets: ["event-details"], value: "true" },
    { type: "error", target: "date-of-birth", message: " " },
  ])("rejects a loosened field in %j", bad(v2.logicActionSchema));
});

describe("v2 logicRuleSchema", () => {
  const perEntry: v2.LogicRule = {
    id: "show-work-end-date",
    when: selected("still-in-role", "no"),
    actions: [show("work-end-date")],
    scope: "work-experience-details",
  };

  it.each<v2.LogicRule>([
    { id: "show-event-details", when: true, actions: [show("event-details")] },
    {
      id: "title-1",
      when: { op: "empty", value: answer("career") },
      actions: [
        show("career-hint"),
        { type: "setTitle", target: "career", value: "Your career" },
      ],
      enabled: false,
    },
    perEntry,
    // Whether a setVisible target is a page needs the whole form (#90).
    { ...perEntry, actions: [show("work-experience-details")] },
  ])("accepts %j", ok(v2.logicRuleSchema));

  it.each([
    { id: "show-event-details", when: true, actions: [] },
    { id: "show-event-details", actions: [show("event-details")] },
    { id: "Show event details", when: true, actions: [show("event-details")] },
    { id: "show-event-details", when: "yes", actions: [show("event-details")] },
    { ...perEntry, scope: "work_experience_details" },
    { ...perEntry, group: "work" },
    { ...perEntry, enabled: "no" },
  ])("rejects %j", bad(v2.logicRuleSchema));

  it.each<v2.LogicAction>([
    { type: "setTitle", target: "work-experience-details", value: "Job" },
    { type: "goTo", from: "work-experience-details", target: "declaration" },
    {
      type: "setCompletionEnabled",
      target: "work-experience-details",
      value: false,
    },
  ])("rejects a rule with a scope that holds %j", (action) => {
    const result = v2.logicRuleSchema.safeParse({
      ...perEntry,
      actions: [show("work-end-date"), action],
    });
    expect(result.error?.issues.map(({ message }) => message)).toEqual([
      "A rule with a scope changes only its entry, never a page",
    ]);
  });
});

describe("v2 logicSchema", () => {
  const rule = (id: string): v2.LogicRule => ({
    id,
    when: true,
    actions: [show("event-details")],
  });

  it("accepts no rules", () => ok(v2.logicSchema)([]));

  it("accepts rules with their own ids", () =>
    ok(v2.logicSchema)([rule("show-page"), rule("title-1")]));

  // The canvas repeats rule ids across logic blocks (get-birth-certificate
  // has `show-page` three times); one form-level list can't.
  it("rejects a rule id used twice", () => {
    expect(
      v2.logicSchema
        .safeParse([rule("show-page"), rule("show-page")])
        .error?.issues.map(({ message }) => message),
    ).toEqual(["Each rule id must be unique"]);
  });
});

// One case per row of the module's table that becomes rules, from the
// recipes named. These check that each v2 shape parses; what it evaluates to
// is #109's.
describe("v1 behaviours convert to v2 rules", () => {
  it.each<[string, v2.LogicRule[]]>([
    [
      "fieldConditionalOn, two on one target (apply-for-funeral-embalmer-licence)",
      [
        {
          id: "show-embalmer-evidence",
          when: {
            op: "all",
            conditions: [
              { op: "eq", left: answer("use-reference-letter"), right: true },
              selected("application-type", "new"),
            ],
          },
          actions: [show("embalmer-evidence")],
        },
      ],
    ],
    [
      "stepConditionalOn on a repeating step (post-office-redirection-individual)",
      [
        {
          id: "show-minor-details",
          when: selected("dependents-any-minor-dependents", "yes"),
          actions: [show("minor-details")],
        },
      ],
    ],
    [
      "optionalIf (apply-for-conductor-licence)",
      [
        {
          id: "applicant-nid-optional",
          when: { op: "eq", left: answer("passport-toggle"), right: true },
          actions: [
            { type: "setRequired", target: "applicant-nid", value: false },
          ],
        },
      ],
    ],
    [
      "fieldConditionalOn in a repeatable step, read in the entry and outside it",
      [
        {
          id: "show-work-end-date",
          when: selected("still-in-role", "no"),
          actions: [show("work-end-date")],
          scope: "work-experience-details",
        },
        {
          id: "show-minor-first-name",
          when: {
            op: "selected",
            question: "dependents-any-minor-dependents",
            option: "yes",
            scope: "form",
          },
          actions: [show("minor-first-name")],
          scope: "minor-details",
        },
      ],
    ],
    [
      "conditionalTitle (get-birth-certificate)",
      [
        {
          id: "birth-details-title",
          when: selected("applying-for-yourself", "yes"),
          actions: [
            {
              type: "setTitle",
              target: "birth-details",
              value: "Provide your birth details",
            },
          ],
        },
      ],
    ],
    [
      "conditionalLabel and conditionalHint, the label entries reversed (nhc-rental-application)",
      [
        {
          id: "owns-property-label-married",
          when: selected("marital-status", "married"),
          actions: [
            {
              type: "setLabel",
              target: "owns-property",
              value: "Do you or your spouse own land or property?",
            },
          ],
        },
        {
          id: "owns-property-label-joint",
          when: selected("applying-with", "with-another-person"),
          actions: [
            {
              type: "setLabel",
              target: "owns-property",
              value: "Do you own any land or property?",
            },
          ],
        },
        {
          id: "owns-property-hint-joint",
          when: selected("applying-with", "with-another-person"),
          actions: [
            {
              type: "setHint",
              target: "owns-property",
              value:
                "Include land or property you own on your own or with someone else.",
            },
          ],
        },
      ],
    ],
    [
      "conditionalMarkdown tokens of whole paragraphs (apply-for-temporary-restaurant-permit)",
      [
        {
          id: "inspection-no-food-licence",
          when: selected("has-food-licence", "no"),
          actions: [
            show("inspection-no-food-licence"),
            {
              type: "setVisible",
              targets: ["inspection-default"],
              value: false,
            },
          ],
        },
        {
          id: "officer-request-organiser",
          when: selected("is-organiser", "yes"),
          actions: [show("officer-request", "officer-request-fees")],
        },
      ],
    ],
  ])("%s", (_, rules) => ok(v2.logicSchema)(rules));
});
