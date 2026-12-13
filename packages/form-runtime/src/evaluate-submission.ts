import { v2 } from "@govtech-bb/form-types";
import {
  type ReviewSection,
  type RouteStop,
  computeRoute,
  reviewItems,
} from "./compute-route";
import {
  type EntryResult,
  type LogicContext,
  type PlacedForm,
  type PlacedPage,
  evaluateLogic,
} from "./evaluate-logic";
import { withoutNoise } from "./evaluate-expression";
import { Invalid, Missing, type Value } from "./parse-answer";
import {
  type RichTextContext,
  resolveRichText,
  segmentsToText,
} from "./resolve-rich-text";
import { validateQuestion } from "./validate-question";

/*
 * The submission verdict (#115).
 *
 * One pure function, for the browser (#23) and the API (#17) alike, so a form
 * can't pass in one and fail in the other for reasons of logic or rules. It
 * runs logic over the raw answers (#109, #110), validates what logic leaves
 * shown (#112, #113) and cleans the answers. It reads no clock (`today` is
 * the caller's) and imports nothing that needs Node or a browser. Server-only
 * checks stay in the API: the file scan verdict, catchment routing and the
 * closing date. Place the form's refs first, once (`placeRefs`).
 *
 * - Only a shown question is judged, on a shown page or entry, so `required`
 *   is ANDed with its visibility. Logic reads a hidden answer as Missing, so
 *   no rule, bound or calculated value reads it either.
 * - A question is judged as logic leaves it: setRequired's `required`, and
 *   setLabel's label, which a date's messages name. Its messages are its
 *   rules', then logic's `error` messages, then a repeat's item count,
 *   worded as a page's (owner decision on #214). Only an answered repeat is
 *   counted, its blank items dropped: an unanswered one is `required`'s. A
 *   rule's message is rich text: its references read the answers as logic
 *   leaves them, in the entry inside a repeat, and it is sent as plain text.
 * - A required question on a shown page fails when the answers leave it out,
 *   so `{}` passes no form with one. A page that shows on an answer stays
 *   hidden while that answer is Missing.
 * - What is wrong with a page itself goes under `_step`: logic's `error`
 *   messages on it, then a repeating page's entry count, worded on the
 *   repeat as the API words `min` today. A shown repeating page whose answers
 *   are missing, or not a list, has no entries, so it fails its `min`.
 *   setCompletionEnabled is not judged: a page whose Continue logic turns
 *   off (`logic.completion`) has no message to give, so it passes here.
 * - errors: #7's 422 body (B7). Page key, question key, messages; a repeating
 *   page's per entry under `instances`, one for every entry. A page with
 *   nothing wrong is left out, and the verdict is `valid` when every page is.
 * - answers: the cleaned answers, to store and hand to processors. Each shown
 *   page's shown questions' parsed answers (#106), by page key and question
 *   key; a repeating page's as a list, entry i of the answers at i. Left out:
 *   a hidden page or question, an unanswered or Invalid answer, one with
 *   `submit: false`, and a page that doesn't repeat, with nothing left. A
 *   `submit: false` answer is still judged, so the browser must send it.
 * - answers also hold the `submit: true` calculated values under
 *   `_calculated` (#181, ids.ts), worked out here from the answers as logic
 *   leaves them. The client's own `_calculated` is never read. A missing or
 *   invalid value is left out, a repeating page's list when no entry has
 *   one, and `_calculated` when nothing is left. A number loses its float
 *   noise (#156, withoutNoise) and is otherwise not rounded.
 * - route and review: computeRoute's and reviewItems' (#111). The route is
 *   the audit trail's record of the pages and questions that were active.
 *
 * From v1 (apps/api's submission-pipeline.service.ts and submission-expand.ts,
 * apps/forms' validation-builder.ts).
 *
 * | v1                                     | v2                                  | Today's behaviour |
 * | -------------------------------------- | ----------------------------------- | ----------------- |
 * | The API validates each active field against the raw payload, the browser against the raw form state by `stepId_fieldId` | both validate the parsed answers logic leaves shown | Kept, with #106's parsing |
 * | optionalIf: the API judges it on visible values in walk order, the browser on the raw state, hidden answers too | logic's setRequired, hidden answers Missing (#109) | Kept as the API judges it: the browser no longer reads a hidden answer |
 * | `withOmittedSteps`: a visible step the payload leaves out is validated empty, unless its stepConditionalOn answer is left out too | every shown page is validated; a page whose answer is Missing stays hidden | Kept: `{}` fails |
 * | A step shown on a `notEqual` condition is skipped like any other when the payload leaves out it and the answer it rests on | `notEqual` converts to any(empty, not selected) (B5), so the page shows while that answer is Missing and is validated | Changed for a client that leaves out a page it showed, such as the chat assistant; the forms app sends each one. Owner-accepted (#407): apply-to-the-barbados-youthadvance-corps's `emergency-contact` and jobstart-plus-programme's `disability-support` |
 * | A repeatable step's `min` is checked only when the payload has its key: "Provide at least N entries" | on every shown repeating page, under `_step` | Changed for a client that leaves a repeating page out, such as the chat assistant; the forms app sends each one |
 * | More entries than `min(max, 500)`: a 400, even on a hidden step | "Provide at most N entries" under `_step` on a shown page; a hidden page's answers are dropped | Changed for crafted requests only: the forms app stops at `max`. The API keeps its 500-entry cap |
 * | fieldArray `min` and `max`: never checked by the API; the forms app shows `min` inputs and hides "Add" at `max` | "Provide at least N entries" / "Provide at most N entries" on the question, counting its answered items | Changed: a submission with fewer answered items than `min`, or more than `max`, is refused (owner decision on #214). Every recipe's `min` is 1, so today only a crafted request with more than `max` reaches it |
 * | A lone object under a repeatable step: one entry when the submission names a draft, else a 400 | no entries, so below `min` | Changed only for a draft saved before its step repeated: nothing in this repo submits a draft today (#7) |
 * | Stored: the submitted steps' active fields, raw, a file entry's `url` and `scanStatus` stripped | the shown questions' parsed answers; a file entry keeps its other fields (#106) | Kept, in #7's types. Stripping `url` and `scanStatus` stays the API's (#17) |
 */

type Messages = Record<string, string[]>;
/** #7's 422 body (B7), by page key. */
export type SubmissionErrors = Record<
  string,
  Messages | { _step?: string[]; instances: Messages[] }
>;
type Answers = Record<string, Value>;
// `_calculated`: unscoped values by key, a repeating page's entries by its.
type Calculated = Record<string, Value | Answers[]>;

export type SubmissionVerdict = {
  valid: boolean;
  errors: SubmissionErrors;
  /**
   * The cleaned answers: what logic leaves shown, parsed. With the submitted
   * calculated values under `_calculated` (#181).
   */
  answers: Record<string, Answers | Answers[] | Calculated>;
  route: RouteStop[];
  review: ReviewSection[];
};

const has = (record: object) => Object.keys(record).length > 0;

// A page or question repeat's count, worded as the API words `min` today.
const provide = (bound: "least" | "most", n: number) =>
  `Provide at ${bound} ${n} entr${n === 1 ? "y" : "ies"}`;

const resolvers = (state: EntryResult) => ({
  answer: (id: string) => state.answers[id],
  value: (id: string) => state.values[id],
});

// The question with the required state and label logic leaves it.
const asLeft = (question: v2.Question, state: EntryResult): v2.Question =>
  question.kind === "hidden"
    ? question
    : {
        ...question,
        label: state.labels[question.id],
        required: question.required && {
          ...question.required,
          value: state.required[question.id],
        },
      };

// One page's, or one entry's, messages and cleaned answers.
const judge = (
  page: PlacedPage,
  state: EntryResult,
  context: RichTextContext,
) => {
  const errors: Messages = {};
  const kept: Answers = {};
  for (const question of page.elements) {
    if (question.type !== "question" || !state.visible[question.id]) continue;
    const key = v2.effectiveKey(question);
    const answer = state.answers[question.id];
    const messages = [
      ...validateQuestion(asLeft(question, state), answer, context).map(
        ({ message }) => segmentsToText(resolveRichText(message, context)),
      ),
      ...(state.errors[question.id] ?? []),
    ];
    // A repeat's answered items; an unanswered one is `required`'s (#214).
    if (
      question.kind !== "hidden" &&
      question.repeat &&
      Array.isArray(answer)
    ) {
      const { min, max = Infinity } = question.repeat;
      if (answer.length < min) messages.push(provide("least", min));
      else if (answer.length > max) messages.push(provide("most", max));
    }
    if (messages.length > 0) errors[key] = messages;
    if (
      answer !== Missing &&
      answer !== Invalid &&
      (question.kind === "hidden" || question.submit !== false)
    )
      kept[key] = answer;
  }
  return { errors, kept };
};

/** Judge a placed form's raw answers: errors, cleaned answers and route. */
export const evaluateSubmission = (
  definition: Pick<
    PlacedForm,
    "steps" | "logic" | "calculated" | "timeZone" | "locale"
  >,
  answers: Readonly<Record<string, unknown>>,
  context: LogicContext & { today: string },
): SubmissionVerdict => {
  const logic = evaluateLogic(definition, answers, context);
  const questions = new Map(
    definition.steps.flatMap(({ elements }) =>
      elements.flatMap((element) =>
        element.type === "question" ? [[element.id, element] as const] : [],
      ),
    ),
  );
  const form: RichTextContext = {
    ...context,
    timeZone: definition.timeZone,
    locale: definition.locale,
    ...resolvers(logic),
    question: (id) => questions.get(id)!,
  };

  const errors: SubmissionErrors = {};
  const cleaned: SubmissionVerdict["answers"] = {};
  for (const page of definition.steps) {
    if (!logic.visible[page.id]) continue;
    const key = v2.effectiveKey(page);
    const step = [...(logic.errors[page.id] ?? [])];
    if (page.role === "questions" && page.repeat) {
      const count = logic.counts[key];
      if (count)
        step.push(
          count === "below-min"
            ? provide("least", page.repeat.min)
            : provide("most", page.repeat.max!),
        );
      const entries = logic.entries[key].map((entry) =>
        judge(page, entry, { ...form, entry: resolvers(entry) }),
      );
      cleaned[key] = entries.map(({ kept }) => kept);
      if (step.length > 0 || entries.some((entry) => has(entry.errors)))
        errors[key] = {
          ...(step.length > 0 && { _step: step }),
          instances: entries.map((entry) => entry.errors),
        };
    } else {
      const judged = judge(page, logic, form);
      if (step.length > 0) judged.errors._step = step;
      if (has(judged.errors)) errors[key] = judged.errors;
      if (has(judged.kept)) cleaned[key] = judged.kept;
    }
  }

  // `submit: true` calculated values, as the answers leave them (#181).
  const values = (state: EntryResult, scope?: string) => {
    const kept: Answers = {};
    for (const value of definition.calculated ?? []) {
      const result = state.values[value.id];
      if (
        value.submit &&
        value.scope === scope &&
        result !== Missing &&
        result !== Invalid
      )
        kept[v2.effectiveKey(value)] =
          typeof result === "number" ? withoutNoise(result) : result;
    }
    return kept;
  };
  const calculated: Calculated = values(logic);
  for (const page of definition.steps) {
    const key = v2.effectiveKey(page);
    const entries = logic.visible[page.id]
      ? (logic.entries[key] ?? []).map((entry) => values(entry, page.id))
      : [];
    if (entries.some(has)) calculated[key] = entries;
  }
  if (has(calculated)) cleaned[v2.CALCULATED_KEY] = calculated;

  return {
    valid: !has(errors),
    errors,
    answers: cleaned,
    route: computeRoute(definition, logic),
    review: reviewItems(definition, logic),
  };
};
