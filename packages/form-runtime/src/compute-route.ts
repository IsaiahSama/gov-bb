import { v2 } from "@govtech-bb/form-types";
import {
  type EntryResult,
  type LogicContext,
  type LogicResult,
  placeElement,
} from "./evaluate-logic";
import { Invalid, Missing, type Value } from "./parse-answer";

/*
 * The route and the review items (#111).
 *
 * Both read what `evaluateLogic` leaves a form in (#109, #110), so the
 * browser, the API and the email agree on what the applicant went through.
 *
 * - The route is the pages the applicant passes through, in order: the
 *   pages logic shows. A page a rule hides, or a goTo skips, is not on it.
 *   A goTo leads only forward (#90 checks it), so the route keeps the form's
 *   order. Whether Continue works on a page is `logic.completion`'s: a page
 *   whose Continue is off stays on the route.
 * - A repeating page is on it once per entry of its answers, in order (#110):
 *   the forms app starts one with `min` entries (#62).
 * - Each stop lists the questions shown on it, in order. That, with the
 *   stops, is what the audit trail records: the pages and, per entry, the
 *   questions that were active. What was hidden is the rest of the form.
 * - Review items: for each stop whose page holds a question to review, its
 *   shown questions with an answer, under the page's title. A question to
 *   review is any but a `hidden` one or one with `review: false`, read from
 *   the placed question, since `components/show-hide` carries it (#75).
 *   Titles and labels are the rich text logic resolved; the caller fills
 *   their references (#114). An answer is the parsed value: Missing and
 *   Invalid have no item. A page with nothing answered keeps its section,
 *   with no items.
 * - The declaration's answers are listed too, after the review page, as the
 *   email lists them. The review page takes the sections before it
 *   (`questions: "preceding"`, #66).
 *
 * From v1 (apps/forms review.tsx, packages/submission-summary, the API's
 * audit trail).
 *
 * | v1                                     | v2                                  | Today's behaviour |
 * | -------------------------------------- | ----------------------------------- | ----------------- |
 * | Steps left out by `hiddenStepIds`      | pages logic hides or a goTo skips   | Kept |
 * | Review: `intro` and the role steps left out by id | pages with no question to review | Kept |
 * | Show-hide and content never a row      | `review: false` on components/show-hide; content is no question | Kept |
 * | `ui.hidden` never a row                | the `hidden` kind                   | Kept |
 * | A blank answer has no row; a stale answer of a hidden field none | Missing has no item | Kept |
 * | Review: a file field with no upload shows "No file selected" | no item | Changed: the review page leaves it out, as the email does |
 * | Review: an accordion shows the raw value of an option the form no longer has | Invalid: no item | Changed, for an answer kept from an older form |
 * | Review: a step with no answers shows "No values provided"; the email drops it | a section with no items | Kept: each caller decides |
 * | Audit trail: `activeStepIds`, `activeFieldIds` per instance | the stops and their `questions` | Kept |
 */

/** A page the applicant passes through: a repeating page once per entry. */
export type RouteStop = {
  page: string;
  /** Which entry of a repeating page, from 0. */
  entry?: number;
  /** The ids of the questions shown on it, in order. */
  questions: string[];
};

/** A page's answers to review: a repeating page's, per entry. */
export type ReviewSection = {
  page: string;
  entry?: number;
  title: v2.RichText;
  items: { question: string; label: v2.RichText; answer: Value }[];
};

type Pages = Pick<v2.FormDefinition, "steps">;

// Each shown page, a repeating one once per entry, with what logic left its
// questions in.
const visit = ({ steps }: Pages, logic: LogicResult) =>
  steps.flatMap(
    (page): { page: v2.Page; entry?: number; state: EntryResult }[] =>
      !logic.visible[page.id]
        ? []
        : page.role === "questions" && page.repeat
          ? logic.entries[v2.effectiveKey(page)].map((state, entry) => ({
              page,
              entry,
              state,
            }))
          : [{ page, state: logic }],
  );

/** The pages the applicant passes through, in order, with what shows on each. */
export const computeRoute = (
  definition: Pages,
  logic: LogicResult,
): RouteStop[] =>
  visit(definition, logic).map(({ page, entry, state }) => ({
    page: page.id,
    entry,
    questions: page.elements
      .flatMap((element) =>
        element.type === "question" ? [v2.effectiveId(element)] : [],
      )
      .filter((id) => state.visible[id]),
  }));

/** The answers to review, a section per page the applicant passed through. */
export const reviewItems = (
  definition: Pages,
  logic: LogicResult,
  { registry = {} }: Pick<LogicContext, "registry"> = {},
): ReviewSection[] =>
  visit(definition, logic).flatMap(({ page, entry, state }) => {
    const questions = page.elements.flatMap((element) => {
      const placed = placeElement(element, registry);
      return placed.type === "question" &&
        placed.kind !== "hidden" &&
        placed.review !== false
        ? [placed.id]
        : [];
    });
    if (questions.length === 0) return [];
    const items = questions.flatMap((id) => {
      const answer = state.answers[id];
      return state.visible[id] && answer !== Missing && answer !== Invalid
        ? [{ question: id, label: state.labels[id], answer }]
        : [];
    });
    return [{ page: page.id, entry, title: logic.titles[page.id], items }];
  });
