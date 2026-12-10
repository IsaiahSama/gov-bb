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
 *   Invalid have no item, unless `includeUnanswered` lists them, as Missing,
 *   for a review page with `emptyAnswers: "show"` (#66). A page with nothing
 *   answered keeps its section, with no items.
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
 * | Review: a file field with no upload shows "No file selected" | no item, or Missing with `includeUnanswered` | Changed: the review page leaves it out, as the email does, until #111's owner question is settled |
 * | Review: a multiple choice holding an option the form no longer has shows the labels of the options it still has, and an accordion the stale value raw too | the whole answer is Invalid: no item | Changed, for an answer kept from an older form: the options still in the form are lost too |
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
  /** `answer` is Missing only with `includeUnanswered`. */
  items: {
    question: string;
    label: v2.RichText;
    answer: Value | typeof Missing;
  }[];
};

export type ReviewOptions = Pick<LogicContext, "registry"> & {
  /** Also list shown questions with no answer, as Missing (#66). */
  includeUnanswered?: boolean;
};

type Pages = Pick<v2.FormDefinition, "steps">;

// What logic left a page's questions in: nothing for a hidden page, each
// entry's for a repeating one, else the form's.
const states = (
  page: v2.Page,
  logic: LogicResult,
): { entry?: number; state: EntryResult }[] =>
  !logic.visible[page.id]
    ? []
    : page.role === "questions" && page.repeat
      ? logic.entries[v2.effectiveKey(page)].map((state, entry) => ({
          entry,
          state,
        }))
      : [{ state: logic }];

/** The pages the applicant passes through, in order, with what shows on each. */
export const computeRoute = (
  { steps }: Pages,
  logic: LogicResult,
): RouteStop[] =>
  steps.flatMap((page) => {
    const ids = page.elements.flatMap((element) =>
      element.type === "question" ? [v2.effectiveId(element)] : [],
    );
    return states(page, logic).map(({ entry, state }) => ({
      page: page.id,
      entry,
      questions: ids.filter((id) => state.visible[id]),
    }));
  });

/** The answers to review, a section per page the applicant passed through. */
export const reviewItems = (
  { steps }: Pages,
  logic: LogicResult,
  { registry = {}, includeUnanswered = false }: ReviewOptions = {},
): ReviewSection[] =>
  steps.flatMap((page) => {
    // Placed once per page, not per entry: each ref is a zod parse.
    const questions = page.elements.flatMap((element) => {
      const placed = placeElement(element, registry);
      return placed.type === "question" &&
        placed.kind !== "hidden" &&
        placed.review !== false
        ? [placed.id]
        : [];
    });
    if (questions.length === 0) return [];
    return states(page, logic).map(({ entry, state }) => ({
      page: page.id,
      entry,
      title: logic.titles[page.id],
      items: questions.flatMap((id) => {
        const answer = state.answers[id];
        const answered = answer !== Missing && answer !== Invalid;
        // A hidden question's answer reads as Missing, so only an
        // unanswered one needs its visibility checked.
        return answered || (includeUnanswered && state.visible[id])
          ? [
              {
                question: id,
                label: state.labels[id],
                answer: answered ? answer : Missing,
              },
            ]
          : [];
      }),
    }));
  });
