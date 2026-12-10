import { z } from "zod";
import { KEBAB_ID_PATTERN } from "../id-pattern";
import { idSchema, keySchema } from "./ids";
import {
  contentBlockSchema,
  layoutSchema,
  richTextSchema,
  type ContentBlock,
  type RichText,
} from "./rich-text";
import {
  requiredRuleSchema,
  validationSchema,
  type RequiredRule,
  type ValidationRule,
} from "./validation";

/*
 * Questions, options and component refs (#84).
 *
 * A page's elements are inline questions, component refs and content blocks
 * (#81). An inline question is the canvas's `QuestionBlock` (apps/editor_v2/
 * src/forms/formats/native/schema/types.ts): `kind` replaces v1's
 * `htmlType`, and one `choice` kind covers radios, selects and checkboxes
 * through its `selection` and `presentation`. A one-off field is written
 * inline. A component ref places a registry component. This module defines
 * shapes only; the forms app (#23) renders them and the runtime (#106) runs
 * them.
 *
 * Every question
 * - id, key: #64's. label: RichText. hint: RichText, or content blocks for a
 *   hint with paragraphs or lists (#81).
 * - required, validation: #76's. A question a setRequired rule changes
 *   carries `required`, with its message, even when it starts `value: false`
 *   (#72). The validator checks that (#90).
 * - visible: false starts it hidden, for a setVisible rule to show (#72).
 * - disabled: shown, but its answer can't be changed. It is still submitted.
 * - default: the answer it starts with. A string on the text kinds, a number
 *   on number, a boolean on boolean, and an ISO date or `{ context: "today" }`
 *   on date. The other kinds take none: no v1 field sets one.
 * - repeat: a list of answers, one input each. `min` inputs show at first, an
 *   add button adds one until there are `max`, and the last can be removed.
 *   The add button reads `addLabel`; with none, today's "Add Another" plus
 *   the label for screen readers, which a literal can't say.
 * - parts: hides the label, hint or input from sight; a hidden label still
 *   names the input for screen readers. Logic can show and hide them (#72).
 * - layout: where it sits, as #81's content does. Stored and served (D8).
 *   Under `{ question, option }` it shows inside that option of a choice.
 *   Under `{ block }` naming a question, it shows inside a show-hide's
 *   disclosure, or else below the question behind the inset rail. Either way
 *   a setVisible rule shows it (#72).
 * - submit: false keeps the answer out of the submission. review: false
 *   leaves it off the review page and the submission summary (emails and the
 *   printed confirmation, #117), as v1 does for a show-hide.
 *
 * | kind           | config                                              | answer (#7) |
 * | -------------- | --------------------------------------------------- | ----------- |
 * | text, long-text, email, phone | width, placeholder, mask             | string |
 * | number         | width, placeholder, step, prefix                    | number |
 * | date           | none                                                | ISO date |
 * | time           | width, placeholder, stepSeconds                     | "HH:MM" |
 * | file           | multiple                                            | files |
 * | opening-hours  | none                                                | strings, "Monday 09:00 - 17:00" |
 * | address-lookup | width, placeholder, targets                         | string |
 * | boolean        | presentation: "disclosure"                          | boolean |
 * | choice         | selection, presentation, groups, width              | an option value, or a list of them |
 * | hidden         | none                                                | string |
 *
 * - width: short, medium or long. prefix: text before the input, such as
 *   "BDS $". It is hidden from screen readers, so the label or hint must say
 *   what it means. step: the number's increment; a fraction offers a decimal
 *   keyboard. stepSeconds: the time picker's increment.
 *
 * Options (choice only)
 * - id: kebab-case, unique within its question (A4). Conditions, layout and
 *   setVisible name an option as `{ question, option }`, so it needs no
 *   form-wide id. A registry option's id is its value (all 800 registry
 *   values are kebab-case). A converted option's id is its value too, except
 *   for the 4 values that aren't kebab-case (`2-bedroom`, `3-bedroom`,
 *   `non_attendance`, `placeOfEntertainment`), which get a kebab-case id and
 *   keep their value.
 * - value: what the answer holds (#7): a non-empty string, a number or a
 *   boolean, unique within its question (B3). "" would read as unanswered.
 * - label: inline RichText, never blocks (F5, decided on #84).
 * - visible: false hides the option; logic can show it (#72).
 *
 * Choice
 * - selection: "single" answers with one option's value, "multiple" with a
 *   list of them.
 * - presentation: radio and dropdown are single; checkboxes and accordion
 *   multiple. A one-option checkbox (a declaration, or a one-item checklist
 *   such as `asthma`) is checkboxes with single selection: its answer is the
 *   value as a string, or empty when unticked, as today (decided on #84).
 * - groups: an accordion's, and only an accordion's. Each option is in
 *   exactly one group. `higherRisk` marks a group with a badge and feeds the
 *   reviewer's higher-risk signal (apps/api derive-higher-risk.ts), as today.
 *
 * Show-hide (decided on #84). A `boolean` question with the disclosure
 * presentation: its label opens it, and its answer is whether it is open.
 * Its hint, and the questions placed under it with `layout.under: { block }`,
 * show only while it is open; setVisible rules on its answer show those
 * questions (#72). Other rules read the answer, as 13 recipes do today. It is
 * submitted, but has no review row, so conversion writes `review: false`.
 * This departs from canvas ADR 0004 for this one kind. Other disclosures stay
 * content (#81's expandable), and so do the 3 that hold only notices.
 *
 * Hidden inputs (decided on #84). The `hidden` kind has no UI and no review
 * row. It is always submitted, never cleared by the hidden-answer rule and
 * never hidden by logic (#72), so it takes no `visible`, `layout`, `submit`
 * or `review`. None of today's 14 sits on a page that can hide. It must have
 * a source, which today is an address lookup's `coordinates` target; the
 * validator checks that (#90).
 *
 * Address lookup (decided on #84). `config.targets` names, by id, the
 * questions a chosen address fills: `line2` (a text question), `parish` (a
 * dropdown, then shown but locked, as today) and `coordinates` (a hidden
 * question, "lat,lon", which catchment routing reads). That is wiring, not
 * logic, so a component stays logicless: on a ref, the form sets the targets
 * in its overrides (#8).
 *
 * Component refs
 * - `{ type: "question", ref: "components/<name>", overrides }`. A ref is a
 *   question. The registry (#61, #71, #75) holds `Component`s: a question
 *   without what places it (`type`, `id`, `key`, `visible`, `layout`).
 * - The ref sets those itself. With no `id`, its id is the component's name
 *   (#8): read it with `effectiveId` (ids.ts). Parsing adds nothing to a
 *   ref, so a definition already in schema order (#92's canonical form)
 *   reads back unchanged. Everything else
 *   comes from the component, as changed by `overrides`. Their schema and
 *   merge are #8's. Neither carries logic.
 * - Refs name built-in components only (G6): no recipe uses a DB-backed
 *   custom component, and nothing has written one since the old builder went.
 *   A component is a question, so `components/content` has no v2 form (G5):
 *   content is written inline. Retiring other components is #75's.
 *
 * Narrower than the canvas, so a canvas export can fail here: option ids are
 * kebab-case; an option value is never ""; a choice always sets its
 * presentation, and an accordion always has groups; a question repeat's `min`
 * is at least 1. Nothing in v1 maps to a choice's `placeholder`, an address
 * lookup's `provider`, or a `default` on a choice, time, file, opening-hours
 * or address-lookup question, so they are left out. Beyond the canvas:
 * one-option checkboxes with single selection, the boolean's presentation,
 * `width` and `targets` on an address lookup, `prefix` on a number, an
 * optional `addLabel`, the `hidden` kind and refs.
 *
 * From v1, over the 95 recipes with their refs and blocks expanded, as
 * `hydrateForm` serves them. Counts are fields, then recipes.
 *
 * | v1                                          | v2                                                    | Today's behaviour |
 * | ------------------------------------------- | ----------------------------------------------------- | ----------------- |
 * | htmlType text (1151 in 94)                  | text                                                  | Kept |
 * | textarea (140 in 53)                        | long-text                                             | Kept |
 * | tel (164 in 86)                             | phone                                                 | Kept |
 * | email (114), number (98), date (110), time (6), file (88), address-lookup (16), opening-hours (1) | the same kind | Kept |
 * | radio (316 in 82)                           | choice, single, radio                                 | Kept |
 * | select (270 in 83)                          | choice, single, dropdown                              | Kept |
 * | checkbox with several options (26 in 17)    | choice, multiple, checkboxes                          | Kept |
 * | checkbox with one option (234 in 93)        | choice, single, checkboxes                            | Kept: the answer is still the value as a string |
 * | checkbox with no options (1: jobstart-plus-programme's `previous-working-here`, "I am currently working here") | a one-option checkbox: choice, single, checkboxes, optional as today. Its option is value `currently-working-here`, label "I am currently working here", and the question's label is hidden (`parts.label.visible: false`), so the text shows once. Ticked, it submits that value | Changed (owner decision on #84, a bug fix): today it shows its label with nothing to tick and is always empty. Ticked, the MDA email shows it |
 * | bullets in a one-option checkbox's label (2) | a content block above it; the option keeps a short label (#81) | Kept |
 * | checkbox-accordion (2 in 2)                 | choice, multiple, accordion. The groups' options become the question's, in order; each group lists their ids | Kept |
 * | show-hide (17 in 13)                        | boolean, disclosure, `review: false`                  | Kept |
 * | show-hide holding only notices (3)          | an expandable (#81)                                   | Changed: the notices show (owner decision on #84). Today they open to nothing |
 * | content (69 in 13)                          | content blocks (#81)                                  | #81's |
 * | `ui.hidden` (14, all text)                  | hidden                                                | Kept |
 * | fieldId                                     | id and key (#64)                                      | Kept |
 * | label                                       | label                                                 | Kept |
 * | hint (678)                                  | hint. A show-hide's shows only while it is open        | Kept |
 * | placeholder on text (4)                     | config.placeholder                                    | Kept |
 * | placeholder on select (1)                   | dropped                                               | Kept: a select doesn't show it |
 * | mask (59, all text)                         | config.mask                                           | Kept |
 * | step on number (3)                          | config.step                                           | Kept |
 * | step on time (6)                            | config.stepSeconds                                    | Kept |
 * | multiple on file (88; 15 true)              | config.multiple                                       | Kept |
 * | multiple: false on select (270)             | dropped: a dropdown is single                         | Kept |
 * | defaultValue (1, a number)                  | default                                               | Kept |
 * | isDisabled (1)                              | disabled                                              | Kept |
 * | isHidden: true (20 in 3)                    | visible: false (#72)                                  | Kept |
 * | isHidden: false (2)                         | dropped                                               | Kept |
 * | options (853 questions, 8581 options, every value a string) | options: id, label, value             | Kept |
 * | options on text (6 in 3)                    | dropped                                               | Kept: a text field ignores them |
 * | option disabled (2 in 1)                    | dropped                                               | Kept: nothing reads it, so post-office-redirection-deceased's "Friend" and "Colleague" stay selectable |
 * | groups: label (20), higherRisk (8)          | config.groups                                         | Kept |
 * | geocodeTargets: line2FieldId (16), parishFieldId (16), coordinatesFieldId (14) | config.targets: line2, parish, coordinates | Kept |
 * | ui.width on text, number, time, tel, email, textarea, select, address-lookup (517) | config.width | Kept |
 * | ui.width on radio (1), date (1), file (3)   | dropped                                               | Kept: they don't draw it |
 * | ui.hideLabel: true (57)                     | parts.label.visible: false                            | Kept |
 * | ui.hideLabel: false (5)                     | dropped                                               | Kept |
 * | ui.prefix (3, components/money-bds)         | config.prefix                                         | Kept |
 * | a field the forms app nests under one option of a radio, select or multi-option checkbox (265 in 40) | layout.under that question and option, wherever `buildFieldGroups` (apps/forms form-renderer.tsx) puts it: a field that names two such questions goes under the inner one (6 in 4) | Kept |
 * | a field revealed by one option of a question that is itself nested under an option, when the field doesn't name that outer question too (11 in 3) | no layout: the forms app shows it on the page today | Kept |
 * | a field a show-hide reveals (17 in 13)      | layout.under the show-hide, as a block                | Kept |
 * | ui.indent on a field (4 in 3)               | layout.under the option it is nested under (1); else under the question it reads, as a block (3: two options of a select, or an accordion option, which nest nothing) | Kept |
 * | ui.indent on content (6)                    | dropped (#81)                                         | Kept |
 * | behaviours fieldArray (8 in 8)              | repeat: min, max, and addAnotherLabel as addLabel (7) | Kept |
 * | behaviours fieldConditionalOn, optionalIf; conditionalLabel, conditionalHint | logic rules (#72)    | #72's |
 * | validations                                 | required and validation (#76)                         | #76's |
 * | content, variant, summary                   | content blocks (#81)                                  | #81's |
 * | name, value, metadata                       | dropped: no field sets them                           | Kept |
 *
 * | v1 element                                  | v2                                                    | Today's behaviour |
 * | ------------------------------------------- | ----------------------------------------------------- | ----------------- |
 * | ref to a named component (1626 in 93)       | a component ref                                       | Kept |
 * | its `fieldId` override                      | the ref's `id`. A converted id that differs keeps the old one as its `key` (#8, #64) | Kept |
 * | its `isHidden`, `ui.indent`                 | the ref's `visible`, `layout`                         | Kept |
 * | its other overrides                         | `overrides` (#8)                                      | #8's |
 * | ref to `components/generic-*` (1026 in 87)  | an inline question                                    | Kept |
 * | ref to `components/content` (69 in 13)      | content blocks (#81)                                  | #81's |
 * | ref to `blocks/…` (16 in 7)                 | its fields, as refs or inline                         | Kept |
 * | a DB-backed custom component (none)         | none (G6)                                             | Kept |
 */

const unique = (list: unknown[]) => new Set(list).size === list.length;

const width = z.enum(["short", "medium", "long"]).optional();
const placeholder = z.string().min(1).optional();
const part = z.strictObject({ visible: z.boolean().optional() }).optional();

/** A choice option. */
export const optionSchema = z.strictObject({
  id: idSchema,
  label: richTextSchema,
  value: z.union([z.string().min(1), z.number(), z.boolean()]),
  visible: z.boolean().optional(),
});
export type Option = z.infer<typeof optionSchema>;

/** A repeated question's settings. */
export const questionRepeatSchema = z
  .strictObject({
    min: z.number().int().min(1),
    max: z.number().int().min(1).optional(),
    addLabel: z.string().min(1).optional(),
  })
  .refine(({ min, max = min }) => min <= max, "min must not exceed max");
export type QuestionRepeat = z.infer<typeof questionRepeatSchema>;

// What places a question: the ref sets these for a component.
const placed = {
  type: z.literal("question"),
  id: idSchema,
  key: keySchema.optional(),
  visible: z.boolean().optional(),
  layout: layoutSchema.optional(),
};
const asked = {
  ...placed,
  label: richTextSchema,
  hint: z.union([richTextSchema, z.array(contentBlockSchema)]).optional(),
  required: requiredRuleSchema.optional(),
  validation: validationSchema.optional(),
  disabled: z.boolean().optional(),
  repeat: questionRepeatSchema.optional(),
  parts: z.strictObject({ label: part, hint: part, input: part }).optional(),
  submit: z.boolean().optional(),
  review: z.boolean().optional(),
};

const choiceSchema = z
  .strictObject({
    ...asked,
    kind: z.literal("choice"),
    options: z.array(optionSchema).min(1),
    config: z.strictObject({
      selection: z.enum(["single", "multiple"]),
      presentation: z.enum(["radio", "dropdown", "checkboxes", "accordion"]),
      groups: z
        .array(
          z.strictObject({
            id: idSchema,
            label: richTextSchema,
            higherRisk: z.boolean().optional(),
            optionIds: z.array(idSchema).min(1),
          }),
        )
        .min(1)
        .optional(),
      width,
    }),
  })
  .refine(
    ({ options }) => unique(options.map(({ id }) => id)),
    "Each option id must be unique within its question",
  )
  .refine(
    ({ options }) => unique(options.map(({ value }) => value)),
    "Each option value must be unique within its question",
  )
  .refine(
    ({ options, config: { selection, presentation } }) =>
      presentation === "radio" || presentation === "dropdown"
        ? selection === "single"
        : selection === "multiple" ||
          (presentation === "checkboxes" && options.length === 1),
    "Radio and dropdown are single; checkboxes and accordion are multiple, except a one-option checkbox, which may be single",
  )
  .refine(({ options, config: { presentation, groups } }) => {
    if (!groups) return presentation !== "accordion";
    const members = groups.flatMap(({ optionIds }) => optionIds);
    return (
      presentation === "accordion" &&
      unique(groups.map(({ id }) => id)) &&
      members.length === options.length &&
      options.every(({ id }) => members.includes(id))
    );
  }, "An accordion puts every option in exactly one group, and only an accordion has groups");

type Width = "short" | "medium" | "long";
type Part = { visible?: boolean };
type Asked = {
  type: "question";
  id: string;
  key?: string;
  visible?: boolean;
  layout?: z.infer<typeof layoutSchema>;
  label: RichText;
  hint?: RichText | ContentBlock[];
  required?: RequiredRule;
  validation?: ValidationRule[];
  disabled?: boolean;
  repeat?: QuestionRepeat;
  parts?: { label?: Part; hint?: Part; input?: Part };
  submit?: boolean;
  review?: boolean;
};

// Written out: tsc can't write the inferred type's declaration (TS7056).
export type Question =
  | (Asked & {
      kind: "text" | "long-text" | "email" | "phone";
      config?: { width?: Width; placeholder?: string; mask?: string };
      default?: string;
    })
  | (Asked & {
      kind: "number";
      config?: {
        width?: Width;
        placeholder?: string;
        step?: number;
        prefix?: string;
      };
      default?: number;
    })
  | (Asked & { kind: "date"; default?: string | { context: "today" } })
  | (Asked & {
      kind: "time";
      config?: { width?: Width; placeholder?: string; stepSeconds?: number };
    })
  | (Asked & { kind: "file"; config?: { multiple?: boolean } })
  | (Asked & { kind: "opening-hours" })
  | (Asked & {
      kind: "address-lookup";
      config?: {
        width?: Width;
        placeholder?: string;
        targets?: { line2?: string; parish?: string; coordinates?: string };
      };
    })
  | (Asked & {
      kind: "boolean";
      config?: { presentation: "disclosure" };
      default?: boolean;
    })
  | (Asked & {
      kind: "choice";
      options: Option[];
      config: {
        selection: "single" | "multiple";
        presentation: "radio" | "dropdown" | "checkboxes" | "accordion";
        groups?: {
          id: string;
          label: RichText;
          higherRisk?: boolean;
          optionIds: string[];
        }[];
        width?: Width;
      };
    })
  | {
      type: "question";
      id: string;
      key?: string;
      kind: "hidden";
      label: RichText;
    };

/** An inline question. Its kind decides its config, options and default. */
export const questionSchema: z.ZodType<Question> = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({
      ...asked,
      kind: z.enum(["text", "long-text", "email", "phone"]),
      config: z
        .strictObject({
          width,
          placeholder,
          mask: z.string().min(1).optional(),
        })
        .optional(),
      default: z.string().optional(),
    }),
    z.strictObject({
      ...asked,
      kind: z.literal("number"),
      config: z
        .strictObject({
          width,
          placeholder,
          step: z.number().positive().optional(),
          prefix: z.string().min(1).optional(),
        })
        .optional(),
      default: z.number().optional(),
    }),
    z.strictObject({
      ...asked,
      kind: z.literal("date"),
      default: z
        .union([z.iso.date(), z.strictObject({ context: z.literal("today") })])
        .optional(),
    }),
    z.strictObject({
      ...asked,
      kind: z.literal("time"),
      config: z
        .strictObject({
          width,
          placeholder,
          stepSeconds: z.number().int().positive().optional(),
        })
        .optional(),
    }),
    z.strictObject({
      ...asked,
      kind: z.literal("file"),
      config: z.strictObject({ multiple: z.boolean().optional() }).optional(),
    }),
    z.strictObject({ ...asked, kind: z.literal("opening-hours") }),
    z.strictObject({
      ...asked,
      kind: z.literal("address-lookup"),
      config: z
        .strictObject({
          width,
          placeholder,
          targets: z
            .strictObject({
              line2: idSchema.optional(),
              parish: idSchema.optional(),
              coordinates: idSchema.optional(),
            })
            .optional(),
        })
        .optional(),
    }),
    z.strictObject({
      ...asked,
      kind: z.literal("boolean"),
      config: z
        .strictObject({ presentation: z.literal("disclosure") })
        .optional(),
      default: z.boolean().optional(),
    }),
    choiceSchema,
    z.strictObject({
      type: placed.type,
      id: placed.id,
      key: placed.key,
      kind: z.literal("hidden"),
      label: richTextSchema,
    }),
  ],
);

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

/** A registry component: a question without what places it. */
export type Component = DistributiveOmit<
  Question,
  "type" | "id" | "key" | "visible" | "layout"
>;

const refPattern = new RegExp(
  `^components/${KEBAB_ID_PATTERN.source.slice(1)}`,
);

/** A component ref. With no id, its id is its component's name (`effectiveId`). */
export const componentRefSchema = z.strictObject({
  type: placed.type,
  ref: z.string().regex(refPattern, "Use components/<name>"),
  id: idSchema.optional(),
  key: placed.key,
  visible: placed.visible,
  layout: placed.layout,
  // ponytail: any object until #8 defines what an override may change.
  overrides: z.record(z.string(), z.unknown()).optional(),
});
export type ComponentRef = z.infer<typeof componentRefSchema>;

/** A page element: an inline question, a component ref or a content block. */
export const elementSchema: z.ZodType<Element> = z.union([
  questionSchema,
  componentRefSchema,
  contentBlockSchema,
]);
export type Element = Question | ComponentRef | ContentBlock;
