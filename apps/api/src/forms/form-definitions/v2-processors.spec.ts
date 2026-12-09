import * as fs from "node:fs";
import * as path from "node:path";
import {
  classifyRecipientField,
  serviceContractRecipeSchema,
  v2,
  type Processor,
  type ServiceContractRecipe,
} from "@govtech-bb/form-types";
import { SCHOOL_EMAILS, SCHOOL_EMAIL_FALLBACK } from "@govtech-bb/registry";
import { hydrateForm } from "@/registry/hydrate-form";

// #9's acceptance: every processor in today's recipes can be written as a v2
// processor. Each is converted as the table in form-types'
// `v2/processors.ts` says, then parsed with v2's schema. This proves the
// schema holds them; the real converter is #118. `form_config`'s payment
// shapes are converted in form-types' `v2/processors.spec.ts`.
const RECIPES_DIR = path.resolve(__dirname, "recipes");

const recipes = fs
  .readdirSync(RECIPES_DIR)
  .filter((file) => file.endsWith(".json"))
  .sort()
  .map((file) =>
    serviceContractRecipeSchema.parse(
      JSON.parse(fs.readFileSync(path.join(RECIPES_DIR, file), "utf8")),
    ),
  );

/**
 * The form as v2 sees it, and each "stepId.fieldId" path's question id. A
 * question keeps its field id, except where that id is on two steps or
 * equals its step's id: then it takes a new id and keeps the old as its key
 * (#64). `${stepId}-${fieldId}` stands in for the new id.
 */
function convertForm(recipe: ServiceContractRecipe) {
  const steps = hydrateForm(recipe).steps.map((step) => ({
    id: step.stepId,
    repeat: step.behaviours?.some((b) => b.type === "repeatable")
      ? {}
      : undefined,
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
  const form: v2.CamsForm = {
    steps: steps.map((step) => ({
      id: step.id,
      repeat: step.repeat,
      elements: step.fieldIds.map((fieldId) => ({
        type: "question",
        id: questionId(step.id, fieldId),
        key: fieldId,
      })),
    })),
  };
  // Every question a converted processor names.
  const named: string[] = [];
  const ref = (fieldPath: string) => {
    const [stepId = "", fieldId = ""] = fieldPath.split(".");
    named.push(questionId(stepId, fieldId));
    return questionId(stepId, fieldId);
  };
  return { form, ref, named };
}

function recipient(field: unknown, ref: (fieldPath: string) => string) {
  if (typeof field !== "string") {
    // The one json-logic recipient: the textbook grant's
    // { schoolEmail: { var: "values.school-details.child-school" } }.
    const { var: valuePath } = (field as { schoolEmail: { var: string } })
      .schoolEmail;
    return {
      op: "lookup",
      args: [{ answer: ref(valuePath.replace(/^values\./, "")) }],
      entries: Object.entries(SCHOOL_EMAILS).map(([key, value]) => ({
        key,
        value,
      })),
      fallback: SCHOOL_EMAIL_FALLBACK,
    };
  }
  switch (classifyRecipientField(field)) {
    case "literal":
      return field;
    case "config":
      return { context: "departmentEmail" };
    case "contact":
      expect(field).toBe("contactDetails.email");
      return { contact: "email" };
    case "submitted":
      return { answer: ref(field) };
    default:
      throw new Error(`no recipe emails ${field}`);
  }
}

function convert(
  processor: Processor,
  recipe: ServiceContractRecipe,
  ref: (fieldPath: string) => string,
) {
  if (processor.type === "email") {
    const { recipientField, subject, label } = processor.config;
    return {
      type: "email",
      config: {
        recipient: recipient(recipientField, ref),
        ...(subject !== undefined && { subject }),
        ...(label !== undefined && { label }),
      },
    };
  }
  if (processor.type !== "webhook" || !processor.config.mapping)
    throw new Error(
      `${recipe.formId}: no recipe had a ${processor.type} processor other than email and mapped webhooks when #9 landed; convert it here`,
    );

  // What a mapped webhook carries besides its mapping is dropped: the
  // connector fixes it, and every recipe leaves it at the default.
  const { mapping, ...delivery } = processor.config;
  expect(delivery).toEqual({
    method: "POST",
    signatureHeader: "X-Webhook-Signature",
    timeoutMs: 10_000,
  });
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
        name: [name].flat().map(ref),
        email: ref(email),
        phone: ref(phone),
      },
      excludeSteps: mapping.excludeSteps,
      groupByStep: mapping.groupByStep,
      ...(routing && {
        catchmentRouting: {
          coordinates: ref(routing.coordinatesField),
          parish: ref(routing.parishField),
        },
      }),
    },
  };
}

// v1 recipes whose applicant email names an answer no field gives, so today
// that receipt fails as NO_RECIPIENT and nothing is sent. A v2 reference to
// a missing question is an error, so conversion (#118) has to drop these
// emails or point them at the form's real email question.
const DANGLING: Record<string, string[]> = {
  "bssee-form-b-defer-examination": ["guardian-email"],
  "request-assistance-transportation-disabilities": ["applicant-email"],
};

it("reads the recipes", () => {
  expect(recipes.length).toBeGreaterThan(0);
});

describe.each(recipes.map((recipe) => [recipe.formId, recipe] as const))(
  "%s",
  (_, recipe) => {
    const { form, ref, named } = convertForm(recipe);
    const converted = (recipe.processors ?? []).map((processor) =>
      convert(processor, recipe, ref),
    );
    const parsed = v2.processorsSchema.safeParse(converted);

    it("has processors v2 can express", () => {
      expect(parsed.error).toBeUndefined();
    });

    it("names only the form's questions and steps", () => {
      const questions = new Set(
        form.steps.flatMap((step) => step.elements.map(({ id }) => id)),
      );
      const steps = new Set(form.steps.map(({ id }) => id));
      const excluded = (parsed.data ?? []).flatMap((processor) =>
        processor.type === "cams" ? (processor.config.excludeSteps ?? []) : [],
      );
      expect(named.filter((id) => !questions.has(id))).toEqual(
        DANGLING[recipe.formId] ?? [],
      );
      expect(excluded.filter((id) => !steps.has(id))).toEqual([]);
    });

    it("sends each CAMS form_data key once", () => {
      expect(v2.checkCamsFormData(form, parsed.data ?? [])).toEqual([]);
    });
  },
);
