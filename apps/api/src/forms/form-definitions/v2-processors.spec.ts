import * as fs from "node:fs";
import * as path from "node:path";
import {
  classifyRecipientField,
  serviceContractRecipeSchema,
  v2,
  type Processor,
  type ServiceContractRecipe,
} from "@govtech-bb/form-types";
import {
  convertProcessors,
  questionId,
  type IdMapEntry,
} from "@govtech-bb/recipe-converter";
import {
  REGISTRY_COMPONENTS_V2,
  SCHOOL_EMAILS,
  SCHOOL_EMAIL_FALLBACK,
} from "@govtech-bb/registry";
import { hydrateForm } from "@/registry/hydrate-form";
import { v2Definition } from "./__fixtures__/v2-definition";

// #9's acceptance: every processor in today's recipes can be written as a v2
// processor. Each is converted by the recipe converter (#263), as the table
// in form-types' `v2/processors.ts` says, parsed with v2's schema, then
// mapped back to v1 and compared with what the recipe has, so a conversion
// that loses or changes anything fails. `form_config`'s shapes are converted
// in form-types' `v2/processors.spec.ts`.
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

// Owner decision on #9. These recipes send the applicant's receipt to a
// field that isn't on the step named, so today it fails as NO_RECIPIENT and
// nothing is sent. Conversion (#118) points it at the form's email question,
// or drops it where the form asks no email. None sets `meta.visibility`, so
// each is `preview` unless a `service_status` row makes it public.
const RECEIPT_FIXES: Record<string, { from: string; to: string | null }> = {
  "bssee-form-b-defer-examination": {
    from: "parent-guardian-information.guardian-email",
    to: null,
  },
  "community-elder-care-programme-application": {
    from: "recipient-details.email",
    to: "address-and-contact.email",
  },
  "request-assistance-transportation-disabilities": {
    from: "applicant-details.applicant-email",
    to: "applicant-contact-information.email",
  },
};

/** The recipe's processors, with the owner's receipt fixes applied. */
function expectedProcessors(recipe: ServiceContractRecipe): Processor[] {
  const fix = RECEIPT_FIXES[recipe.formId];
  return (recipe.processors ?? []).flatMap((processor) => {
    if (
      processor.type !== "email" ||
      processor.config.recipientField !== fix?.from
    )
      return [processor];
    return fix.to === null
      ? []
      : [
          {
            ...processor,
            config: { ...processor.config, recipientField: fix.to },
          },
        ];
  });
}

type Recipient = Extract<
  v2.Processor,
  { type: "email" }
>["config"]["recipient"];
type RecipientField = Extract<
  Processor,
  { type: "email" }
>["config"]["recipientField"];

/**
 * A recipe's questions with the ids the converter gives them, from its
 * hydrated v1 form, so every recipe is in, whether or not it converts whole
 * yet (#264-#267), blocks expanded. Each repeating step repeats.
 */
function convertForm(recipe: ServiceContractRecipe) {
  const steps = hydrateForm(recipe).steps;
  const ids: IdMapEntry[] = steps.flatMap(({ stepId, elements }) =>
    elements
      .filter(({ htmlType }) => htmlType !== "content")
      .map(({ fieldId }) => ({
        stepId,
        fieldId,
        id: questionId(stepId, fieldId),
        key: fieldId,
      })),
  );
  const cams: v2.CamsForm = {
    steps: steps.map(({ stepId, behaviours }) => ({
      id: stepId,
      ...(behaviours?.some(({ type }) => type === "repeatable") && {
        repeat: { min: 1, addLabel: "Add another" },
      }),
      elements: ids
        .filter((entry) => entry.stepId === stepId)
        .map(({ id, key }) => ({ type: "question" as const, id, key })),
    })),
  };
  /** The "stepId.fieldId" path a question id came from. */
  const pathOf = (id: string) => {
    const entry = ids.find((e) => e.id === id);
    if (!entry) throw new Error(`${id} is no question`);
    return `${entry.stepId}.${entry.fieldId}`;
  };
  return { ids, cams, pathOf };
}
type Form = ReturnType<typeof convertForm>;

/** A v2 recipient as the v1 recipe wrote it. */
function v1Recipient(to: Recipient, form: Form): RecipientField {
  if (typeof to === "string") return to;
  if (typeof to !== "object") throw new Error(`no v1 form for ${to}`);
  if ("context" in to && to.context === "departmentEmail")
    return "config.mdaEmail";
  if ("contact" in to) return "contactDetails.email";
  if ("answer" in to) return form.pathOf(to.answer);
  if ("op" in to && to.op === "lookup") {
    expect([to.entries, to.fallback]).toEqual([
      Object.entries(SCHOOL_EMAILS).map(([key, value]) => ({ key, value })),
      SCHOOL_EMAIL_FALLBACK,
    ]);
    // Keyed by the school, or "" when unanswered: no school, as in v1.
    const [key] = to.args;
    const [school, none] =
      typeof key === "object" && "op" in key && key.op === "coalesce"
        ? key.args
        : [];
    if (none === "" && typeof school === "object" && "answer" in school)
      return { schoolEmail: { var: `values.${form.pathOf(school.answer)}` } };
  }
  throw new Error(`no v1 form for ${JSON.stringify(to)}`);
}

/** A v2 processor as the v1 recipe wrote it. */
function back(processor: v2.Processor, form: Form): Processor {
  if (processor.type === "email") {
    const { recipient: to, subject, label } = processor.config;
    return {
      type: "email",
      config: {
        recipientField: v1Recipient(to, form),
        ...(subject !== undefined && { subject: subject as string }),
        ...(label !== undefined && { label }),
      },
    };
  }
  if (processor.type !== "cams")
    throw new Error(`no recipe converts to ${processor.type}`);
  const { config } = processor;
  return {
    type: "webhook",
    config: {
      method: "POST",
      signatureHeader: "X-Webhook-Signature",
      timeoutMs: 10_000,
      mapping: {
        programmeCode: config.programmeCode,
        ...(config.mdaCode && { mdaCode: config.mdaCode }),
        ...(config.programmeShortCode && {
          programmeShortCode: config.programmeShortCode,
        }),
        applicant: {
          name: config.applicant.name.map(form.pathOf),
          email: form.pathOf(config.applicant.email),
          phone: form.pathOf(config.applicant.phone),
        },
        excludeSteps: config.excludeSteps ?? [],
        groupByStep: config.groupByStep ?? false,
      },
    },
  };
}

it("reads all 95 recipes, with every processor kind the table converts", () => {
  expect(recipes).toHaveLength(95);
  const kinds: Record<string, number> = {};
  for (const recipe of recipes)
    for (const processor of recipe.processors ?? []) {
      const { recipientField } =
        processor.type === "email" ? processor.config : {};
      const kind =
        processor.type === "email"
          ? typeof recipientField === "string"
            ? classifyRecipientField(recipientField)
            : "json-logic"
          : processor.type === "webhook" && processor.config.mapping
            ? "mapped webhook"
            : processor.type;
      kinds[kind] = (kinds[kind] ?? 0) + 1;
    }
  expect(kinds).toEqual({
    submitted: 87,
    config: 18,
    contact: 1,
    literal: 2,
    "json-logic": 1,
    "mapped webhook": 36,
  });
  expect(recipes.filter((recipe) => recipe.catchmentRouting)).toHaveLength(14);
});

describe.each(recipes.map((recipe) => [recipe.formId, recipe] as const))(
  "%s",
  (formId, recipe) => {
    it("emails only answers on the step named, bar the owner's fixes", () => {
      // v1 reads nothing at a path naming no field on its step, so the
      // converter refuses it there. Applying the owner's fixes is #267's.
      const converting = () =>
        convertProcessors(recipe, convertForm(recipe).ids);
      const fix = RECEIPT_FIXES[formId];
      if (!fix) {
        expect(converting).not.toThrow();
        return;
      }
      expect(converting).toThrow(
        expect.objectContaining({
          name: "UnsupportedConstructError",
          construct: "path naming no question",
          path: [
            "processors",
            recipe.processors!.findIndex(
              ({ type, config }) =>
                type === "email" && config.recipientField === fix.from,
            ),
            "config",
            "recipientField",
          ],
        }),
      );
    });

    it("has processors v2 expresses, and that convert back unchanged", async () => {
      const form = convertForm(recipe);
      const expected = expectedProcessors(recipe);
      const converted = convertProcessors(
        { ...recipe, processors: expected },
        form.ids,
      );

      expect(v2.processorsSchema.safeParse(converted).error).toBeUndefined();
      expect(converted.map((processor) => back(processor, form))).toEqual(
        expected,
      );
      const routing = converted.flatMap((processor) =>
        processor.type === "cams" && processor.config.catchmentRouting
          ? [processor.config.catchmentRouting]
          : [],
      );
      expect(
        routing.map(({ coordinates, parish }) => ({
          coordinatesField: form.pathOf(coordinates),
          parishField: form.pathOf(parish),
        })),
      ).toEqual(recipe.catchmentRouting ? [recipe.catchmentRouting] : []);
      expect(v2.checkCamsFormData(form.cams, converted)).toEqual([]);
      // The processors validate, the textbook grant's lookup of fixed
      // addresses included (#253). In #88's worked example, as this has no
      // whole form, so the answers they read aren't there.
      expect(
        v2
          .validateDefinition(
            await v2Definition({ processors: converted }),
            REGISTRY_COMPONENTS_V2,
          )
          .filter(({ code }) => code !== "unknown-reference"),
      ).toEqual([]);
    });
  },
);
