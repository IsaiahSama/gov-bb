import {
  applyFieldOverrides,
  canonicalizeRecipe,
  getRecipeVisibility,
  v2,
  type Primitive,
  type ServiceContractRecipe,
} from "@govtech-bb/form-types";
import {
  REGISTRY_COMPONENTS,
  REGISTRY_COMPONENTS_V2,
} from "@govtech-bb/registry";
import { contentBlocks, markdownBlocks, showHideNotices } from "./content";
import { convertField, only, refuse, text, type Path } from "./question";
import { convertProcessors } from "./processors";
import { componentRef } from "./ref";

/*
 * A v1 recipe to a v2 form definition (#31): the form shell, pages and their
 * roles, and `components/generic-*` refs as inline questions (slice S1,
 * #261); named component refs, content and markdown (S2, #262, see ref.ts
 * and content.ts); processors and catchment routing (S3, #263, see
 * processors.ts). Every other construct is refused at its path, so a recipe
 * is converted whole or not at all; later slices (#264-#267) take the rest.
 *
 * - Shell: form-types' v2/form.ts table. A recipe with no `meta.visibility`
 *   is written `preview`, as v1 serves it.
 * - Pages: v2/pages.ts table. `check-your-answers`, `declaration` and
 *   `submission-confirmation` keep their ids and take their roles. A recipe
 *   with no `check-your-answers` gets the review page the forms app adds
 *   today, before `declaration`, else before `submission-confirmation`.
 * - Ids (#64): a page keeps its step id, a question its field id. A field id
 *   that equals its step's id becomes `${fieldId}-question`, keeping the
 *   field id as its key (owner decision, 11 Dec 2026). An option value that
 *   isn't kebab-case gets a kebab-case id (A4) and keeps its value.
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
  const fieldSteps = new Map<string, string>();

  const element = (
    { stepId }: { stepId: string },
    item: { ref: string; overrides?: unknown },
    at: Path,
  ): v2.Element[] => {
    only(item, ["ref", "overrides"], at);
    const overrides = (item.overrides ?? {}) as Record<string, unknown>;
    const ref = item.ref as `components/${string}`;
    const at2 = [...at, "overrides"];
    if (ref === "components/content") return contentBlocks(overrides, at2);
    if (ref === "components/show-hide" && "content" in overrides)
      return [showHideNotices(overrides, at2)];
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
    // Keys for a field id on two steps are #7's (#267).
    if ((fieldSteps.get(fieldId) ?? stepId) !== stepId)
      refuse("field id on two steps", [...at, "overrides", "fieldId"]);
    fieldSteps.set(fieldId, stepId);

    let question = convertField(field, at2);
    if (question.kind === "number" && MONEY[recipe.formId]?.includes(fieldId))
      question = { ...question, config: { ...question.config, step: 0.01 } };
    const id = questionId(stepId, fieldId);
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
    return [
      component ? componentRef(ref, component, question, field, at2) : question,
    ];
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
        ...(stepId === CONFIRMATION ? ["hideReferenceNumber"] : []),
      ],
      at,
    );
    // Empty behaviours are none, as empty processors; the rest are #264's.
    if (
      step.behaviours !== undefined &&
      !(Array.isArray(step.behaviours) && step.behaviours.length === 0)
    )
      refuse("behaviours", [...at, "behaviours"]);
    ids.push({ stepId, id: stepId, key: stepId });
    const page = {
      id: stepId,
      title: text(step.title),
      ...(step.description && { description: text(step.description) }),
    };
    // A body renders before the elements (pages.ts).
    const body = step.markdownContent
      ? markdownBlocks(
          step.markdownContent,
          `${stepId}-content`,
          [...at, "markdownContent"],
          1,
          stepId === CONFIRMATION,
        )
      : [];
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
    const elements = [
      ...body,
      ...step.elements.flatMap((item, j) =>
        element(step, item, [...at, "elements", j]),
      ),
    ];
    return stepId === DECLARATION
      ? { ...page, role: "declaration", elements }
      : { ...page, role: "questions", elements };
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
    ...(processors.length > 0 && { processors }),
  };
  const issues = v2.validateDefinition(definition, REGISTRY_COMPONENTS_V2);
  if (issues.length) throw new InvalidConversionError(issues);
  return { definition: canonicalizeRecipe(definition), ids, renames };
}
