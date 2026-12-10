import { POLYCLINIC_CONTACTS, v2 } from "@govtech-bb/form-types";
import type { ConditionContext } from "./evaluate-condition";
import { evaluateExpression } from "./evaluate-expression";
import { Invalid, Missing, type Parsed, type Value } from "./parse-answer";

/*
 * Resolving rich text (#114).
 *
 * What rich text holds is form-types' v2/rich-text.ts (#81). This fills its
 * display references, so the page and the email show the same words: the
 * forms app renders the segments in React, the email takes `segmentsToHtml`
 * and the printed answers `segmentsToText`.
 *
 * - A reference reads through the expression evaluator (#107), with its
 *   resolvers, repeat entry and pinned `today`. Missing or Invalid shows its
 *   `fallback`, or nothing. Its marks apply to the fallback too.
 * - With no format, a value shows as stored. A list (a multiple choice, a
 *   repeat) shows each item, joined by ", "; a file shows its name.
 * - number and date read in the form's `locale`, en-BB when not given. A
 *   date is a calendar day: the evaluator gives `submittedAt` as the day it
 *   was in the form's `timeZone` (#113). With no `style`, the locale's
 *   numeric date. currency reads in en-BB, as v1's json-logic op does, so
 *   BBD shows as "$"; a code Intl refuses shows BBD.
 * - choice-label shows the option's label, resolved to plain text.
 *   boolean-label shows `trueLabel` or `falseLabel`, else "Yes" or "No".
 *   `validateDefinition` (#90) checks a format suits its value's type.
 * - Contexts (F4): `polyclinic` and `landingUrl` are the caller's, as the
 *   ExpressionContext's are. A `landingUrl` link is that origin, trailing
 *   slashes trimmed, else https://alpha.gov.bb, plus its path.
 *   `polyclinicContact` is a list block's items, not rich text:
 *   `polyclinicContactItems` builds them once for every renderer (#67, #78),
 *   which then resolves each here.
 * - Nothing is markdown. `segmentsToHtml` escapes all text and every href,
 *   so an answer can never add markup or a link. A link outside https,
 *   http, mailto and tel (rich-text.ts's `SAFE_LINK_PATTERN`) shows as its
 *   text alone.
 *
 * From v1 (`packages/form-conditions/src/confirmation-markdown.ts`,
 * `packages/expressions/src/operations/currency.ts`).
 *
 * | v1                                     | v2                                  | Today's behaviour |
 * | -------------------------------------- | ----------------------------------- | ----------------- |
 * | `{polyclinic}`, or "your local polyclinic" | `{ context: "polyclinic" }` with that `fallback` | Kept |
 * | `{landingUrl}`, trailing slashes trimmed, or https://alpha.gov.bb | a `landingUrl` link | Kept |
 * | `{polyclinicContact}`: the routed line, or every polyclinic's, as markdown bullets | `polyclinicContactItems`: an item per line, its links as links | Kept |
 * | Tokens filled into markdown, then rendered | values escaped, never parsed | Kept: no v1 token holds an answer |
 * | json-logic `currency`: en-BB, BBD for a blank or bad code | the currency format | Kept |
 * | `submittedAt` on the confirmation page: en-GB "DD/MM/YYYY" in the browser's time zone | a date format with no style, in the form's time zone | Kept in Barbados |
 */

type Part = Exclude<v2.RichText, string>[number];
// Not `{ link: unknown }`: a string has a `link` method.
type Inline = Exclude<Part, { content: unknown }>;
/** Text with its marks, or a line break. */
export type TextSegment = Extract<Inline, { text: string } | { break: true }>;
type Reference = Exclude<Inline, string | TextSegment>;
type Format = NonNullable<Reference["format"]>;
/** A resolved piece of rich text: every reference is now text. */
export type Segment = TextSegment | { link: string; content: TextSegment[] };

export type RichTextContext = ConditionContext & {
  /** The form's BCP 47 locale: en-BB when not given. */
  locale?: string;
  /** The polyclinic catchment routing chose, once submitted (F4). */
  polyclinic?: string;
  /** The landing site's origin (F4): https://alpha.gov.bb when not given. */
  landingUrl?: string;
};

const TAGS = {
  bold: "strong",
  italic: "em",
  underline: "u",
  strikethrough: "s",
  code: "code",
};
const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

const currency = (amount: number, code: string, digits?: number) => {
  const format = (currency: string) =>
    new Intl.NumberFormat("en-BB", {
      style: "currency",
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(amount);
  try {
    return format(code);
  } catch {
    return format("BBD");
  }
};

// The validator has checked the format suits the value's type.
const show = (
  value: Value,
  format: Format | undefined,
  id: string,
  context: RichTextContext,
): string => {
  if (Array.isArray(value))
    return value.map((item) => show(item, format, id, context)).join(", ");
  if (typeof value === "object") return value.name;
  const locale = context.locale ?? "en-BB";
  switch (format?.type) {
    case undefined:
      return String(value);
    case "number":
      return new Intl.NumberFormat(locale, {
        minimumFractionDigits: format.fractionDigits,
        maximumFractionDigits: format.fractionDigits,
      }).format(value as number);
    case "currency":
      return currency(value as number, format.currency, format.fractionDigits);
    case "date":
      // An ISO date parses as midnight UTC, so it reads as that day in UTC.
      return new Intl.DateTimeFormat(locale, {
        dateStyle: format.style,
        timeZone: "UTC",
      }).format(new Date(value as string));
    case "choice-label": {
      const question = context.question(id);
      const option =
        question.kind === "choice" &&
        question.options.find((option) => option.value === value);
      if (!option) throw new Error(`"${id}" has no option "${value}"`);
      return segmentsToText(resolveRichText(option.label, context));
    }
    case "boolean-label":
      return value ? (format.trueLabel ?? "Yes") : (format.falseLabel ?? "No");
  }
};

const display = (reference: Reference, context: RichTextContext): string => {
  const value: Parsed =
    "context" in reference && reference.context === "polyclinic"
      ? (context.polyclinic ?? Missing)
      : evaluateExpression(reference, context);
  if (value === Missing || value === Invalid) return reference.fallback ?? "";
  const id = "answer" in reference ? reference.answer : "";
  return show(value, reference.format, id, context);
};

const inline = (part: Inline, context: RichTextContext): TextSegment[] => {
  if (typeof part === "string") return [{ text: part }];
  if ("text" in part || "break" in part) return [part];
  const text = display(part, context);
  return text ? [{ text, marks: part.marks }] : [];
};

/** Rich text as segments, every display reference filled. */
export const resolveRichText = (
  richText: v2.RichText,
  context: RichTextContext,
): Segment[] =>
  (typeof richText === "string" ? [richText] : richText).flatMap(
    (part): Segment[] => {
      if (typeof part === "string" || !("link" in part))
        return inline(part, context);
      const href =
        typeof part.link === "string"
          ? part.link
          : (context.landingUrl?.replace(/\/+$/, "") ||
              "https://alpha.gov.bb") + part.link.path;
      const content = (
        typeof part.content === "string" ? [part.content] : part.content
      ).flatMap((item) => inline(item, context));
      return v2.SAFE_LINK_PATTERN.test(href)
        ? [{ link: href, content }]
        : content;
    },
  );

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => ENTITIES[char]);

const textHtml = (segment: TextSegment) =>
  "break" in segment
    ? "<br>"
    : (segment.marks ?? []).reduceRight(
        (inner, mark) => `<${TAGS[mark]}>${inner}</${TAGS[mark]}>`,
        escapeHtml(segment.text),
      );

/**
 * A `{ context: "polyclinicContact" }` list's items (F4): the routed
 * polyclinic's contact line, or with none every polyclinic's, in name order,
 * as v1's `{polyclinicContact}`. A line is markdown (`POLYCLINIC_CONTACTS`):
 * each `[text](href)` becomes a link, the rest stays text. Resolve each item.
 */
export const polyclinicContactItems = (contact?: string): v2.RichText[] =>
  // ponytail: only links are read, all the lines hold; a line with other
  // markdown would show it as typed.
  (contact ? [contact] : Object.values(POLYCLINIC_CONTACTS)).map((line) =>
    // split's captures: text, then each link's text and href, then text.
    line
      .split(/\[([^\]]*)\]\(([^)\s]*)\)/)
      .flatMap((part, i, parts): Exclude<v2.RichText, string> =>
        i % 3 === 0
          ? part
            ? [part]
            : []
          : i % 3 === 1
            ? [{ link: parts[i + 1] as string, content: part }]
            : [],
      ),
  );

/** Segments as HTML, for the email: every text and href escaped. */
export const segmentsToHtml = (segments: Segment[]) =>
  segments
    .map((segment) =>
      "link" in segment
        ? `<a href="${escapeHtml(segment.link)}">${segment.content.map(textHtml).join("")}</a>`
        : textHtml(segment),
    )
    .join("");

/**
 * Segments as plain text, for the printed answers: a break is a newline and
 * a link its text. A plain-text email would write a link as "text (url)".
 */
export const segmentsToText = (segments: Segment[]): string =>
  segments
    .flatMap((segment) => ("link" in segment ? segment.content : [segment]))
    .map((segment) => ("break" in segment ? "\n" : segment.text))
    .join("");
