import { v2 } from "../index";

const ok =
  (schema: { safeParse: (value: unknown) => { success: boolean } }) =>
  (value: unknown) =>
    expect(schema.safeParse(value).success).toBe(true);
const bad =
  (schema: { safeParse: (value: unknown) => { success: boolean } }) =>
  (value: unknown) =>
    expect(schema.safeParse(value).success).toBe(false);

const bold = (text: string) => ({ text, marks: ["bold"] });
const block = (kind: string, rest: object = {}) => ({
  id: `a-${kind}`,
  type: "content",
  kind,
  content: "Some text",
  ...rest,
});
const list = (items: unknown, ordered?: boolean) =>
  block("list", { content: "", config: { ordered, items } });
const item = (id: string, rest: object = {}) => ({
  id,
  content: id,
  ...rest,
});

describe("v2 richTextSchema", () => {
  it.each([
    "Plain text",
    "",
    [],
    ["Your reference is ", { context: "submissionReference" }, "."],
    [bold("Ranger or warden"), { break: true }, "9:30am to 5:30pm"],
    [{ text: "Struck", marks: ["italic", "underline", "strikethrough"] }],
    [{ answer: "first-name", fallback: "you" }],
    [{ answer: "still-in-role", scope: "current" }],
    [{ value: "total-fee", format: { type: "currency", currency: "BBD" } }],
    [{ value: "rate", format: { type: "number", fractionDigits: 2 } }],
    [{ context: "today", format: { type: "date", style: "long" } }],
    [{ answer: "application-type", format: { type: "choice-label" } }],
    [
      {
        answer: "has-licence",
        format: { type: "boolean-label", trueLabel: "Yes", falseLabel: "No" },
      },
    ],
    [
      {
        link: "https://alpha.gov.bb/business-trade/food-business-licence",
        content: "Read the guidance",
      },
    ],
    [{ link: "mailto:info@mes.gov.bb", content: "info@mes.gov.bb" }],
    [{ link: "tel:+12465350600", content: [bold("(246) 535-0600")] }],
    [{ link: "http://example.gov.bb", content: "An older site" }],
  ])("accepts %j", ok(v2.richTextSchema));

  it.each([
    42,
    null,
    { text: "Not in a list" },
    [{ text: "x", marks: ["shout"] }],
    [{ text: "x", colour: "red" }],
    [{ break: false }],
    // A page-qualified reference: ids are form-unique (#64).
    [{ answer: "applicant.first-name" }],
    [{ answer: "a", format: { type: "currency", currency: "bbd" } }],
    [{ answer: "a", format: { type: "number", fractionDigits: 21 } }],
    [{ answer: "a", format: { type: "percent" } }],
    [{ answer: "a", format: { type: "date", style: "tiny" } }],
    [{ answer: "a", format: { type: "number", digits: 2 } }],
    [{ answer: "a", fallback: 5 }],
    // landingUrl is only a link target, polyclinicContact only a list's items.
    [{ context: "landingUrl" }],
    [{ context: "polyclinicContact" }],
    // Unsafe or relative link targets.
    [{ link: "javascript:alert(1)", content: "x" }],
    [{ link: " javascript:alert(1)", content: "x" }],
    [{ link: "java\tscript:alert(1)", content: "x" }],
    [{ link: "data:text/html,<p>x</p>", content: "x" }],
    [{ link: "/business-trade", content: "x" }],
    [{ link: "#section", content: "x" }],
    [{ link: "https://", content: "x" }],
    // No link inside a link.
    [
      {
        link: "https://alpha.gov.bb",
        content: [{ link: "https://alpha.gov.bb", content: "x" }],
      },
    ],
  ])("rejects %j", bad(v2.richTextSchema));
});

describe("v2 confirmation contexts", () => {
  // Each case is one inline part, wrapped in RichText's list here.
  it.each([
    // {polyclinic}: bold, with today's fallback.
    {
      context: "polyclinic",
      marks: ["bold"],
      fallback: "your local polyclinic",
    },
    // [Mass events]({landingUrl}/business-trade/…)
    {
      link: {
        context: "landingUrl",
        path: "/business-trade/temporary-restaurants-what-you-need-to-know#what-counts-as-a-mass-event",
      },
      content: "Mass events",
    },
    // Kept exactly as written: a trailing slash, a query and a fragment.
    { link: { context: "landingUrl", path: "/x/" }, content: "x" },
    { link: { context: "landingUrl", path: "/q?x=1#a" }, content: "x" },
  ])("accepts %j", (inline) => ok(v2.richTextSchema)([inline]));

  it.each([
    // The path is appended to the landing origin, so it starts at its root.
    { link: { context: "landingUrl", path: "business-trade" }, content: "x" },
    // A space fails SAFE_LINK_PATTERN once resolved, so the link would
    // vanish. A leading `//` reads as another host, which editor_v2 (#289)
    // doesn't treat as a landing-site link.
    { link: { context: "landingUrl", path: "/a b" }, content: "x" },
    { link: { context: "landingUrl", path: "/a\tb" }, content: "x" },
    { link: { context: "landingUrl", path: "/a\u00a0b" }, content: "x" },
    { link: { context: "landingUrl", path: "//x" }, content: "x" },
    // A URL parser reads `\` as `/`, so `/\x` is `//x` too.
    { link: { context: "landingUrl", path: "/\\x" }, content: "x" },
    { link: { context: "landingUrl", path: "/a\\b" }, content: "x" },
    { link: { context: "landingUrl" }, content: "x" },
    { link: { context: "polyclinic", path: "/x" }, content: "x" },
  ])("rejects %j", (inline) => bad(v2.richTextSchema)([inline]));

  it("fills a list's items from polyclinicContact", () => {
    ok(v2.contentBlockSchema)(list({ context: "polyclinicContact" }));
    bad(v2.contentBlockSchema)(list({ context: "polyclinic" }));
  });
});

describe("v2 contentBlockSchema", () => {
  it.each([
    block("paragraph"),
    block("paragraph", { visible: false }),
    block("paragraph", { content: [bold("Caretaker")] }),
    ...[1, 2, 3].map((level) => block("heading", { config: { level } })),
    block("callout"),
    block("callout", { config: {} }),
    block("callout", { config: { tone: "inset" } }),
    block("callout", { config: { tone: "warning" } }),
    // nhc-rental-application's citizen-notice: two paragraphs.
    block("callout", {
      content: [bold("You cannot use this service")],
      config: {
        tone: "warning",
        blocks: [
          block("paragraph", {
            id: "citizen-notice-2",
            content: "All applicants must be Barbadian citizens.",
          }),
        ],
      },
    }),
    // A warning revealed by the radio option it sits under.
    block("callout", {
      config: { tone: "warning" },
      layout: {
        under: { question: "swimming-pool-licence-applied", option: "no" },
      },
    }),
    block("paragraph", { layout: { under: { block: "passport-toggle" } } }),
    list([item("licence"), item("licence-book")]),
    list([item("letter"), item("licence-book")], true),
    // One level of nesting, as in two confirmation pages.
    list([
      item("sent-to-principal"),
      item("school-checks", {
        items: [item("child-eligible"), item("no-other-claim")],
      }),
    ]),
    list([item("a", { visible: false })]),
    block("expandable", {
      content: "Ranger, warden and caretaker working hours",
      config: {
        blocks: [
          block("paragraph", { content: [bold("Ranger or warden")] }),
          list([item("summer")]),
          block("heading", { config: { level: 3 } }),
          block("callout", { config: { tone: "inset" } }),
        ],
      },
    }),
    block("expandable", { config: { blocks: [] } }),
  ])("accepts %j", ok(v2.contentBlockSchema));

  it.each([
    block("question-label"),
    block("details"),
    { ...block("paragraph"), type: "question" },
    { ...block("paragraph"), key: "note" },
    { ...block("paragraph"), id: "Note" },
    block("paragraph", { config: {} }),
    block("heading"),
    block("heading", { config: { level: 4 } }),
    block("callout", { config: { tone: "error" } }),
    // A callout holds paragraphs only.
    block("callout", {
      config: { blocks: [block("heading", { config: { level: 2 } })] },
    }),
    block("paragraph", {
      layout: { under: { question: "step.question", option: "yes" } },
    }),
    block("paragraph", { layout: { under: { block: "step.block" } } }),
    block("paragraph", { layout: { under: { question: "q", option: "" } } }),
    block("paragraph", { layout: { under: { question: "q", option: "Yes" } } }),
    block("paragraph", { layout: { indent: true } }),
    list([]),
    block("list", { content: "" }),
    list([item("same"), item("same")]),
    list([item("same", { items: [item("same")] })]),
    list([item("a", { items: [] })]),
    // Only one level of nesting.
    list([item("a", { items: [item("b", { items: [item("c")] })] })]),
    list([{ id: "a" }]),
    list([item("Step.item")]),
    block("expandable"),
    // No expandable inside an expandable.
    block("expandable", {
      config: { blocks: [block("expandable", { config: { blocks: [] } })] },
    }),
  ])("rejects %j", bad(v2.contentBlockSchema));
});

// The temporary restaurant permit's confirmation body, written as v2 blocks by
// the module's table. It uses every confirmation token, bold text and a list.
it("expresses a v1 confirmation body as v2 blocks", () => {
  const paragraph = (id: string, content: unknown, visible?: boolean) => ({
    id,
    type: "content",
    kind: "paragraph",
    content,
    visible,
  });
  const body = [
    paragraph("copy-sent", [
      "A copy of your request has been sent to the email address you gave and to the Environmental Health Department at ",
      {
        context: "polyclinic",
        marks: ["bold"],
        fallback: "your local polyclinic",
      },
      ".",
    ]),
    {
      id: "what-happens-next",
      type: "content",
      kind: "heading",
      content: "What happens next",
      config: { level: 2 },
    },
    // conditionalMarkdown {inspection}: one passage per variant, shown by
    // setVisible (#72).
    paragraph(
      "inspection-may",
      [
        "An Environmental Health Officer ",
        bold("may"),
        " arrange an inspection …",
      ],
      false,
    ),
    paragraph(
      "inspection-will",
      ["Because you do not already have …, an officer ", bold("will"), " …"],
      false,
    ),
    paragraph("obtaining-your-permit", [bold("Obtaining your permit:")]),
    {
      id: "permit-points",
      type: "content",
      kind: "list",
      content: "",
      config: {
        items: [
          {
            id: "mass-events",
            content: [
              {
                link: {
                  context: "landingUrl",
                  path: "/business-trade/temporary-restaurants-what-you-need-to-know#what-counts-as-a-mass-event",
                },
                content: "Mass events",
              },
              " - your permit is issued at the event, not in advance.",
            ],
          },
        ],
      },
    },
    {
      id: "contact",
      type: "content",
      kind: "heading",
      content: "Contact",
      config: { level: 2 },
    },
    paragraph(
      "contact-help",
      "If you need help, contact your Environmental Health Service office.",
    ),
    {
      id: "polyclinic-contacts",
      type: "content",
      kind: "list",
      content: "",
      config: { items: { context: "polyclinicContact" } },
    },
  ];
  for (const element of body) ok(v2.contentBlockSchema)(element);
});
