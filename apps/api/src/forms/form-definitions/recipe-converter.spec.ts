import * as fs from "node:fs";
import * as path from "node:path";
import {
  classifyRecipientField,
  isSubmittableValue,
  valueIsEmpty,
  serializeRecipe,
  type Behaviour,
  type Primitive,
  v2,
  type ServiceContractRecipe,
} from "@govtech-bb/form-types";
import {
  convertField,
  convertRecipe,
  InvalidConversionError,
  markdownBlocks,
  optionId,
  UnsupportedConstructError,
} from "@govtech-bb/recipe-converter";
import {
  evaluateFormConditions,
  resolveConditionalMarkdown,
  resolveFieldHint,
  resolveFieldLabel,
  resolveStepTitle,
} from "@govtech-bb/form-conditions";
import { validateField } from "@govtech-bb/form-validation";
import {
  dayIn,
  evaluateLogic,
  evaluateSubmission,
  placeRefs,
} from "@govtech-bb/form-runtime";
import { REGISTRY_BLOCKS, REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import type { PhrasingContent, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { hydrateForm } from "@/registry/hydrate-form";

// The recipe converter (#31) over the real recipe files. As slices land
// (#262-#267), more recipes convert whole, and more steps convert alone.
const RECIPES_ROOT = path.resolve(__dirname, "recipes");
const recipes = fs
  .readdirSync(RECIPES_ROOT)
  .filter((f) => f.endsWith(".json"))
  .map(
    (file) =>
      JSON.parse(
        fs.readFileSync(path.join(RECIPES_ROOT, file), "utf8"),
      ) as ServiceContractRecipe,
  );

const CONFIRMATION = {
  stepId: "submission-confirmation",
  title: "Application submitted",
  elements: [],
};

// A construct a later slice converts, or a page that can't stand alone: a
// review or declaration page with no questions page before it, or a
// question naming one elsewhere. The parts built from them are gated below.
const refusal = (error: unknown) =>
  error instanceof UnsupportedConstructError ||
  error instanceof InvalidConversionError;

const converts = (recipe: ServiceContractRecipe) => {
  try {
    convertRecipe(recipe);
    return true;
  } catch (error) {
    if (refusal(error)) return false;
    throw error;
  }
};

// The recipe, if it converts whole, with its processors and catchment
// routing (#263). Else the recipe with neither, each step that converts
// with the steps kept before it, and a bare confirmation page.
function convertibleSteps(whole: ServiceContractRecipe) {
  if (converts(whole)) return whole;
  const { steps, ...recipe } = whole;
  delete recipe.processors;
  delete recipe.catchmentRouting;
  const withSteps = (some: ServiceContractRecipe["steps"]) => ({
    ...recipe,
    steps: [...some, CONFIRMATION],
  });
  const kept: ServiceContractRecipe["steps"] = [];
  for (const step of steps)
    if (
      step.stepId !== CONFIRMATION.stepId &&
      converts(withSteps([...kept, step]))
    )
      kept.push(step);
  return withSteps(kept);
}

type Loose = Record<string, unknown>;

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, sorted((value as Loose)[key])]),
        )
      : value;

// What a question asks, without its id, key and place (the layout test
// checks that): no `required` and `required: { value: false }` ask the
// same, as do a file's `multiple: false` and none, and a bound's
// `inclusive: true` and none.
function asked(question: Loose) {
  const { id, key, layout, required, config, validation, ...rest } =
    question as {
      required?: { value: boolean };
      config?: Loose;
      validation?: Loose[];
    } & Loose;
  const { multiple, ...others } = config ?? {};
  const kept =
    question.kind === "file" && multiple === false ? others : (config ?? {});
  return sorted({
    ...rest,
    ...(required?.value !== false && { required }),
    ...(Object.keys(kept).length && { config: kept }),
    ...(validation && {
      validation: validation.map(({ inclusive, ...rule }) =>
        inclusive === false ? { ...rule, inclusive } : rule,
      ),
    }),
  });
}

// The question a converted ref places, by v2's override rules (#8).
const placed = (ref: v2.ComponentRef) =>
  v2.applyOverrides(
    REGISTRY_COMPONENTS_V2[ref.ref as keyof typeof REGISTRY_COMPONENTS_V2],
    ref,
  ) as unknown as Loose;

// The forms app's nesting: buildFieldGroups and its two helpers, copied from
// apps/forms/src/components/form-renderer.tsx with looser types.
type Field = {
  id: string;
  fieldId: string;
  htmlType: string;
  options?: { value: string }[];
  behaviours?: Behaviour[];
  ui?: { indent?: boolean };
};
type FieldGroup =
  | { type: "plain"; field: Field }
  | { type: "show-hide"; toggle: Field; controlled: Field[] }
  | {
      type: "option-conditional";
      field: Field;
      conditionalsByOption: Map<string, FieldGroup[]>;
    };
function supportsOptionConditionals(field: Field): boolean {
  return (
    field.htmlType === "radio" ||
    field.htmlType === "select" ||
    (field.htmlType === "checkbox" && (field.options?.length ?? 0) > 1)
  );
}
function revealedOptionValue(behaviour: Behaviour): string | null {
  if (behaviour.type !== "fieldConditionalOn" || !("value" in behaviour)) {
    return null;
  }
  if (behaviour.operator === "equal" && !Array.isArray(behaviour.value)) {
    return String(behaviour.value);
  }
  if (
    behaviour.operator === "in" &&
    Array.isArray(behaviour.value) &&
    behaviour.value.length === 1
  ) {
    return String(behaviour.value[0]);
  }
  return null;
}
function buildFieldGroups(fields: Field[]): FieldGroup[] {
  const groups: FieldGroup[] = [];
  const controlledIds = new Set<string>();
  for (const field of fields) {
    if (controlledIds.has(field.id)) continue;
    if (field.htmlType === "show-hide") {
      const controlled = fields.filter((f) =>
        f.behaviours?.some(
          (b) =>
            b.type === "fieldConditionalOn" &&
            "targetFieldId" in b &&
            b.targetFieldId === field.fieldId,
        ),
      );
      controlled.forEach((f) => controlledIds.add(f.id));
      groups.push({ type: "show-hide", toggle: field, controlled });
    } else if (supportsOptionConditionals(field)) {
      const conditionalsByOption = new Map<string, Field[]>();
      for (const other of fields) {
        if (controlledIds.has(other.id) || other.id === field.id) continue;
        const optionValue = other.behaviours
          ?.filter(
            (b) =>
              b.type === "fieldConditionalOn" &&
              "targetFieldId" in b &&
              b.targetFieldId === field.fieldId,
          )
          .map(revealedOptionValue)
          .find((v) => v !== null);
        if (optionValue != null) {
          if (!conditionalsByOption.has(optionValue)) {
            conditionalsByOption.set(optionValue, []);
          }
          conditionalsByOption.get(optionValue)!.push(other);
          controlledIds.add(other.id);
        }
      }
      if (conditionalsByOption.size > 0) {
        groups.push({
          type: "option-conditional",
          field,
          conditionalsByOption: new Map(
            [...conditionalsByOption.entries()].map(([optVal, revealed]) => [
              optVal,
              buildFieldGroups(revealed),
            ]),
          ),
        });
      } else {
        groups.push({ type: "plain", field });
      }
    } else {
      groups.push({ type: "plain", field });
    }
  }
  return groups;
}

// Where the app renders each field: "sh:<toggle>" or "opt:<host>:<value>"
// for the group it sits directly in, and how many times it renders.
function nesting(
  groups: FieldGroup[],
  at: Map<string, string[]>,
  rendered: Map<string, number>,
) {
  const render = (field: Field, where?: string) => {
    rendered.set(field.fieldId, (rendered.get(field.fieldId) ?? 0) + 1);
    if (where) at.set(field.fieldId, [...(at.get(field.fieldId) ?? []), where]);
  };
  for (const group of groups) {
    if (group.type === "plain") render(group.field);
    else if (group.type === "show-hide") {
      render(group.toggle);
      for (const field of group.controlled)
        render(field, `sh:${group.toggle.fieldId}`);
    } else {
      render(group.field);
      for (const [value, inner] of group.conditionalsByOption) {
        const where = `opt:${group.field.fieldId}:${value}`;
        for (const g of inner)
          at.set(g.type === "show-hide" ? g.toggle.fieldId : g.field.fieldId, [
            where,
          ]);
        const nested = new Map<string, string[]>();
        nesting(inner, nested, rendered);
        for (const [fieldId, wheres] of nested) at.set(fieldId, wheres);
      }
    }
  }
}

describe("recipe converter over the recipe files", () => {
  it("converts each recipe or refuses it at an unsupported construct", () => {
    // The rest use a construct a sibling of #309 under #29 converts.
    // driver-licence-renewal's upload now lists its file types (#312). The
    // two summer-camp recipes, whose declaration holds a list in a one-option
    // checkbox's label, now convert (#294).
    expect(recipes.filter(converts).map(({ formId }) => formId)).toEqual([
      "application-for-job-letter-ministry-of-education",
      "apply-for-conductor-licence",
      "apply-for-food-business-licence",
      "apply-for-funeral-director-licence",
      "apply-for-funeral-embalmer-licence",
      "apply-for-funeral-establishment-licence",
      "apply-for-hair-salon-licence",
      "apply-for-hairdresser-licence",
      "apply-for-hotel-licence",
      "apply-for-lodging-barracks-licence",
      "apply-for-national-summer-camp-programme-tropical-trails-and-tales-science-camp-2026",
      "apply-for-national-summer-camp-programme",
      "apply-for-offensive-matter-licence",
      "apply-for-offensive-waste-licence",
      "apply-for-restaurant-licence",
      "apply-for-swimming-pool-licence",
      "apply-for-temporary-restaurant-permit",
      "apply-to-the-barbados-youthadvance-corps",
      "apply-to-use-a-public-area",
      "barbados-secondary-entrance-exam-choice",
      "bssee-form-a-pupil-under-11-request",
      "bssee-form-b-defer-examination",
      "camp-director-application",
      "cape-exam-registration-2024",
      "chat-feedback",
      "community-elder-care-programme-application",
      "csec-private-candidate-registration",
      "cyber-security-training",
      "digital-media-training-programme-application",
      "driver-licence-renewal",
      "duties-performed-exam-claim",
      "e2e-analytics-check",
      "e2e-j2-publish-check",
      "e2e-j4-case-check",
      "e2e-maintenance-check",
      "exit-survey",
      "get-a-primary-school-textbook-grant",
      "get-birth-certificate",
      "get-death-certificate",
      "get-marriage-certificate",
      "home-care-programme-services",
      "homeschooling-application-2024",
      "jobstart-plus-programme",
      "mission-barbados",
      "mohlm-application-use-state-land",
      "multiple-birth-benefit-application",
      "national-assistance-grant-application",
      "national-id-application",
      "national-summer-camp-2025-registration",
      "national-summer-camp",
      "nhc-land-property-application",
      "nhc-rental-application",
      "nhs-tenants-notice-intention-purchase-freehold",
      "non-nationals-secondary-entry",
      "pathways-employability-programme-application-2026",
      "post-office-redirection-business",
      "post-office-redirection-deceased",
      "post-office-redirection-individual",
      "project-dawn-application",
      "project-protege-mentor",
      "referral-student-support-services",
      "request-a-fire-service-inspection",
      "request-a-presidential-visit-for-a-centenarian",
      "request-an-environmental-health-officer",
      "request-assistance-transportation-disabilities",
      "reserve-society-name",
      "school-registration-fee",
      "school-uniform-grant-barbados",
      "sell-goods-services-beach-park",
      "seniors-recreational-activities-programme",
      "simple-three-step-form",
      "smart-stream-vendor-registration",
      "sports-training-programme-form-schema",
      "statement-of-travelling-form",
      "temp-teacher-application-barbados",
      "term-leave-application",
      "web-design-entrepreneurs",
      "yar",
      "ydp-performing-arts-registration-2025-2026",
      "ydp",
      "yes",
      "youth-cultural-training-registration-2025",
      "youth-leadership-workshop-registration-2026",
      "youth-opportunity-barbados-blooming-libraries",
      "youth-opportunity-bright-sparks-2",
      "youth-opportunity-btu",
      "youth-opportunity-byac",
      "youth-opportunity-cap",
      "youth-opportunity-ceep",
      "youth-opportunity-centre-access",
      "youth-opportunity-cip",
      "youth-opportunity-cmc",
      "youth-opportunity-community-canvas",
      "youth-opportunity-pathways",
      "youth-opportunity-ydp",
    ]);
  });

  // Blocks convert (#306): the other recipes with one get past it, and
  // stop at a sibling feature's construct or convert (#307).
  it("takes each recipe with a block past it", () => {
    const stops = recipes
      .filter(({ steps }) =>
        steps.some(({ elements }) =>
          elements.some(({ ref }) => ref.startsWith("blocks/")),
        ),
      )
      .map((recipe) => {
        try {
          convertRecipe(recipe);
          return `${recipe.formId}: converts`;
        } catch (error) {
          if (error instanceof UnsupportedConstructError)
            return `${recipe.formId}: ${error.construct} at ${error.path.join(".")}`;
          if (error instanceof InvalidConversionError)
            return `${recipe.formId}: ${error.issues.map(({ code, path }) => `${code} at ${path.join(".")}`).join(", ")}`;
          throw error;
        }
      });
    expect(stops).toEqual([
      "driver-licence-renewal: converts",
      "e2e-j4-case-check: converts",
      "e2e-maintenance-check: converts",
      "national-id-application: converts",
      "project-dawn-application: converts",
      "ydp-performing-arts-registration-2025-2026: converts",
      "youth-cultural-training-registration-2025: converts",
    ]);
  });

  // driver-licence-renewal's upload took any file in v1. It now takes the
  // types 62 of the other 87 recipe uploads take, the owner's decision 2 on
  // #267 (12 Dec), so v1 refuses the rest too (#312).
  it("has v1 take only a PDF, JPG or PNG on driver-licence-renewal's upload", () => {
    const recipe = recipes.find(
      ({ formId }) => formId === "driver-licence-renewal",
    )!;
    const upload = hydrateForm(recipe)
      .steps.find(({ stepId }) => stepId === "documents")!
      .elements.find(({ fieldId }) => fieldId === "upload-document")!;
    const errors = (name: string) =>
      validateField(upload, [{ name, size: 1 }], {}, {});
    expect(upload.validations?.fileTypes?.value).toEqual([
      "application/pdf",
      "image/jpeg",
      "image/png",
    ]);
    for (const name of ["licence.pdf", "licence.jpg", "licence.jpeg", "l.PNG"])
      expect(errors(name)).toEqual([]);
    for (const name of ["licence.docx", "licence.gif", "licence"])
      expect(errors(name)).toEqual(["The file must be a PDF, JPG or PNG"]);
  });

  it("converts each recipe's steps that convert on their own, together", () => {
    const parts = recipes
      .map(convertibleSteps)
      .filter(({ steps }) => steps.length > 1);
    expect(parts.map(({ formId }) => formId)).toEqual([
      "application-for-job-letter-ministry-of-education",
      "apply-for-conductor-licence",
      "apply-for-food-business-licence",
      "apply-for-funeral-director-licence",
      "apply-for-funeral-embalmer-licence",
      "apply-for-funeral-establishment-licence",
      "apply-for-hair-salon-licence",
      "apply-for-hairdresser-licence",
      "apply-for-hotel-licence",
      "apply-for-lodging-barracks-licence",
      "apply-for-national-summer-camp-programme-tropical-trails-and-tales-science-camp-2026",
      "apply-for-national-summer-camp-programme",
      "apply-for-offensive-matter-licence",
      "apply-for-offensive-waste-licence",
      "apply-for-restaurant-licence",
      "apply-for-swimming-pool-licence",
      "apply-for-temporary-restaurant-permit",
      "apply-to-the-barbados-youthadvance-corps",
      "apply-to-use-a-public-area",
      "barbados-secondary-entrance-exam-choice",
      "bssee-form-a-pupil-under-11-request",
      "bssee-form-b-defer-examination",
      "camp-director-application",
      "cape-exam-registration-2024",
      "chat-feedback",
      "community-elder-care-programme-application",
      "csec-private-candidate-registration",
      "cyber-security-training",
      "digital-media-training-programme-application",
      "driver-licence-renewal",
      "duties-performed-exam-claim",
      "e2e-analytics-check",
      "e2e-j2-publish-check",
      "e2e-j4-case-check",
      "e2e-maintenance-check",
      "exit-survey",
      "get-a-primary-school-textbook-grant",
      "get-birth-certificate",
      "get-death-certificate",
      "get-marriage-certificate",
      "home-care-programme-services",
      "homeschooling-application-2024",
      "jobstart-plus-programme",
      "mission-barbados",
      "mohlm-application-use-state-land",
      "multiple-birth-benefit-application",
      "national-assistance-grant-application",
      "national-id-application",
      "national-summer-camp-2025-registration",
      "national-summer-camp",
      "nhc-land-property-application",
      "nhc-rental-application",
      "nhs-tenants-notice-intention-purchase-freehold",
      "non-nationals-secondary-entry",
      "pathways-employability-programme-application-2026",
      "post-office-redirection-business",
      "post-office-redirection-deceased",
      "post-office-redirection-individual",
      "project-dawn-application",
      "project-protege-mentor",
      "referral-student-support-services",
      "request-a-fire-service-inspection",
      "request-a-presidential-visit-for-a-centenarian",
      "request-an-environmental-health-officer",
      "request-assistance-transportation-disabilities",
      "reserve-society-name",
      "school-registration-fee",
      "school-uniform-grant-barbados",
      "sell-goods-services-beach-park",
      "seniors-recreational-activities-programme",
      "simple-three-step-form",
      "smart-stream-vendor-registration",
      "sports-training-programme-form-schema",
      "statement-of-travelling-form",
      "temp-teacher-application-barbados",
      "term-leave-application",
      "web-design-entrepreneurs",
      "yar",
      "ydp-performing-arts-registration-2025-2026",
      "ydp",
      "yes",
      "youth-cultural-training-registration-2025",
      "youth-leadership-workshop-registration-2026",
      "youth-opportunity-barbados-blooming-libraries",
      "youth-opportunity-bright-sparks-2",
      "youth-opportunity-btu",
      "youth-opportunity-byac",
      "youth-opportunity-cap",
      "youth-opportunity-ceep",
      "youth-opportunity-centre-access",
      "youth-opportunity-cip",
      "youth-opportunity-cmc",
      "youth-opportunity-community-canvas",
      "youth-opportunity-pathways",
      "youth-opportunity-ydp",
    ]);
    // #9's receipt fixes (#308): the path each receipt reads, or none.
    const RECEIPT_FIXES: Record<string, string | null> = {
      "bssee-form-b-defer-examination parent-guardian-information.guardian-email":
        null,
      "community-elder-care-programme-application recipient-details.email":
        "address-and-contact.email",
      "request-assistance-transportation-disabilities applicant-details.applicant-email":
        "applicant-contact-information.email",
    };
    const answers = (value: unknown): string[] =>
      Array.isArray(value)
        ? value.flatMap(answers)
        : value && typeof value === "object"
          ? "answer" in value
            ? [String(value.answer)]
            : Object.values(value).flatMap(answers)
          : [];
    // The gate (#31): each converts to a definition the schema and the
    // validator accept, the same bytes every time, with its id map.
    for (const part of parts) {
      const { definition, ids } = convertRecipe(part);
      expect(v2.formDefinitionSchema.safeParse(definition).success).toBe(true);
      expect(v2.validateDefinition(definition, REGISTRY_COMPONENTS_V2)).toEqual(
        [],
      );
      expect(serializeRecipe(convertRecipe(part).definition)).toBe(
        serializeRecipe(definition),
      );
      expect(ids.length).toBeGreaterThan(0);
      // Each v1 field is the question on its step's page that keeps its
      // field id as its key, and each processor path reads that question
      // (#307).
      const where = new Map(
        definition.steps.flatMap(({ id, elements }) =>
          elements.map((e) => [
            v2.effectiveId(e),
            `${id}.${v2.effectiveKey(e)}`,
          ]),
        ),
      );
      for (const { stepId, fieldId, id } of ids)
        if (fieldId) expect(where.get(id)).toBe(`${stepId}.${fieldId}`);
      const paths = (part.processors ?? []).flatMap((p): unknown[] => {
        if (p.type === "email") {
          const to = p.config.recipientField;
          if (typeof to !== "string")
            return [(to as { schoolEmail: { var: string } }).schoolEmail.var];
          if (classifyRecipientField(to) !== "submitted") return [];
          const fix = RECEIPT_FIXES[`${part.formId} ${to}`];
          return fix === undefined ? [to] : fix === null ? [] : [fix];
        }
        const { mapping } = p.config as {
          mapping?: { applicant?: Record<string, unknown> };
        };
        const { name, email, phone } = mapping?.applicant ?? {};
        return [name, email, phone].flat();
      });
      const { coordinatesField, parishField } = part.catchmentRouting ?? {};
      // A receipt's `{ answer }`; cams names its questions by id.
      const read = (definition.processors ?? []).flatMap((p) => {
        if (p.type === "email") return answers(p.config.recipient);
        if (p.type !== "cams") return [];
        const { applicant, catchmentRouting: routing } = p.config;
        return [
          ...applicant.name,
          applicant.email,
          applicant.phone,
          ...(routing ? [routing.coordinates, routing.parish] : []),
        ];
      });
      expect(read.map((id) => where.get(id)).sort()).toEqual(
        [...paths, coordinatesField, parishField]
          .filter((path) => path !== undefined)
          .map((path) => String(path).replace(/^values\./, ""))
          .sort(),
      );
    }
    // The whole recipes' processors went through it too (#263).
    const kinds: Record<string, number> = {};
    for (const part of parts)
      for (const { type, config } of convertRecipe(part).definition
        .processors ?? []) {
        const kind =
          type === "cams" && config.catchmentRouting ? "routed cams" : type;
        kinds[kind] = (kinds[kind] ?? 0) + 1;
      }
    // The five recipes with a field id on two steps add a receipt each
    // (#307). Year rules on a number (#309): youthadvance adds a receipt and
    // a cams, and temp teacher two receipts. nhc-rental-application, now
    // whole, adds its two emails (#311): email 102 to 104.
    // apply-for-lodging-barracks-licence, now whole, adds its email and its
    // routed cams (#310): email 105, routed cams 14. The two summer-camp
    // recipes, now whole, add their processors (#294): the programme an
    // email, the science camp two and a cams: email 105 to 108, cams 21 to
    // 22.
    expect(kinds).toEqual({ email: 108, cams: 22, "routed cams": 14 });
    // A question whose id is its page's id is renamed (#31), as is
    // driver-licence-renewal's `address`, from a block (#306), and one whose
    // field id is on an earlier step becomes `${stepId}-${fieldId}` (#307).
    const renamed = parts.flatMap((part) =>
      convertRecipe(part)
        .renames.filter(({ what }) => what === "question")
        .map(({ id }) => `${part.formId}: ${id}`),
    );
    expect(renamed).toEqual([
      "apply-for-funeral-director-licence: application-type-question",
      "apply-for-funeral-embalmer-licence: application-type-question",
      "apply-for-hotel-licence: application-type-question",
      "apply-for-hotel-licence: applying-for-question",
      "apply-for-lodging-barracks-licence: application-type-question",
      "apply-for-lodging-barracks-licence: owner-type-question",
      "apply-for-lodging-barracks-licence: room-size-unit-question",
      "apply-for-lodging-barracks-licence: swimming-pool-licence-applied-question",
      "apply-for-lodging-barracks-licence: food-business-licence-applied-question",
      "apply-for-lodging-barracks-licence: restaurant-licence-applied-question",
      "apply-for-lodging-barracks-licence: hair-salon-registration-applied-question",
      "apply-for-lodging-barracks-licence: spa-registration-applied-question",
      "apply-for-lodging-barracks-licence: nail-salon-registration-applied-question",
      "apply-for-national-summer-camp-programme: emergency-medical-care-question",
      "apply-for-offensive-matter-licence: applying-for-question",
      "apply-for-offensive-waste-licence: application-type-question",
      "apply-for-offensive-waste-licence: applying-for-question",
      "apply-for-offensive-waste-licence: business-activities-question",
      "apply-for-restaurant-licence: opening-hours-question",
      "apply-for-swimming-pool-licence: applying-for-question",
      "bssee-form-b-defer-examination: applicant-signature-question",
      "camp-director-application: current-status-question",
      "community-elder-care-programme-application: social-interests-question",
      "community-elder-care-programme-application: health-conditions-question",
      "driver-licence-renewal: address-question",
      "duties-performed-exam-claim: section-b-total-question",
      "duties-performed-exam-claim: section-c-date",
      "duties-performed-exam-claim: section-c-centre",
      "duties-performed-exam-claim: section-c-subtotal",
      "duties-performed-exam-claim: section-c-total-question",
      "duties-performed-exam-claim: section-d-date",
      "duties-performed-exam-claim: section-d-centre",
      "duties-performed-exam-claim: section-d-subject",
      "duties-performed-exam-claim: section-d-subtotal",
      "duties-performed-exam-claim: section-d-total-question",
      "exit-survey: difficulty-rating-question",
      "exit-survey: clarity-rating-question",
      "exit-survey: technical-problems-question",
      "exit-survey: areas-for-improvement-question",
      "get-birth-certificate: applying-for-yourself-question",
      "get-birth-certificate: relationship-to-person-question",
      "get-death-certificate: reason-for-certificate-question",
      "get-marriage-certificate: applying-for-yourself-question",
      "jobstart-plus-programme: short-term-goals-question",
      "national-id-application: personal-details-national-id-number",
      "nhc-rental-application: application-type-question",
      "nhc-rental-application: applying-with-question",
      "non-nationals-secondary-entry: applicant-signature-question",
      "post-office-redirection-business: business-name-question",
      "post-office-redirection-business: position-details-question",
      "post-office-redirection-deceased: permission-details-question",
      "project-dawn-application: emergency-contact-first-name",
      "project-dawn-application: emergency-contact-last-name",
      "referral-student-support-services: school-attendance-question",
      "referral-student-support-services: intervention-strategies-question",
      "request-an-environmental-health-officer: operating-restaurant-question",
      "sell-goods-services-beach-park: goods-or-services-question",
      "seniors-recreational-activities-programme: health-status-question",
      "seniors-recreational-activities-programme: programme-location-question",
      "ydp-performing-arts-registration-2025-2026: current-status-question",
      "ydp-performing-arts-registration-2025-2026: emergency-contact-first-name",
      "ydp-performing-arts-registration-2025-2026: emergency-contact-last-name",
      "ydp-performing-arts-registration-2025-2026: emergency-contact-home-telephone",
      "ydp-performing-arts-registration-2025-2026: emergency-contact-email",
      "ydp-performing-arts-registration-2025-2026: emergency-contact-parish",
      "youth-cultural-training-registration-2025: current-status-question",
      "youth-cultural-training-registration-2025: emergency-contact-first-name",
      "youth-cultural-training-registration-2025: emergency-contact-last-name",
      "youth-cultural-training-registration-2025: emergency-contact-home-telephone",
      "youth-cultural-training-registration-2025: emergency-contact-telephone",
      "youth-cultural-training-registration-2025: emergency-contact-email",
      "youth-cultural-training-registration-2025: emergency-contact-parish",
    ]);
  });

  // prove-8 (#8, from v2-parity-prototypes): each named component ref the
  // converter writes places, by v2's override rules, the question v1's
  // hydration gives. A ref it refuses is a later slice's.
  it("places each named ref as v1 hydrates it", () => {
    const differences: string[] = [];
    const counts = { placed: 0, refused: 0 };
    for (const recipe of recipes) {
      const { processors, catchmentRouting, ...rest } = recipe;
      const hydrated = hydrateForm(recipe);
      const alone = (
        elements: ServiceContractRecipe["steps"][number]["elements"],
      ) =>
        convertRecipe({
          ...rest,
          steps: [{ stepId: "alone", title: "Alone", elements }, CONFIRMATION],
        });
      recipe.steps.forEach((step, s) => {
        const fields = hydrated.steps[s]!.elements;
        const siblings = step.elements.filter((element) => {
          try {
            alone([element]);
            return true;
          } catch {
            return false;
          }
        });
        // A block is its children's fields, each placed by its own ref
        // (#306).
        let at = 0;
        step.elements.forEach((element) => {
          const block = REGISTRY_BLOCKS[element.ref as `blocks/${string}`];
          const own = fields.slice(at, (at += block?.elements.length ?? 1));
          own.forEach((field) => {
            if (
              element.ref.startsWith("components/generic-") ||
              field.htmlType === "content" ||
              (field.htmlType === "show-hide" && "content" in field)
            )
              return;
            // With the siblings that convert alone, which hold an address
            // lookup's targets.
            const elements = step.elements.filter(
              (other) => other === element || siblings.includes(other),
            );
            let ref: v2.ComponentRef;
            try {
              ref = alone(elements).definition.steps[0]!.elements.find(
                (other) =>
                  "ref" in other &&
                  (other.id ?? other.ref.slice("components/".length)) ===
                    field.fieldId,
              ) as v2.ComponentRef;
            } catch (error) {
              // A target the lookup names that doesn't convert is refused too.
              if (!refusal(error)) throw error;
              counts.refused++;
              return;
            }
            counts.placed++;
            // What a condition shows starts hidden (convertRecipe).
            const want = {
              ...convertField(field),
              ...(field.behaviours?.some(
                ({ type }) => type === "fieldConditionalOn",
              ) && { visible: false }),
            } as unknown as Loose;
            const got = placed(ref);
            if (JSON.stringify(asked(got)) !== JSON.stringify(asked(want)))
              differences.push(
                `${recipe.formId} ${step.stepId} ${field.fieldId}: ${JSON.stringify(asked(got))} != ${JSON.stringify(asked(want))}`,
              );
            if (got.id !== field.fieldId)
              differences.push(
                `${recipe.formId} ${field.fieldId}: id ${got.id}`,
              );
          });
        });
      });
    }
    expect(differences).toEqual([]);
    // The rest have a condition or conditional text on a question that
    // isn't alone with them, a rule bounded by an answer that isn't, a
    // lookup target that doesn't convert. nhc-rental-application's
    // income-amount, a scaled max, now places with its frequency (#311):
    // placed 1633 to 1634, refused 97 to 96. driver-licence-renewal's
    // upload-document, now with its file types, places (#312): placed 1635,
    // refused 95. The two summer-camp parent-guardian-confirmed
    // declarations, a list in a one-option checkbox's label, now place
    // (#294): placed 1635 to 1637, refused 95 to 93.
    expect(counts).toEqual({ placed: 1637, refused: 93 });
  });

  // layout-parity-84 (from v2-parity-prototypes): each element of each
  // converted part sits where the forms app's buildFieldGroups nests it.
  it("places each element as the forms app nests it", () => {
    const differences: string[] = [];
    const counts: Record<string, number> = {};
    for (const part of recipes.map(convertibleSteps)) {
      if (part.steps.length < 2) continue;
      const { definition, ids } = convertRecipe(part);
      const hydrated = hydrateForm(part);
      for (const step of hydrated.steps) {
        const page = definition.steps.find(({ id }) => id === step.stepId)!;
        const fields = step.elements.map((field, i) => ({
          ...field,
          id: `${step.stepId}_${field.fieldId}#${i}`,
        }));
        const app = new Map<string, string[]>();
        const rendered = new Map<string, number>();
        nesting(buildFieldGroups(fields), app, rendered);
        const fieldOf = (id: string) =>
          ids.find((entry) => entry.stepId === step.stepId && entry.id === id)
            ?.fieldId ?? id;
        // The questions in v1's order, a block's children in its (#306).
        const questions = step.elements.flatMap(
          ({ fieldId }) =>
            ids.find(
              (entry) =>
                entry.stepId === step.stepId && entry.fieldId === fieldId,
            )?.id ?? [],
        );
        const order = page.elements
          .map(v2.effectiveId)
          .filter((id) => questions.includes(id));
        if (order.join() !== questions.join())
          differences.push(
            `${part.formId} ${step.stepId}: order ${order.join()}, v1 ${questions.join()}`,
          );
        for (const field of fields) {
          const where = `${part.formId} ${step.stepId}.${field.fieldId}`;
          if ((rendered.get(field.fieldId) ?? 0) > 1)
            differences.push(`${where}: rendered twice`);
          const id =
            ids.find(
              (entry) =>
                entry.stepId === step.stepId && entry.fieldId === field.fieldId,
            )?.id ?? field.fieldId;
          const element = page.elements.find(
            (e) => v2.effectiveId(e) === id,
          ) as { layout?: v2.ComponentRef["layout"] } | undefined;
          const under = element?.layout?.under;
          const host =
            under &&
            fields.find(
              ({ fieldId }) =>
                fieldId ===
                fieldOf("block" in under ? under.block : under.question),
            );
          // An indented field the app nests nowhere has a rail; v2 puts it
          // under the question it reads (questions.ts).
          const ours = !under
            ? null
            : "option" in under
              ? `opt:${host?.fieldId}:${host?.options?.find((o: { value: string }) => optionId(o.value) === under.option)?.value}`
              : host?.htmlType === "show-hide"
                ? `sh:${host.fieldId}`
                : `indent:${host?.fieldId}`;
          const theirs =
            app.get(field.fieldId)?.join(" | ") ??
            (field.ui?.indent && field.htmlType !== "content" && ours
              ? ours
              : null);
          const kind = theirs?.split(":")[0] ?? "page";
          counts[kind] = (counts[kind] ?? 0) + 1;
          if (ours !== theirs)
            differences.push(`${where}: app ${theirs}, converted ${ours}`);
        }
      }
    }
    expect(differences).toEqual([]);
    // The later steps of the five recipes with a field id on two steps add
    // their 55 fields (#307). Year rules on a number (#309): youthadvance's
    // your-education and qualifications, and temp teacher's qualifications
    // add 19, 4 of them under an option. nhc-rental-application's income
    // page, the pages that read it, its other occupants and its uploads add
    // 46 (#311): page 2459 to 2504, opt 288 to 289.
    // apply-for-lodging-barracks-licence's room-sizes page adds its 8 (#310):
    // page 2512. driver-licence-renewal's documents page adds its upload
    // (#312): page 2513. The two summer-camp declaration pages, now whole,
    // add their 2 fields each (#294): page 2513 to 2517.
    expect(counts).toEqual({ page: 2517, opt: 289, sh: 17, indent: 3 });
  });

  // v1 and v2 on the same answers, over every converted part: the pages and
  // elements each shows, the questions each requires, the title, label
  // and hint each shows, and the answers each keeps on submit (v1 drops a
  // hidden one: evaluateFormConditions' visibleValues), in each entry of a
  // repeat. Answers are drawn from each question's options, the values its
  // rules read, blank, and dates around the transforms' bounds, a repeat's
  // entries from none to its max, with a fixed seed. Both read
  // the clock, in America/Barbados: just after midnight there, noon, and
  // just before midnight, when it is already tomorrow in UTC.
  // It takes about 10 s locally but over 30 s on CI runners, and grows as
  // more pages convert, so it gets its own timeout (#299).
  it("shows, requires and submits what v1 does", () => {
    const TODAY = "2026-10-04";
    const CLOCKS = ["00:00:01", "12:00:00", "23:59:59"].map(
      (time) => new Date(`${TODAY}T${time}-04:00`),
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    const shift = (days: number, years = 0) => {
      const date = new Date(`${TODAY}T00:00:00Z`);
      date.setUTCFullYear(date.getUTCFullYear() + years);
      date.setUTCDate(date.getUTCDate() + days);
      return date.toISOString().slice(0, 10);
    };
    const DATES = [
      ...[-1, 0, 1, 13, 14, 15, 20, 21, 22].map((d) => shift(d)),
      ...[-1, 0, 1].map((d) => shift(d, -25)),
      shift(0, -18),
    ];
    let seed = 264;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const pick = <T>(values: T[]) =>
      values[Math.floor(random() * values.length)];
    // Each question the part's rules and v1's conditions read, with the
    // option or value they compare it to, so a rare one a condition names
    // (one country of about 200, or "other" typed) is drawn (#316).
    let named: unknown[][] = [];
    const readsOf = (node: unknown): unknown[][] => {
      if (Array.isArray(node)) return node.flatMap(readsOf);
      if (!node || typeof node !== "object") return [];
      const { op, question, option, left, right } = node as Loose;
      const answered = (left as { answer?: string } | undefined)?.answer;
      return [
        ...(op === "selected" ? [[question, option]] : []),
        ...(op === "eq" && answered ? [[answered, right]] : []),
        ...Object.values(node).flatMap(readsOf),
      ];
    };
    const reads = (q: v2.Question) => [
      ...new Set(named.flatMap(([id, what]) => (id === q.id ? [what] : []))),
    ];
    const answer = (q: v2.Question): unknown => {
      // A fieldArray's inputs: none, blank, part blank, and full (#265).
      if ("repeat" in q && q.repeat)
        return pick([
          undefined,
          [],
          [""],
          ["", " "],
          ["x"],
          ["", "x"],
          Array<string>(q.repeat.max ?? 1).fill("x"),
        ]);
      switch (q.kind) {
        case "choice": {
          const values = q.options.map(({ value }) => value);
          if (q.config.selection === "multiple")
            return pick([undefined, values.filter(() => random() < 0.5)]);
          // Blank, any option, or one a rule reads, however long the list.
          const wanted = reads(q);
          const read = q.options
            .filter(
              ({ id, value }) => wanted.includes(id) || wanted.includes(value),
            )
            .map(({ value }) => value);
          return pick([
            undefined,
            ...(values.length === 1 ? [""] : []),
            pick(values),
            ...(read.length ? [pick(read)] : []),
          ]);
        }
        case "boolean":
          return pick([undefined, true, false]);
        case "number":
          return pick([undefined, "", "0", "1", "2", "1.0", "01"]);
        case "date":
          return pick([undefined, ...DATES]);
        case "time":
          return pick([undefined, "09:00"]);
        case "text":
        case "long-text":
        case "email":
        case "phone":
        case "address-lookup":
          return pick([
            undefined,
            "",
            "x",
            ...reads(q).filter((value) => typeof value === "string"),
          ]);
        default:
          return undefined;
      }
    };
    const differences: string[] = [];
    const counts = {
      parts: 0,
      runs: 0,
      rules: 0,
      entries: 0,
      texts: 0,
      limits: 0,
    };
    // The targets of each `show-*` rule and each v1 reveal, and each
    // `${formId} ${id} ${shown}` judged: a question's on a shown page, so
    // its own rule decides (#316).
    const showTargets: string[] = [];
    const judged = new Set<string>();
    try {
      for (const part of recipes.map(convertibleSteps)) {
        if (part.steps.length < 2) continue;
        const { definition, ids, renames } = convertRecipe(part);
        const hydrated = hydrateForm(part);
        const idOf = (stepId: string, fieldId: string) =>
          ids.find((e) => e.stepId === stepId && e.fieldId === fieldId)?.id ??
          fieldId;
        // v1's own conditions, each with the page and the v2 id it sits on,
        // so a rule the converter drops is still drawn and judged (#316).
        const conditions: (Loose & { stepId: string; target: string })[] =
          hydrated.steps.flatMap((step) => [
            ...(step.behaviours ?? []).map((b) => ({
              stepId: step.stepId,
              target: step.stepId,
              ...(b as Loose),
            })),
            ...step.elements.flatMap((field) =>
              ((field as { behaviours?: Behaviour[] }).behaviours ?? []).map(
                (b) => ({
                  stepId: step.stepId,
                  target: idOf(step.stepId, field.fieldId),
                  ...(b as Loose),
                }),
              ),
            ),
          ]);
        const conditional = conditions.filter(({ type }) =>
          ["stepConditionalOn", "fieldConditionalOn", "optionalIf"].includes(
            String(type),
          ),
        );
        // A part with no rules, unless it holds a block's children (#306),
        // renames a question or has a v1 condition (#316).
        if (
          !definition.logic &&
          !part.steps.some(({ elements }) =>
            elements.some(({ ref }) => ref.startsWith("blocks/")),
          ) &&
          !renames.some(({ what }) => what === "question") &&
          !conditional.length
        )
          continue;
        named = [
          ...readsOf(definition.logic),
          ...conditional.flatMap((c) =>
            ["equal", "notEqual", "in"].includes(String(c.operator))
              ? [c.value]
                  .flat()
                  .map((value) => [
                    idOf(
                      String(c.targetStepId ?? c.stepId),
                      String(c.targetFieldId),
                    ),
                    value,
                  ])
              : [],
          ),
        ];
        for (const { type, target } of conditional)
          if (type !== "optionalIf")
            showTargets.push(`${part.formId} ${target}`);
        for (const { id, actions } of definition.logic ?? [])
          if (id.startsWith("show-"))
            for (const action of actions)
              if (action.type === "setVisible")
                for (const target of action.targets)
                  showTargets.push(
                    `${part.formId} ${typeof target === "string" ? target : JSON.stringify(target)}`,
                  );
        counts.parts++;
        counts.rules += definition.logic?.length ?? 0;
        const placedForm = placeRefs(definition, REGISTRY_COMPONENTS_V2);
        const question = new Map(
          placedForm.steps.flatMap(({ elements }) =>
            elements.flatMap((e) =>
              e.type === "question" ? [[e.id, e] as const] : [],
            ),
          ),
        );
        const repeats = new Map(
          placedForm.steps.flatMap((page) =>
            page.role === "questions" && page.repeat
              ? [[page.id, page.repeat] as const]
              : [],
          ),
        );
        // A page's title, a question's label or hint, as each shows it.
        const shows = (value: unknown) =>
          typeof value === "string" ? value.replace(/\s+/g, " ").trim() : value;
        for (let run = 0; run < 200; run++) {
          counts.runs++;
          vi.setSystemTime(CLOCKS[run % CLOCKS.length]!);
          const v1: Record<string, unknown> = {};
          const raw: Record<string, unknown> = {};
          for (const step of hydrated.steps) {
            const entry = () => {
              const theirs: Loose = {};
              const ours: Loose = {};
              for (const field of step.elements) {
                const q = question.get(idOf(step.stepId, field.fieldId));
                if (!q) continue;
                const value = answer(q);
                if (value === undefined) continue;
                ours[field.fieldId] = value;
                // v1's browser stores a date as its boxes (parity.spec.ts).
                const [year, month, day] =
                  q.kind === "date" ? String(value).split("-") : [];
                theirs[field.fieldId] =
                  q.kind === "date" ? { day, month, year } : value;
              }
              return [theirs, ours] as const;
            };
            const repeat = repeats.get(step.stepId);
            if (!repeat) {
              [v1[step.stepId], raw[step.stepId]] = entry();
              continue;
            }
            // A repeat's entries: none sent, an empty list, one, two, its
            // max, and one more. A max past 10 is drawn as 10, which keeps
            // a 5000-entry repeat inside the test's time (#265).
            const max = Math.min(repeat.max ?? 3, 10);
            const count = pick([
              undefined,
              0,
              1,
              2,
              max,
              ...(max < 10 ? [max + 1] : []),
            ]);
            if (count === undefined) continue;
            const entries = Array.from({ length: count }, entry);
            v1[step.stepId] = entries.map(([theirs]) => theirs);
            raw[step.stepId] = entries.map(([, ours]) => ours);
          }
          const was = evaluateFormConditions(hydrated, v1 as never);
          const logic = evaluateLogic(placedForm, raw as never);
          const kept = evaluateSubmission(placedForm, raw as never, {
            today: dayIn(placedForm.timeZone, Date.now()),
          }).answers as Loose;
          const theirs: string[] = [];
          const ours: string[] = [];
          for (const step of hydrated.steps) {
            const page = step.stepId;
            const shown = was.activeStepIds.has(page);
            theirs.push(`${page} ${shown}`);
            ours.push(`${page} ${logic.visible[page]}`);
            judged.add(`${part.formId} ${page} ${shown}`);
            if (step.conditionalTitle) {
              theirs.push(
                `${page} title ${shows(resolveStepTitle(step, was.visibleValues))}`,
              );
              ours.push(`${page} title ${shows(logic.titles[page])}`);
              counts.texts++;
            }
            // A repeat's entries, each judged on its own; else the page as
            // the one entry. A hidden page keeps none.
            const bounds = repeats.get(page);
            const repeat = bounds !== undefined;
            const entries = repeat ? (logic.entries[page] ?? []) : [logic];
            const keptOf = (i: number) =>
              ((repeat
                ? (kept[page] as Loose[] | undefined)?.[i]
                : kept[page]) ?? {}) as Loose;
            if (repeat) {
              const length = (list: unknown) =>
                Array.isArray(list) ? list.length : 0;
              theirs.push(`${page} entries ${length(was.visibleValues[page])}`);
              ours.push(`${page} entries ${length(kept[page])}`);
              counts.entries += entries.length;
              // v1's API checks min on a shown page whose key was sent, and
              // max past min(max, 500) on any page; v2 checks both on a
              // shown page (evaluate-submission.ts).
              const sent = raw[page];
              if (shown && Array.isArray(sent)) {
                const n = sent.length;
                theirs.push(
                  `${page} count ${n < bounds.min ? "below-min" : n > Math.min(bounds.max ?? Infinity, 500) ? "above-max" : "ok"}`,
                );
                ours.push(`${page} count ${logic.counts[page] ?? "ok"}`);
                if (logic.counts[page]) counts.limits++;
              }
            }
            entries.forEach((state, i) => {
              const hidden = was.hiddenFieldsByInstance.get(page)?.[i];
              const optional = was.optionalFieldsByInstance.get(page)?.[i];
              const values = (
                repeat
                  ? (was.visibleValues[page] as Loose[] | undefined)?.[i]
                  : was.visibleValues[page]
              ) as Loose | undefined;
              for (const field of step.elements) {
                const id = idOf(page, field.fieldId);
                const at = `${page}${repeat ? `#${i}` : ""}.${field.fieldId}`;
                const show = shown && !hidden?.has(field.fieldId);
                theirs.push(`${at} ${show}`);
                ours.push(`${at} ${logic.visible[page] && state.visible[id]}`);
                if (shown) judged.add(`${part.formId} ${id} ${show}`);
                const q = question.get(id);
                // A content element's later paragraphs, blocks `${id}-2`, …
                // (content.ts), show with it (#316).
                for (let n = 2; !q && `${id}-${n}` in state.visible; n++) {
                  const block = `${id}-${n}`;
                  theirs.push(`${at}-${n} ${show}`);
                  ours.push(
                    `${at}-${n} ${logic.visible[page] && state.visible[block]}`,
                  );
                  if (shown) judged.add(`${part.formId} ${block} ${show}`);
                }
                if (!q) continue;
                if (show) {
                  theirs.push(
                    `${at} required ${field.validations?.required?.value === true && !optional?.has(field.fieldId)}`,
                  );
                  ours.push(`${at} required ${state.required[id]}`);
                  if ("conditionalLabel" in field && field.conditionalLabel) {
                    theirs.push(
                      `${at} label ${shows(resolveFieldLabel(field, was.visibleValues))}`,
                    );
                    ours.push(`${at} label ${shows(state.labels[id])}`);
                    counts.texts++;
                  }
                  if ("conditionalHint" in field && field.conditionalHint) {
                    theirs.push(
                      `${at} hint ${shows(resolveFieldHint(field, was.visibleValues))}`,
                    );
                    ours.push(`${at} hint ${shows(state.hints[id])}`);
                    counts.texts++;
                  }
                }
                // A hidden answer is dropped, as is an empty one ("", no
                // box ticked, or a fieldArray's blank inputs). Of a
                // fieldArray's inputs, v2 keeps only those not blank (#106).
                const value = values?.[field.fieldId];
                const many = "repeat" in q && q.repeat !== undefined;
                theirs.push(
                  `${at} kept ${isSubmittableValue(value) && (!many || JSON.stringify((value as string[]).filter((item) => item.trim())))}`,
                );
                ours.push(
                  `${at} kept ${field.fieldId in keptOf(i) && (!many || JSON.stringify(keptOf(i)[field.fieldId]))}`,
                );
              }
            });
          }
          const diff = theirs.filter((line, i) => line !== ours[i]);
          if (diff.length)
            differences.push(
              `${part.formId} ${JSON.stringify(raw)}: ${diff.join(", ")} != ${ours.filter((line, i) => line !== theirs[i]).join(", ")}`,
            );
        }
      }
    } finally {
      vi.useRealTimers();
    }
    expect(differences.slice(0, 5)).toEqual([]);
    // Each `show-*` rule's target is judged shown and hidden (#316), but
    // for these, which can't be.
    const SAME_AS_PAGE =
      "shows on the answer that shows its page, so never hidden on it";
    const NEVER_JUDGED: Record<string, string> = {
      "post-office-redirection-individual minor-first-name hidden":
        SAME_AS_PAGE,
      "post-office-redirection-individual minor-middle-name hidden":
        SAME_AS_PAGE,
      "post-office-redirection-individual minor-last-name hidden": SAME_AS_PAGE,
      "post-office-redirection-individual minor-id-number hidden": SAME_AS_PAGE,
      "post-office-redirection-individual adult-first-name hidden":
        SAME_AS_PAGE,
      "post-office-redirection-individual adult-middle-name hidden":
        SAME_AS_PAGE,
      "post-office-redirection-individual adult-last-name hidden": SAME_AS_PAGE,
      "post-office-redirection-individual adult-id-number hidden": SAME_AS_PAGE,
    };
    expect(
      [...new Set(showTargets)].flatMap((target) =>
        [true, false]
          .filter((shown) => !judged.has(`${target} ${shown}`))
          .map((shown) => `${target} ${shown ? "shown" : "hidden"}`),
      ),
    ).toEqual(Object.keys(NEVER_JUDGED));
    // The pages that now join national-id-application's,
    // project-dawn-application's, ydp-performing-arts-registration-2025-2026's
    // and youth-cultural-training-registration-2025's parts draw answers too,
    // which moves every later part's draws (#307).
    // Year rules on a number (#309): youthadvance's two pages join its part,
    // with 5 rules, and temp teacher's qualifications page joins its part.
    // nhc-rental-application's part gains its income page, the pages that
    // read it, its other occupants' repeat and its uploads, with their
    // rules, conditional labels and hints, and entries, which moves every
    // later part's draws too (#311): rules 412 to 436 (its 24), texts 1898
    // to 2422, entries 15665 to 15985 and limits 1247 to 1254.
    // apply-for-lodging-barracks-licence's part gains its room-sizes repeat,
    // with its 2 rules showing the metres and the feet, and its entries,
    // which moves every later part's draws (#310): rules 438, entries 17035,
    // texts 2420 and limits 1246.
    // The two summer-camp parts gain their declaration page, with no rules
    // (#294). Its two questions draw answers, which moves every later
    // part's draws: entries 17035 to 17015, texts 2420 to 2416 and limits
    // 1246 to 1255.
    // Draws favour the options and values rules read, and a blank choice,
    // and the four parts with no rules or block that rename a question join
    // (#316): bssee-form-b-defer-examination, duties-performed-exam-claim,
    // non-nationals-secondary-entry and post-office-redirection-deceased.
    // Parts 55 to 59, runs 11000 to 11800, entries 17015 to 19126, texts
    // 2416 to 2447 and limits 1255 to 1496.
    expect(counts).toEqual({
      parts: 59,
      rules: 438,
      runs: 11800,
      entries: 19126,
      texts: 2447,
      limits: 1496,
    });
  }, 120_000);

  // v1 and v2 on each confirmation page with passages (#284): the blocks a
  // citizen sees, as remark-gfm reads v1's filled markdown, and v2's shown
  // blocks with each calculated value filled in. The questions the passages
  // read, and those their showing or their page's reads, go unanswered and
  // through each option, in every combination. A made-up form adds variants
  // that match together, on a page that can hide.
  it("shows the confirmation passages v1 does", () => {
    const radio = (fieldId: string, ...values: string[]) => ({
      ref: "components/generic-radio",
      overrides: {
        fieldId,
        label: fieldId,
        options: values.map((value) => ({ label: value, value })),
        validations: { required: { value: false } },
      },
    });
    const overlapping = {
      formId: "overlapping-passages",
      title: "Overlapping passages",
      steps: [
        {
          stepId: "gate",
          title: "Gate",
          elements: [
            radio("gate", "yes", "no"),
            {
              ref: "components/generic-text",
              overrides: {
                fieldId: "note",
                label: "Note",
                validations: { required: { value: false } },
              },
            },
          ],
        },
        {
          stepId: "kind",
          title: "Kind",
          behaviours: [
            {
              type: "stepConditionalOn",
              targetStepId: "gate",
              targetFieldId: "gate",
              operator: "equal",
              value: "yes",
            },
          ],
          elements: [radio("kind", "a", "b", "c")],
        },
        {
          ...CONFIRMATION,
          markdownContent: "Sent.\n\n{kind}",
          conditionalMarkdown: [
            {
              token: "kind",
              default: "None.",
              variants: [
                {
                  targetFieldId: "kind",
                  operator: "in",
                  value: ["a", "b"],
                  content: "A or B.",
                },
                {
                  targetFieldId: "kind",
                  operator: "equal",
                  value: "b",
                  content: "B.",
                },
                {
                  targetFieldId: "note",
                  operator: "exists",
                  content: "Noted.",
                },
              ],
            },
          ],
        },
      ],
    } as unknown as ServiceContractRecipe;
    const parser = unified().use(remarkParse).use(remarkGfm);
    const differences: string[] = [];
    const counts = { forms: 0, sets: 0, texts: 0 };
    for (const recipe of [...recipes, overlapping]) {
      const page = recipe.steps.at(-1)!;
      if (!page.conditionalMarkdown) continue;
      // The recipe, or the steps of it that convert, with this page.
      const kept = convertibleSteps(recipe);
      const part =
        kept === recipe
          ? recipe
          : { ...kept, steps: [...kept.steps.slice(0, -1), page] };
      const { definition, ids } = convertRecipe(part);
      counts.forms++;
      const placedForm = placeRefs(definition, REGISTRY_COMPONENTS_V2);
      const hydrated = hydrateForm(part);
      const step = hydrated.steps.at(-1)!;
      const fields = hydrated.steps.flatMap(({ stepId, elements }) =>
        elements.map((field) => ({ stepId, field })),
      );
      const read = new Set(
        page.conditionalMarkdown.flatMap(({ variants }) =>
          variants.map(({ targetFieldId }) => targetFieldId),
        ),
      );
      for (const fieldId of read) {
        const { stepId, field } = fields.find(
          ({ field }) => field.fieldId === fieldId,
        )!;
        for (const behaviour of [
          ...(field.behaviours ?? []),
          ...(recipe.steps.find((s) => s.stepId === stepId)!.behaviours ?? []),
        ])
          if ("targetFieldId" in behaviour) read.add(behaviour.targetFieldId);
      }
      const questions = placedForm.steps.flatMap(({ elements }) => elements);
      const answers = [...read].map((fieldId) => {
        const { stepId } = fields.find(
          ({ field }) => field.fieldId === fieldId,
        )!;
        const id =
          ids.find((e) => e.stepId === stepId && e.fieldId === fieldId)?.id ??
          fieldId;
        const q = questions.find((e) => e.id === id) as v2.Question;
        const values =
          q.kind === "choice" ? q.options.map(({ value }) => value) : ["", "x"];
        return [undefined, ...values].map((value) => ({
          stepId,
          fieldId,
          value,
        }));
      });
      const sets = answers.reduce<(typeof answers)[number][]>(
        (all, options) => all.flatMap((set) => options.map((o) => [...set, o])),
        [[]],
      );
      const texts = new Set<string>();
      for (const set of sets) {
        counts.sets++;
        const values: Record<string, Loose> = {};
        for (const { stepId, fieldId, value } of set)
          if (value !== undefined) (values[stepId] ??= {})[fieldId] = value;
        const markdown = resolveConditionalMarkdown(
          step,
          evaluateFormConditions(hydrated, values as never).visibleValues,
        )!;
        texts.add(markdown);
        const logic = evaluateLogic(placedForm, values as never);
        const theirs = JSON.stringify(
          parser.parse(markdown).children.map(remarkBlock),
        );
        const ours = JSON.stringify(
          placedForm.steps
            .at(-1)!
            .elements.filter(({ id }) => logic.visible[id])
            .map((block) =>
              ourBlock(
                JSON.parse(
                  JSON.stringify(block).replace(
                    /\{"value":"([^"]+)"\}/g,
                    (_, id: string) => JSON.stringify(String(logic.values[id])),
                  ),
                ),
              ),
            ),
        );
        if (theirs !== ours)
          differences.push(
            `${recipe.formId} ${JSON.stringify(values)}\n${theirs}\n${ours}`,
          );
      }
      counts.texts += texts.size;
    }
    expect(differences).toEqual([]);
    // The temporary restaurant permit's 27 sets show its 4 combinations of
    // passages; nhc-rental-application's 3 show its 3 application types; the
    // made-up form's 36 show 3 of its 4 passages, as "A or B." matches
    // before "B." can.
    expect(counts).toEqual({ forms: 3, sets: 66, texts: 10 });
  });

  // v1 and v2 on each rule bounded by another answer or a date's age or
  // lead time (#266), in each converted part: the messages each shows for
  // the rule's question. Answers sit at and around each bound, at month
  // ends and on Feb 29, or are blank or absent, on three days, each at
  // another clock in America/Barbados. A choice on the page is answered with its
  // first option, which shows term-leave-application's dates.
  it("judges each rule bounded by another answer as v1 does", () => {
    const shift = (iso: string, days: number, years = 0, months = 0) => {
      const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
      // A month's last day where it has no such day, as both clamp.
      const last = new Date(Date.UTC(y + years, m + months, 0)).getUTCDate();
      const date = new Date(
        Date.UTC(y + years, m - 1 + months, Math.min(d, last)),
      );
      date.setUTCDate(date.getUTCDate() + days);
      return date.toISOString().slice(0, 10);
    };
    const around = (iso: string, years = 0, months = 0) =>
      [-1, 0, 1].map((days) => shift(iso, days, years, months));
    const CLOCKS = [
      ["2026-10-04", "00:00:01"],
      ["2028-02-29", "12:00:00"],
      ["2026-08-31", "23:59:59"],
    ] as const;
    const BOUNDS = ["2024-02-29", "2026-01-31", "2026-08-31", "2026-12-31"];
    // v1's browser holds a date as its boxes, a blank one as blank boxes.
    const boxes = (value: string) => {
      const [year = "", month = "", day = ""] = value ? value.split("-") : [];
      return { day, month, year };
    };
    const differences: string[] = [];
    const counts = { runs: 0, failed: 0, blank: 0 };
    const judged: string[] = [];
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const part of recipes.map(convertibleSteps)) {
        if (part.steps.length < 2) continue;
        const { definition, ids } = convertRecipe(part);
        const placedForm = placeRefs(definition, REGISTRY_COMPONENTS_V2);
        const questions = new Map(
          placedForm.steps.flatMap(({ elements }) =>
            elements.flatMap((e) =>
              e.type === "question" ? [[e.id, e] as const] : [],
            ),
          ),
        );
        const hydrated = hydrateForm(part);
        const idOf = (stepId: string, fieldId: string) =>
          ids.find((e) => e.stepId === stepId && e.fieldId === fieldId)?.id ??
          fieldId;
        for (const step of hydrated.steps)
          for (const field of step.elements) {
            const rules = Object.values(field.validations ?? {});
            const reference = rules.find(
              (c) => c?.referenceFieldId,
            )?.referenceFieldId;
            // A year a year bounds is the typed-years test's (#287).
            if (field.htmlType !== "date") continue;
            if (!reference && !rules.some((c) => c?.transform)) continue;
            const page = step.stepId;
            judged.push(`${part.formId} ${page}.${field.fieldId}`);
            const q = questions.get(idOf(page, field.fieldId))!;
            const key = v2.effectiveKey(q);
            const fixed: Loose = {};
            for (const other of step.elements) {
              const o = questions.get(idOf(page, other.fieldId));
              if (o?.kind === "choice")
                fixed[other.fieldId] =
                  o.config.selection === "multiple"
                    ? [o.options[0]!.value]
                    : o.options[0]!.value;
            }
            for (const [today, clock] of CLOCKS) {
              vi.setSystemTime(new Date(`${today}T${clock}-04:00`));
              const bounds = reference ? [...BOUNDS, today] : [today];
              const own = new Set<string | undefined>([undefined, ""]);
              for (const bound of bounds) {
                for (const date of around(bound)) own.add(date);
                for (const c of rules) {
                  if (c?.offsetMonths)
                    for (const date of around(bound, 0, c.offsetMonths))
                      own.add(date);
                  if (c?.transform === "yearsSince")
                    for (const years of [-1, 0, 1])
                      for (const date of around(
                        bound,
                        -Number(c.value) + years,
                      ))
                        own.add(date);
                }
              }
              const theirs = reference
                ? [undefined, "", ...bounds.flatMap((b) => around(b))]
                : [undefined];
              for (const bound of theirs)
                for (const value of own) {
                  counts.runs++;
                  const ours: Loose = { ...fixed };
                  const v1Step: Loose = { ...fixed };
                  for (const [id, answer] of [
                    [field.fieldId, value],
                    [reference, bound],
                  ] as const)
                    if (id && answer !== undefined) {
                      ours[id] = answer;
                      v1Step[id] = boxes(answer);
                    }
                  const v1 = { [page]: v1Step };
                  const shown =
                    !field.behaviours?.length ||
                    !evaluateFormConditions(hydrated, v1 as never)
                      .hiddenFieldsByInstance.get(page)?.[0]
                      ?.has(field.fieldId);
                  const was = shown
                    ? validateField(field, v1Step[field.fieldId], v1, v1Step)
                    : [];
                  const errors = evaluateSubmission(
                    placedForm,
                    { [page]: ours },
                    { today: dayIn(placedForm.timeZone, Date.now()) },
                  ).errors[page] as Record<string, string[]> | undefined;
                  const is = errors?.[key] ?? [];
                  if (was.length) counts.failed++;
                  if (JSON.stringify(was) === JSON.stringify(is)) continue;
                  // A blank answer to the required question a rule reads:
                  // v1 compares it, and shows the rule's message or its
                  // sentence ending in junk, where v2 skips the rule and
                  // shows the next failure, if any. The reference shows
                  // its required message, so the page fails either way
                  // (validation.ts note 3).
                  if (bound === "") {
                    counts.blank++;
                    continue;
                  }
                  differences.push(
                    `${part.formId} ${page}.${field.fieldId} at ${today}T${clock} ${JSON.stringify(ours)}: v1 ${JSON.stringify(was)}, v2 ${JSON.stringify(is)}`,
                  );
                }
            }
          }
      }
    } finally {
      vi.useRealTimers();
    }
    expect(differences.slice(0, 5)).toEqual([]);
    expect(judged).toEqual([
      "apply-for-national-summer-camp-programme child-age-check.child-date-of-birth",
      "apply-for-temporary-restaurant-permit event-details.event-from",
      "apply-for-temporary-restaurant-permit event-details.event-to",
      "duties-performed-exam-claim applicant-info.claim-period-to",
      "jobstart-plus-programme applicant-details.applicant-dob",
      "mohlm-application-use-state-land how-do-you-want-to-use-the-land.end-date",
      "post-office-redirection-business new-address.redirection-end-date",
      "post-office-redirection-deceased new-address.redirection-end-date",
      "post-office-redirection-individual new-address.new-redirection-end-date",
      "request-an-environmental-health-officer event-details.event-from",
      "request-an-environmental-health-officer event-details.event-to",
      "term-leave-application leave-details.leave-end-date",
      "term-leave-application leave-details.previous-leave-end-date",
    ]);
    expect(counts).toEqual({ runs: 9654, failed: 6951, blank: 495 });
  });

  // No converted recipe bounds a number by another answer, so a made-up one:
  // a required b, and an optional a and a required c with each bound on b,
  // typed in each way, blank, whitespace or absent.
  it("judges a number bounded by another answer as v1 does", () => {
    const rules = Object.fromEntries(
      ["min", "max", "gt", "lt"].map((type) => [
        type,
        { referenceFieldId: "b", error: type },
      ]),
    );
    const number = (fieldId: string, validations: object = {}) => ({
      ref: "components/generic-number",
      overrides: { fieldId, label: fieldId, validations },
    });
    const recipe = {
      formId: "bounds",
      title: "Bounds",
      steps: [
        {
          stepId: "page",
          title: "Page",
          elements: [
            number("b"),
            number("a", { required: { value: false }, ...rules }),
            number("c", rules),
          ],
        },
        CONFIRMATION,
      ],
    } as unknown as ServiceContractRecipe;
    const placedForm = placeRefs(
      convertRecipe(recipe).definition,
      REGISTRY_COMPONENTS_V2,
    );
    const fields = hydrateForm(recipe).steps[0]!.elements;
    const TYPED = [
      undefined,
      "",
      " ",
      "4",
      "5",
      "5.0",
      "5.50",
      "01",
      " 5",
      "6",
    ];
    const differences: string[] = [];
    const counts = { runs: 0, failed: 0, blank: 0, whitespace: 0 };
    for (const b of TYPED)
      for (const typed of TYPED) {
        const page: Loose = { b, a: typed, c: typed };
        for (const key of Object.keys(page))
          if (page[key] === undefined) delete page[key];
        const errors = (evaluateSubmission(
          placedForm,
          { page },
          { today: "2026-10-04" },
        ).errors.page ?? {}) as Record<string, string[]>;
        for (const id of ["a", "c"]) {
          counts.runs++;
          const field = fields.find((f) => f.fieldId === id)!;
          const was = validateField(field, page[id], { page }, page);
          const is = errors[id] ?? [];
          if (was.length) counts.failed++;
          if (JSON.stringify(was) === JSON.stringify(is)) continue;
          // v1 compares a blank b as 0, where v2 skips the rules; b shows
          // its required message, so the page fails either way (note 3).
          if (b !== undefined && b.trim() === "") counts.blank++;
          // v1 runs an optional question's rules on whitespace, as 0; v2
          // reads it as unanswered (B5), as for a literal bound.
          else if (id === "a" && typed === " ") counts.whitespace++;
          else
            differences.push(
              `${id} ${JSON.stringify(page)}: v1 ${JSON.stringify(was)}, v2 ${JSON.stringify(is)}`,
            );
        }
      }
    expect(differences).toEqual([]);
    expect(counts).toEqual({
      runs: 200,
      failed: 165,
      blank: 30,
      whitespace: 7,
    });
  });

  // 4-digit years (#287): jobstart-plus-programme's text years and
  // temp-teacher-application-barbados's number years, typed in each way,
  // and the year a rule reads typed in each way. Only the differences
  // decided are allowed. On a repeating page (#298) the answers are the
  // middle of three entries, between entries whose years would change the
  // verdict if the rule read them. v1 runs as the API runs it, and also as
  // the browser does, which reads the last entry's start year when this
  // entry's was never typed (owner-accepted v2 fix, #298). Year rules on a
  // number (#309) too: apply-to-the-barbados-youthadvance-corps's five
  // minYear and maxYear years and temp teacher's qualification-year, with
  // v1's clock on the day v2 is given.
  it("judges each 4-digit year typed as v1 does", () => {
    const YEARS = ["^[0-9]{4}$", "^\\d{4}$"];
    const yearRules = ({ htmlType, validations }: Primitive) =>
      htmlType === "number" && !!(validations?.minYear || validations?.maxYear);
    const isYear = (f: Primitive) =>
      YEARS.includes(f.validations?.pattern?.value as string) || yearRules(f);
    // minYear 1990's edge, and the current year's.
    const EDGES = ["1989", "1990", "2026", "2027"];
    const TYPED = [
      ...[undefined, "", " ", "2015", " 2015 ", "1000", "9999", "999"],
      ...["10000", "0", "-2015", "2015.5", "12.5", "99999.5"],
      ...["0999", "0000", "02015", "2008.0", "2008.00"],
      ...["abc", "2015a", "1e3", "+2015", ".5", "2,015"],
    ];
    const BOUNDS = [undefined, "", " ", "2014", "2015", "2016", "999"];
    const BOUND_TYPED = [
      ...new Set([...BOUNDS, "0999", "02015", "2015.0", "abc", ...TYPED]),
    ];
    const NUMBER = /^-?\d+(\.\d+)?$/;
    // A number typed in a longer form than its shortest: v1's pattern tests
    // the text, and v2's rules the number (owner decision (a) on #287).
    const longer = (typed?: string) =>
      typed !== undefined &&
      NUMBER.test(typed.trim()) &&
      String(Number(typed)) !== typed.trim();
    const shortest = (typed?: string) =>
      longer(typed) ? String(Number(typed)) : typed;
    const unreadable = (typed?: string) =>
      !!typed?.trim() && !NUMBER.test(typed.trim());
    const WHOLE_NUMBER = "Enter a whole number, like 9";
    const once = (messages: string[]) => [...new Set(messages)];
    const same = (a: string[], b: string[]) =>
      JSON.stringify(a) === JSON.stringify(b);
    const optional = ({ validations }: { validations?: Loose }) =>
      (validations?.required as { value?: boolean } | undefined)?.value ===
      false;
    const differences: string[] = [];
    const typings = {
      longer: new Set<string>(),
      unreadable: new Set<string>(),
      unreadYear: new Set<string>(),
    };
    const counts = {
      runs: 0,
      failed: 0,
      longer: 0,
      unreadable: 0,
      unreadableBound: 0,
      blank: 0,
      blankOptional: 0,
      otherEntry: 0,
      spaces: 0,
      padded: 0,
      twice: 0,
      unreadYear: 0,
    };
    const judged: string[] = [];
    // v1 reads currentYear from the clock (rules/date.ts).
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-04T12:00:00-04:00"));
    onTestFinished(() => void vi.useRealTimers());
    for (const part of recipes.map(convertibleSteps)) {
      if (part.steps.length < 2) continue;
      const { definition, ids } = convertRecipe(part);
      const placedForm = placeRefs(definition, REGISTRY_COMPONENTS_V2);
      for (const step of hydrateForm(part).steps)
        for (const field of step.elements) {
          const { pattern, ...rules } = field.validations ?? {};
          if (!isYear(field)) continue;
          const page = step.stepId;
          // The entries round the one judged: each year on the page, a
          // later one where it reads another.
          const repeats = step.behaviours?.some(
            ({ type }) => type === "repeatable",
          );
          const entry = (start: string, end: string) =>
            Object.fromEntries(
              step.elements.flatMap((f) =>
                isYear(f)
                  ? [
                      [
                        f.fieldId,
                        Object.values(f.validations!).some(
                          (c) => c?.referenceFieldId,
                        )
                          ? end
                          : start,
                      ],
                    ]
                  : [],
              ),
            );
          const [before, after] = [
            entry("1990", "1991"),
            entry("2020", "2021"),
          ];
          const all = (given: Loose) =>
            repeats ? [before, given, after] : given;
          judged.push(`${part.formId} ${page}.${field.fieldId}`);
          const id = ids.find(
            (e) => e.stepId === page && e.fieldId === field.fieldId,
          )!.key;
          const reference = Object.values(rules).find(
            (c) => c?.referenceFieldId,
          )?.referenceFieldId;
          const boundField = step.elements.find((f) => f.fieldId === reference);
          const boundKey = ids.find(
            (e) => e.stepId === page && e.fieldId === reference,
          )?.key;
          // The message of the `gt` reading a year typed as `read`.
          const gt = (read: unknown) =>
            (rules.gt as { error?: string } | undefined)?.error ??
            `Must be greater than ${read}`;
          // The answers conditions show the year and its page on
          // (youthadvance's secondary-school-end-year and qualifications).
          const pageShown = Object.fromEntries(
            (step.behaviours ?? []).flatMap((b) =>
              b.type === "stepConditionalOn" && "value" in b
                ? [[b.targetStepId, { [b.targetFieldId]: b.value }]]
                : [],
            ),
          );
          const shown = Object.fromEntries(
            (field.behaviours ?? []).flatMap((b) =>
              b.type === "fieldConditionalOn" && "value" in b
                ? [[b.targetFieldId, b.value]]
                : [],
            ),
          );
          for (const bound of reference ? BOUND_TYPED : [undefined])
            for (const typed of [...TYPED, ...EDGES]) {
              counts.runs++;
              const answers: Loose = { ...shown };
              if (typed !== undefined) answers[field.fieldId] = typed;
              if (bound !== undefined) answers[reference!] = bound;
              // As the API runs it: a repeat's entries as a list, and the
              // entry's answers as the step's.
              const v1 = (given: Loose, id: string, at = field) =>
                validateField(at, given[id], { [page]: all(given) }, given);
              const asTyped = v1(answers, field.fieldId);
              // Decision (a): v2 judges a longer form as v1 judges its
              // shortest, so v1 is run on the shortest forms.
              const read = longer(typed) || longer(bound);
              const short: Loose = Object.fromEntries(
                Object.entries(answers).map(([k, v]) => [
                  k,
                  shortest(v as string),
                ]),
              );
              const was = read ? v1(short, field.fieldId) : asTyped;
              const judgedPage = evaluateSubmission(
                placedForm,
                { ...pageShown, [page]: all(answers) },
                { today: "2026-10-04" },
              ).errors[page] as
                | (Record<string, string[]> & {
                    instances?: Record<string, string[]>[];
                  })
                | undefined;
              const errors = repeats ? judgedPage?.instances?.[1] : judgedPage;
              const is = errors?.[id] ?? [];
              // The entries round it pass.
              if (
                repeats &&
                (judgedPage?.instances?.[0]?.[id] ||
                  judgedPage?.instances?.[2]?.[id])
              )
                differences.push(
                  `${part.formId} ${page}.${field.fieldId} ${JSON.stringify(answers)}: another entry fails`,
                );
              if (asTyped.length) counts.failed++;
              // As the browser runs it: each entry its own step
              // (`post-secondary`, `post-secondary~1`, …), the field judged
              // as the form holds it, and a year never typed with no key.
              if (repeats) {
                const held: Loose = {
                  ...answers,
                  [field.fieldId]: valueIsEmpty(typed ?? "")
                    ? field.htmlType === "number"
                      ? undefined
                      : ""
                    : typed,
                };
                const steps = Object.fromEntries(
                  [before, held, after].map((e, i) => [
                    i ? `${page}~${i}` : page,
                    e,
                  ]),
                );
                const browser = validateField(
                  field,
                  held[field.fieldId],
                  steps,
                  held,
                );
                if (!same(browser, asTyped)) {
                  // A start year never typed: v1's browser reads the last
                  // entry's, where v1's API and v2 skip the rule. The owner
                  // accepted v2's fix (#298).
                  const extra = gt(after[reference!]);
                  if (
                    bound === undefined &&
                    browser.length === asTyped.length + 1 &&
                    asTyped.every((m) => browser.includes(m)) &&
                    browser.includes(extra) &&
                    !is.includes(extra)
                  )
                    counts.otherEntry++;
                  else
                    differences.push(
                      `${part.formId} ${page}.${field.fieldId} ${JSON.stringify(answers)}: browser ${JSON.stringify(browser)}, API ${JSON.stringify(asTyped)}`,
                    );
                }
              }
              // A year with minYear or maxYear: v1's toYear reads "0999" as
              // 999, as v2 does.
              if (same(was, is) || same(asTyped, is)) {
                if (read && !same(asTyped, is)) {
                  counts.longer++;
                  typings.longer.add((longer(typed) ? typed : bound)!);
                }
                continue;
              }
              // The rule on the year read is skipped: one message fewer,
              // and the year read fails in both.
              const fewer =
                !!boundField &&
                was.length === once(is).length + 1 &&
                once(is).every((m) => was.includes(m));
              const skipped =
                fewer &&
                v1(short, reference!, boundField!).length > 0 &&
                (errors?.[boundKey!]?.length ?? 0) > 0;
              // v1 is run on the shortest form (decision (a)). Its toYear
              // reads 4 digits or a date, and fails each of minYear and
              // maxYear the field has on any other number. v2 drops exactly
              // one of their messages, and the bound's when it skips a year
              // read that is blank or isn't a number, as in the buckets below.
              const unreadYear = () => {
                if (
                  !yearRules(field) ||
                  /^\s*\d{4}\s*$/.test(shortest(typed) ?? "")
                )
                  return false;
                const dropped = was.filter((m) => !is.includes(m));
                const year = [rules.minYear?.error, rules.maxYear?.error];
                const boundMessage = Object.values(rules).find(
                  (c) => c?.referenceFieldId,
                )?.error;
                const boundSkipped =
                  !!boundField &&
                  (unreadable(bound) || bound?.trim() === "") &&
                  v1(short, reference!, boundField).length > 0 &&
                  (errors?.[boundKey!]?.length ?? 0) > 0;
                return (
                  same(
                    once(is),
                    was.filter((m) => !dropped.includes(m)),
                  ) &&
                  dropped.filter((m) => year.includes(m)).length === 1 &&
                  dropped.every(
                    (m) =>
                      year.includes(m) || (m === boundMessage && boundSkipped),
                  )
                );
              };
              if (same(once(is), was)) {
                // A rule that became several shows its message once for
                // each that fails (#160's parity run).
                counts.twice++;
              } else if (unreadable(typed) && same(is, [WHOLE_NUMBER])) {
                // Text that isn't a number: one message, in the wording the
                // owner chose on #112.
                counts.unreadable++;
                typings.unreadable.add(typed!);
              } else if (unreadYear()) {
                // A year v1's toYear can't read: v1 fails each of its minYear
                // and maxYear, and v2 only the rules the number breaks, so
                // maxYear's "cannot be in the future" goes (or, on 10000,
                // minYear's). Owner decisions on #116 (10 Dec) and on #309
                // (12 Dec), validation.ts note 2.
                counts.unreadYear++;
                typings.unreadYear.add(typed!);
              } else if (unreadable(bound) && skipped) {
                // A year read that isn't a number: v1 compares it as NaN,
                // and v2 skips the rule, as the year read shows its own
                // error (owner decision on #287).
                counts.unreadableBound++;
              } else if (bound?.trim() === "" && skipped) {
                // A blank year read: v1 compares it as 0, and v2 skips the
                // rule; the year read shows its required message
                // (validation.ts note 3).
                counts.blank++;
              } else if (
                bound?.trim() === "" &&
                fewer &&
                is.length > 0 &&
                same(
                  was.filter((m) => !is.includes(m)),
                  [gt(bound)],
                ) &&
                optional(boundField!)
              ) {
                // A blank optional year read (jobstart-plus-programme's
                // post-sec-start-year-1, #298): v1 compares it as 0, which
                // only a year failing its own rules fails, and v2 skips the
                // rule (owner decision 3 on #287).
                counts.blankOptional++;
              } else if (
                typed?.trim() === "" &&
                typed !== "" &&
                is.length === 0 &&
                optional(field)
              ) {
                // Only spaces in an optional year: v2 reads them as no
                // answer, where v1 runs the year's rules (parse-answer.ts,
                // #106).
                counts.spaces++;
              } else if (
                bound !== undefined &&
                bound !== bound.trim() &&
                same(
                  once(is),
                  was.map((m) => m.replace(bound, bound.trim())),
                )
              ) {
                // A year read with spaces round it: v1's sentence shows them,
                // and v2 the number; HTML shows both alike.
                counts.padded++;
              } else
                differences.push(
                  `${part.formId} ${page}.${field.fieldId} ${JSON.stringify(answers)}: v1 ${JSON.stringify(was)}, v2 ${JSON.stringify(is)}`,
                );
            }
        }
    }
    expect(differences.slice(0, 5)).toEqual([]);
    expect(judged).toEqual([
      "apply-to-the-barbados-youthadvance-corps your-education.primary-school-start-year",
      "apply-to-the-barbados-youthadvance-corps your-education.primary-school-end-year",
      "apply-to-the-barbados-youthadvance-corps your-education.secondary-school-start-year",
      "apply-to-the-barbados-youthadvance-corps your-education.secondary-school-end-year",
      "apply-to-the-barbados-youthadvance-corps qualifications.year",
      "jobstart-plus-programme primary-education.primary-start-year",
      "jobstart-plus-programme primary-education.primary-end-year",
      "jobstart-plus-programme secondary-education.secondary-start-year",
      "jobstart-plus-programme secondary-education.secondary-end-year",
      "jobstart-plus-programme post-secondary.post-sec-start-year-1",
      "jobstart-plus-programme post-secondary.post-sec-end-year-1",
      "temp-teacher-application-barbados educational-record.education-start-year",
      "temp-teacher-application-barbados educational-record.education-end-year",
      "temp-teacher-application-barbados qualifications.qualification-year",
      "temp-teacher-application-barbados work-experience.work-start-year",
      "temp-teacher-application-barbados work-experience.work-end-year",
    ]);
    expect({
      longer: [...typings.longer].sort(),
      unreadable: [...typings.unreadable].sort(),
      unreadYear: [...typings.unreadYear].sort(),
    }).toEqual({
      // As the year or the year a rule reads.
      longer: ["0000", "02015", "0999", "2008.0", "2008.00", "2015.0"],
      unreadable: ["+2015", ".5", "1e3", "2,015", "2015a", "abc"],
      // As typed: 0999 and 0000 are judged as 999 and 0 (decision (a)).
      unreadYear: [
        "-2015",
        "0",
        "0000",
        "0999",
        "10000",
        "12.5",
        "2015.5",
        "999",
      ],
    });
    // #309: EDGES on the earlier years add 580 runs; youthadvance's five
    // years and qualification-year add 1740.
    expect(counts).toEqual({
      runs: 5945,
      failed: 4969,
      longer: 842,
      unreadable: 1230,
      unreadableBound: 502,
      blank: 24,
      blankOptional: 6,
      // v1's browser reading another entry's start year (#298): 22 on
      // JobStart, 7 of them an end year the API accepts; 21 on each of temp
      // teacher's pages, where the start year is required.
      otherEntry: 64,
      spaces: 29,
      padded: 42,
      twice: 248,
      unreadYear: 383,
    });
  });

  // nhc-rental-application (#311): each amount under each answer to how
  // often it is paid, a max scaled by that answer's factor (validation.ts
  // note 4), and an occupant's age, a whole number (#267's decision 1 of
  // 12 Dec, extending #287 (a)), typed in each way. v1 runs as the API runs
  // it. Only the differences decided are allowed, each counted on its own.
  it("judges nhc-rental-application's scaled amounts and ages as v1 does", () => {
    const recipe = recipes.find(
      ({ formId }) => formId === "nhc-rental-application",
    )!;
    const placedForm = placeRefs(
      convertRecipe(recipe).definition,
      REGISTRY_COMPONENTS_V2,
    );
    const hydrated = hydrateForm(recipe).steps;
    const fieldOf = (stepId: string, fieldId: string) =>
      hydrated
        .find((step) => step.stepId === stepId)!
        .elements.find((field) => field.fieldId === fieldId)!;
    const errorOf = (field: { validations?: Loose }, type: string) =>
      (field.validations![type] as { error: string }).error;
    // The pages the answers sit on show, and so do the co-applicant's.
    const judged = (answers: Loose) =>
      evaluateSubmission(
        placedForm,
        {
          "application-type": { "application-type": "rental-home" },
          "applying-with": { "applying-with": "with-another-person" },
          household: { "anyone-else": "yes" },
          ...answers,
        } as never,
        { today: "2026-10-04" },
      ).errors as Record<
        string,
        | (Record<string, string[]> & {
            instances?: Record<string, string[]>[];
          })
        | undefined
      >;
    const NUMBER = /^-?\d+(\.\d+)?$/;
    const unreadable = (typed?: string) =>
      !!typed?.trim() && !NUMBER.test(typed.trim());
    const longer = (typed?: string) =>
      typed !== undefined &&
      NUMBER.test(typed.trim()) &&
      String(Number(typed)) !== typed.trim();
    const same = (a: string[], b: string[]) =>
      JSON.stringify(a) === JSON.stringify(b);
    const differences: string[] = [];
    const typings = {
      unreadable: new Set<string>(),
      crafted: new Set<string>(),
      longer: new Set<string>(),
      negative: new Set<string>(),
    };
    const counts = {
      runs: 0,
      failed: 0,
      unreadable: 0,
      crafted: 0,
      longer: 0,
      negative: 0,
    };

    // Around each factor's limit: 692.30 × 4.333333 is under 3,000 and
    // 692.31 × 4.333333 over it.
    const AMOUNTS = [
      ...[undefined, "", " ", "0", "-1", "692.30", "692.31", "1500"],
      ...["1500.00", "1500.01", " 1500 ", "3000", "3000.0", "3000.01"],
      ...["12.345", "abc", "1e3"],
    ];
    const OFTEN = [undefined, "", "weekly", "twice-a-month", "monthly"];
    const CRAFTED = ["yearly", "__proto__"];
    for (const [amountId, oftenId] of [
      ["income-amount", "income-frequency"],
      ["co-applicant-income-amount", "co-applicant-income-frequency"],
    ] as const) {
      const field = fieldOf("income", amountId);
      for (const often of [...OFTEN, ...CRAFTED])
        for (const typed of AMOUNTS) {
          counts.runs++;
          const page: Loose = {};
          if (typed !== undefined) page[amountId] = typed;
          if (often !== undefined) page[oftenId] = often;
          const was = validateField(field, typed, { income: page }, page);
          const errors = judged({ income: page }).income ?? {};
          const is = errors[amountId] ?? [];
          if (was.length) counts.failed++;
          if (same(was, is)) continue;
          if (
            unreadable(typed) &&
            same(is, ["Enter a number, like 1250 or 0.50"])
          ) {
            // Text that isn't a number: one message, in the owner's
            // wording (#112).
            counts.unreadable++;
            typings.unreadable.add(typed!);
          } else if (
            CRAFTED.includes(often!) &&
            same(
              was.filter((m) => !is.includes(m)),
              [errorOf(field, "max")],
            ) &&
            is.every((m) => was.includes(m)) &&
            (errors[oftenId]?.length ?? 0) > 0
          ) {
            // An answer no option has, which only a crafted request sends:
            // v1 fails the max, and v2 skips it, as the answer read shows
            // its own error (validation.ts's scaleBy row, #287).
            counts.crafted++;
            typings.crafted.add(often!);
          } else
            differences.push(
              `${amountId} ${JSON.stringify(page)}: v1 ${JSON.stringify(was)}, v2 ${JSON.stringify(is)}`,
            );
        }
    }

    const age = fieldOf("other-occupants", "occupant-age");
    const AGES = [
      ...[undefined, "", " ", "0", "9", "120", "121", "042", " 42 "],
      ...["42.0", "42.5", "-0", "-00", "-0.0", "-1", "-5", "+5", ".5"],
      ...["1e2", "abc"],
    ];
    for (const typed of AGES) {
      counts.runs++;
      const entry: Loose = typed === undefined ? {} : { "occupant-age": typed };
      const was = validateField(
        age,
        typed,
        { "other-occupants": [entry] },
        entry,
      );
      const errors =
        judged({ "other-occupants": [entry] })["other-occupants"]
          ?.instances?.[0] ?? {};
      const is = errors["occupant-age"] ?? [];
      if (was.length) counts.failed++;
      if (same(was, is)) continue;
      if (unreadable(typed) && same(is, ["Enter a whole number, like 9"])) {
        // As above (#112).
        counts.unreadable++;
        typings.unreadable.add(typed!);
      } else if (
        longer(typed) &&
        is.length === 0 &&
        same(was, [errorOf(age, "pattern")])
      ) {
        // A whole number typed in a longer form: v1's pattern tests the
        // text, and v2's rules the number. "42.0" is #267's decision 1
        // (extending #287 (a)); a signed zero ("-0", "-00", "-0.0") read as
        // 0 is the owner's decision on #311 (12 Dec).
        counts.longer++;
        typings.longer.add(typed!);
      } else if (
        Number(typed) < 0 &&
        same(is, [errorOf(age, "min")]) &&
        same(
          was.filter((m) => m !== errorOf(age, "min")),
          [errorOf(age, "pattern")],
        )
      ) {
        // A negative number: both refuse it, and v2 says only "must be 0
        // or more" (#267's decision 1).
        counts.negative++;
        typings.negative.add(typed!);
      } else
        differences.push(
          `occupant-age ${JSON.stringify(typed)}: v1 ${JSON.stringify(was)}, v2 ${JSON.stringify(is)}`,
        );
    }

    expect(differences).toEqual([]);
    expect({
      unreadable: [...typings.unreadable].sort(),
      crafted: [...typings.crafted].sort(),
      longer: [...typings.longer].sort(),
      negative: [...typings.negative].sort(),
    }).toEqual({
      unreadable: ["+5", ".5", "1e2", "1e3", "abc"],
      crafted: ["__proto__", "yearly"],
      longer: ["-0", "-0.0", "-00", "42.0"],
      negative: ["-1", "-5"],
    });
    // Crafted: 2 answers × 2 amounts × the 12 amounts typed as numbers. A
    // blank amount runs no max, and text that isn't a number is unreadable.
    expect(counts).toEqual({
      runs: 258,
      failed: 179,
      unreadable: 32,
      crafted: 48,
      longer: 4,
      negative: 2,
    });
  });

  // apply-for-lodging-barracks-licence (#310): each room size's count is at
  // most the property's number of rooms, a `max` on another page's answer
  // that v1 reads through targetStepId (resolve-reference.ts) and v2 with
  // scope "form". Every count typed is an entry of one submission, so each
  // entry is judged alone against the one answer, as both do: neither adds
  // the entries up. v1 runs as the API runs it (submission-pipeline.service:
  // the raw answers, and the entry's as the step's) and as the browser does
  // (each entry its own step, a blank number held as undefined). Only the
  // differences decided are allowed, each counted on its own.
  it("judges apply-for-lodging-barracks-licence's rooms of each size as v1 does", () => {
    const recipe = recipes.find(
      ({ formId }) => formId === "apply-for-lodging-barracks-licence",
    )!;
    const placedForm = placeRefs(
      convertRecipe(recipe).definition,
      REGISTRY_COMPONENTS_V2,
    );
    const hydrated = hydrateForm(recipe);
    const PROPERTY = "property-details";
    const ROOMS = "property-number-of-rooms";
    const SIZES = "room-sizes";
    const COUNT = "rooms-of-this-size";
    const stepOf = (stepId: string) =>
      hydrated.steps.find((step) => step.stepId === stepId)!;
    const field = stepOf(SIZES).elements.find((f) => f.fieldId === COUNT)!;
    const max = field.validations!.max!;
    const MESSAGE =
      "This cannot be more than the number of rooms at the property";
    expect(max).toEqual({
      error: MESSAGE,
      referenceFieldId: ROOMS,
      targetStepId: PROPERTY,
    });
    // The answer read is always shown: its page and it have no condition.
    const rooms = stepOf(PROPERTY).elements.find((f) => f.fieldId === ROOMS)!;
    expect(stepOf(PROPERTY).behaviours ?? []).toEqual([]);
    expect([rooms.behaviours ?? [], rooms.isHidden]).toEqual([[], undefined]);

    const NUMBER = /^-?\d+(\.\d+)?$/;
    const unreadable = (typed?: string) =>
      !!typed?.trim() && !NUMBER.test(typed.trim());
    const same = (a: string[], b: string[]) =>
      JSON.stringify(a) === JSON.stringify(b);
    // The property's rooms as typed; NO_PAGE sends no property page at all.
    const NO_PAGE = "no page";
    const BOUNDS = [
      ...[NO_PAGE, undefined, "", " ", "0", "1", "5", "5.0", " 5 "],
      ...["05", "5.5", "abc", "1e1"],
    ];
    const TYPED = [
      ...[undefined, "", " ", "0", "1", "4", "5", "5.0", " 5 ", "6"],
      ...["5.5", "10", "11", "abc", "1e1"],
    ];
    const differences: string[] = [];
    const typings = { unreadable: new Set<string>() };
    const counts = {
      runs: 0,
      failed: 0,
      unreadable: 0,
      blank: 0,
      unreadableBound: 0,
      max: 0,
    };
    for (const bound of BOUNDS) {
      const property: Loose = bound === undefined ? {} : { [ROOMS]: bound };
      const entries = TYPED.map((typed): Loose =>
        typed === undefined ? {} : { [COUNT]: typed },
      );
      const submission: Loose = {
        ...(bound !== NO_PAGE && { [PROPERTY]: property }),
        [SIZES]: entries,
      };
      // It is never hidden, in either.
      expect(
        evaluateFormConditions(hydrated, submission as never)
          .hiddenFieldsByInstance.get(PROPERTY)?.[0]
          ?.has(ROOMS) ?? false,
      ).toBe(false);
      const logic = evaluateLogic(placedForm, submission as never);
      expect([logic.visible[PROPERTY], logic.visible[ROOMS]]).toEqual([
        true,
        true,
      ]);
      const errors = evaluateSubmission(placedForm, submission as never, {
        today: "2026-10-04",
      }).errors as Record<
        string,
        | (Record<string, string[]> & {
            instances?: Record<string, string[]>[];
          })
        | undefined
      >;
      // The browser's steps: `room-sizes`, `room-sizes~1`, …, and the
      // property page as stored. The browser holds a blank as undefined only
      // in the field it judges (apps/forms validation-builder.ts
      // `adaptCurrentValue`); it reads a bound as stored, so a cleared number
      // of rooms is "", as the API reads it.
      const held = (values: Loose) =>
        Object.fromEntries(
          Object.entries(values).map(([k, v]) => [
            k,
            typeof v === "string" && !v.trim() ? undefined : v,
          ]),
        );
      const browserValues: Loose = {
        ...(bound !== NO_PAGE && { [PROPERTY]: property }),
        ...Object.fromEntries(
          entries.map((e, i) => [i ? `${SIZES}~${i}` : SIZES, held(e)]),
        ),
      };
      entries.forEach((entry, i) => {
        counts.runs++;
        const typed = TYPED[i];
        const was = validateField(
          field,
          entry[COUNT],
          submission as never,
          entry,
        );
        const browser = validateField(
          field,
          held(entry)[COUNT],
          browserValues as never,
          held(entry),
        );
        const is = errors[SIZES]?.instances?.[i]?.[COUNT] ?? [];
        const roomsFail = (errors[PROPERTY]?.[ROOMS]?.length ?? 0) > 0;
        if (was.length) counts.failed++;
        // v2 fails the max, so it reads the property's answer from the entry.
        if (is.includes(MESSAGE)) counts.max++;
        // The browser reads the same answer, as the API does.
        const blank = bound !== NO_PAGE && bound !== undefined && !bound.trim();
        if (!same(browser, was))
          differences.push(
            `${JSON.stringify(bound)} entry ${i} ${JSON.stringify(typed)}: browser ${JSON.stringify(browser)}, API ${JSON.stringify(was)}`,
          );
        if (same(was, is)) return;
        if (
          unreadable(typed) &&
          same(is, ["Enter a number, like 1250 or 0.50"])
        ) {
          // A count that isn't a number: one message, in the owner's
          // wording (#112).
          counts.unreadable++;
          typings.unreadable.add(typed!);
        } else if (
          blank &&
          same(
            was.filter((m) => !is.includes(m)),
            [MESSAGE],
          ) &&
          is.every((m) => was.includes(m)) &&
          roomsFail
        ) {
          // A blank number of rooms: v1 compares it as 0, and v2 skips the
          // rule; the number of rooms shows its required message, so the
          // property page fails either way (validation.ts note 3).
          counts.blank++;
        } else if (
          unreadable(bound) &&
          same(
            was.filter((m) => !is.includes(m)),
            [MESSAGE],
          ) &&
          is.every((m) => was.includes(m)) &&
          roomsFail
        ) {
          // A number of rooms that isn't a number: v1 compares it as NaN,
          // and v2 skips the rule, as that answer shows its own error
          // (owner decision on #287).
          counts.unreadableBound++;
        } else
          differences.push(
            `${JSON.stringify(bound)} entry ${i} ${JSON.stringify(typed)}: v1 ${JSON.stringify(was)}, v2 ${JSON.stringify(is)}`,
          );
      });
    }
    expect(differences).toEqual([]);
    expect({ unreadable: [...typings.unreadable].sort() }).toEqual({
      unreadable: ["1e1", "abc"],
    });
    // 13 numbers of rooms × 15 counts. max, failed in both: each count typed
    // as a number above the number of rooms: 9 above "0", 8 above "1", 4
    // above each of "5", "5.0", " 5 " and "05", and 3 above "5.5". blank: ""
    // and " " × the 9 counts above 0.
    // unreadableBound: "abc" × the 10 counts typed as numbers, and "1e1"
    // (10 in v1) × "11".
    expect(counts).toEqual({
      runs: 195,
      failed: 139,
      unreadable: 26,
      blank: 18,
      unreadableBound: 11,
      max: 36,
    });
  });

  // The summer-camp declarations (owner decision on #262, applied by #294):
  // the list in the one-option checkbox's label moves to content blocks just
  // above the question, which read as remark-gfm (v1's renderer) reads the
  // label, and the option reads "I agree to the statements above". The tick
  // is required, kept and judged as v1 judges it (v1 runs as the API runs
  // it).
  it.each([
    "apply-for-national-summer-camp-programme",
    "apply-for-national-summer-camp-programme-tropical-trails-and-tales-science-camp-2026",
  ])(
    "moves %s's declaration bullets above the tick, as v1 shows them",
    (formId) => {
      const recipe = recipes.find((r) => r.formId === formId)!;
      const field = hydrateForm(recipe)
        .steps.find(({ stepId }) => stepId === "declaration")!
        .elements.find(
          ({ fieldId }) => fieldId === "parent-guardian-confirmed",
        )!;
      const [option] = field.options!;
      const placedForm = placeRefs(
        convertRecipe(recipe).definition,
        REGISTRY_COMPONENTS_V2,
      );
      const { elements } = placedForm.steps.find(
        ({ id }) => id === "declaration",
      )!;
      const at = elements.findIndex(({ id }) => id === field.fieldId);
      const question = elements[at] as v2.Question & { kind: "choice" };
      // The blocks just above the question are the label's, whole.
      const moved = elements
        .slice(0, at)
        .filter(({ id }) => id.startsWith(`${field.fieldId}-statements`));
      expect(elements.slice(at - moved.length, at)).toEqual(moved);
      expect(JSON.stringify(moved.map((b) => ourBlock(b as OurBlock)))).toBe(
        JSON.stringify(
          unified()
            .use(remarkParse)
            .use(remarkGfm)
            .parse(option!.label)
            .children.map(remarkBlock),
        ),
      );
      expect(question.options).toEqual([
        {
          id: option!.value,
          label: "I agree to the statements above",
          value: option!.value,
        },
      ]);
      expect(field.validations?.required?.value).toBe(true);
      for (const ticked of [undefined, "", option!.value]) {
        const page = ticked === undefined ? {} : { [field.fieldId]: ticked };
        const was = validateField(field, ticked, { declaration: page }, page);
        const { errors, answers } = evaluateSubmission(
          placedForm,
          { declaration: page } as never,
          { today: "2026-10-04" },
        ) as {
          errors: Record<string, Record<string, string[]> | undefined>;
          answers: Record<string, Loose | undefined>;
        };
        expect(errors.declaration?.[field.fieldId] ?? []).toEqual(was);
        expect(was.length > 0).toBe(ticked !== option!.value);
        expect(answers.declaration?.[field.fieldId]).toEqual(
          ticked || undefined,
        );
      }
    },
  );

  // statement-of-travelling-form (owner decision on #262, applied in #274
  // and checked by #294): its two money fields take the money setting, and
  // its three distances, in kilometres, stay plain numbers. The setting is
  // the input's increment and a decimal keyboard (v2/questions.ts): no rule
  // reads it. v1 checks each is answered and at least 0 (the API, and the
  // forms app, which renders a number input with no form to block a step
  // mismatch), so each takes what v1 takes, decimals included. The one
  // difference is text v2 doesn't read as a number, which it refuses in
  // one message (owner decisions on #112: numbers read strictly): v1 takes
  // ".5" and "1e3", and refuses "abc" and "1,000" under its min.
  it("takes statement-of-travelling-form's amounts and distances as v1 does", () => {
    const recipe = recipes.find(
      ({ formId }) => formId === "statement-of-travelling-form",
    )!;
    const placedForm = placeRefs(
      convertRecipe(recipe).definition,
      REGISTRY_COMPONENTS_V2,
    );
    const page = hydrateForm(recipe).steps.find(
      ({ stepId }) => stepId === "travel-rates",
    )!;
    const steps = Object.fromEntries(
      placedForm.steps
        .find(({ id }) => id === "travel-rates")!
        .elements.map((e) => [e.id, (e as Loose).config as Loose | undefined]),
    );
    const FIELDS = {
      "passenger-subtotal": 0.01,
      "total-claimed": 0.01,
      "total-distance-travelled": undefined,
      "first320km-or-less": undefined,
      "remainder-over320km": undefined,
    };
    expect(
      Object.fromEntries(
        Object.keys(FIELDS).map((id) => [id, steps[id]?.step]),
      ),
    ).toEqual(FIELDS);
    const TYPED = [
      ...[undefined, "", " ", "0", "12", "12.5", "12.34", "12.345"],
      ...["0.01", "1250.50", " 12.34 ", "-1", ".5", "1e3", "abc", "1,000"],
    ];
    const NUMBER = /^-?\d+(\.\d+)?$/;
    const differences: string[] = [];
    const unreadable = new Set<string>();
    for (const fieldId of Object.keys(FIELDS)) {
      const field = page.elements.find((f) => f.fieldId === fieldId)!;
      for (const typed of TYPED) {
        const values = typed === undefined ? {} : { [fieldId]: typed };
        const was = validateField(
          field,
          typed,
          { "travel-rates": values },
          values,
        );
        const is =
          (
            evaluateSubmission(
              placedForm,
              { "travel-rates": values } as never,
              { today: "2026-10-04" },
            ).errors as Record<string, Record<string, string[]> | undefined>
          )["travel-rates"]?.[fieldId] ?? [];
        if (JSON.stringify(was) === JSON.stringify(is)) continue;
        if (
          !NUMBER.test(typed!.trim()) &&
          JSON.stringify(is) ===
            JSON.stringify(["Enter a number, like 1250 or 0.50"])
        )
          unreadable.add(typed!);
        else
          differences.push(
            `${fieldId} ${JSON.stringify(typed)}: v1 ${JSON.stringify(was)}, v2 ${JSON.stringify(is)}`,
          );
      }
    }
    expect(differences).toEqual([]);
    expect([...unreadable].sort()).toEqual([".5", "1,000", "1e3", "abc"]);
  });

  // The dev check on the hand-written markdown subset (#262): every body
  // the converter converts reads, block by block, as remark-gfm (v1's
  // renderer) parses it. A body outside the subset is refused.
  it("converts each markdown body as remark-gfm reads it", () => {
    const bodies = recipes.flatMap((recipe) => {
      const hydrated = hydrateForm(recipe);
      // v1 fills tokens only in the confirmation page's body.
      return hydrated.steps.flatMap((step) => [
        ...(step.markdownContent
          ? [
              {
                body: step.markdownContent,
                tokens: step.stepId === "submission-confirmation",
              },
            ]
          : []),
        ...step.elements.flatMap((field) =>
          (field.htmlType === "content" || field.htmlType === "show-hide") &&
          "content" in field &&
          field.content
            ? [{ body: field.content, tokens: false }]
            : field.htmlType === "checkbox" && field.options?.length === 1
              ? [{ body: field.options[0]!.label, tokens: false }]
              : [],
        ),
      ]);
    });
    const differences: string[] = [];
    const counts = { converted: 0, refused: 0 };
    for (const { body, tokens } of bodies) {
      let blocks: ReturnType<typeof markdownBlocks>;
      try {
        blocks = markdownBlocks(body, "body", [], 1, tokens);
      } catch (error) {
        if (!(error instanceof UnsupportedConstructError)) throw error;
        counts.refused++;
        continue;
      }
      counts.converted++;
      const ours = JSON.stringify(blocks.map(ourBlock));
      const remark = JSON.stringify(
        unified()
          .use(remarkParse)
          .use(remarkGfm)
          .parse(body)
          .children.map(remarkBlock),
      );
      if (ours !== remark)
        differences.push(`${JSON.stringify(body)}\n${ours}\n${remark}`);
    }
    expect(differences).toEqual([]);
    // The two refused hold a passage's token, which confirmationBlocks
    // converts with the passages (#284): {inspection} and {applicationType}.
    expect(counts).toEqual({ converted: 381, refused: 2 });
  });

  // The same check over an enumerated grid of inline markdown around
  // autolinks, bold, links and tokens: each input is refused, or converts
  // as remark-gfm reads it. No randomness, so a failure names its input.
  it("converts inline markdown as remark-gfm reads it, or refuses it", () => {
    const prefixes = [
      ...["", "see ", "a", "Z", "1", "é", "中", "/", "-", "_", "~", "*"],
      ...["(", "[", '"', "'", "&", ".", ":", "x.", "**", "&amp;", "a_", "@"],
      // An emoji, a combining accent, a zero-width space, astral
      // punctuation, and a bold run.
      ...["\u{1F600}", "e\u0301", "\u200B", "\u{10100}", "**b**"],
    ];
    const bodies = [
      ...["https://x.gov.bb/a", "http://x.com", "HTTPS://x.gov.bb"],
      ...["Http://x.com/a", "https://x.com/a_(b)", "https://x.com/a&amp;"],
      ...["https://x.com/{t}", "https://x.com/a.b-c_d~e", "https://é.com"],
      ...["a@b.com", "a.b@c.co", "_a@b.com", "a+b@c-d.com", "a@b.co.uk"],
      ...["a@b", "a@é.com", "**bold**", "**a.**", "**a@b.com**"],
      ...["[link](https://x.com)", "[mail](mailto:a@b.com)", "[t](tel:123)"],
      ...["[g]({landingUrl}/g)", "{polyclinic}", "**{polyclinic}**"],
      ...["{other}", "plain", "www.x.com", "a_b", "x&y", "中文"],
      ...["https://x_y.com", "https://x.com_y", "https://-.com"],
    ];
    const suffixes = [
      ...["", " ok", ".", ",", ")", ".)", "'s", "'", '"', "/", "&", "é"],
      ...["中", "_", "-", "1", "~", "*", "]", "?", "!", ":", ";", "&amp;"],
      ...["**", "a", "Z", "(", "@", ".com"],
      ...["\u{1F600}", "\u0301", "\u200B", "\u{10100}", "**b**"],
    ];
    // Each body and suffix also in a list item, a heading and a nested item.
    const wrappers = [
      (s: string) => `- ${s}`,
      (s: string) => `1. ${s}`,
      (s: string) => `# ${s}`,
      (s: string) => `- a\n  - ${s}`,
    ];
    const inputs = [
      ...prefixes.flatMap((prefix) =>
        bodies.flatMap((body) => suffixes.map((s) => prefix + body + s)),
      ),
      ...wrappers.flatMap((wrap) =>
        bodies.flatMap((body) => suffixes.map((s) => wrap(body + s))),
      ),
    ];
    const parser = unified().use(remarkParse).use(remarkGfm);
    const differences: string[] = [];
    const counts = { converted: 0, refused: 0 };
    for (const input of inputs) {
      let blocks: ReturnType<typeof markdownBlocks>;
      try {
        blocks = markdownBlocks(input, "body", [], 1, true);
      } catch (error) {
        if (!(error instanceof UnsupportedConstructError)) throw error;
        counts.refused++;
        continue;
      }
      counts.converted++;
      const ours = JSON.stringify(blocks.map(ourBlock));
      const remark = JSON.stringify(
        parser.parse(input).children.map(remarkBlock),
      );
      if (ours !== remark)
        differences.push(`${JSON.stringify(input)}\n${ours}\n${remark}`);
    }
    expect(differences).toEqual([]);
    // 29 prefixes x 34 bodies x 35 suffixes, and 4 wrappers x 34 x 35:
    // 39,270 inputs. Pinned, so a guard that refuses more than it must
    // shows here.
    expect(counts).toEqual({ converted: 10700, refused: 28570 });
  });

  // The #88 fixture, hand-converted, is what the converter writes: each
  // page's title, role, visibility and repeat, each element by what it asks
  // or shows and where, and the logic.
  it("matches the #88 fixture where it converts", () => {
    const recipe = recipes.find(
      ({ formId }) => formId === "apply-for-offensive-matter-licence",
    )!;
    const fixture = JSON.parse(
      fs.readFileSync(
        path.resolve(
          __dirname,
          "../../../../../packages/form-types/src/v2/fixtures/apply-for-offensive-matter-licence.json",
        ),
        "utf8",
      ),
    ) as v2.FormDefinition;
    const { definition } = convertRecipe(recipe);
    const asks = (element: v2.Element) => {
      const question = ("ref" in element ? placed(element) : element) as Loose;
      return [asked(question), question.layout];
    };
    const keyOf = (element: v2.Element) =>
      element.type === "content"
        ? element.id
        : "ref" in element
          ? (element.key ??
            element.id ??
            element.ref.slice("components/".length))
          : (element.key ?? element.id);
    const shows = (elements: v2.Element[]) =>
      elements
        .filter((element) => element.type === "content")
        .map((block) => sorted(withoutIds(block)));
    expect(definition.steps.map(({ id }) => id)).toEqual(
      fixture.steps.map(({ id }) => id),
    );
    definition.steps.forEach((page, i) => {
      const theirs = fixture.steps[i]!;
      expect([page.title, page.role, page.description]).toEqual([
        theirs.title,
        theirs.role,
        theirs.description,
      ]);
      // Content in order; the fixture names blocks by meaning.
      expect(shows(page.elements)).toEqual(shows(theirs.elements));
      const byKey = new Map(theirs.elements.map((e) => [keyOf(e), e]));
      for (const element of page.elements) {
        if (element.type === "content") continue;
        const match = byKey.get(keyOf(element));
        expect(match, `${page.id} ${keyOf(element)}`).toBeDefined();
        expect(asks(element)).toEqual(asks(match!));
      }
      expect(page.role === "questions" && [page.visible, page.repeat]).toEqual(
        theirs.role === "questions" && [theirs.visible, theirs.repeat],
      );
    });
    // The fixture names its rules by meaning, and the question its page's
    // id is taken from `applying-for-who`. No two rules change one target,
    // so their order doesn't matter.
    const unnamed = ({ id, ...rule }: v2.LogicRule) =>
      JSON.stringify(rule).replaceAll(
        '"applying-for-question"',
        '"applying-for-who"',
      );
    expect(definition.logic?.map(unnamed).sort()).toEqual(
      fixture.logic?.map(unnamed).sort(),
    );
  });
});

// A content block without its ids, its blocks' and its list items': the
// converter numbers them (`x-2`, `item-1`), the fixture names them.
function withoutIds({ id, ...block }: Loose): Loose {
  const config = block.config as Loose | undefined;
  return {
    ...block,
    ...(config && {
      config: {
        ...config,
        ...(Array.isArray(config.items) && {
          items: (config.items as Loose[]).map(withoutIds),
        }),
        ...(Array.isArray(config.blocks) && {
          blocks: (config.blocks as Loose[]).map(withoutIds),
        }),
      },
    }),
  };
}

// Both sides of the markdown check, as one shape: inline parts with
// `{token}`s and `{landingUrl}` links written back as markdown writes them,
// neighbouring text merged and whitespace runs as one space.
type Part = string | Loose;
function tidy(parts: Part[]): Part[] {
  const merged: Part[] = [];
  for (const part of parts) {
    const prev = merged.at(-1);
    if (typeof part === "string" && typeof prev === "string")
      merged[merged.length - 1] = prev + part;
    else merged.push(part);
  }
  return merged
    .map((part, i) => {
      if (typeof part !== "string") return part;
      let text = part.replace(/\s+/g, " ");
      const isBreak = (other?: Part) =>
        typeof other === "object" && other.break === true;
      if (i === 0 || isBreak(merged[i - 1])) text = text.trimStart();
      if (i === merged.length - 1 || isBreak(merged[i + 1]))
        text = text.trimEnd();
      return text;
    })
    .filter((part) => part !== "");
}

function ourInline(text: v2.RichText): Part[] {
  const parts = typeof text === "string" ? [text] : (text as Part[]);
  return tidy(
    parts.map((part) => {
      if (typeof part === "string") return part;
      if ("context" in part) {
        const token = `{${String(part.context)}}`;
        return part.marks ? { text: token, marks: part.marks } : token;
      }
      if ("link" in part) {
        const link = part.link as string | { path: string };
        return {
          link: typeof link === "string" ? link : `{landingUrl}${link.path}`,
          content: part.content,
        };
      }
      return part;
    }),
  );
}

function remarkInline(nodes: PhrasingContent[]): Part[] {
  const plain = (node: PhrasingContent): string =>
    node.type === "text"
      ? node.value
      : "children" in node
        ? node.children.map(plain).join("")
        : `<${node.type}>`;
  return tidy(
    nodes.map((node) =>
      node.type === "text"
        ? node.value
        : node.type === "break"
          ? { break: true }
          : node.type === "strong" &&
              node.children.every((child) => child.type === "text")
            ? { text: plain(node), marks: ["bold"] }
            : node.type === "link" &&
                node.children.every((child) => child.type === "text")
              ? { link: node.url, content: plain(node) }
              : { unexpected: node.type },
    ),
  );
}

type OurBlock = ReturnType<typeof markdownBlocks>[number];
function ourBlock(block: OurBlock): unknown {
  const config = ("config" in block ? block.config : undefined) as
    | Loose
    | undefined;
  if (block.kind === "heading")
    return { heading: config!.level, content: ourInline(block.content) };
  if (block.kind === "paragraph")
    return { paragraph: ourInline(block.content) };
  const items = config!.items;
  if (!Array.isArray(items)) return { paragraph: ["{polyclinicContact}"] };
  const item = ({ content, items: nested }: Loose): unknown => ({
    content: ourInline(content as v2.RichText),
    items: ((nested as Loose[] | undefined) ?? []).map(item),
  });
  return { list: Boolean(config!.ordered), items: items.map(item) };
}

function remarkBlock(node: RootContent): unknown {
  if (node.type === "heading")
    return { heading: node.depth, content: remarkInline(node.children) };
  if (node.type === "paragraph")
    return { paragraph: remarkInline(node.children) };
  if (node.type === "list")
    return {
      list: Boolean(node.ordered),
      items: node.children.map(function item(listItem): unknown {
        const [lead, ...more] = listItem.children;
        return {
          content:
            lead?.type === "paragraph" ? remarkInline(lead.children) : [],
          items: more.flatMap((child) =>
            child.type === "list"
              ? child.children.map(item)
              : [{ unexpected: child.type }],
          ),
        };
      }),
    };
  return { unexpected: node.type };
}
