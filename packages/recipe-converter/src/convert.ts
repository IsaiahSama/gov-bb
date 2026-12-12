import {
  applyFieldOverrides,
  canonicalizeRecipe,
  getRecipeVisibility,
  v2,
  type Behaviour,
  type Condition,
  type ConditionalMarkdown,
  type FieldOverrides,
  type Primitive,
  type ServiceContractRecipe,
  type ValidationConfig,
} from "@govtech-bb/form-types";
import {
  REGISTRY_BLOCKS,
  REGISTRY_COMPONENTS,
  REGISTRY_COMPONENTS_V2,
} from "@govtech-bb/registry";
import {
  confirmationBlocks,
  contentBlocks,
  markdownBlocks,
  showHideNotices,
} from "./content";
import {
  convertCondition,
  layout,
  placement,
  type Placed,
  type Target,
} from "./logic";
import {
  convertField,
  isYear,
  oneTickLabel,
  only,
  refuse,
  text,
  type Path,
} from "./question";
import { convertProcessors } from "./processors";
import { componentRef } from "./ref";

/*
 * A v1 recipe to a v2 form definition (#31): the form shell, pages and their
 * roles, and `components/generic-*` refs as inline questions (slice S1,
 * #261); named component refs, content and markdown (S2, #262, see ref.ts
 * and content.ts); processors and catchment routing (S3, #263, see
 * processors.ts); behaviours as logic rules, and `layout.under` (S4, #264,
 * see logic.ts); repeats and conditional text (S5, #265); rules bounded by
 * another answer or a date's age or lead time (S6, #266, see question.ts);
 * blocks (#306); a field id on two steps (#307); a scaled max (#311); a
 * bound on another page's answer (#310); a list in a one-option
 * checkbox's label (#294, see question.ts).
 * Every other construct is refused at its path, so a recipe is converted
 * whole or not at all; a later slice (#267) takes the rest.
 *
 * - Behaviours: v2/logic.ts table. What a `stepConditionalOn` or
 *   `fieldConditionalOn` shows starts `visible: false`, and one rule,
 *   `show-<first target>`, shows the targets on a page that share its
 *   conditions, ANDed (`all`) when there are several. An `optionalIf` is a
 *   rule `optional-<id>` setting `required: false`.
 * - Blocks: as v1's hydrate-form, a `blocks/*` ref is its children, in
 *   order, each a ref to its own component carrying the overrides the
 *   block's ref holds under the child's field id (v1 ignores any other).
 * - Repeats: `repeatable` is the page's `repeat`, its `addAnotherLabel`
 *   `addLabel` ("Add another?" when it has none, as v1 shows) and its
 *   `instanceLabel` `itemLabel`; `fieldArray` is the question's (question.ts).
 *   A repeating page's own rules run per entry (`scope`), reading a
 *   question outside it with `scope: "form"`, as a rule's bound does (#310).
 *   Refused: a condition naming a repeating step (v1 reads its first entry),
 *   or reading a repeat's question from outside it (v1 reads nothing there).
 * - Conditional text: each `conditionalTitle`, `conditionalLabel` and
 *   `conditionalHint` entry is a rule `<title|label|hint>-<target>-<n>`,
 *   written last entry first, so v2's last match is v1's first match. The
 *   static text is the fallback. Refused: one in a repeat, or reading a
 *   question v2 judges after its target.
 * - Confirmation passages (`conditionalMarkdown`, #284; content.ts makes the
 *   blocks): a passage of whole paragraphs is its default's blocks and each
 *   variant's, hidden. Each variant is a rule `passage-<token>-<n>` showing
 *   its blocks and hiding the default's and the other variants', written
 *   last variant first, so v2's last match is v1's first. A passage in a
 *   sentence is a calculated value `passage-<token>`, a lookup of one
 *   single choice's answer, its default the fallback. A passage of whole
 *   paragraphs whose blocks are all empty writes no rule.
 *
 * - Shell: form-types' v2/form.ts table. A recipe with no `meta.visibility`
 *   is written `preview`, as v1 serves it.
 * - Pages: v2/pages.ts table. `check-your-answers`, `declaration` and
 *   `submission-confirmation` keep their ids and take their roles. A recipe
 *   with no `check-your-answers` gets the review page the forms app adds
 *   today, before `declaration`, else before `submission-confirmation`.
 * - Ids (#64): a page keeps its step id, a question its field id. A field id
 *   that equals its step's id becomes `${fieldId}-question`, keeping the
 *   field id as its key (owner decision, 11 Dec 2026). A field id on an
 *   earlier step becomes `${stepId}-${fieldId}`, keeping the field id as its
 *   key (#307), so processor paths, a `targetStepId` and a reference on its
 *   page read the question on the step they name. A condition or reference
 *   with no `targetStepId` to such a field id is refused: v1 reads it from
 *   every step's answers. An option value that isn't kebab-case gets a
 *   kebab-case id (A4) and keeps its value.
 * - Money (owner decision on #31, 10 Dec 2026): every money question gets
 *   `step: 0.01`. `components/money-bds` has it; MONEY names the inline
 *   ones, which v1 doesn't mark.
 * - The result passes `validateDefinition` against `REGISTRY_COMPONENTS_V2`,
 *   or the conversion throws, and is in canonical key order.
 */

/** Where a v1 step or field went: its v2 id, and the key its answer keeps. */
export type IdMapEntry = {
  stepId: string;
  fieldId?: string;
  id: string;
  key: string;
};

/** An id the conversion gave that differs from v1's. */
export type Rename =
  | { what: "question"; stepId: string; fieldId: string; id: string }
  | {
      what: "option";
      stepId: string;
      fieldId: string;
      value: string;
      id: string;
    };

export type Conversion = {
  definition: v2.FormDefinition;
  ids: IdMapEntry[];
  renames: Rename[];
};

// A rule to write once every question is known: its conditions with their
// paths, the page and elements it changes, and the repeating page it runs
// per entry of. Conditional text reads only the first `before` questions.
type Pending = {
  page: string;
  scope?: string;
  conditions: [Condition, Path][];
  before?: number;
} & (
  | { action: "setVisible" | "setRequired"; targets: string[] }
  | {
      action: "setTitle" | "setLabel" | "setHint";
      id: string;
      target: string;
      value: string;
    }
);

// Conditional text (#72): one rule per entry, written in reverse, as v1's
// first match is v2's last. Its fallback is the starting title, label or
// hint.
const TEXT = {
  conditionalTitle: ["setTitle", "title"],
  conditionalLabel: ["setLabel", "label"],
  conditionalHint: ["setHint", "hint"],
} as const;

/** The converted definition fails the definition validator. */
export class InvalidConversionError extends Error {
  constructor(readonly issues: v2.DefinitionIssue[]) {
    super(
      `The converted definition is invalid: ${issues
        .map(({ path, message }) => `${path.join(".")}: ${message}`)
        .join("; ")}`,
    );
    this.name = "InvalidConversionError";
  }
}

// The inline money questions, by form (owner decision on #31).
const MONEY: Readonly<Record<string, readonly string[]>> = {
  "application-for-job-letter-ministry-of-education": ["current-salary"],
  "community-elder-care-programme-application": ["income-source-amount"],
  "duties-performed-exam-claim": [
    "section-b-total",
    "section-c-total",
    "section-d-total",
    "claim-amount",
  ],
  "home-care-programme-services": ["other-income-source-amount"],
  "statement-of-travelling-form": ["passenger-subtotal", "total-claimed"],
};

/**
 * A question's id (#64): its field id, or `${fieldId}-question` when that is
 * its page's id (owner decision on #31, 11 Dec 2026). Its key stays the
 * field id.
 */
export const questionId = (stepId: string, fieldId: string) =>
  fieldId === stepId ? `${fieldId}-question` : fieldId;

// An answer a rule reads that can be hidden while the rule's question shows:
// v1 may still hold it, where v2 reads it as missing.
const apart = (bound: Primitive, field: { behaviours?: unknown }) =>
  bound.isHidden ||
  (!!bound.behaviours?.length &&
    (bound.behaviours.some(({ type }) => type !== "fieldConditionalOn") ||
      JSON.stringify(bound.behaviours) !== JSON.stringify(field.behaviours)));

const REVIEW = "check-your-answers";
const DECLARATION = "declaration";
const CONFIRMATION = "submission-confirmation";

/** Converts a v1 recipe, or throws at the first construct it can't convert. */
export function convertRecipe(recipe: ServiceContractRecipe): Conversion {
  only(recipe, [
    "formId",
    "title",
    "description",
    "contactDetails",
    "steps",
    "processors",
    "catchmentRouting",
    "createdAt",
    "updatedAt",
    "version",
    "meta",
  ]);
  if (recipe.meta)
    only(recipe.meta, ["visibility", "closingDateTime"], ["meta"], "meta.");

  const ids: IdMapEntry[] = [];
  const renames: Rename[] = [];
  // Each field id's steps, in order (#307).
  const fieldSteps = new Map<string, string[]>();
  // A question's id: `questionId`'s, or `${stepId}-${fieldId}` where its
  // field id is on an earlier step (#307). Its key stays the field id.
  const idOf = (stepId: string, fieldId: string) =>
    fieldId !== stepId && (fieldSteps.get(fieldId)?.[0] ?? stepId) !== stepId
      ? `${stepId}-${fieldId}`
      : questionId(stepId, fieldId);
  // The questions conditions read, by `${stepId} ${fieldId}`, and the rules
  // to write once every question is known: a condition may read a later
  // one. Each with its place in document order.
  const targets = new Map<string, Target & { order: number }>();
  // References with no targetStepId, checked once every step is known.
  const unscoped: [string, Path][] = [];
  const pending: Pending[] = [];
  const repeats = new Set<string>();
  // Each questions page's fields, and whether a condition can hide it.
  const pages = new Map<string, { fields: Placed[]; hidden: boolean }>();
  // The confirmation page's passages.
  let confirmation:
    | (ReturnType<typeof confirmationBlocks> & {
        segments: ConditionalMarkdown[];
        at: Path;
      })
    | undefined;

  // A conditional* list on `target`, as rules reading the questions before
  // the first `before`.
  const conditionalText = (
    key: keyof typeof TEXT,
    entries: unknown,
    page: string,
    target: string,
    before: number,
    at: Path,
  ) => {
    if (entries === undefined) return;
    if (!Array.isArray(entries)) return refuse(key, at);
    // v1 reads no entry's answers there (firstMatch); no recipe has one.
    if (repeats.has(page)) refuse(`${key} in a repeat`, at);
    const [action, name] = TEXT[key];
    const rules = entries.map((entry: Record<string, unknown>, i): Pending => {
      const { [name]: value, ...condition } = entry;
      if (typeof value !== "string")
        refuse(`${key} with no ${name}`, [...at, i]);
      return {
        page,
        conditions: [[condition as Condition, [...at, i]]],
        before,
        action,
        id: `${name}-${target}-${i + 1}`,
        target,
        value: text(value as string),
      };
    });
    pending.push(...rules.reverse());
  };

  // One v1 element: its field as placement reads it, what it became, and
  // where its behaviours sit. `at2` is where its overrides sit.
  type Converted = { field: Placed; elements: v2.Element[]; at: Path };
  const element = (
    { stepId }: { stepId: string },
    item: { ref: string; overrides?: unknown },
    at: Path,
    at2: Path = [...at, "overrides"],
  ): Converted => {
    only(item, ["ref", "overrides"], at);
    const overrides = (item.overrides ?? {}) as Record<string, unknown>;
    const ref = item.ref as `components/${string}`;
    if (ref === "components/content") {
      const { behaviours, ...rest } = overrides;
      // Content ignores `ui.indent` (rich-text.ts), so it places nothing.
      const field = {
        fieldId: (overrides.fieldId as string | undefined) ?? "content",
        htmlType: "content",
        behaviours: behaviours as Behaviour[] | undefined,
      };
      return { field, elements: contentBlocks(rest, at2), at: at2 };
    }
    if (ref === "components/show-hide" && "content" in overrides)
      return {
        field: { fieldId: "", htmlType: "content" },
        elements: [showHideNotices(overrides, at2)],
        at: at2,
      };
    const v1 = REGISTRY_COMPONENTS[ref];
    const component = ref.startsWith("components/generic-")
      ? undefined
      : REGISTRY_COMPONENTS_V2[ref];
    if (!v1 || (!component && !ref.startsWith("components/generic-")))
      return refuse(item.ref, [...at, "ref"]);
    const field: Primitive = applyFieldOverrides(
      v1,
      overrides as Parameters<typeof applyFieldOverrides>[1],
    );
    const { fieldId } = field;
    const steps = fieldSteps.get(fieldId) ?? [];
    if (!steps.includes(stepId)) fieldSteps.set(fieldId, [...steps, stepId]);

    // A rule's reference reads a question on this page, or on an earlier
    // page that doesn't repeat, from a repeat with `scope: "form"` (below).
    let question = convertField(
      field,
      at2,
      ({ referenceFieldId: id, targetStepId: there = stepId }) => ({
        answer: idOf(there, id!),
        ...(there !== stepId && repeats.has(stepId) && { scope: "form" }),
      }),
    );
    if (question.kind === "number" && MONEY[recipe.formId]?.includes(fieldId))
      question = { ...question, config: { ...question.config, step: 0.01 } };
    const id = idOf(stepId, fieldId);
    if (question.id !== id) {
      question = { ...question, id, key: fieldId };
      renames.push({ what: "question", stepId, fieldId, id: question.id });
    }
    ids.push({ stepId, fieldId, id: question.id, key: fieldId });
    if (question.kind === "choice")
      for (const { id, value } of question.options)
        if (id !== value)
          renames.push({
            what: "option",
            stepId,
            fieldId,
            value: String(value),
            id,
          });
    const order = targets.size;
    targets.set(`${stepId} ${fieldId}`, { stepId, question, order });
    for (const key of ["conditionalLabel", "conditionalHint"] as const)
      conditionalText(key, field[key], stepId, question.id, order, [
        ...at2,
        key,
      ]);
    // A one-option checkbox's label holding a list moves to content blocks
    // just above it (question.ts). They don't hide with it, so one that can
    // is refused (convertField refuses an indent with no condition).
    const [option] = field.htmlType === "checkbox" ? (field.options ?? []) : [];
    const moved =
      option && field.options!.length === 1
        ? oneTickLabel(
            option.label,
            [...at2, "options", 0, "label"],
            `${question.id}-statements`,
          ).moved
        : [];
    if (moved.length && (field.behaviours?.length || field.isHidden))
      refuse("a moved label on a question that can hide", at2);
    return {
      field,
      elements: [
        ...moved,
        component
          ? componentRef(ref, component, question, field, at2)
          : question,
      ],
      at: at2,
    };
  };

  const steps: v2.Page[] = recipe.steps.map((step, i) => {
    const at = ["steps", i];
    const { stepId } = step;
    only(
      step,
      [
        "stepId",
        "title",
        "description",
        "elements",
        "markdownContent",
        "behaviours",
        "conditionalTitle",
        ...(stepId === CONFIRMATION
          ? ["hideReferenceNumber", "conditionalMarkdown"]
          : []),
      ],
      at,
    );
    // stepConditionalOn starts the page hidden and a rule shows it
    // (logic.ts); repeatable is the page's repeat (pages.ts).
    const { behaviours = [] } = step;
    if (!Array.isArray(behaviours)) refuse("behaviours", [...at, "behaviours"]);
    const roles = [REVIEW, DECLARATION, CONFIRMATION];
    if (behaviours.length && roles.includes(stepId))
      refuse(`behaviours on ${stepId}`, [...at, "behaviours"]);
    if (step.conditionalTitle && roles.includes(stepId))
      refuse(`conditionalTitle on ${stepId}`, [...at, "conditionalTitle"]);
    const shows: [Condition, Path][] = [];
    let repeat: v2.PageRepeat | undefined;
    behaviours.forEach((b, j) => {
      const path = [...at, "behaviours", j];
      if (b.type === "stepConditionalOn") return shows.push([b, path]);
      if (b.type !== "repeatable") return refuse(`behaviour ${b.type}`, path);
      if (repeat) refuse("a second repeatable", path);
      only(b, ["type", "min", "max", "addAnotherLabel", "instanceLabel"], path);
      const { min, max, addAnotherLabel, instanceLabel } = b;
      // v1 floors min at 1 and reads a max below it as none; no recipe
      // needs either.
      if (
        !Number.isInteger(min) ||
        min < 1 ||
        !Number.isInteger(max) ||
        max < min
      )
        refuse(`repeatable min ${min} max ${max}`, path);
      repeat = {
        min,
        max,
        addLabel: addAnotherLabel ?? "Add another?",
        ...(instanceLabel && { itemLabel: instanceLabel }),
      };
      repeats.add(stepId);
    });
    const hidden = shows.length > 0;
    if (hidden)
      pending.push({
        page: stepId,
        conditions: shows,
        action: "setVisible",
        targets: [stepId],
      });
    ids.push({ stepId, id: stepId, key: stepId });
    const page = {
      id: stepId,
      title: text(step.title),
      ...(step.description && { description: text(step.description) }),
    };
    // A body renders before the elements (pages.ts).
    if (step.conditionalMarkdown !== undefined) {
      const converted = confirmationBlocks(
        step.markdownContent ?? "",
        step.conditionalMarkdown,
        `${stepId}-content`,
        at,
      );
      confirmation = {
        ...converted,
        segments: step.conditionalMarkdown,
        at: [...at, "conditionalMarkdown"],
      };
    }
    const body =
      confirmation?.blocks ??
      (step.markdownContent
        ? markdownBlocks(
            step.markdownContent,
            `${stepId}-content`,
            [...at, "markdownContent"],
            1,
            stepId === CONFIRMATION,
          )
        : []);
    if (stepId === REVIEW || stepId === CONFIRMATION) {
      if (step.elements.length)
        refuse(`elements on ${stepId}`, [...at, "elements"]);
      return stepId === REVIEW
        ? { ...page, role: "review", elements: body }
        : {
            ...page,
            role: "confirmation",
            ...(step.hideReferenceNumber && { hideReferenceNumber: true }),
            elements: body,
          };
    }
    const converted = step.elements.flatMap((item, j) => {
      const path = [...at, "elements", j];
      if (!item.ref.startsWith("blocks/")) return [element(step, item, path)];
      const block = REGISTRY_BLOCKS[item.ref as `blocks/${string}`];
      if (!block) return refuse(item.ref, [...path, "ref"]);
      only(item, ["ref", "overrides"], path);
      const overrides = (item.overrides ?? {}) as Record<
        string,
        FieldOverrides | undefined
      >;
      return block.elements.map((child) => {
        const ref = `components/${child.fieldId}` as const;
        // The child is the registry's component, so its field is v1's.
        if (REGISTRY_COMPONENTS[ref] !== child)
          refuse(`${item.ref} child ${child.fieldId}`, [...path, "ref"]);
        const own = overrides[child.fieldId];
        return element(step, { ref, ...(own && { overrides: own }) }, path, [
          ...path,
          "overrides",
          child.fieldId,
        ]);
      });
    });
    const fields = converted.map(({ field }) => field);
    // A rule bounded by another answer (#266) reads one of the same kind on
    // its page, required and shown whenever the rule's question is. v1
    // compares a blank answer it holds, or a hidden one, where v2 skips the
    // rule (validation.ts note 3). A year's lower bound may read an optional
    // year: v1 counts a blank one as 0, which every year passes. In a repeat,
    // v1's API and v2 read the entry's own answer; v1's browser reads another
    // entry's when the answer was never typed, which the owner accepted v2
    // fixing (#298, validation.ts note 3). Or, through a targetStepId, one on
    // an earlier page that doesn't repeat, required and always shown (#310):
    // every entry of a repeat reads that one answer, as in v1.
    for (const { field, at } of converted)
      for (const [type, config] of Object.entries(
        (field as Primitive).validations ?? {},
      ) as [string, ValidationConfig | undefined][]) {
        // A scale (#311) reads a radio on its page, shown whenever the
        // rule's question is. Unanswered, both skip the rule.
        const scale = config?.scaleBy;
        if (scale) {
          const id = scale.referenceFieldId;
          const path = [
            ...at,
            "validations",
            type,
            "scaleBy",
            "referenceFieldId",
          ];
          const bound = fields.find((f) => f.fieldId === id) as Primitive;
          if (!bound) refuse("a reference to no question on its page", path);
          unscoped.push([id, path]);
          if (repeat || bound.htmlType !== "radio" || apart(bound, field))
            refuse("a scale read from no radio shown with it", path);
        }
        if (config?.referenceFieldId === undefined) continue;
        const id = config.referenceFieldId;
        const path = [...at, "validations", type, "referenceFieldId"];
        // Another page: an earlier one, as v1 reads it through targetStepId
        // (#310). It must be shown whenever the form is.
        const there = config.targetStepId ?? stepId;
        const away = there === stepId ? undefined : pages.get(there);
        const bound = (there === stepId ? fields : (away?.fields ?? [])).find(
          (f) => f.fieldId === id,
        ) as Primitive;
        if (!bound) refuse("a reference to no question on its page", path);
        if (config.targetStepId === undefined) unscoped.push([id, path]);
        // With a targetStepId, v1 reads the repeat's first entry
        // (resolve-reference.ts).
        if (repeats.has(there) && config.targetStepId !== undefined)
          refuse("a reference to a repeat's first entry", path);
        // No differential judges a date in a repeat yet, and no recipe has one.
        if (repeat && field.htmlType === "date")
          refuse("a date reference in a repeat", path);
        const required = bound.validations?.required;
        const optional =
          !away && isYear(bound) && (type === "gt" || type === "min");
        if (
          bound.htmlType !== field.htmlType ||
          isYear(bound) !== isYear(field as Primitive) ||
          apart(bound, field) ||
          (away && (away.hidden || !!bound.behaviours?.length)) ||
          // Also refuses a hidden field: convertField refuses it required.
          (!optional && (!required || required.value === false))
        )
          refuse("a reference to an answer that can be blank or hidden", path);
      }
    pages.set(stepId, { fields, hidden });
    const elements = [
      ...body,
      ...converted.flatMap(({ field, elements, at }) => {
        const { behaviours = [] } = field;
        if (!Array.isArray(behaviours))
          refuse("behaviours", [...at, "behaviours"]);
        const of = (type: string) =>
          behaviours.flatMap((b, j): [Condition, Path][] =>
            b.type === type ? [[b as Condition, [...at, "behaviours", j]]] : [],
          );
        const show = of("fieldConditionalOn");
        const optional = of("optionalIf");
        // convertField refuses any other on a question; content takes only
        // fieldConditionalOn.
        behaviours.forEach(({ type }, j) => {
          if (type !== "fieldConditionalOn" && field.htmlType === "content")
            refuse(`behaviour ${type} on content`, [...at, "behaviours", j]);
        });
        const targets = elements.map(v2.effectiveId);
        for (const [conditions, action] of [
          [show, "setVisible"],
          [optional, "setRequired"],
        ] as const)
          if (conditions.length)
            pending.push({
              page: stepId,
              // In a repeat, a rule runs per entry (#72).
              ...(repeat && { scope: stepId }),
              conditions,
              action,
              targets,
            });
        const under = layout(
          placement(field, fields, [...at, "behaviours"]),
          (fieldId) => idOf(stepId, fieldId),
        );
        return elements.map((e) => ({
          ...e,
          // What a condition shows starts hidden, and a rule shows it.
          ...(show.length > 0 && { visible: false }),
          ...(under && { layout: under }),
        })) as v2.Element[];
      }),
    ];
    // A page's title is judged after its elements (logic.ts).
    conditionalText(
      "conditionalTitle",
      step.conditionalTitle,
      stepId,
      stepId,
      targets.size,
      [...at, "conditionalTitle"],
    );
    return stepId === DECLARATION
      ? { ...page, role: "declaration", elements }
      : {
          ...page,
          role: "questions",
          ...(hidden && { visible: false }),
          ...(repeat && { repeat }),
          elements,
        };
  });

  if (!steps.some(({ role }) => role === "review")) {
    const declaration = steps.findIndex(({ id }) => id === DECLARATION);
    const confirmation = steps.findIndex(({ id }) => id === CONFIRMATION);
    const before = declaration >= 0 ? declaration : confirmation;
    steps.splice(before >= 0 ? before : steps.length, 0, {
      id: REVIEW,
      role: "review",
      title: "Check your answers",
      description:
        "Review all the information you have provided before submitting your application.",
      elements: [],
    });
  }

  // With no targetStepId, v1 reads a field id from every step's answers
  // (resolve-reference.ts, flattenStepValues): on two steps, either one's.
  const twice = (fieldId: string) => (fieldSteps.get(fieldId)?.length ?? 0) > 1;
  for (const [fieldId, path] of unscoped)
    if (twice(fieldId)) refuse("a reference to a field id on two steps", path);
  // The question a condition reads.
  const targetOf = (c: Condition, path: Path) => {
    if (c.targetStepId === undefined && twice(c.targetFieldId))
      refuse("a condition on a field id on two steps", [
        ...path,
        "targetFieldId",
      ]);
    const step = c.targetStepId ?? fieldSteps.get(c.targetFieldId)?.[0];
    // v1 reads nothing there, so the condition is false; or, with no
    // targetStepId, an answer this conversion doesn't hold.
    return (
      targets.get(`${step} ${c.targetFieldId}`) ??
      refuse("a condition on no question", [...path, "targetFieldId"])
    );
  };

  // One rule per target and kind; several conditions are one `all` (v1
  // ANDs them). A page's elements a condition shows together share a rule,
  // as a content body's blocks do.
  // A condition as a rule running per entry of `scope` reads it, judged
  // before the first `before` questions.
  const read = (
    [c, path]: [Condition, Path],
    scope = "",
    before = Infinity,
  ) => {
    const target = targetOf(c, path);
    const home = repeats.has(target.stepId) ? target.stepId : "";
    // v1 reads a repeat's first entry through targetStepId, and from
    // outside the repeat nothing in it; v2 reads it only per entry.
    if (home && c.targetStepId)
      refuse("targetStepId of a repeating step", [...path, "targetStepId"]);
    if (home !== scope && home)
      refuse("a condition on a repeat's question from outside it", [
        ...path,
        "targetFieldId",
      ]);
    // v1 resolves conditional text from the answers it keeps once the
    // whole form is judged; v2 judges it in document order (#72).
    if (target.order >= before)
      refuse("conditional text on a question after it", [
        ...path,
        "targetFieldId",
      ]);
    return convertCondition(
      c,
      target,
      path,
      home !== scope ? "form" : undefined,
    );
  };
  const logic: v2.LogicRule[] = [];
  const shared = new Map<string, string[]>();
  for (const rule of pending) {
    const { page, scope, conditions, before } = rule;
    const [first, ...more] = conditions.map((c) => read(c, scope, before));
    const when: v2.Condition = more.length
      ? { op: "all", conditions: [first!, ...more] }
      : first!;
    if ("value" in rule) {
      const { id, action, target, value } = rule;
      logic.push({ id, when, actions: [{ type: action, target, value }] });
      continue;
    }
    const { action, targets: ids } = rule;
    if (action === "setRequired") {
      logic.push({
        id: `optional-${ids[0]}`,
        ...(scope && { scope }),
        when,
        actions: [{ type: action, target: ids[0]!, value: false }],
      });
      continue;
    }
    const key = `${page} ${JSON.stringify(when)}`;
    const together = shared.get(key);
    if (together) together.push(...ids);
    else {
      const show = {
        id: `show-${ids[0]}`,
        ...(scope && { scope }),
        when,
        actions: [{ type: action, targets: [...ids], value: true }],
      };
      shared.set(key, show.actions[0]!.targets);
      logic.push(show);
    }
  }

  // Confirmation passages. v1's page and email both read the answers shown,
  // as v2 does: a hidden page's read as unanswered.
  const calculated: v2.Calculated[] = [];
  confirmation?.passages.forEach(({ id, blocks }, i) => {
    const { default: fallback, variants } = confirmation!.segments[i]!;
    const at = [...confirmation!.at, i, "variants"];
    const conditions = variants.map(({ content, ...c }, j) => {
      const when = read([c, [...at, j]]);
      return { when, question: targetOf(c, [...at, j]).question };
    });
    if (blocks) {
      const rules = blocks.variants.map((show, j): v2.LogicRule => {
        const hide = [
          blocks.fallback,
          ...blocks.variants.filter((_, k) => k !== j),
        ].flat();
        return {
          id: `${id}-${j + 1}`,
          when: conditions[j]!.when,
          actions: [
            ...(show.length
              ? [{ type: "setVisible" as const, targets: show, value: true }]
              : []),
            ...(hide.length
              ? [{ type: "setVisible" as const, targets: hide, value: false }]
              : []),
          ],
        };
      });
      logic.push(...rules.filter(({ actions }) => actions.length).reverse());
      return;
    }
    // In a sentence: v1's first match is the lookup's one entry per option.
    const { question } = conditions[0]!;
    const entries = conditions.map(({ when, question: q }, j) => {
      const key =
        typeof when === "object" &&
        when.op === "selected" &&
        q.id === question.id &&
        (q as Extract<v2.Question, { kind: "choice" }>).options.find(
          (option) => option.id === when.option,
        )!.value;
      if (key === false)
        refuse("a passage in a sentence on more than one choice's answer", [
          ...at,
          j,
        ]);
      return { key: key as string, value: variants[j]!.content };
    });
    if (new Set(entries.map(({ key }) => key)).size < entries.length)
      refuse("a passage in a sentence on one answer twice", at);
    calculated.push({
      id,
      valueType: "string",
      expression: {
        op: "lookup",
        args: [{ op: "coalesce", args: [{ answer: question.id }, ""] }],
        entries,
        fallback,
      },
    });
  });

  const processors = convertProcessors(recipe, ids);
  const { meta, contactDetails } = recipe;
  const definition: v2.FormDefinition = {
    schemaVersion: 2,
    id: recipe.formId,
    title: text(recipe.title),
    ...(recipe.description && { description: text(recipe.description) }),
    mode: "application",
    locale: "en-GB",
    timeZone: "America/Barbados",
    settings: {
      visibility: getRecipeVisibility(recipe),
      hiddenAnswers: "retain",
      ...(meta?.closingDateTime && { closingDateTime: meta.closingDateTime }),
      ...(contactDetails && { contact: contactDetails }),
    },
    steps,
    ...(logic.length > 0 && { logic }),
    ...(calculated.length > 0 && { calculated }),
    ...(processors.length > 0 && { processors }),
  };
  const issues = v2.validateDefinition(definition, REGISTRY_COMPONENTS_V2);
  if (issues.length) throw new InvalidConversionError(issues);
  return { definition: canonicalizeRecipe(definition), ids, renames };
}
