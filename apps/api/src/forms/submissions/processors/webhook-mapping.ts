import {
  type CatchmentRouting,
  type Primitive,
  type ServiceContract,
  type WebhookMapping,
  v2,
} from "@govtech-bb/form-types";
import { answerText, readAnswer } from "../answers";
import type { SubmissionValues } from "../submissions.types";
import {
  buildSubmissionSections,
  buildSubmissionSectionsV2,
  isOptionField,
  numberText,
  resolveOptionDisplay,
  resolveOptionDisplayV2,
  type SubmissionVisibility,
  type SummarySection,
} from "@govtech-bb/submission-summary";
import type { PlacedForm, Value } from "@govtech-bb/form-runtime";
import type { ReadBackV2 } from "../read-back-v2";

/**
 * Builds the external "case" payload from a submission using the recipe's
 * declarative `mapping` — generic over any form, no hardcoded step/field
 * conventions. Field paths are `"stepId.fieldId"` into the submission values.
 *
 * This replaces the youth-opportunity-specific applicant-extractor: which step
 * holds the name, which field is the email, and which steps are process-only
 * are all declared per form in the recipe, so a new form is onboarded by
 * config alone.
 */

/** Reads a `"stepId.fieldId"` path out of the submission values, as text.
 * A path with more than one "." reads nothing, as in v1. */
export function readPath(
  values: SubmissionValues,
  path: string,
): string | null {
  return path.split(".").length === 2
    ? answerText(readAnswer(values, path))
    : null;
}

/** Joins one or more paths (e.g. first + last name) into a single string. */
function readName(values: SubmissionValues, name: string | string[]): string {
  const paths = Array.isArray(name) ? name : [name];
  return paths
    .map((p) => readPath(values, p))
    .filter((v): v is string => v !== null)
    .join(" ")
    .trim();
}

/**
 * Builds the `form_data` object from step-scoped values:
 *  - steps in `excludeSteps` are dropped (process steps),
 *  - the fields already surfaced under `applicant` are dropped (no duplication),
 *  - repeatable steps (arrays) pass through under their stepId.
 *
 * Non-repeatable content fields are either hoisted to the top level (default)
 * or, when `groupByStep` is set, kept nested under their step id (empty groups
 * omitted).
 *
 * `display` resolves option fields' stored value-slugs to display labels
 * (#842); every other field passes through raw.
 */
function buildFormData(
  values: SubmissionValues,
  excluded: ReadonlySet<string>,
  applicantPaths: string[],
  groupByStep: boolean,
  display: Display,
): Record<string, unknown> {
  const dropped = new Set(applicantPaths); // "stepId.fieldId"
  const result: Record<string, unknown> = {};

  for (const [stepId, stepValue] of Object.entries(values)) {
    if (excluded.has(stepId)) continue;

    // A v2 form's submitted calculated values (#181) stay under their key,
    // never hoisted beside question keys. No v1 step id holds a "_".
    if (stepId === v2.CALCULATED_KEY) {
      result[stepId] = stepValue;
      continue;
    }

    if (Array.isArray(stepValue)) {
      // Repeatable step — resolve option labels within each instance's fields.
      result[stepId] = stepValue.map((instance) =>
        instance && typeof instance === "object" && !Array.isArray(instance)
          ? Object.fromEntries(
              Object.entries(instance as Record<string, unknown>).map(
                ([fieldId, v]) => [fieldId, display(stepId, fieldId, v)],
              ),
            )
          : instance,
      );
      continue;
    }

    const group: Record<string, unknown> = {};
    for (const [fieldId, fieldValue] of Object.entries(stepValue)) {
      if (dropped.has(`${stepId}.${fieldId}`)) continue;
      const resolved = display(stepId, fieldId, fieldValue);
      if (groupByStep) {
        group[fieldId] = resolved;
      } else {
        result[fieldId] = resolved;
      }
    }
    if (groupByStep && Object.keys(group).length > 0) {
      result[stepId] = group;
    }
  }

  return result;
}

/** An answer as `form_data` sends it, by its step and field id. */
type Display = (stepId: string, fieldId: string, value: unknown) => unknown;

/** Index a hydrated contract's option fields by `"stepId.fieldId"` so the
 * form_data builder can resolve value-slugs to labels. */
function indexFields(contract?: ServiceContract): Map<string, Primitive> {
  const byPath = new Map<string, Primitive>();
  for (const step of contract?.steps ?? []) {
    for (const element of step.elements) {
      if (element.fieldId)
        byPath.set(`${step.stepId}.${element.fieldId}`, element);
    }
  }
  return byPath;
}

/** v1: an option field's labels, any other answer raw. No contract ⇒ raw. */
function displayV1(contract?: ServiceContract): Display {
  const fieldByPath = indexFields(contract);
  return (stepId, fieldId, value) => {
    const field = fieldByPath.get(`${stepId}.${fieldId}`);
    return field && isOptionField(field)
      ? resolveOptionDisplay(field, value)
      : value;
  };
}

/** v2 (#67): a choice question's labels, by page key and question key, with
 * the summary's helper. Dates and numbers go as v1 sent them, so CAMS sees no
 * change (#7): a date as its boxes, a number as text with its step's decimal
 * places (#202). Any other answer raw. */
function displayV2({ definition, context }: ReadBackV2): Display {
  const byPath = new Map(
    definition.steps.flatMap((page) =>
      page.elements.flatMap((element) =>
        element.type === "question"
          ? [
              [
                `${v2.effectiveKey(page)}.${v2.effectiveKey(element)}`,
                element,
              ] as const,
            ]
          : [],
      ),
    ),
  );
  return (stepId, fieldId, value) => {
    const question = byPath.get(`${stepId}.${fieldId}`);
    if (question?.kind === "choice")
      return resolveOptionDisplayV2(question, value as Value, context);
    // ponytail: v1 sent the digits as typed ("5" or "05", "2400" or
    // "2400.00"); v2 stores neither, so this sends the ISO date's padded
    // parts and the step's decimal places.
    const asV1 = (entry: unknown) => {
      if (question?.kind === "date" && typeof entry === "string") {
        const [year, month, day] = entry.split("-");
        return { day, month, year };
      }
      return question?.kind === "number" && typeof entry === "number"
        ? numberText(question, entry)
        : entry;
    };
    return Array.isArray(value) ? value.map(asV1) : asV1(value);
  };
}

type CamsConfig = Extract<v2.ResolvedProcessor, { type: "cams" }>["config"];

/**
 * A v2 CAMS connector's config as the mapping `buildMappedCasePayload` reads
 * (#77): each question id becomes its "pageKey.questionKey" path, and each
 * page id its key. Keys equal a converted form's v1 step and field ids (#7),
 * so the case is its v1 twin's. An id naming nothing, which the definition
 * check refuses, stays as it is and reads nothing.
 */
export function camsMapping(
  { programmeCode, applicant, excludeSteps, groupByStep }: CamsConfig,
  definition: PlacedForm,
): WebhookMapping {
  const path = keyPaths(definition);
  return {
    programmeCode,
    applicant: {
      name: applicant.name.map(path),
      email: path(applicant.email),
      phone: path(applicant.phone),
    },
    excludeSteps: excludeSteps?.map(path) ?? [],
    groupByStep: groupByStep ?? false,
  };
}

/**
 * The catchment routing a form declares: v1's form-level `catchmentRouting`,
 * or a v2 CAMS connector's (#82) with its question ids as "pageKey.questionKey"
 * paths, so v1's parish and coordinate fills, its 422 and `resolve` read
 * either. The definition check (`validateDefinition`) keeps both questions
 * off repeating pages, and the parish on a page and question every applicant
 * sees, the one the coordinates' address lookup fills.
 */
export function catchmentRoutingOf(
  contract: ServiceContract | PlacedForm,
): CatchmentRouting | undefined {
  if (!("schemaVersion" in contract)) return contract.catchmentRouting;
  for (const processor of contract.processors ?? [])
    if (processor.type === "cams" && processor.config.catchmentRouting) {
      const { coordinates, parish } = processor.config.catchmentRouting;
      const path = keyPaths(contract);
      return { coordinatesField: path(coordinates), parishField: path(parish) };
    }
  return undefined;
}

// Each page id's key, and each question id's "pageKey.questionKey". An id
// naming nothing, which the definition check refuses, stays as it is.
function keyPaths(definition: PlacedForm): (id: string) => string {
  const paths = new Map<string, string>();
  for (const page of definition.steps) {
    const pageKey = v2.effectiveKey(page);
    paths.set(page.id, pageKey);
    for (const element of page.elements)
      if (element.type === "question")
        paths.set(element.id, `${pageKey}.${v2.effectiveKey(element)}`);
  }
  return (id) => paths.get(id) ?? id;
}

/** The CAMS codes a CAMS hand-off declares. */
export interface CamsCodes {
  programmeCode?: string;
  mdaCode?: string;
  programmeShortCode?: string;
}

/**
 * The CAMS codes on one processor, or null when it hands nothing to CAMS: a
 * v1 webhook's `mapping`, or a v2 `cams` connector's config (#73). A v2
 * webhook is a generic POST, never CAMS: its schema allows no `mapping`.
 */
export function camsTarget(processor: {
  type: string;
  config?: unknown;
}): CamsCodes | null {
  const config = processor.config as
    | (CamsCodes & { mapping?: CamsCodes })
    | undefined;
  if (processor.type === "cams") return config ?? null;
  if (processor.type === "webhook") return config?.mapping ?? null;
  return null;
}

/**
 * The programme code a form declares on its webhook mapping or CAMS
 * connector, or undefined when it declares neither. This is the code the CMS
 * expects when nothing narrows it further; catchment routing composes the
 * per-polyclinic code from it (see CatchmentRoutingService).
 */
export function programmeCodeFromProcessors(
  processors: readonly { type: string; config?: unknown }[],
): string | undefined {
  for (const processor of processors) {
    const programmeCode = camsTarget(processor)?.programmeCode;
    if (programmeCode) return programmeCode;
  }
  return undefined;
}

/**
 * Programme codes reserved for end-to-end test services (#3533). A code with
 * this prefix must be registered on the CaMS side as an `isTest` programme, so a
 * submission mapped to it creates a REMOVABLE test case, never a real one. No
 * real MDA programme code uses the prefix (the convention already exists —
 * `E2E_PUBLISH_CHECK`), so the classifier cannot match a live programme.
 *
 * This is the single source of truth for "is this a test programme code",
 * consumed by the smoke-submission webhook exception (see
 * `smokeAllowedProcessors`).
 */
export const TEST_PROGRAMME_CODE_PREFIX = "E2E_";

/** Whether `code` is a reserved test programme code (#3533). */
export function isTestProgrammeCode(code: string | undefined): boolean {
  return (
    typeof code === "string" && code.startsWith(TEST_PROGRAMME_CODE_PREFIX)
  );
}

/**
 * The processors a SMOKE submission is allowed to run (#3533, amends ADR 0087).
 * A smoke submission still produces zero real side-effects — EXCEPT a mapped
 * (CaMS) webhook whose effective programme code is a reserved test code
 * ({@link isTestProgrammeCode}), so E2E J4 (#3011) can follow a submission into
 * a CaMS test programme. Everything else — email, payment, and any webhook on a
 * real programme — is still dropped. A smoke submission can therefore never
 * create a real case, email a citizen, or open a payment.
 *
 * Classify the code the webhook actually SENDS, not just the static mapping:
 * when catchment routing resolves, `WebhookProcessor` sends
 * `programmeCodeOverride` (the catchment-composed code) for every mapped webhook
 * (see webhook.processor.ts), so pass it here. A real base code composes to a
 * real code → not test → dropped. A webhook with no `mapping` is a generic POST,
 * not CaMS, and is always dropped. A v2 CAMS connector counts as a mapped
 * webhook, and a v2 webhook is always generic (#73, {@link camsTarget}).
 */
export function smokeAllowedProcessors<
  T extends { type: string; config?: unknown },
>(processors: readonly T[], programmeCodeOverride?: string): T[] {
  return processors.filter((processor) => {
    const cams = camsTarget(processor);
    return (
      cams !== null &&
      isTestProgrammeCode(programmeCodeOverride ?? cams.programmeCode)
    );
  });
}

/**
 * Whether a form's submissions go to CaMS, so the application tracker can find
 * their reference: the recipe has a webhook processor with a `mapping` (a
 * mapped case payload), not a generic POST (#3046), or a v2 CAMS connector
 * (#73). The confirmation email's tracker link and the chat's status lookup
 * (#3419) both key off this.
 */
export function sendsToCams(
  processors: readonly { type: string; config?: unknown }[],
): boolean {
  return processors.some((p) => camsTarget(p) !== null);
}

export interface MappedCasePayload {
  code: string;
  programme_code: string;
  applicant: {
    name: string;
    email: string | null;
    phone: string | null;
  };
  form_data: Record<string, unknown>;
  submitted_at: string;
  /** Derived reviewer signal (#2065): present only for forms that carry a
   * checkbox-accordion field, so other forms' payloads are unchanged. */
  higher_risk?: boolean;
  /** The form whose contract produced `sections` — the payload never named the
   * form before (#2587).
   *
   * No `form_version` companion: recipe versioning was retired by ADR 0097
   * (#1196), so the served contract carries no version at all and the field
   * would be permanently absent. */
  form_id?: string;
  /** The submission as the applicant answered it: step headings, the question
   * text each answer was given under, in contract order, with branch-skipped
   * questions absent. The same rendering as the MDA email. `form_data` is
   * untouched and stays the machine-readable record for export and search. */
  sections?: SummarySection[];
}

export function buildMappedCasePayload(args: {
  mapping: WebhookMapping;
  values: SubmissionValues;
  referenceCode: string;
  submittedAt: string;
  /** Whether a higher-risk category was selected; `null`/omitted when the form
   * has no checkbox-accordion field, in which case the flag is not emitted. */
  higherRisk?: boolean | null;
  /** When set (coordinate-based catchment routing), overrides the static
   *  `mapping.programmeCode`. */
  programmeCodeOverride?: string;
  /** Hydrated form contract; when present, option field values in `form_data`
   *  are resolved to their display labels (#842), and the payload names the
   *  form it came from. Omitted ⇒ raw passthrough. */
  contract?: ServiceContract;
  /** The submission's audit trail. With `contract`, it drives the labelled
   *  `sections` block (#2587) — it is what makes a branch-skipped question
   *  absent rather than blank. Omitted ⇒ no sections. */
  visibility?: SubmissionVisibility;
  /** A v2 form's submission as `readBackV2` reads it (#67), in place of
   *  `contract` and `visibility`: `sections` and `form_data`'s option labels
   *  come from its definition, with the helpers the email uses. The mapping's
   *  paths and `excludeSteps` are page and question keys. */
  readBack?: ReadBackV2;
}): MappedCasePayload {
  const {
    mapping,
    values,
    referenceCode,
    submittedAt,
    higherRisk,
    programmeCodeOverride,
    contract,
    visibility,
    readBack,
  } = args;
  const namePaths = Array.isArray(mapping.applicant.name)
    ? mapping.applicant.name
    : [mapping.applicant.name];

  // Shared by `form_data` and `sections` so a recipe's process-only steps
  // cannot end up in one and not the other.
  const excludedSteps = new Set(mapping.excludeSteps ?? []);

  return {
    code: referenceCode,
    programme_code: programmeCodeOverride ?? mapping.programmeCode,
    applicant: {
      name: readName(values, mapping.applicant.name),
      email: readPath(values, mapping.applicant.email),
      phone: readPath(values, mapping.applicant.phone),
    },
    form_data: buildFormData(
      values,
      excludedSteps,
      [...namePaths, mapping.applicant.email, mapping.applicant.phone],
      mapping.groupByStep ?? false,
      readBack ? displayV2(readBack) : displayV1(contract),
    ),
    submitted_at: submittedAt,
    ...(higherRisk !== null &&
      higherRisk !== undefined && { higher_risk: higherRisk }),
    ...(contract && { form_id: contract.formId }),
    ...(readBack && { form_id: readBack.definition.id }),
    // Additive: the CMS reads whichever it understands, and a case built
    // without a contract or audit trail carries no sections at all.
    //
    // `mapping.excludeSteps` filters sections as well as `form_data`, so the
    // process-only steps a recipe keeps out of the CMS stay out of both. It
    // matters for `declaration`: unlike check-your-answers and
    // submission-confirmation, which render to no rows and drop out on their
    // own, it is a checkbox the applicant ticks, so it would otherwise arrive
    // as a real section that `form_data` deliberately omits.
    ...(contract &&
      visibility && {
        sections: buildSubmissionSections({
          contract,
          values,
          visibility,
        }).filter((section) => !excludedSteps.has(section.stepId)),
      }),
    ...(readBack && {
      sections: buildSubmissionSectionsV2(readBack).filter(
        (section) => !excludedSteps.has(section.stepId),
      ),
    }),
  };
}
