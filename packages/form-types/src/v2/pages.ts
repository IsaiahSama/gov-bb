import { z } from "zod";
import { idSchema, keySchema } from "./ids";
import { elementSchema, type Element } from "./questions";
import {
  contentBlockSchema,
  richTextSchema,
  type ContentBlock,
  type RichText,
} from "./rich-text";

/*
 * Pages, page roles and page repeats (#86).
 *
 * A form is an ordered list of pages (v1 steps), and each page holds its
 * elements. These are the canvas's `PageBlock` and `PageRepeat` (apps/
 * editor_v2/src/forms/formats/native/schema/types.ts), nested: a page holds
 * its elements instead of heading a flat list, so it has no `type`, and its
 * place in the list is its position (no `layout`, D8). Like the canvas, a
 * page's `role` says what it does. This module defines shapes only.
 *
 * Roles drive behaviour (H1). Nothing reads a page id to learn what the page
 * does: the forms app finds the review, declaration and confirmation pages by
 * role, the API's email builder reads the confirmation page's content blocks,
 * and the EzPay return sends the citizen to `?step=` the confirmation page's
 * id. Conversion keeps today's ids (`check-your-answers`, `declaration`,
 * `submission-confirmation`), so URLs, analytics and smoke specs don't change.
 *
 * Role rules
 * - questions: asks questions. Only a questions page may repeat or start
 *   hidden (`visible: false`, shown by a setVisible rule, #72).
 * - review: check your answers. Content only. `review` sets what it lists;
 *   with none it is today's review, `{ questions: "preceding", emptyAnswers:
 *   "omit", changeLinks: true }`: a section for each earlier page that is
 *   shown and holds questions, its answered questions as rows, and a Change
 *   link to the page. A repeating page gives a section per entry; entries
 *   after the first are headed "{title} — {itemLabel} {n}", or
 *   "{title} — {n}" with no itemLabel, and link to that entry.
 * - declaration: questions, the declaration checkboxes.
 * - confirmation: content only, shown once the form is submitted.
 *   `hideReferenceNumber` leaves out the reference.
 * - result: a calculator's outcome. Content only.
 * - Order (`pagesSchema`). An application is one or more questions pages,
 *   then one review page, at most one declaration page and one confirmation
 *   page, last. A calculator is questions pages, then one result page. The
 *   first page starts visible. The form is submitted from the page before the
 *   confirmation page, as today. The schema defines every role, but the API
 *   serves only today's four until the forms app renders result pages (#10).
 *   Which pages a logic rule may hide or go to is #72's.
 * - Narrower than the canvas, which allows each of these; its import must
 *   report them as errors: a page other than a questions page that starts
 *   hidden, a review or result page that holds questions, a repeat `min` of
 *   0, an application with no review page, and roles out of the order above.
 *
 * Repeats
 * - A questions page with `repeat` is asked once per entry. Its answers are a
 *   list of entries under the page key, each holding its questions' keys (#7,
 *   #64). That makes the canvas's `PageRepeat.key` the page's own key, so a
 *   repeat has none (A2). Rules run per entry with a `scope` naming the page
 *   (#72). Question repeats are #84's.
 * - min: entries asked for before the add question; at least 1, since the
 *   page is the first entry. max: no add question once there are that many;
 *   none means no limit.
 * - addLabel: the label of today's yes/no question on the last entry. Yes
 *   adds an entry; No ends the repeat. Its answer is not submitted. The canvas
 *   draws `addLabel` as a button; v2 keeps the question citizens see today.
 * - itemLabel: entries after the first carry "{itemLabel} {n}" above the
 *   title. With none, the title ends " — {n}".
 * - Entries after the first are at `?step={id}~1`, `~2`, …, as today.
 *
 * From v1. Counts are over the 95 recipes.
 *
 * | v1 step                                    | v2 page                                                     |
 * | ------------------------------------------ | ----------------------------------------------------------- |
 * | `stepId`                                   | `id`. `key` defaults to it, so answers stay under the step id |
 * | `check-your-answers` (54)                  | `role: "review"`, same id                                   |
 * | none (41): the forms app adds one before `declaration`, else before `submission-confirmation` | a review page written there: id `check-your-answers`, title "Check your answers", description "Review all the information you have provided before submitting your application." |
 * | `declaration` (93)                         | `role: "declaration"`, same id                              |
 * | `submission-confirmation` (95, always last) | `role: "confirmation"`, same id                            |
 * | `intro` (1), left out of the review by id  | a questions page; it holds no questions, so the review leaves it out |
 * | any other step                             | `role: "questions"`                                         |
 * | `title`                                    | `title`, RichText (#81). On a questions page with a body and no questions (the summer camp's `intro`), the body's leading `#` heading becomes the title, as today; every other page keeps its `title` |
 * | `description`                              | `description`, RichText. A confirmation page with none still reads "Your submission has been saved" when there is no payment, as today |
 * | `elements`                                 | `elements` (#84, #81)                                       |
 * | `markdownContent` (77)                     | content blocks first in `elements`, where it renders today (#81) |
 * | `conditionalMarkdown` (2)                  | content blocks shown by setVisible, or a calculated value (#81, #72) |
 * | `conditionalTitle` (3)                     | setTitle rules (#72)                                        |
 * | `behaviours` stepConditionalOn             | `visible: false` and a setVisible rule (#72)                |
 * | `behaviours` repeatable (40, in 25)        | `repeat`, below                                             |
 * | `behaviours` sharedFields (0)              | none: #33 moved the last one's fields to pages that don't repeat, and v2 has no such property |
 * | `hideReferenceNumber` (1, exit-survey)     | `hideReferenceNumber`, carried over (owner decision on #86), so the exit survey hides its reference. Today `hydrateForm` drops the flag and the reference shows: v2 fixes that |
 * | (none)                                     | `navigation`: Next and Back labels. No recipe sets them; with none, the buttons read as today |
 *
 * | v1 repeatable                              | v2 repeat                                                   |
 * | ------------------------------------------ | ----------------------------------------------------------- |
 * | `min` (1, 2 or 3)                          | `min`. v1 reads one below 1 as 1                            |
 * | `max` (3 to 5000)                          | `max`. v1 reads one below `min` as no limit; no recipe has one |
 * | `addAnotherLabel` (31)                     | `addLabel`                                                  |
 * | no `addAnotherLabel` (9)                   | `addLabel: "Add another?"`, today's default                 |
 * | `instanceLabel` (7)                        | `itemLabel`                                                 |
 * | answers: a list under the step id, `addAnother` stripped | entries under the page key                    |
 *
 * | Where v1 matches a role by step id                    | v2                                         |
 * | ----------------------------------------------------- | ------------------------------------------ |
 * | forms renderer: Submit on `declaration`, or the step before `submission-confirmation` | the page before the confirmation page |
 * | forms renderer and step guard: review and confirmation | by role                                   |
 * | forms route `$formId/index.tsx`: `submission-confirmation` (rehydrates the outcome and folds in `?payment=`, the forms half of the EzPay return; also the form-start analytics, clearing a stale outcome, the exit tracking and resolving the confirmation copy at submit) | the confirmation page, by role |
 * | forms `?returnTo=check-your-answers` (`form-search-param.type.ts`, the review's Change links, `$formId/index.tsx`) | the review page's id, unchanged for converted forms |
 * | forms `getReviewReturnStep` (`session-storage.ts`): stops at `check-your-answers` | stops at the review page |
 * | forms `buildForm`: adds `check-your-answers` when a recipe has none | removed: conversion writes the review page |
 * | forms review: leaves out `intro` and the role steps   | `questions: "preceding"`: earlier pages that hold questions |
 * | forms renderer: the applicant's name on `declaration` | the declaration page (#78)                 |
 * | API payment return: `?step=submission-confirmation`   | `?step=` the confirmation page's id. The EzPay return keeps working only when this and the forms route both find the page by role |
 * | API email builder: the confirmation step's markdown   | the confirmation page's content blocks    |
 * | API email builder: `SUPPRESSED_STEPS` leaves `chat-feedback`'s `declaration` out of its email | the declaration page, by role |
 */

/** A repeating page's settings. */
export const pageRepeatSchema = z
  .strictObject({
    min: z.number().int().min(1),
    max: z.number().int().min(1).optional(),
    addLabel: z.string().min(1),
    itemLabel: z.string().min(1).optional(),
  })
  .refine(({ min, max = min }) => min <= max, "min must not exceed max");
export type PageRepeat = z.infer<typeof pageRepeatSchema>;

const contentOnly = z.array(contentBlockSchema);
const withQuestions = z.array(elementSchema);

const page = {
  id: idSchema,
  key: keySchema.optional(),
  title: richTextSchema,
  description: richTextSchema.optional(),
  navigation: z
    .strictObject({
      nextLabel: z.string().min(1).optional(),
      backLabel: z.string().min(1).optional(),
    })
    .optional(),
};

// Written out, not inferred, so pages.d.ts names these types instead of
// spelling out every rich-text and element schema (#10).
type PageBase = {
  id: string;
  key?: string;
  title: RichText;
  description?: RichText;
  navigation?: { nextLabel?: string; backLabel?: string };
};

/** A page. Its role decides what else it may carry. */
export type Page = PageBase &
  (
    | {
        role: "questions";
        visible?: boolean;
        repeat?: PageRepeat;
        elements: Element[];
      }
    | {
        role: "review";
        review?: {
          questions: "preceding";
          emptyAnswers: "omit" | "show";
          changeLinks: boolean;
        };
        elements: ContentBlock[];
      }
    | { role: "declaration"; elements: Element[] }
    | {
        role: "confirmation";
        hideReferenceNumber?: boolean;
        elements: ContentBlock[];
      }
    | { role: "result"; elements: ContentBlock[] }
  );

const pageUnion = z.discriminatedUnion("role", [
  z.strictObject({
    ...page,
    role: z.literal("questions"),
    visible: z.boolean().optional(),
    repeat: pageRepeatSchema.optional(),
    elements: withQuestions,
  }),
  z.strictObject({
    ...page,
    role: z.literal("review"),
    review: z
      .strictObject({
        questions: z.literal("preceding"),
        emptyAnswers: z.enum(["omit", "show"]),
        changeLinks: z.boolean(),
      })
      .optional(),
    elements: contentOnly,
  }),
  z.strictObject({
    ...page,
    role: z.literal("declaration"),
    elements: withQuestions,
  }),
  z.strictObject({
    ...page,
    role: z.literal("confirmation"),
    hideReferenceNumber: z.boolean().optional(),
    elements: contentOnly,
  }),
  z.strictObject({ ...page, role: z.literal("result"), elements: contentOnly }),
]);
export const pageSchema: z.ZodType<Page> = pageUnion;

// The annotation checks one way; this checks both, optional keys included.
type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
type Flat<T> = T extends unknown ? { [K in keyof T]: T[K] } : never;
true satisfies Same<Flat<z.output<typeof pageUnion>>, Flat<Page>>;

const roleLetter: Record<Page["role"], string> = {
  questions: "q",
  review: "r",
  declaration: "d",
  confirmation: "c",
  result: "x",
};

/** A form's pages, in order, held to the role rules above. */
export const pagesSchema = z
  .array(pageSchema)
  .refine(
    (pages) =>
      /^q+(rd?c|x)$/.test(pages.map(({ role }) => roleLetter[role]).join("")),
    "Pages run: questions pages, then one review page, at most one declaration page and one confirmation page; or questions pages, then one result page",
  )
  .refine(
    ([first]) => !(first?.role === "questions" && first.visible === false),
    "The first page starts visible",
  );
