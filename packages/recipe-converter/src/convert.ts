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
import { convertField, only, refuse, text, type Path } from "./question";

/*
 * A v1 recipe to a v2 form definition (#31, slice S1 #261): the form shell,
 * pages and their roles, and `components/generic-*` refs as inline
 * questions. Every other construct is refused at its path, so a recipe is
 * converted whole or not at all; later slices (#262-#267) take the rest.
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
    "createdAt",
    "updatedAt",
    "version",
    "meta",
  ]);
  if (recipe.processors?.length) refuse("processors", ["processors"]);
  if (recipe.meta)
    only(recipe.meta, ["visibility", "closingDateTime"], ["meta"], "meta.");

  const ids: IdMapEntry[] = [];
  const renames: Rename[] = [];
  const fieldSteps = new Map<string, string>();

  const element = (
    { stepId }: { stepId: string },
    item: { ref: string; overrides?: unknown },
    at: Path,
  ): v2.Question => {
    only(item, ["ref", "overrides"], at);
    const component = item.ref.startsWith("components/generic-")
      ? REGISTRY_COMPONENTS[item.ref as `components/${string}`]
      : undefined;
    if (!component) return refuse(item.ref, [...at, "ref"]);
    const field: Primitive = applyFieldOverrides(
      component,
      (item.overrides ?? {}) as Parameters<typeof applyFieldOverrides>[1],
    );
    const { fieldId } = field;
    // Keys for a field id on two steps are #7's (#267).
    if ((fieldSteps.get(fieldId) ?? stepId) !== stepId)
      refuse("field id on two steps", [...at, "overrides", "fieldId"]);
    fieldSteps.set(fieldId, stepId);

    let question = convertField(field, [...at, "overrides"]);
    if (question.id === stepId) {
      question = { ...question, id: `${fieldId}-question`, key: fieldId };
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
    return question;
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
        ...(stepId === CONFIRMATION ? ["hideReferenceNumber"] : []),
      ],
      at,
    );
    ids.push({ stepId, id: stepId, key: stepId });
    const page = {
      id: stepId,
      title: text(step.title),
      ...(step.description && { description: text(step.description) }),
    };
    if (stepId === REVIEW || stepId === CONFIRMATION) {
      if (step.elements.length)
        refuse(`elements on ${stepId}`, [...at, "elements"]);
      return stepId === REVIEW
        ? { ...page, role: "review", elements: [] }
        : {
            ...page,
            role: "confirmation",
            ...(step.hideReferenceNumber && { hideReferenceNumber: true }),
            elements: [],
          };
    }
    const elements = step.elements.map((item, j) =>
      element(step, item, [...at, "elements", j]),
    );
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
  };
  const issues = v2.validateDefinition(definition, REGISTRY_COMPONENTS_V2);
  if (issues.length) throw new InvalidConversionError(issues);
  return { definition: canonicalizeRecipe(definition), ids, renames };
}
