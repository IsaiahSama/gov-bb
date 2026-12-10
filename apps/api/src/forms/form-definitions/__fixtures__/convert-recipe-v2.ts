import {
  classifyRecipientField,
  v2,
  type Processor,
  type ServiceContractRecipe,
} from "@govtech-bb/form-types";
import { SCHOOL_EMAILS, SCHOOL_EMAIL_FALLBACK } from "@govtech-bb/registry";
import type { PlacedForm } from "@govtech-bb/form-runtime";
import { hydrateForm } from "@/registry/hydrate-form";

// A recipe's processors as v2 writes them, as the table in form-types'
// `v2/processors.ts` says (#9). The real converter is #118. Checked against
// all 95 recipes, round trip included, by v2-processors.spec.ts.

export const SCHOOL_ENTRIES = Object.entries(SCHOOL_EMAILS).map(
  ([key, value]) => ({
    key,
    value,
  }),
);

export type Form = ReturnType<typeof convertForm>;
export type Recipient = Extract<
  v2.Processor,
  { type: "email" }
>["config"]["recipient"];
export type RecipientField = Extract<
  Processor,
  { type: "email" }
>["config"]["recipientField"];

/**
 * The form as v2 sees it, and the question id of each "stepId.fieldId"
 * path. A question keeps its field id, except where that id is on two steps
 * or equals its step's id: then it takes a new id and keeps the old as its
 * key (#64). `${stepId}-${fieldId}` stands in for the new id.
 */
export function convertForm(recipe: ServiceContractRecipe) {
  const steps = hydrateForm(recipe).steps.map((step) => ({
    id: step.stepId,
    repeats: step.behaviours?.some((b) => b.type === "repeatable") ?? false,
    fieldIds: [
      ...new Set(
        step.elements
          .filter((element) => element.htmlType !== "content")
          .map((element) => element.fieldId),
      ),
    ],
  }));
  const fieldIds = steps.flatMap((step) => step.fieldIds);
  const questionId = (stepId: string, fieldId: string) =>
    fieldId === stepId ||
    fieldIds.indexOf(fieldId) !== fieldIds.lastIndexOf(fieldId)
      ? `${stepId}-${fieldId}`
      : fieldId;
  const paths = new Map(
    steps.flatMap((step) =>
      step.fieldIds.map(
        (fieldId) =>
          [questionId(step.id, fieldId), `${step.id}.${fieldId}`] as const,
      ),
    ),
  );
  const cams: v2.CamsForm = {
    steps: steps.map((step) => ({
      id: step.id,
      ...(step.repeats && { repeat: { min: 1, addLabel: "Add another" } }),
      elements: step.fieldIds.map((fieldId) => ({
        type: "question",
        id: questionId(step.id, fieldId),
        key: fieldId,
      })),
    })),
  };
  /** Whether the path names a field on that step. */
  const has = (fieldPath: string) => {
    const [stepId, fieldId = ""] = fieldPath.split(".");
    return Boolean(
      steps.find((s) => s.id === stepId)?.fieldIds.includes(fieldId),
    );
  };
  /** The question id of a path, which must name a field on that step. */
  const ref = (fieldPath: string) => {
    if (!has(fieldPath)) throw new Error(`${fieldPath} names no field`);
    const [stepId = "", fieldId = ""] = fieldPath.split(".");
    return questionId(stepId, fieldId);
  };
  /** The path a question id came from. */
  const pathOf = (id: string) => {
    const fieldPath = paths.get(id);
    if (!fieldPath) throw new Error(`${id} is no question`);
    return fieldPath;
  };
  return { cams, has, ref, pathOf };
}

function recipient(field: RecipientField, form: Form): Recipient {
  if (typeof field !== "string") {
    // The one json-logic recipient: the textbook grant's
    // { schoolEmail: { var: "values.school-details.child-school" } }.
    const { var: valuePath } = (field as { schoolEmail: { var: string } })
      .schoolEmail;
    return {
      op: "lookup",
      args: [{ answer: form.ref(valuePath.replace(/^values\./, "")) }],
      entries: SCHOOL_ENTRIES,
      fallback: SCHOOL_EMAIL_FALLBACK,
    };
  }
  switch (classifyRecipientField(field)) {
    case "literal":
      return field;
    case "config":
      return { context: "departmentEmail" };
    case "contact":
      return { contact: "email" };
    case "submitted":
      return { answer: form.ref(field) };
    default:
      throw new Error(`no recipe emails ${field}`);
  }
}

export function convert(
  processor: Processor,
  recipe: ServiceContractRecipe,
  form: Form,
): v2.Processor {
  if (processor.type === "email") {
    const { recipientField, subject, label } = processor.config;
    if (typeof subject === "object")
      throw new Error(`${recipe.formId}: no recipe has a json-logic subject`);
    return {
      type: "email",
      config: {
        recipient: recipient(recipientField, form),
        ...(subject !== undefined && { subject }),
        ...(label !== undefined && { label }),
      },
    };
  }
  if (processor.type !== "webhook" || !processor.config.mapping)
    throw new Error(
      `${recipe.formId}: no recipe had a ${processor.type} processor other than email and mapped webhooks when #9 landed; convert it here`,
    );

  // A mapped webhook's delivery settings are dropped: the connector fixes
  // them. The round trip checks they were v1's defaults.
  const { mapping } = processor.config;
  const { name, email, phone } = mapping.applicant;
  const routing = recipe.catchmentRouting;
  return {
    type: "cams",
    config: {
      programmeCode: mapping.programmeCode,
      ...(mapping.mdaCode && { mdaCode: mapping.mdaCode }),
      ...(mapping.programmeShortCode && {
        programmeShortCode: mapping.programmeShortCode,
      }),
      applicant: {
        name: [name].flat().map(form.ref),
        email: form.ref(email),
        phone: form.ref(phone),
      },
      excludeSteps: mapping.excludeSteps,
      groupByStep: mapping.groupByStep,
      ...(routing && {
        catchmentRouting: {
          coordinates: form.ref(routing.coordinatesField),
          parish: form.ref(routing.parishField),
        },
      }),
    },
  };
}

/**
 * A recipe as a v2 definition, as far as its CAMS connector reads it: its
 * pages and questions, and its mapped webhook as the connector.
 */
export function convertCams(recipe: ServiceContractRecipe): PlacedForm {
  const form = convertForm(recipe);
  return {
    schemaVersion: 2,
    steps: form.cams.steps,
    processors: (recipe.processors ?? [])
      .filter((processor) => processor.type === "webhook")
      .map((processor) => convert(processor, recipe, form)),
  } as unknown as PlacedForm;
}
