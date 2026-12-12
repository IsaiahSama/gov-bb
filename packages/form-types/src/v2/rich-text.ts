import { z } from "zod";
import { referenceSchema } from "./expressions";
import { idSchema } from "./ids";

/*
 * Rich text and content blocks (#81).
 *
 * v2 text is the canvas's `RichText` (apps/editor_v2/src/forms/formats/
 * native/schema/types.ts): a plain string, or a list of inline parts. Inline
 * parts are text, text with marks, links, line breaks and display references.
 * A body with paragraphs, headings or lists is a list of content blocks.
 * Nothing is markdown and nothing is a `{token}`. This module defines shapes
 * only; nothing renders them yet.
 *
 * Display references are #68's references (an answer, a calculated value or a
 * context), shown in text. `format` sets how the value reads, as in the canvas
 * (a format must suit the value's type, which `validateDefinition` checks,
 * #90). With no `format`, the value shows as stored: a number without digit
 * grouping. A missing value shows `fallback`, or nothing.
 *
 * Beyond the canvas, to keep the 95 live forms reading the same:
 * - A display reference can carry `marks`, which apply to its `fallback`
 *   too: every `{polyclinic}` is bold, fallback included.
 * - A list item can hold one level of `items` (2 confirmation pages).
 * - A callout can hold more paragraphs in `config.blocks` (4 warnings).
 * - Contexts for today's confirmation tokens (F4). The polyclinic two exist
 *   once the form is submitted, like `submissionReference`, and are missing
 *   before. Any page may use them; confirmation pages are where they help.
 *   - `{ context: "polyclinic" }`, a display reference: the polyclinic
 *     catchment routing chose. The API's routing result
 *     (`resolvedCatchment.polyclinic`), which the forms app reads from the
 *     submit response's `meta.resolvedPolyclinic`. Missing when the form is
 *     not routed or nothing resolved; converted forms set today's fallback,
 *     "your local polyclinic".
 *   - `{ context: "polyclinicContact" }`, a list's `items`: that polyclinic's
 *     contact line (`POLYCLINIC_CONTACTS` in packages/form-types, the
 *     API's `CATCHMENT_CONTACT`, the response's
 *     `meta.resolvedPolyclinicContact`). With none resolved, one item per
 *     polyclinic, in name order, as today. Each item is `RichText`: the name,
 *     then a tel link and a mailto link. Those lines are markdown today, so
 *     form-runtime's `polyclinicContactItems` reshapes them, for every
 *     renderer (#67, #78).
 *   - `{ context: "landingUrl", path }`, a link target: the landing site's
 *     origin plus a path from its root. The forms app's `VITE_LANDING_URL` and
 *     the API's `LANDING_BASE_URL`, trailing slashes trimmed, else
 *     https://alpha.gov.bb, as today.
 *
 * Narrower than the canvas: links go to https, http, mailto or tel (the
 * canvas only blocks javascript, data and vbscript), never inside another
 * link, and an expandable holds no expandable. The canvas's `question-label`
 * content kind is left out: nothing in v1 maps to it.
 *
 * Which properties take what. Each schema is the owning issue's.
 *
 * | Property                                   | Takes                            | Schema |
 * | ------------------------------------------ | -------------------------------- | ------ |
 * | question label                             | RichText                         | #84    |
 * | question hint                              | RichText or content blocks       | #84    |
 * | option label, choice group label           | RichText                         | #84    |
 * | page title, page description               | RichText                         | #86    |
 * | page body (v1 step `markdownContent`)      | content blocks in its elements   | #86    |
 * | form description                           | RichText                         | #88    |
 * | content (v1 `content` elements)            | content blocks                   | here   |
 * | setLabel, setTitle and setHint values      | RichText                         | #72    |
 *
 * From v1. v1 plain text (labels, hints, option labels, page and form
 * descriptions) renders as React text, so a line break shows as a space.
 * Markdown (content bodies, step `markdownContent`, a one-option checkbox's
 * option label) goes through react-markdown with GFM. Counts are content
 * elements, then markdown bodies using the feature, over the 95 recipes.
 *
 * | v1                                         | v2                                                          |
 * | ------------------------------------------ | ----------------------------------------------------------- |
 * | plain text                                 | a string; whitespace runs become one space, as shown today  |
 * | content `variant: "text"` (27)             | its body's blocks, in its place                             |
 * | content `variant: "inset"` (11)            | callout, `tone: "inset"`                                    |
 * | content `variant: "warning"` (25)          | callout, `tone: "warning"`. Its first paragraph is `content`, the rest `config.blocks` (4 have 2 or 3) |
 * | content `variant: "details"` (6)           | expandable: `summary` is its `content`, the body its blocks |
 * | content `label` (never shown)              | dropped                                                     |
 * | content revealed by one option of a sibling radio, select or multi-option checkbox (30) | `layout.under` that question and option, shown by setVisible (#72) |
 * | content `ui.indent` (6, all also revealed) | dropped: content ignores it today                           |
 * | a body that becomes several blocks         | the first keeps the element's id; one rule shows them all (#72) |
 * | show-hide holding only notices (3)         | expandable (decided on #84). Today they open to nothing; converted, the notices show (owner decision on #84, 9 Dec 2026) |
 * | paragraph                                  | paragraph                                                   |
 * | text just before a list                    | a paragraph; the list's `content` is ""                     |
 * | `#` to `###` (13, 76)                      | heading, level 1 to 3                                       |
 * | `-` or `*` bullets (2, 22)                 | list                                                        |
 * | nested bullets (0, 2)                      | a list item's `items`                                       |
 * | `1.` numbered list (0, 1)                  | list, `ordered: true`                                       |
 * | `**bold**` (9, 18)                         | `{ text, marks: ["bold"] }`                                 |
 * | `[text](url)` (3, 2)                       | `{ link, content }`                                         |
 * | a bare URL or email (a GFM autolink)       | `{ link: "https://…" or "mailto:…", content }`              |
 * | hard break (two trailing spaces, or a trailing backslash) | `{ break: true }`                            |
 * | soft line break                            | a space                                                     |
 * | `**{polyclinic}**` (0, 14; 17 uses)        | `{ context: "polyclinic", marks: ["bold"], fallback }`      |
 * | `{polyclinicContact}` paragraph (0, 14)    | list, `items: { context: "polyclinicContact" }`             |
 * | `[text]({landingUrl}/path)` (0, 1)         | `{ link: { context: "landingUrl", path }, content }`        |
 * | `conditionalMarkdown` passage of paragraphs (3) | its blocks, hidden, shown by setVisible (#72)          |
 * | `conditionalMarkdown` passage in a sentence (1) | a calculated value (`lookup`), shown as `{ value }`    |
 * | bullets in a one-option checkbox's label (2) | a content block just above it; the option keeps a short label (decided on #84) |
 */

const marksSchema = z.array(
  z.enum(["bold", "italic", "underline", "strikethrough", "code"]),
);
const fractionDigits = z.number().int().min(0).max(20).optional();

export const displayFormatSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("number"), fractionDigits }),
  z.strictObject({
    type: z.literal("currency"),
    currency: z.string().regex(/^[A-Z]{3}$/),
    fractionDigits,
  }),
  z.strictObject({
    type: z.literal("date"),
    style: z.enum(["short", "medium", "long", "full"]).optional(),
  }),
  z.strictObject({ type: z.literal("choice-label") }),
  z.strictObject({
    type: z.literal("boolean-label"),
    trueLabel: z.string().optional(),
    falseLabel: z.string().optional(),
  }),
]);

const display = {
  format: displayFormatSchema.optional(),
  fallback: z.string().optional(),
  marks: marksSchema.optional(),
};
const [answer, value, context] = referenceSchema.options;

export const displayReferenceSchema = z.union([
  answer.extend(display),
  value.extend(display),
  context.extend(display),
  z.strictObject({ context: z.literal("polyclinic"), ...display }),
]);

const inlineSchema = z.union([
  z.string(),
  z.strictObject({ text: z.string(), marks: marksSchema.optional() }),
  z.strictObject({ break: z.literal(true) }),
  displayReferenceSchema,
]);

/** A link target's schemes. The renderer checks a resolved href by it too. */
export const SAFE_LINK_PATTERN = /^(?:https?:\/\/|mailto:|tel:)\S+$/;

/**
 * A landing-site link's `path`: one leading `/`, no whitespace, so the
 * resolved href passes SAFE_LINK_PATTERN. `//host` is another host, not a
 * landing path, and a URL parser reads `\` as `/`, so no `\` either.
 */
export const LANDING_PATH_PATTERN = /^\/(?![/\\])[^\s\\]*$/;

const linkSchema = z.strictObject({
  link: z.union([
    z.string().regex(SAFE_LINK_PATTERN),
    z.strictObject({
      context: z.literal("landingUrl"),
      path: z.string().regex(LANDING_PATH_PATTERN),
    }),
  ]),
  content: z.union([z.string(), z.array(inlineSchema)]),
});

export const richTextSchema = z.union([
  z.string(),
  z.array(z.union([inlineSchema, linkSchema])),
]);
export type RichText = z.infer<typeof richTextSchema>;

/**
 * Where an element sits: under a block, or under one option of a question,
 * where v1 reveals content today. Stored and served (D8; questions.ts says
 * how questions use it).
 */
export const layoutSchema = z.strictObject({
  under: z.union([
    z.strictObject({ block: idSchema }),
    // An option id, unique within its question (#84).
    z.strictObject({ question: idSchema, option: idSchema }),
  ]),
});

const block = {
  id: idSchema,
  type: z.literal("content"),
  content: richTextSchema,
  visible: z.boolean().optional(),
  layout: layoutSchema.optional(),
};

// Item ids are unique within their list, nested items included. A logic rule
// names one as `{ list, item }` (#72).
const listItem = z.strictObject({
  id: idSchema,
  content: richTextSchema,
  visible: z.boolean().optional(),
});
const listItems = z
  .array(listItem.extend({ items: z.array(listItem).min(1).optional() }))
  .min(1)
  .refine((items) => {
    const ids = items.flatMap(({ id, items = [] }) => [
      id,
      ...items.map((child) => child.id),
    ]);
    return new Set(ids).size === ids.length;
  }, "Each list item id must be unique");

const paragraph = z.strictObject({ ...block, kind: z.literal("paragraph") });

const innerBlocks = [
  paragraph,
  z.strictObject({
    ...block,
    kind: z.literal("heading"),
    config: z.strictObject({ level: z.literal([1, 2, 3]) }),
  }),
  // `content` is the first paragraph; `blocks` holds any more.
  z.strictObject({
    ...block,
    kind: z.literal("callout"),
    config: z
      .strictObject({
        tone: z.enum(["inset", "warning"]).optional(),
        blocks: z.array(paragraph).optional(),
      })
      .optional(),
  }),
  // A list's `content` is text before its items.
  z.strictObject({
    ...block,
    kind: z.literal("list"),
    config: z.strictObject({
      ordered: z.boolean().optional(),
      items: z.union([
        listItems,
        z.strictObject({ context: z.literal("polyclinicContact") }),
      ]),
    }),
  }),
] as const;

/** A content block. A callout's tone defaults to inset, a list to bullets. */
export const contentBlockSchema = z.discriminatedUnion("kind", [
  ...innerBlocks,
  // `content` is the summary that opens it.
  z.strictObject({
    ...block,
    kind: z.literal("expandable"),
    config: z.strictObject({
      blocks: z.array(z.discriminatedUnion("kind", innerBlocks)),
    }),
  }),
]);
export type ContentBlock = z.infer<typeof contentBlockSchema>;
