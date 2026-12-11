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
    expect(markdownBlocks(body, "intro", ["m"])).toEqual([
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
