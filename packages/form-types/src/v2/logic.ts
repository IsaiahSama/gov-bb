import { z } from "zod";
import { conditionSchema, expressionSchema } from "./expressions";
import { idSchema } from "./ids";
import { richTextSchema } from "./rich-text";

/*
 * Logic rules (#72).
 *
 * A form's `logic` is one flat list of rules at form level. It replaces v1's
 * `behaviours[]` conditions and every `conditional*` property. A rule has a
 * kebab-case id (#64) unique among the form's rules, a `when` condition (#68)
 * and its actions in order. `enabled: false` turns it off. These are the
 * canvas's shapes (apps/editor_v2/src/forms/formats/native/schema/types.ts)
 * with four changes: a `setHint` action, a rule `scope`, `goTo` names the
 * page it leaves (`from`), and `setCompletionEnabled` names its page. The
 * canvas knew both pages from where its logic block sat. It is also narrower
 * than the canvas, so a canvas export can fail here: rule ids are kebab-case
 * (#64), an `error` message must hold text, and no rule sets Continue on a
 * repeating page. The canvas's logic blocks, which group rules and place them
 * on a page, have no v2 shape: the editor places rules itself (#43). This
 * module defines the shapes and what they mean; the runtime evaluates them
 * (#109, #110). It checks shapes only: whether each target exists, suits its
 * action and sits in the rule's scope is checked against the whole form (#90).
 *
 * Semantics (canvas ADR 0004, and the decision on #72)
 * - Each property an action sets has a starting value on its element:
 *   `visible` (true when unset), `required`, the label, hint or title, the
 *   calculated value's expression. It holds while no rule matches.
 * - A rule matches when its condition is true. Unknown is not a match (#68).
 * - For one property of one target, the last matching action in `logic`
 *   wins: a later rule beats an earlier one, and in one rule a later action
 *   beats an earlier one.
 * - Matching `error` actions accumulate. An error on a hidden target is
 *   dropped.
 * - Order. Rules run in the document order of what they change: each page,
 *   then its elements in order. A page's visibility is judged before its
 *   elements; everything else a rule sets on a page (its title, an error,
 *   Continue, `goTo`) is judged after them. Options and parts sit at their
 *   question, list items at their list. At each target the rules that change
 *   it are judged; a rule with several targets is judged at each one. A
 *   question ends hidden when it, its input part or its page is hidden, and
 *   from then on its answer reads as empty (missing, #68) for every rule
 *   judged later. A rule that reads a question later in the form reads that
 *   answer as it stands, as v1 does.
 * - A hidden page hides everything on it, except a `hidden` question, which
 *   is never hidden (#84). #153 makes the validator refuse one on a page
 *   that can hide or that a goTo can skip, so the two can't conflict. Hiding
 *   an option, a label or hint part, or a list item changes only what shows;
 *   the answer stays.
 * - `goTo` sets where Continue on `from` leads. The pages it skips count as
 *   hidden.
 * - `setCompletionEnabled` sets whether Continue on its page works.
 * - A calculated value has no place in the document. It is worked out where
 *   it is read, from the answers as they stand there, and its `setValue`
 *   rules are judged then.
 *
 * Repeats. A rule with a `scope` runs once per entry of the repeating page it
 * names, in the entry's document order, and its references read that entry
 * (#68). It changes only that entry: the page's questions, content, options,
 * parts and list items, and calculated values with the same scope. It never
 * changes a page, so it holds no `setTitle`, `goTo` or `setCompletionEnabled`.
 * A rule with no scope runs once. It may show, hide or retitle a repeating
 * page as a whole, but changes nothing inside its entries. It sets no
 * Continue on a repeating page, and no `goTo` leads into one (#90 checks
 * both; the canvas refuses the `goTo` too).
 *
 * Hidden answers (`settings.hiddenAnswers`, #88). `retain`, the default:
 * the browser keeps a hidden answer in case its question shows again. `clear`:
 * the browser deletes it. Either way rules and expressions read it as empty,
 * and it is never submitted or stored.
 *
 * Targets. Every target is an id (#64).
 *
 * | Action               | Target                                                          | Value      |
 * | -------------------- | --------------------------------------------------------------- | ---------- |
 * | setVisible           | pages, questions and content blocks; an option `{ question, option }`, a part `{ question, part }`, a list item `{ list, item }`; never the first page | boolean |
 * | setRequired          | a question. One a rule can make required carries `required` with its message (#84) | boolean |
 * | setLabel, setHint    | a question                                                      | RichText   |
 * | setTitle             | a page                                                          | RichText   |
 * | setValue             | a calculated value                                              | Expression |
 * | error                | a question or a page                                            | `message`  |
 * | goTo                 | from a page to a later page, never a confirmation or repeating page | none   |
 * | setCompletionEnabled | a page that doesn't repeat                                      | boolean    |
 *
 * Served now (#10). The schema holds every action so the canvas round-trips
 * them. The API serves only forms whose rules use setVisible, setRequired,
 * setLabel, setHint and setTitle; the definition validator (#90) or the
 * loader (#49) refuses the rest. This schema doesn't.
 *
 * From v1. Each condition converts by the table in expressions.ts. Counts are
 * over the 95 recipes.
 *
 * | v1                                          | v2                                                  | Today's behaviour |
 * | ------------------------------------------- | --------------------------------------------------- | ----------------- |
 * | fieldConditionalOn (500 in 50 recipes)      | the target starts `visible: false`; one rule sets it visible | Kept |
 * | stepConditionalOn (84 in 28)                | the page starts `visible: false`; one rule sets it visible | Kept |
 * | optionalIf (28 in 13)                       | one rule sets `required` false; the question keeps its starting `required` | Kept |
 * | several conditions of one type on one target (42 targets in 11) | one rule, `when: all(…)`       | Kept: v1 ANDs them |
 * | a field condition inside a repeatable step  | the rule's `scope` is that page                      | Kept |
 * | judged in step and field order, a hidden answer dropped before later ones | the order above | Kept |
 * | conditionalTitle (3 in 2)                   | one rule per entry, `setTitle`, in reverse order     | Kept: v1's first match is v2's last |
 * | conditionalLabel (14 in 3)                  | one rule per entry, `setLabel`, in reverse order     | Kept. In nhc-rental-application both `owns-property` entries match for a married joint applicant |
 * | conditionalHint (3 in 1)                    | one rule per entry, `setHint`, in reverse order      | Kept |
 * | conditionalMarkdown token of whole paragraphs (2) | content blocks (#81): the default's start visible, each variant's hidden. One rule per variant shows its blocks and hides the default's and every other variant's, in reverse order. Hiding only the default would let two matching variants both show | Kept |
 * | conditionalMarkdown token inside a sentence (1) | a calculated `lookup`, no rule (#81)              | Kept |
 * | `isHidden: true` (20 in 3)                  | `visible: false`, no rule                            | Kept |
 * | repeatable (40 in 25)                       | the page's `repeat` (#86)                            | Not logic |
 * | fieldArray (8 in 8)                         | the question's `repeat` (#84)                        | Not logic |
 * | sharedFields (0)                            | removed; #131 moved its one use's fields to pages of their own | Not logic |
 *
 * v1 resolves titles, labels, hints and passages after the whole walk, not
 * in order. Every one of them reads a question before its target, so judging
 * them in document order reads the same answers.
 */

const visibilityTargetSchema = z.union([
  idSchema,
  // An option id, unique within its question (#84).
  z.strictObject({ question: idSchema, option: idSchema }),
  z.strictObject({
    question: idSchema,
    part: z.enum(["label", "hint", "input"]),
  }),
  z.strictObject({ list: idSchema, item: idSchema }),
]);

export const logicActionSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("setVisible"),
    targets: z.array(visibilityTargetSchema).min(1),
    value: z.boolean(),
  }),
  z.strictObject({
    type: z.enum(["setRequired", "setCompletionEnabled"]),
    target: idSchema,
    value: z.boolean(),
  }),
  z.strictObject({
    type: z.enum(["setLabel", "setHint", "setTitle"]),
    target: idSchema,
    value: richTextSchema,
  }),
  z.strictObject({
    type: z.literal("setValue"),
    target: idSchema,
    value: expressionSchema,
  }),
  z.strictObject({
    type: z.literal("error"),
    target: idSchema,
    message: z.string().regex(/\S/),
  }),
  z.strictObject({ type: z.literal("goTo"), from: idSchema, target: idSchema }),
]);
export type LogicAction = z.infer<typeof logicActionSchema>;

// The actions that always change a page.
const pageActions = new Set(["setTitle", "goTo", "setCompletionEnabled"]);

export const logicRuleSchema = z
  .strictObject({
    id: idSchema,
    when: conditionSchema,
    actions: z.array(logicActionSchema).min(1),
    enabled: z.boolean().optional(),
    // The repeating page it runs once per entry of.
    scope: idSchema.optional(),
  })
  .refine(
    ({ scope, actions }) =>
      !scope || actions.every(({ type }) => !pageActions.has(type)),
    "A rule with a scope changes only its entry, never a page",
  );
export type LogicRule = z.infer<typeof logicRuleSchema>;

/** A form's `logic`. */
export const logicSchema = z
  .array(logicRuleSchema)
  .refine(
    (rules) => new Set(rules.map(({ id }) => id)).size === rules.length,
    "Each rule id must be unique",
  );
