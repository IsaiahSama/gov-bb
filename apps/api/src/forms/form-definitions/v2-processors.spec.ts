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
  REGISTRY_COMPONENTS_V2,
  SCHOOL_EMAIL_FALLBACK,
} from "@govtech-bb/registry";
import {
  SCHOOL_ENTRIES,
  convert,
  convertForm,
  type Form,
  type Recipient,
  type RecipientField,
} from "./__fixtures__/convert-recipe-v2";
import { v2Definition } from "./__fixtures__/v2-definition";

// #9's acceptance: every processor in today's recipes can be written as a v2
// processor. Each is converted as the table in form-types'
// `v2/processors.ts` says, parsed with v2's schema, then mapped back to v1
// and compared with what the recipe has, so a conversion that loses or
// changes anything fails. The real converter is #118. `form_config`'s shapes
// are converted in form-types' `v2/processors.spec.ts`.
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
      SCHOOL_ENTRIES,
      SCHOOL_EMAIL_FALLBACK,
    ]);
    const [school] = to.args;
    if (typeof school === "object" && "answer" in school)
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
      const form = convertForm(recipe);
      const dangling = (recipe.processors ?? []).flatMap((processor) =>
        processor.type === "email" &&
        typeof processor.config.recipientField === "string" &&
        classifyRecipientField(processor.config.recipientField) ===
          "submitted" &&
        !form.has(processor.config.recipientField)
          ? [processor.config.recipientField]
          : [],
      );
      expect(dangling).toEqual(
        RECEIPT_FIXES[formId] ? [RECEIPT_FIXES[formId].from] : [],
      );
    });

    it("has processors v2 expresses, and that convert back unchanged", async () => {
      const form = convertForm(recipe);
      const expected = expectedProcessors(recipe);
      const converted = expected.map((processor) =>
        convert(processor, recipe, form),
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
