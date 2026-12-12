import { contentBlocks, markdownBlocks, showHideNotices } from "./content";

const POLYCLINIC = { context: "polyclinic", fallback: "your local polyclinic" };

describe("markdownBlocks", () => {
  it("converts v1's markdown subset", () => {
    const body = [
      "## Before you start",
      "",
      "Call **{polyclinic}** or {polyclinic},  ",
      "email help@example.gov.bb or see https://example.gov.bb.",
      "Read [the guide]({landingUrl}/guide) and [more](https://example.gov.bb/more).",
      "",
      "-   **First**",
      "    - nested",
      "     - nested too",
      "- second",
      "continued",
      "",
      "1. one",
      "2. two",
      "",
      "{polyclinicContact}",
    ].join("\n");
    // With the confirmation page's tokens.
    expect(markdownBlocks(body, "intro", ["m"], 1, true)).toEqual([
      {
        id: "intro",
        type: "content",
        kind: "heading",
        content: "Before you start",
        config: { level: 2 },
      },
      {
        id: "intro-2",
        type: "content",
        kind: "paragraph",
        content: [
          "Call ",
          { ...POLYCLINIC, marks: ["bold"] },
          " or ",
          POLYCLINIC,
          ",",
          { break: true },
          "email ",
          {
            link: "mailto:help@example.gov.bb",
            content: "help@example.gov.bb",
          },
          " or see ",
          { link: "https://example.gov.bb", content: "https://example.gov.bb" },
          ". Read ",
          {
            link: { context: "landingUrl", path: "/guide" },
            content: "the guide",
          },
          " and ",
          { link: "https://example.gov.bb/more", content: "more" },
          ".",
        ],
      },
      {
        id: "intro-3",
        type: "content",
        kind: "list",
        content: "",
        config: {
          items: [
            {
              id: "item-1",
              content: [{ text: "First", marks: ["bold"] }],
              items: [
                { id: "item-1-1", content: "nested" },
                { id: "item-1-2", content: "nested too" },
              ],
            },
            { id: "item-2", content: "second continued" },
          ],
        },
      },
      {
        id: "intro-4",
        type: "content",
        kind: "list",
        content: "",
        config: {
          ordered: true,
          items: [
            { id: "item-1", content: "one" },
            { id: "item-2", content: "two" },
          ],
        },
      },
      {
        id: "intro-5",
        type: "content",
        kind: "list",
        content: "",
        config: { items: { context: "polyclinicContact" } },
      },
    ]);
  });

  it.each<[string, string, string]>([
    ["_ emphasis", "an _emphasised_ word", "markdown outside the v1 subset"],
    ["* emphasis", "an *emphasised* word", "markdown outside the v1 subset"],
    ["code", "some `code`", "markdown outside the v1 subset"],
    ["an entity", "fish &amp; chips", "markdown outside the v1 subset"],
    ["a www autolink", "see www.example.com", "markdown outside the v1 subset"],
    ["a quote", "> quoted", "markdown outside the v1 subset"],
    ["a thematic break", "a\n\n---", "markdown outside the v1 subset"],
    ["a code block", "    indented", "markdown outside the v1 subset"],
    ["a table", "| a | b |", "markdown outside the v1 subset"],
    ["markup in bold", "**an _x_**", "markdown inside bold"],
    ["a token S5 converts", "a {inspection}", "{inspection}"],
    ["an unsafe link", "[x](javascript:alert)", "link to javascript:alert"],
    ["a fourth-level heading", "#### Deep", "heading ####"],
    ["a closing # sequence", "## Title ##", "heading ##"],
    ["a list from 2", "2. two", "a numbered list that doesn't start at 1"],
    ["a nested ordered list", "- a\n  1. b", "a nested list v2 can't hold"],
    [
      "a list nested twice",
      "- a\n  - b\n    - c",
      "a nested list v2 can't hold",
    ],
    [
      "an item CommonMark doesn't nest",
      "-   a\n  - b",
      "a list item indented outside a list",
    ],
    ["an empty item", "-", "markdown outside the v1 subset"],
    [
      "a nested list of two bullets",
      "- a\n  - b\n  * c",
      "a nested list v2 can't hold",
    ],
    ["an item of code", "-      code", "markdown outside the v1 subset"],
    [
      "an item of two paragraphs",
      "- a\n\n  more",
      "a list item with more than one paragraph",
    ],
    [
      "a nested item after a blank line",
      "- a\n\n  - b",
      "a nested list v2 can't hold",
    ],
    ["a loose list", "- a\n\n- b", "a loose list"],
    // GFM's URL keeps balanced parentheses; ours would stop short.
    [
      "a URL with parentheses",
      "see https://en.wikipedia.org/wiki/Foo_(bar)",
      "link to https://en.wikipedia.org/wiki/Foo_(bar",
    ],
    [
      "a URL holding a token",
      "see https://a.gov.bb/{inspection}",
      "link to https://a.gov.bb/{inspection}",
    ],
    [
      "a link holding a token",
      "[x](https://a.gov.bb/{inspection})",
      "link to https://a.gov.bb/{inspection}",
    ],
    ["an email in bold", "**a@b.com**", "markdown inside bold"],
    ["a URL in bold", "**https://x.com**", "markdown inside bold"],
    ["bold that ends against a word", "**foo.**bar", "markdown inside bold"],
    ["bold that starts against a word", "a**.b**", "markdown inside bold"],
    ["bold that ends against a letter", "**a.**é", "markdown inside bold"],
    [
      "bold that ends against an emoji",
      "**a.**\u{1F600}",
      "markdown inside bold",
    ],
    ["bold that ends against a mark", "**a.**\u0301", "markdown inside bold"],
    ["bold that ends against a ZWSP", "**a.**\u200B", "markdown inside bold"],
    ["bold that ends against another", "**a.****b**", "markdown inside bold"],
    [
      "a quote after an item",
      "- item\n> quote",
      "markdown outside the v1 subset",
    ],
    ["a break after an item", "- item\n---", "markdown outside the v1 subset"],
    ["an indented heading", " # Title", "markdown outside the v1 subset"],
    ["a heading after a tab", "#\tTitle", "markdown outside the v1 subset"],
    ["a setext heading", "Title\n===", "markdown outside the v1 subset"],
    ["a short setext heading", "Title\n==", "markdown outside the v1 subset"],
    ["a tab-indented code block", "\tcode", "markdown outside the v1 subset"],
    ["a table with no leading pipe", "a | b", "markdown outside the v1 subset"],
    ["a spaced thematic break", "- - -", "markdown outside the v1 subset"],
    // GFM drops these from a URL's end; left as text, they read as markup.
    ["a URL then _", "go https://x.com/a_", "markdown outside the v1 subset"],
    ["a URL then ~", "go https://x.com/a~", "markdown outside the v1 subset"],
    ["a URL then *", "go https://x.com/a*", "markdown outside the v1 subset"],
    ["a URL then ]", "go https://x.com/a]", "markdown outside the v1 subset"],
    // An @ or a URL scheme ours leaves as text, which remark may link.
    ["an email then 's", "a@b.com's office", "markdown outside the v1 subset"],
    ['an email then "', 'a@b.com"', "markdown outside the v1 subset"],
    ["an email then /", "a@b.com/x", "markdown outside the v1 subset"],
    ["an email then &", "a@b.com&", "markdown outside the v1 subset"],
    [
      "an email then a non-ASCII letter",
      "a@b.comé",
      "markdown outside the v1 subset",
    ],
    ["an email after /", "see /a@b.com", "markdown outside the v1 subset"],
    [
      "an email remark starts mid-word",
      "see /a.b@c.co",
      "markdown outside the v1 subset",
    ],
    [
      "an upper-case scheme",
      "HTTPS://x.gov.bb",
      "markdown outside the v1 subset",
    ],
    [
      "a URL glued to a word",
      "foohttps://x.com",
      "markdown outside the v1 subset",
    ],
    // remark links none of these as written.
    ["an email ending in -", "a@b.com-", "link to a@b.com-"],
    ["an email ending in _", "a@b.com_", "link to a@b.com_"],
    ["an email ending in a digit", "a@b.com1", "link to a@b.com1"],
    [
      "a URL ending in an entity",
      "https://x.com/a&amp;",
      "link to https://x.com/a&amp",
    ],
    // remark links no host that holds `_` or starts with punctuation.
    ["a host holding _", "see https://x_y.com", "link to https://x_y.com"],
    ["a host ending in _", "see https://x.com_y", "link to https://x.com_y"],
    ["a host starting with -", "see https://-.com", "link to https://-.com"],
    // An item's text that starts a block holds that block (remark-gfm).
    ...[
      "- # Heading",
      "1. # Title",
      "- > quote",
      "- + x",
      "- 1. x",
      "1. - x",
      "+ + +",
      "- a\n  - # h",
      "- a\n  - + b",
    ].map(
      (body) =>
        [
          `an item ${JSON.stringify(body)}`,
          body,
          "markdown outside the v1 subset",
        ] as [string, string, string],
    ),
    // v1 fills these only on the confirmation page.
    ["{polyclinic} off confirmation", "Call {polyclinic}.", "{polyclinic}"],
    [
      "bold {polyclinic} off confirmation",
      "Call **{polyclinic}**.",
      "markdown inside bold",
    ],
    [
      "{polyclinicContact} off confirmation",
      "{polyclinicContact}",
      "{polyclinicContact}",
    ],
    [
      "{landingUrl} off confirmation",
      "[the guide]({landingUrl}/guide)",
      "link to {landingUrl}/guide",
    ],
  ])("refuses %s", (_, body, construct) => {
    expect(() => markdownBlocks(body, "x", ["m"])).toThrow(
      expect.objectContaining({ construct, path: ["m"] }),
    );
  });

  it("starts a new list at another bullet, as CommonMark does", () => {
    expect(
      markdownBlocks("- a\n* b", "x", []).map(
        (block) => (block as { config?: unknown }).config,
      ),
    ).toEqual([
      { items: [{ id: "item-1", content: "a" }] },
      { items: [{ id: "item-1", content: "b" }] },
    ]);
  });

  it("keeps an & and a _ inside a word as text", () => {
    expect(markdownBlocks("Arts & snake_case", "x", [])).toEqual([
      {
        id: "x",
        type: "content",
        kind: "paragraph",
        content: "Arts & snake_case",
      },
    ]);
  });

  it.each([
    ['Visit "https://x.gov.bb".', "https://x.gov.bb", 'Visit "', '".'],
    ["(https://x.com/a') ok", "https://x.com/a", "(", "') ok"],
  ])(
    "drops a URL's trailing quote in %j, as GFM does",
    (body, url, before, after) => {
      expect(markdownBlocks(body, "x", [])[0]).toMatchObject({
        content: [before, { link: url, content: url }, after],
      });
    },
  );

  it.each(["{landingUrl}/a{b}", "{landingUrl}//x", "{landingUrl}/\\x"])(
    "refuses a link to %s by name",
    (href) => {
      expect(() => markdownBlocks(`[x](${href})`, "x", ["m"], 1, true)).toThrow(
        expect.objectContaining({ construct: `link to ${href}` }),
      );
    },
  );
});

describe("contentBlocks", () => {
  it("makes inset and warning content a callout of paragraphs", () => {
    expect(
      contentBlocks(
        {
          fieldId: "note",
          variant: "warning",
          content: "One.\n\nTwo.",
          ui: { indent: true },
        },
        ["o"],
      ),
    ).toEqual([
      {
        id: "note",
        type: "content",
        kind: "callout",
        content: "One.",
        config: {
          tone: "warning",
          blocks: [
            {
              id: "note-2",
              type: "content",
              kind: "paragraph",
              content: "Two.",
            },
          ],
        },
      },
    ]);
  });

  it("makes details an expandable that opens on its summary", () => {
    expect(
      contentBlocks(
        {
          fieldId: "more",
          variant: "details",
          summary: "Why",
          content: "Because.",
        },
        ["o"],
      ),
    ).toEqual([
      {
        id: "more",
        type: "content",
        kind: "expandable",
        content: "Why",
        config: {
          blocks: [
            {
              id: "more-2",
              type: "content",
              kind: "paragraph",
              content: "Because.",
            },
          ],
        },
      },
    ]);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["its label", { label: "Why" }, "Why"],
    ["Information, v1's default label", {}, "Information"],
  ])("opens a details with no summary on %s", (_, overrides, summary) => {
    expect(
      contentBlocks({ variant: "details", content: "x", ...overrides }, ["o"]),
    ).toMatchObject([{ kind: "expandable", content: summary }]);
  });

  it.each<[string, Record<string, unknown>, string, (string | number)[]]>([
    [
      "a callout holding a list",
      { variant: "inset", content: "- a" },
      "inset content that isn't paragraphs",
      ["o", "content"],
    ],
    [
      "a variant v2 has no block for",
      { variant: "banner" },
      "content variant banner",
      ["o", "variant"],
    ],
    [
      "a ui key besides indent",
      { ui: { width: "long" } },
      "ui.width",
      ["o", "ui", "width"],
    ],
  ])("refuses %s", (_, overrides, construct, path) => {
    expect(() => contentBlocks(overrides, ["o"])).toThrow(
      expect.objectContaining({ construct, path }),
    );
  });
});

describe("showHideNotices", () => {
  it("is an expandable that opens on the show-hide's label", () => {
    expect(
      showHideNotices(
        { fieldId: "help", label: "Get help", content: "Call us." },
        ["o"],
      ),
    ).toEqual({
      id: "help",
      type: "content",
      kind: "expandable",
      content: "Get help",
      config: {
        blocks: [
          {
            id: "help-2",
            type: "content",
            kind: "paragraph",
            content: "Call us.",
          },
        ],
      },
    });
  });
});
