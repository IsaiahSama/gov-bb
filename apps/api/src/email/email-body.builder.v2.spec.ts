import { NotFoundException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import type { PlacedForm } from "@govtech-bb/form-runtime";
import type { v2 } from "@govtech-bb/form-types";
import { hydrateDefinition } from "@/registry/hydrate-definition";
import { v2Definition } from "@/forms/form-definitions/__fixtures__/v2-definition";
import {
  WORKED_EXAMPLE_ANSWERS as answers,
  submitV1,
  submitV2 as submitted,
  v1Recipe,
} from "@/forms/form-definitions/__fixtures__/v2-submission";
import { EmailBodyBuilder } from "./email-body.builder";

const config = (landingUrl?: string) =>
  ({
    get: (key: string) => (key === "app.landingUrl" ? landingUrl : undefined),
  }) as unknown as ConfigService;

const builderFor = (definition: PlacedForm, landingUrl?: string) =>
  new EmailBodyBuilder(
    {
      findV2ByFormId: vi.fn().mockResolvedValue({ definition }),
    } as never,
    config(landingUrl),
  );

const question = (id: string, fields: object = {}) => ({
  type: "question",
  id,
  label: `Label ${id}`,
  kind: "text",
  ...fields,
});
const yesNo = (id: string) =>
  question(id, {
    kind: "choice",
    options: ["yes", "no"].map((value) => ({ id: value, label: value, value })),
    config: { selection: "single", presentation: "radio" },
  });
const form = (steps: unknown[], fields: object = {}): PlacedForm =>
  ({
    schemaVersion: 2,
    id: "test-form",
    title: "Test form",
    mode: "application",
    locale: "en-GB",
    timeZone: "America/Barbados",
    settings: { visibility: "public", hiddenAnswers: "retain" },
    steps,
    ...fields,
  }) as unknown as PlacedForm;
const review = {
  id: "check-your-answers",
  role: "review",
  title: "Check",
  elements: [],
};

afterEach(() => vi.useRealTimers());

/* ── parity: #88's worked example against its v1 recipe ───────────────────── */

describe("a converted form's email", () => {
  const { contract } = v1Recipe();

  it.each([
    ["routed to a polyclinic", "Maurice Byer Polyclinic"],
    ["routed nowhere", undefined],
  ])("is the v1 recipe's, %s", async (_, polyclinic) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T15:00:00.000Z"));
    const resolvedCatchment = polyclinic
      ? {
          polyclinic,
          polyclinicContact:
            "Maurice Byer Polyclinic - [(246) 536-3214](tel:+12465363214), [MBPC.apps@health.gov.bb](mailto:MBPC.apps@health.gov.bb)",
          programmeCode: "OFFENSIVE_MATTER_LICENCE_MBPC",
        }
      : undefined;
    const definition = hydrateDefinition(
      (await v2Definition()) as v2.FormDefinition,
    );
    const event = await submitted(definition, answers, { resolvedCatchment });

    const v2Email = await builderFor(definition, "https://alpha.gov.bb/").build(
      event,
    );
    const v1Email = await new EmailBodyBuilder(
      { findByFormId: vi.fn().mockResolvedValue(contract) } as never,
      config("https://alpha.gov.bb/"),
    ).build(
      submitV1(contract, answers, { resolvedCatchment, meta: event.meta }),
    );

    expect(v2Email).toEqual(v1Email);
    // What the comparison covers: a hidden page and hidden questions left
    // out, a repeating page's entries, a question repeat, option labels, the
    // declaration, and the confirmation guidance with its polyclinic.
    expect(v2Email.sections.map((s) => s.title)).toEqual([
      "Who are you applying for?",
      "Your details",
      "Tell us about the person you are applying for",
      "Where is the business or operator located?",
      "Tell us about the vehicle (1)",
      "Tell us about the vehicle (2)",
      "Confirm and submit your application",
    ]);
    expect(v2Email.markdownHtml).toContain(
      polyclinic ? `<strong>${polyclinic}</strong>` : "your local polyclinic",
    );
    expect(v2Email.markdownHtml).toContain(
      '<li>Maurice Byer Polyclinic - <a href="tel:+12465363214">',
    );
  });
});

/* ── the confirmation page's guidance ─────────────────────────────────────── */

describe("the confirmation guidance", () => {
  const definition = form(
    [
      {
        id: "about",
        role: "questions",
        title: "About",
        elements: [question("name"), yesNo("inspect")],
      },
      review,
      {
        id: "done",
        role: "confirmation",
        title: "Done",
        elements: [
          {
            id: "intro",
            type: "content",
            kind: "heading",
            config: { level: 3 },
            content: ["Thanks, ", { answer: "name" }],
          },
          {
            id: "inspection",
            type: "content",
            kind: "paragraph",
            visible: false,
            content: "An officer will inspect it.",
          },
          {
            id: "steps",
            type: "content",
            kind: "list",
            content: [
              "Reference ",
              { context: "submissionReference", marks: ["bold"] },
            ],
            config: {
              ordered: true,
              items: [
                {
                  id: "read",
                  content: [
                    {
                      link: { context: "landingUrl", path: "/guide" },
                      content: "Read the guide",
                    },
                  ],
                  items: [{ id: "keep", content: "Keep it" }],
                },
                { id: "wait", content: "Wait", visible: false },
              ],
            },
          },
          {
            id: "note",
            type: "content",
            kind: "callout",
            content: "Bring <ID> & proof",
            config: {
              blocks: [
                {
                  id: "more",
                  type: "content",
                  kind: "paragraph",
                  content: "Ask at the desk.",
                },
              ],
            },
          },
          {
            id: "contacts",
            type: "content",
            kind: "list",
            content: "",
            config: { items: { context: "polyclinicContact" } },
          },
        ],
      },
    ],
    {
      logic: [
        {
          id: "show-inspection",
          when: { op: "selected", question: "inspect", option: "yes" },
          actions: [
            { type: "setVisible", targets: ["inspection"], value: true },
            {
              type: "setVisible",
              targets: [{ list: "steps", item: "wait" }],
              value: true,
            },
          ],
        },
      ],
    },
  );

  it("renders the page logic shows, its references filled and text escaped", async () => {
    const event = await submitted(
      definition,
      { about: { name: "<Ada>", inspect: "no" } },
      {
        resolvedCatchment: {
          polyclinic: "St. Philip Polyclinic",
          polyclinicContact: "St. Philip - [123](tel:+1123)",
        } as never,
      },
    );

    const email = await builderFor(definition, "https://forms.example/").build(
      event,
    );

    expect(email.markdownHtml).toBe(
      "<h3>Thanks, &lt;Ada&gt;</h3>\n" +
        "<p>Reference <strong>REF-1</strong></p>\n" +
        "<ol>\n" +
        '<li><a href="https://forms.example/guide">Read the guide</a>\n<ol>\n<li>Keep it</li>\n</ol>\n</li>\n' +
        "</ol>\n" +
        "<p>Bring &lt;ID&gt; &amp; proof</p>\n" +
        "<p>Ask at the desk.</p>\n" +
        '<ul>\n<li>St. Philip - <a href="tel:+1123">123</a></li>\n</ul>\n',
    );
  });

  it("shows the blocks a rule shows", async () => {
    const event = await submitted(definition, {
      about: { name: "Ada", inspect: "yes" },
    });

    const { markdownHtml } = await builderFor(definition).build(event);

    expect(markdownHtml).toContain("<p>An officer will inspect it.</p>\n");
    expect(markdownHtml).toContain("<li>Wait</li>\n");
    expect(markdownHtml).toContain('href="https://alpha.gov.bb/guide"');
  });

  it("is left out when the form has no confirmation page", async () => {
    const plain = form([definition.steps[0], review]);
    const event = await submitted(plain, { about: { name: "Ada" } });

    expect(await builderFor(plain).build(event)).not.toHaveProperty(
      "markdownHtml",
    );
  });
});

/* ── the higher-risk signal ───────────────────────────────────────────────── */

describe("the higher-risk signal", () => {
  const accordion = question("activities", {
    kind: "choice",
    options: ["cooking", "music", "grilling"].map((value) => ({
      id: value,
      label: `Label ${value}`,
      value,
    })),
    config: {
      selection: "multiple",
      presentation: "accordion",
      groups: [
        {
          id: "food",
          label: "Food",
          higherRisk: true,
          optionIds: ["cooking", "grilling"],
        },
        { id: "other", label: "Other", optionIds: ["music"] },
      ],
    },
  });

  it.each([
    [["music", "grilling"], "Yes"],
    [["music"], "No"],
  ])("answers %j with %s", async (activities, value) => {
    const definition = form([
      { id: "about", role: "questions", title: "About", elements: [accordion] },
      review,
    ]);
    const event = await submitted(definition, { about: { activities } });

    const { sections } = await builderFor(definition).build(event);

    expect(sections.at(-1)).toEqual({
      title: "Higher-risk assessment",
      fields: [{ label: "Higher-risk items selected", value }],
    });
  });

  it("is left out of a form with no accordion", async () => {
    const definition = form([
      {
        id: "about",
        role: "questions",
        title: "About",
        elements: [question("name")],
      },
      review,
    ]);
    const event = await submitted(definition, { about: { name: "Ada" } });

    const { sections } = await builderFor(definition).build(event);

    expect(sections.map((s) => s.title)).toEqual(["About"]);
  });
});

/* ── the per-form suppression ─────────────────────────────────────────────── */

describe("chat-feedback's declaration", () => {
  const steps = [
    {
      id: "about",
      role: "questions",
      title: "About",
      elements: [question("name")],
    },
    review,
    {
      // Not today's id: the page is found by its role.
      id: "agreement",
      role: "declaration",
      title: "Declaration",
      elements: [question("agreed")],
    },
  ];
  const answers = { about: { name: "Ada" }, agreement: { agreed: "yes" } };

  it.each([
    ["chat-feedback", ["About"]],
    ["another-form", ["About", "Declaration"]],
  ])("in %s's email: %j", async (id, titles) => {
    const definition = form(steps, { id });
    const event = await submitted(definition, answers);

    const { sections } = await builderFor(definition).build(event);

    expect(sections.map((s) => s.title)).toEqual(titles);
  });
});

it("fails when the v2 form no longer resolves", async () => {
  const definition = form([
    {
      id: "about",
      role: "questions",
      title: "About",
      elements: [question("name")],
    },
    review,
  ]);
  const event = await submitted(definition, { about: { name: "Ada" } });
  const builder = new EmailBodyBuilder(
    { findV2ByFormId: vi.fn().mockResolvedValue(null) } as never,
    config(),
  );

  await expect(builder.build(event)).rejects.toBeInstanceOf(NotFoundException);
});
