import { v2 } from "@govtech-bb/form-types";
import { formatDateValue } from "@govtech-bb/form-validation";
import {
  type LogicResult,
  Missing,
  type PlacedForm,
  type RichTextContext,
  type Value,
  decimalPlaces,
  resolveRichText,
  reviewItems,
  segmentsToText,
} from "@govtech-bb/form-runtime";
import type { SummarySection } from "./types";

/*
 * The v2 path (#117): sections from a v2 definition and what the runtime's
 * logic left its answers in (`evaluateLogic`, #109, #110), as
 * `buildSubmissionSections` builds them from a v1 contract and its audit
 * trail. `reviewItems` (#111) picks the pages and questions; this formats
 * them as v1 does.
 *
 * - A section is a page the applicant passed through, a repeating page's
 *   once per entry. Its `stepId` and each field's `fieldId` are the page's
 *   and the question's keys: what the answers and the audit trail are keyed
 *   by (#7), and today's step and field ids for a converted form.
 * - Left out: hidden questions and pages, pages a goTo skips, `hidden`
 *   inputs, `review: false` questions (show-hide), unanswered questions and
 *   sections left with no rows.
 * - Titles and labels are the ones logic set, their references filled.
 * - Stored answers carry the submitted calculated values under `_calculated`
 *   (#181). It is no page, so it makes no section; a `{ value }` reference
 *   reads the value logic works out from the stored answers, which is what
 *   was stored when `logic` gets the submission's own `today`.
 *
 * | v1 (`buildSubmissionSections`)              | v2                                   | Today's behaviour |
 * | ------------------------------------------- | ------------------------------------ | ----------------- |
 * | `activeStepIds`, `hiddenStepIds`            | pages logic shows                    | Kept |
 * | `activeFieldIds`, `hiddenFieldIds` per instance | questions logic shows, per entry  | Kept |
 * | `conditionalTitle`, `conditionalLabel`      | `logic.titles`, `labels`             | Kept |
 * | option slugs as labels, by `htmlType`       | option labels, by `presentation`     | Kept |
 * | a date's parts as "5 June 2026"; an ISO string as is | an ISO date as "5 June 2026" | Kept: v2 stores every date as ISO (#7) |
 * | a number as typed                           | the parsed number (#106)             | Changed (#202, owner's decision on #117): a number whose `step` has decimals shows that many, never fewer than it has ('1250.50' stays; '2400' → '2400.00'). Any other number shows parsed ('07' → '7'; '3.0' → '3'). |
 * | file items without a storage `key` dropped  | the same                             | Kept |
 * | a ticked one-option checkbox's markdown label | its `<id>-statements` blocks as text | Kept (owner decision on #294, 12 Dec 2026): the statements the converter moves above the tick, each list item a "* " line |
 * | a repeatable step's titles "(n)" when several | the same, per entry                | Kept |
 */

type Choice = Extract<v2.Question, { kind: "choice" }>;

/**
 * A choice answer as its option labels: radio and dropdown give the label,
 * checkboxes and accordion a list of them. Keyed on presentation, not
 * selection, so a ticked one-option checkbox, whose answer is a string,
 * still gives a list, as v1's `resolveOptionDisplay` sends it to CAMS
 * (#84, #157). A repeated choice gives a list of its answers' labels. A
 * value no option holds shows as itself.
 */
export function resolveOptionDisplayV2(
  question: Choice,
  answer: Value,
  context: RichTextContext,
): string | string[] {
  const label = (value: Value) => {
    const option = question.options.find((o) => o.value === value);
    return option
      ? segmentsToText(resolveRichText(option.label, context))
      : String(value);
  };
  const { presentation } = question.config;
  if (
    !Array.isArray(answer) &&
    presentation !== "checkboxes" &&
    presentation !== "accordion"
  )
    return label(answer);
  return (Array.isArray(answer) ? answer : [answer]).flat().map(label);
}

/**
 * A number as the email and CAMS show it: with its step's decimal places,
 * "2400" as "2400.00" at a step of 0.01, but never fewer digits than it has
 * (#202). Padded as text: toFixed rounds the binary double and throws past
 * 100 places.
 */
export function numberText(
  question: Extract<v2.Question, { kind: "number" }>,
  value: number,
): string {
  const text = String(value);
  const missing =
    decimalPlaces(question.config?.step ?? 1) - decimalPlaces(value);
  return missing > 0 && !text.includes("e")
    ? `${text}${text.includes(".") ? "" : "."}${"0".repeat(missing)}`
    : text;
}

type Block = v2.ContentBlock;
type Item = { id: string; content: v2.RichText; items?: Item[] };

/**
 * A one-option checkbox's statements as its ticked row (#294). The converter
 * moves a list in the option label to content blocks `<id>-statements`,
 * `<id>-statements-2`, … above the question on its page, and the option
 * reads "I agree to the statements above". The row lists the statements, as
 * v1's lists the label's markdown: blocks a blank line apart, each list item
 * a "* " line ("- " in v1's source reads "* " here), or "1. " in an ordered
 * list, and a callout's or expandable's body after its first paragraph.
 * Only what logic shows is listed: a block or item that is `visible: false`
 * stays off the page until a rule shows it, so the applicant didn't agree to
 * it. That is how the email's confirmation copy reads blocks too. "" when
 * it has none.
 */
function statementsText(
  elements: readonly { type: string; id: string }[],
  id: string,
  shown: Pick<LogicResult, "visible" | "items">,
  context: RichTextContext,
): string {
  const text = (content: v2.RichText) =>
    segmentsToText(resolveRichText(content, context));
  const lines = (
    list: Extract<Block, { kind: "list" }>,
    items: Item[],
    indent: string,
  ): string[] =>
    items
      .filter((item) => shown.items[list.id]?.[item.id])
      .flatMap((item, i) => [
        `${indent}${list.config.ordered ? `${i + 1}.` : "*"} ${text(item.content)}`,
        ...lines(list, item.items ?? [], `${indent}  `),
      ]);
  const parts = (block: Block): string[] =>
    shown.visible[block.id]
      ? [
          text(block.content),
          ...(block.kind === "list" && Array.isArray(block.config.items)
            ? [lines(block, block.config.items, "").join("\n")]
            : []),
          ...(block.kind === "callout" || block.kind === "expandable"
            ? (block.config?.blocks ?? []).flatMap(parts)
            : []),
        ]
      : [];
  const prefix = `${id}-statements`;
  return (elements as Block[])
    .filter(
      (block) =>
        block.type === "content" &&
        block.id.startsWith(prefix) &&
        /^(-\d+)?$/.test(block.id.slice(prefix.length)),
    )
    .flatMap(parts)
    .filter(Boolean)
    .join("\n\n");
}

// v1's `formatValue` by kind. "" means no row.
function formatValue(
  question: v2.Question,
  answer: Value,
  context: RichTextContext,
  statements: string,
): unknown {
  if (question.kind === "choice") {
    if (
      statements &&
      question.config.presentation === "checkboxes" &&
      question.options.length === 1
    )
      return statements;
    const display = resolveOptionDisplayV2(question, answer, context);
    return Array.isArray(display) ? display.join(", ") : display;
  }
  if (question.kind === "file") {
    // As v1: only an item with a storage key was durably uploaded.
    const uploaded = (answer as { key?: unknown }[]).filter(
      (file) => typeof file.key === "string" && file.key.length > 0,
    );
    return uploaded.length > 0 ? uploaded : "";
  }
  const show = (value: Value) => {
    if (question.kind === "number" && typeof value === "number")
      return numberText(question, value);
    if (question.kind !== "date") return String(value);
    const [year = "", month = "", day = ""] = String(value).split("-");
    return formatDateValue({ year, month, day });
  };
  return Array.isArray(answer) ? answer.map(show).join(", ") : show(answer);
}

/**
 * Render a v2 submission as ordered, labelled sections, as
 * `buildSubmissionSections` does a v1 one. `logic` is `evaluateLogic`'s
 * result for the definition and its answers. Place its refs first
 * (`placeRefs`). `context` gives titles and labels the submission's own
 * `today`, reference and polyclinic, when the API rebuilds them later (#67).
 */
export function buildSubmissionSectionsV2({
  definition,
  logic,
  context = {},
}: {
  definition: Pick<PlacedForm, "steps" | "locale" | "timeZone">;
  logic: LogicResult;
  context?: Pick<
    RichTextContext,
    "today" | "submittedAt" | "submissionReference" | "polyclinic"
  >;
}): SummarySection[] {
  const keys = new Map(
    definition.steps.map((page) => [page.id, v2.effectiveKey(page)]),
  );
  const questions = new Map(
    definition.steps.flatMap((page) =>
      page.elements.flatMap((element) =>
        element.type === "question" ? [[element.id, element] as const] : [],
      ),
    ),
  );
  const question = (id: string) => questions.get(id) as v2.Question;
  const elements = new Map(
    definition.steps.map((page) => [page.id, page.elements]),
  );
  const form: RichTextContext = {
    today: context.today,
    submittedAt: context.submittedAt,
    submissionReference: context.submissionReference,
    polyclinic: context.polyclinic,
    answer: (id) => logic.answers[id] ?? Missing,
    value: (id) => logic.values[id] ?? Missing,
    question,
    locale: definition.locale,
    timeZone: definition.timeZone,
  };

  return reviewItems(definition, logic).flatMap(
    ({ page, entry, title, items }) => {
      const key = keys.get(page) as string;
      const entries = logic.entries[key] ?? [];
      const state = entry === undefined ? undefined : entries[entry];
      // An entry's labels read its own answers first (#110).
      const context: RichTextContext = state
        ? {
            ...form,
            entry: {
              answer: (id) => state.answers[id] ?? Missing,
              value: (id) => state.values[id] ?? Missing,
            },
          }
        : form;
      const heading = segmentsToText(resolveRichText(title, form));
      const fields = items
        .map(({ question: id, label, answer }) => ({
          fieldId: v2.effectiveKey(question(id)),
          label: segmentsToText(resolveRichText(label, context)),
          value: formatValue(
            question(id),
            answer as Value,
            context,
            statementsText(
              elements.get(page) ?? [],
              id,
              state ?? logic,
              context,
            ),
          ),
        }))
        .filter((field) => field.value !== "");
      if (fields.length === 0) return [];
      return [
        {
          stepId: key,
          // Numbered only when there are several, as v1.
          title:
            entry !== undefined && entries.length > 1
              ? `${heading} (${entry + 1})`
              : heading,
          fields,
        },
      ];
    },
  );
}
