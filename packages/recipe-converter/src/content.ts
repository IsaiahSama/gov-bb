import { v2, type Condition } from "@govtech-bb/form-types";
import { only, refuse, text, type Path } from "./question";

/*
 * v1 content (#262): `components/content` refs, a show-hide that holds only
 * notices, and the markdown in them and in a step's `markdownContent`.
 *
 * Markdown becomes v2 rich text and content blocks: the
 * subset in form-types' v2/rich-text.ts "From v1" table, by hand, with no
 * remark dependency (#262). Anything else that markdown would draw (emphasis
 * with `_` or one `*`, code, quotes, tables, HTML, a `{token}` the table
 * doesn't name, …) is refused, so nothing converts to text that reads
 * differently. The api spec checks this against remark-gfm over every body
 * in the recipes.
 */

type Inline = Exclude<v2.RichText, string>[number];
type Block = Extract<
  v2.ContentBlock,
  { kind: "paragraph" | "heading" | "list" }
>;
type Item = { id: string; content: v2.RichText; items?: Item[] };

// v1 shows `{polyclinic}` as this when nothing resolved (rich-text.ts).
const POLYCLINIC = {
  context: "polyclinic",
  fallback: "your local polyclinic",
} as const;

// What markdown reads as markup, outside the patterns below. `_` is
// emphasis only at a word's edge; `&` only as an entity. `|` may start a
// table. An `@` or a URL scheme the autolinks below don't take may still be
// one to remark-gfm.
const MARKUP =
  /[*`[\]<~\\{}|@]|(?:^|\W)_|_(?:\W|$)|&#?\w+;|www\.|[Hh][Tt][Tt][Pp][Ss]?:/;
const INLINE = new RegExp(
  [
    /\*\*([^*]+)\*\*/.source, // bold
    /\[([^\]]+)\]\(([^)\s]+)\)/.source, // a link
    // GFM autolinks, as remark-gfm reads them: a URL or an email, less
    // trailing punctuation (a URL also drops trailing `*`, `_`, `~`, quotes
    // and `]`). remark links a URL anywhere but after a letter, and an
    // email anywhere but after `/`; elsewhere each is text.
    /(?<![A-Za-z])(https?:\/\/[^\s<>]+?)(?=[.,:;!?)*_~'"\]]*(?:\s|$))/.source,
    /(?<![\w.+/-])([\w.+-]+@[\w-]+(?:\.[\w-]+)+?)(?=[.,:;!?)]*(?:\s|$))/.source,
    /\{(\w+)\}/.source, // a token
  ].join("|"),
  "g",
);

/**
 * One line of inline markdown as rich-text parts. `values` names the
 * calculated value a passage in a sentence reads as, by its token.
 */
function inline(
  line: string,
  path: Path,
  tokens: boolean,
  values: Map<string, string>,
): Inline[] {
  const parts: Inline[] = [];
  const plain = (s: string) => {
    if (MARKUP.test(s)) refuse("markdown outside the v1 subset", path);
    if (s) parts.push(s);
  };
  let at = 0;
  for (const m of line.matchAll(INLINE)) {
    plain(line.slice(at, m.index));
    at = m.index + m[0].length;
    const [, bold, label, href, url, email, token] = m;
    // remark leaves `**` as text when the bold's edge is punctuation and the
    // `**` touches anything but a space or punctuation: a letter, a digit, a
    // mark, an emoji, another `**`. micromark reads UTF-16 units, so an
    // astral character counts as neither.
    if (
      bold !== undefined &&
      (/(?:[^\s\p{P}]|[\u{10000}-\u{10FFFF}]|\*)$/u.test(
        line.slice(0, m.index),
      ) ||
        /^(?:[^\s\p{P}]|[\u{10000}-\u{10FFFF}]|\*)/u.test(line.slice(at)))
    )
      refuse("markdown inside bold", path);
    if (bold === "{polyclinic}" && tokens)
      parts.push({ ...POLYCLINIC, marks: ["bold"] });
    else if (bold !== undefined) {
      // remark links a URL or an email inside bold.
      if (MARKUP.test(bold) || /^\s|\s$|@|http/.test(bold))
        refuse("markdown inside bold", path);
      parts.push({ text: bold, marks: ["bold"] });
    } else if (label !== undefined && href !== undefined) {
      if (MARKUP.test(label)) refuse("markdown inside a link", path);
      const landing = tokens && /^\{landingUrl\}([^{}]*)$/.exec(href);
      if (landing && v2.LANDING_PATH_PATTERN.test(landing[1]!))
        parts.push({
          link: { context: "landingUrl", path: landing[1]! },
          content: label,
        });
      else if (!/[{}]/.test(href) && v2.SAFE_LINK_PATTERN.test(href))
        parts.push({ link: href, content: label });
      else refuse(`link to ${href}`, path);
    } else if (url !== undefined) {
      // GFM's URL can hold balanced `()`, `{` is a token v1 left as is, and
      // remark ends a URL before a trailing entity.
      if (/[(){}]|&#?\w+(?:;|$)/.test(url)) refuse(`link to ${url}`, path);
      // remark won't link a host that holds `_` or starts with neither a
      // letter nor a digit.
      if (/^https?:\/\/(?:[^/?#]*_|[^\p{L}\p{N}])/iu.test(url))
        refuse(`link to ${url}`, path);
      parts.push({ link: url, content: url });
    } else if (email !== undefined) {
      // remark doesn't link an email that ends in `-`, `_` or a digit.
      if (/[-_\d]$|^_/.test(email)) refuse(`link to ${email}`, path);
      parts.push({ link: `mailto:${email}`, content: email });
    } else if (token === "polyclinic" && tokens) parts.push({ ...POLYCLINIC });
    else if (values.has(token!)) parts.push({ value: values.get(token!)! });
    else refuse(`{${token}}`, path);
  }
  plain(line.slice(at));
  return parts;
}

/**
 * Lines of one paragraph, heading or list item as rich text. A soft break is
 * a space; a hard break (two trailing spaces, or a trailing backslash) is a
 * break. Whitespace runs show as one space, as in HTML.
 */
function richText(
  lines: string[],
  path: Path,
  tokens: boolean,
  values: Map<string, string>,
): v2.RichText {
  const parts: Inline[] = [];
  lines.forEach((raw, i) => {
    const hard = i < lines.length - 1 && /(?: {2,}|\\)$/.test(raw);
    const line = (hard ? raw.replace(/\\$/, "") : raw).trim();
    if (i) parts.push(" ");
    parts.push(...inline(line, path, tokens, values));
    if (hard) parts.push({ break: true });
  });
  const merged: Inline[] = [];
  for (const part of parts) {
    const prev = merged.at(-1);
    if (typeof part === "string" && typeof prev === "string")
      merged[merged.length - 1] = prev + part;
    else merged.push(part);
  }
  const out = merged.flatMap((part, i): Inline[] => {
    if (typeof part !== "string") return [part];
    let s = part.replace(/\s+/g, " ");
    if (i === 0 || isBreak(merged[i - 1])) s = s.trimStart();
    if (i === merged.length - 1 || isBreak(merged[i + 1])) s = s.trimEnd();
    return s ? [s] : [];
  });
  if (out.length === 0) return "";
  return out.length === 1 && typeof out[0] === "string" ? out[0] : out;
}

const isBreak = (part: Inline | undefined) =>
  typeof part === "object" && "break" in part;

const BULLET = /^( *)([-*+]|\d+[.)])( {1,4})(\S.*)$/;
const HEADING = /^(#{1,6}) +(.*)$/;
// A line that starts a block outside the subset, wherever it sits: a heading
// HEADING doesn't take, a quote, a fence, a setext underline or a thematic
// break (which wins over a bullet).
const BLOCK =
  /^(?:#{1,6}(?:[ \t]|$)|>|```|~~~|[=-]+[ \t]*$|([-*_])(?:[ \t]*\1){2,}[ \t]*$)/;

/**
 * A markdown body as content blocks. The first keeps `id`, the rest take
 * `${id}-2`, `${id}-3`, … (rich-text.ts); from `first`, block n is
 * `${id}-${n}`. List items are `item-1`, … and a nested item `item-1-1`,
 * unique within their list. v1 fills the `{polyclinic}`,
 * `{polyclinicContact}` and `{landingUrl}` tokens only on the confirmation
 * page, so elsewhere (`tokens` false) they are refused. A token `values`
 * names is that calculated value.
 */
export function markdownBlocks(
  body: string,
  id: string,
  path: Path,
  first = 1,
  tokens = false,
  values = new Map<string, string>(),
): Block[] {
  const blocks: Block[] = [];
  const add = (block: object) => {
    const n = blocks.length + first;
    blocks.push({ id: n === 1 ? id : `${id}-${n}`, ...block } as Block);
  };

  let paragraph: string[] = [];
  // A list's `marker` is its bullet, or a number's delimiter: another
  // starts a new list (CommonMark). An item's `offset` is its text's column:
  // a bullet indented that far nests under it. `inner` is its last nested
  // item's offset, `innerMarker` its marker.
  let list:
    | {
        marker: string;
        items: {
          lines: string[];
          nested: string[][];
          offset: number;
          inner?: number;
          innerMarker?: string;
        }[];
      }
    | undefined;
  let gap = false; // a blank line since the last line

  const closeParagraph = () => {
    if (!paragraph.length) return;
    if (
      tokens &&
      paragraph.length === 1 &&
      paragraph[0]!.trim() === "{polyclinicContact}"
    )
      add({
        type: "content",
        kind: "list",
        content: "",
        config: { items: { context: "polyclinicContact" } },
      });
    else
      add({
        type: "content",
        kind: "paragraph",
        content: richText(paragraph, path, tokens, values),
      });
    paragraph = [];
  };
  const closeList = () => {
    if (!list) return;
    const items: Item[] = list.items.map(({ lines, nested }, i) => ({
      id: `item-${i + 1}`,
      content: richText(lines, path, tokens, values),
      ...(nested.length && {
        items: nested.map((n, j) => ({
          id: `item-${i + 1}-${j + 1}`,
          content: richText(n, path, tokens, values),
        })),
      }),
    }));
    add({
      type: "content",
      kind: "list",
      content: "",
      config: { ...(/[.)]/.test(list.marker) && { ordered: true }), items },
    });
    list = undefined;
  };

  for (const line of body.replace(/\r\n?/g, "\n").split("\n")) {
    if (!line.trim()) {
      closeParagraph();
      gap = true;
      continue;
    }
    const bullet = BULLET.exec(line);
    const heading = HEADING.exec(line);
    if (!heading && BLOCK.test(line.trimStart()))
      refuse("markdown outside the v1 subset", path);
    // A list item BULLET doesn't take: empty, or its text indented as code.
    if (!bullet && /^\s*(?:[-*+]|\d+[.)])(?:\s|$)/.test(line))
      refuse("markdown outside the v1 subset", path);
    if (bullet) {
      const [, indent, marker, space, rest] = bullet;
      const at = indent!.length;
      const offset = at + marker!.length + space!.length;
      const ordered = /\d/.test(marker!);
      const kind = marker!.slice(-1);
      // An item whose text starts a block (a heading, quote or list) holds
      // that block, not text.
      if (BLOCK.test(rest!) || /^(?:[-*+]|\d+[.)])(?:\s|$)/.test(rest!))
        refuse("markdown outside the v1 subset", path);
      closeParagraph();
      const parent = list?.items.at(-1);
      if (parent && at >= parent.offset) {
        // One level of nesting, under the item before it (rich-text.ts).
        if (
          gap ||
          ordered ||
          at >= (parent.inner ?? Infinity) ||
          kind !== (parent.innerMarker ?? kind)
        )
          return refuse("a nested list v2 can't hold", path);
        parent.nested.push([rest!]);
        parent.inner = offset;
        parent.innerMarker = kind;
      } else if (at >= 2) {
        // Not nested, by CommonMark, though it reads as nested.
        refuse("a list item indented outside a list", path);
      } else {
        if (list && list.marker !== kind) closeList();
        // A blank line between items makes the list loose: its items are
        // paragraphs, spaced apart.
        if (list && gap) refuse("a loose list", path);
        list ??= { marker: kind, items: [] };
        if (ordered && list.items.length === 0 && !/^1[.)]$/.test(marker!))
          refuse("a numbered list that doesn't start at 1", path);
        list.items.push({ lines: [rest!], nested: [], offset });
      }
    } else if (heading) {
      closeParagraph();
      closeList();
      const level = heading[1]!.length;
      if (level > 3 || /\s#+\s*$/.test(heading[2]!))
        refuse(`heading ${heading[1]}`, path);
      add({
        type: "content",
        kind: "heading",
        content: richText([heading[2]!], path, tokens, values),
        config: { level: level as 1 | 2 | 3 },
      });
    } else if (list && gap && /^ {2}/.test(line)) {
      refuse("a list item with more than one paragraph", path);
    } else if (list && !gap) {
      // A lazy continuation of the last item, or of its nested item.
      const item = list.items.at(-1)!;
      (item.nested.at(-1) ?? item.lines).push(line);
    } else {
      // Indented code. (In a list item, above, an indented line is text.)
      if (/^ {0,3}\t|^ {4}/.test(line))
        refuse("markdown outside the v1 subset", path);
      closeList();
      paragraph.push(line);
    }
    gap = false;
  }
  closeParagraph();
  closeList();
  return blocks;
}

// v1 fills these after the passages (confirmation-markdown.ts), so a
// passage of one's name would hide it.
const FILLED = ["polyclinic", "polyclinicContact", "landingUrl"];
// Stands in for a passage in a sentence while it is checked: plain text.
const MARK = "\uE000";
const passageId = (token: string) =>
  `passage-${token.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

type Segment = {
  token: string;
  default: string;
  variants: (Condition & { content: string })[];
};

/**
 * Where one `conditionalMarkdown` segment went: `passage-<token>`, the id
 * its rules start with, and for a passage of whole paragraphs its default's
 * blocks and each variant's; or, in a sentence, the calculated value's id.
 */
export type Passage = {
  id: string;
  blocks?: { fallback: string[]; variants: string[][] };
};

/**
 * A confirmation body and its `conditionalMarkdown` (#284) as content
 * blocks (rich-text.ts). v1 fills each `{token}` with the markdown of its
 * first matching variant, else its default, then renders the whole body.
 * - A token alone on its line, unindented (indented, it can continue a
 *   list item), becomes its default's blocks, then
 *   each variant's, hidden. Every combination of passages must render as
 *   those blocks do, so no passage runs into the text around it.
 * - A token in a sentence becomes a `{ value }`. Each passage must render
 *   as its own text there.
 * Refused: a token v1 fills itself, one named twice or not in the body
 * once, and a body with passages of both kinds.
 */
export function confirmationBlocks(
  body: string,
  segments: unknown,
  id: string,
  at: Path,
): { blocks: Block[]; passages: Passage[] } {
  const path = [...at, "conditionalMarkdown"];
  const bodyPath = [...at, "markdownContent"];
  if (!Array.isArray(segments)) return refuse("conditionalMarkdown", path);
  const list = segments as Segment[];
  const line = (tokens: string[]) =>
    new RegExp(`^\\{(${tokens.join("|")})\\}[ \\t]*$`, "m");
  const whole: string[] = [];
  const values = new Map<string, string>();
  list.forEach((segment, i) => {
    only(segment, ["token", "default", "variants"], [...path, i]);
    const { token } = segment;
    if (
      !/^[a-z][a-zA-Z0-9]*$/.test(token) ||
      FILLED.includes(token) ||
      whole.includes(token) ||
      values.has(token)
    )
      refuse(`conditionalMarkdown token ${token}`, [...path, i, "token"]);
    if (body.split(`{${token}}`).length !== 2)
      refuse(`{${token}} not once in the body`, [...path, i, "token"]);
    if (line([token]).test(body)) whole.push(token);
    else values.set(token, passageId(token));
  });
  if (whole.length && values.size)
    refuse("passages both whole and in a sentence", path);

  if (values.size) {
    list.forEach(({ token, default: fallback, variants }, i) => {
      const others = new Map(values);
      others.delete(token);
      const fill = (text: string) =>
        JSON.stringify(
          markdownBlocks(
            body.replace(`{${token}}`, () => text),
            id,
            bodyPath,
            1,
            true,
            others,
          ),
        );
      const expected = fill(MARK);
      [fallback, ...variants.map(({ content }) => content)].forEach(
        (text, j) => {
          if (
            fill(text) !==
            expected.split(MARK).join(JSON.stringify(text).slice(1, -1))
          )
            refuse(
              "a passage that isn't plain text in its sentence",
              j
                ? [...path, i, "variants", j - 1, "content"]
                : [...path, i, "default"],
            );
        },
      );
    });
    return {
      blocks: markdownBlocks(body, id, bodyPath, 1, true, values),
      passages: list.map(({ token }) => ({ id: passageId(token) })),
    };
  }

  // The body's text between passages, then each passage. A piece's
  // options: a text's one, or a passage's default and each variant.
  const pieces = body.split(line(whole));
  const sources = pieces.map((piece, k) => {
    if (k % 2 === 0) return [{ markdown: piece, at: bodyPath }];
    const i = list.findIndex(({ token }) => token === piece);
    const { default: fallback, variants } = list[i]!;
    return [
      { markdown: fallback, at: [...path, i, "default"] },
      ...variants.map(({ content }, j) => ({
        markdown: content,
        at: [...path, i, "variants", j, "content"],
      })),
    ];
  });
  let n = 1;
  const options = sources.map((piece) =>
    piece.map(({ markdown, at }, o) => {
      const blocks = markdownBlocks(markdown, id, at, n, true).map((b) =>
        o ? { ...b, visible: false } : b,
      );
      n += blocks.length;
      return blocks;
    }),
  );
  const shape = (blocks: Block[]) =>
    JSON.stringify(blocks.map(({ id, visible, ...block }) => block));
  const combinations = options.reduce<number[][]>(
    (all, piece) => all.flatMap((c) => piece.map((_, o) => [...c, o])),
    [[]],
  );
  for (const c of combinations) {
    const markdown = c.map((o, k) => sources[k]![o]!.markdown).join("");
    if (
      shape(markdownBlocks(markdown, id, bodyPath, 1, true)) !==
      shape(c.flatMap((o, k) => options[k]![o]!))
    )
      refuse("a passage that runs into the text around it", path);
  }
  const ids = (blocks: Block[]) => blocks.map(({ id }) => id);
  return {
    blocks: options.flat(2),
    passages: list.map(({ token }) => {
      const [fallback, ...variants] =
        options[pieces.findIndex((piece, k) => k % 2 && piece === token)]!;
      return {
        id: passageId(token),
        blocks: { fallback: ids(fallback!), variants: variants.map(ids) },
      };
    }),
  };
}

const TONES = { inset: "inset", warning: "warning" } as const;

/**
 * A `components/content` ref's overrides as content blocks (rich-text.ts):
 * a text body is its blocks; inset and warning are a callout, its first
 * paragraph the `content` and the rest `config.blocks`; details is an
 * expandable that opens on its `summary`. The label is never shown, and
 * content ignores `ui.indent`, so both are dropped.
 */
export function contentBlocks(
  overrides: Record<string, unknown>,
  at: Path,
): v2.ContentBlock[] {
  only(
    overrides,
    ["fieldId", "content", "variant", "summary", "label", "ui"],
    at,
  );
  only(overrides.ui ?? {}, ["indent"], [...at, "ui"], "ui.");
  const {
    fieldId: id = "content",
    content = "",
    variant = "text",
    label = "Information",
    summary,
  } = overrides as Partial<Record<string, string>>;
  const path = [...at, "content"];
  // v1 opens a details on `summary ?? label` (content-field.tsx).
  if (variant === "details")
    return [expandable(id, summary ?? label, content, path)];
  if (variant === "text") return markdownBlocks(content, id, path);
  const tone = TONES[variant as keyof typeof TONES];
  if (!tone) return refuse(`content variant ${variant}`, [...at, "variant"]);
  const blocks = markdownBlocks(content, id, path);
  const paragraphs = blocks.filter((b) => b.kind === "paragraph");
  if (paragraphs.length < blocks.length)
    refuse(`${variant} content that isn't paragraphs`, path);
  const [lead, ...rest] = paragraphs;
  return [
    {
      id,
      type: "content",
      kind: "callout",
      content: lead?.content ?? "",
      config: { tone, ...(rest.length && { blocks: rest }) },
    },
  ];
}

/**
 * A show-hide that holds only notices, as an expandable that opens on its
 * label, so its notices show (owner decision on #84). One that asks a
 * question is a `components/show-hide` ref.
 */
export function showHideNotices(
  overrides: Record<string, unknown>,
  at: Path,
): v2.ContentBlock {
  only(overrides, ["fieldId", "label", "content"], at);
  const {
    fieldId: id = "show-hide",
    label = "Show / hide",
    content = "",
  } = overrides as Partial<Record<string, string>>;
  return expandable(id, label, content, [...at, "content"]);
}

const expandable = (
  id: string,
  summary: string,
  body: string,
  path: Path,
): v2.ContentBlock => ({
  id,
  type: "content",
  kind: "expandable",
  content: text(summary),
  config: { blocks: markdownBlocks(body, id, path, 2) },
});
