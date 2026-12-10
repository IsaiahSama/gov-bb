import {
  type LogicResult,
  Missing,
  type PlacedForm,
  type RichTextContext,
  dayIn,
  evaluateLogic,
  parseAnswer,
} from "@govtech-bb/form-runtime";
import { v2 } from "@govtech-bb/form-types";
import type {
  SubmissionAuditTrailV2,
  SubmissionCreatedEvent,
} from "./submissions.types";

/** A stored v2 submission as the email and the CAMS case read it (#67). */
export interface ReadBackV2 {
  definition: PlacedForm;
  logic: LogicResult;
  /** Reads the answers as `logic` leaves them, with the submission's own
   *  day, reference and polyclinic. */
  context: RichTextContext;
}

type Answers = Record<string, unknown> | undefined;

/**
 * Read a stored v2 submission back after submit (#67), for
 * `buildSubmissionSectionsV2` and the confirmation copy.
 *
 * Logic runs again over the stored answers (`runV2` stored the verdict's,
 * `_calculated` included), with `today` and `submittedAt` pinned to the
 * submission's, as `runV2` pinned them, so titles, labels and calculated
 * values read the day it was submitted.
 *
 * What was shown is the audit trail's, not the new run's: the stored answers
 * lack the `submit: false` ones, so a rule reading one could decide otherwise
 * now. A question shows only if the trail lists its key, on a repeating page
 * in that entry's list, and reads its stored answer; a page shows only if
 * the trail lists it. So the email and the case list exactly the questions
 * the trail recorded.
 *
 * ponytail: everything else is the new run's: labels, titles, calculated
 * values, and which content blocks and list items show. A rule reading a
 * `submit: false` answer can set them otherwise than the applicant saw, for
 * example hiding a confirmation paragraph. Fixing that means storing them
 * at submit.
 */
export function readBackV2(
  definition: PlacedForm,
  {
    values,
    meta,
    referenceCode,
    resolvedCatchment,
  }: Pick<SubmissionCreatedEvent, "values" | "meta" | "resolvedCatchment"> & {
    /** None at submit, before the reference is minted (#21). */
    referenceCode?: string;
  },
): ReadBackV2 {
  const { submittedAt, activeStepIds, activeFieldIds } =
    meta as SubmissionAuditTrailV2;
  const today = dayIn(definition.timeZone, Date.parse(submittedAt));
  const logic = evaluateLogic(definition, values, { today, submittedAt });
  const questions = new Map<string, v2.Question>();

  for (const page of definition.steps) {
    const key = v2.effectiveKey(page);
    logic.visible[page.id] = activeStepIds.includes(key);
    const shown = activeFieldIds[key] ?? [];
    // The form's scope, or each stored entry's on a repeating page.
    const scopes =
      page.role === "questions" && page.repeat
        ? (logic.entries[key] ?? []).map((state, i) => ({
            state,
            answers: (values[key] as Answers[])[i],
            keys: (shown[i] ?? []) as string[],
          }))
        : [
            {
              state: logic,
              answers: values[key] as Answers,
              keys: shown as string[],
            },
          ];
    for (const question of page.elements) {
      if (question.type !== "question") continue;
      questions.set(question.id, question);
      const questionKey = v2.effectiveKey(question);
      for (const { state, answers, keys } of scopes) {
        const on = keys.includes(questionKey);
        state.visible[question.id] = on;
        state.answers[question.id] = on
          ? parseAnswer(question, answers?.[questionKey])
          : Missing;
      }
    }
  }

  return {
    definition,
    logic,
    context: {
      answer: (id) => logic.answers[id] ?? Missing,
      value: (id) => logic.values[id] ?? Missing,
      question: (id) => questions.get(id) as v2.Question,
      locale: definition.locale,
      timeZone: definition.timeZone,
      today,
      submittedAt,
      submissionReference: referenceCode,
      polyclinic: resolvedCatchment?.polyclinic,
    },
  };
}
