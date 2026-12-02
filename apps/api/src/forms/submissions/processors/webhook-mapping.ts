import type {
  Primitive,
  ServiceContract,
  WebhookMapping,
} from "@govtech-bb/form-types";
import type { SubmissionValues } from "../submissions.types";
import {
  buildSubmissionSections,
  isOptionField,
  resolveOptionDisplay,
  type SubmissionVisibility,
  type SummarySection,
} from "@govtech-bb/submission-summary";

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

function asString(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  // fieldArray answers are string arrays (#2317): join the non-blank entries
  // comma-space separated, the same shape the review screen renders. Returning
  // null here instead would lose the answer entirely — an applicant path is
  // also dropped from `form_data`, so a phone field that allows "add another"
  // would reach the case system nowhere.
  if (Array.isArray(value)) {
    const entries = value
      .filter((v): v is string => typeof v === "string")
      .map((v) => v.trim())
      .filter((v) => v.length > 0);
    return entries.length > 0 ? entries.join(", ") : null;
  }
  return null;
}

/** Reads a `"stepId.fieldId"` path out of the submission values. */
export function readPath(
  values: SubmissionValues,
  path: string,
): string | null {
  const dot = path.indexOf(".");
  if (dot === -1) return null;
  const stepId = path.slice(0, dot);
  const fieldId = path.slice(dot + 1);
  const step = values[stepId];
  if (!step || Array.isArray(step)) return null;
  return asString(step[fieldId]);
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
 * Option fields (radio/select/checkbox/checkbox-accordion) whose definition is
 * in `fieldByPath` have their stored value-slugs resolved to display labels
 * (#842); every other field passes through raw. An empty map ⇒ full passthrough.
 */
function buildFormData(
  values: SubmissionValues,
  excluded: ReadonlySet<string>,
  applicantPaths: string[],
  groupByStep: boolean,
  fieldByPath: Map<string, Primitive>,
): Record<string, unknown> {
  const dropped = new Set(applicantPaths); // "stepId.fieldId"
  const result: Record<string, unknown> = {};

  const display = (
    stepId: string,
    fieldId: string,
    value: unknown,
  ): unknown => {
    const field = fieldByPath.get(`${stepId}.${fieldId}`);
    return field && isOptionField(field)
      ? resolveOptionDisplay(field, value)
      : value;
  };

  for (const [stepId, stepValue] of Object.entries(values)) {
    if (excluded.has(stepId)) continue;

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

/**
 * The programme code a form's recipe declares on its webhook mapping, or
 * undefined when it declares no mapped webhook. This is the code the CMS
 * expects when nothing narrows it further; catchment routing composes the
 * per-polyclinic code from it (see CatchmentRoutingService).
 */
export function programmeCodeFromProcessors(
  processors: readonly { type: string; config?: unknown }[],
): string | undefined {
  for (const processor of processors) {
    if (processor.type !== "webhook") continue;
    const mapping = (processor.config as { mapping?: unknown } | undefined)
      ?.mapping as { programmeCode?: string } | undefined;
    if (mapping?.programmeCode) return mapping.programmeCode;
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
 * not CaMS, and is always dropped.
 */
export function smokeAllowedProcessors<
  T extends { type: string; config?: unknown },
>(processors: readonly T[], programmeCodeOverride?: string): T[] {
  return processors.filter((processor) => {
    if (processor.type !== "webhook") return false;
    const mapping = (processor.config as { mapping?: unknown } | undefined)
      ?.mapping as { programmeCode?: string } | undefined;
    if (!mapping) return false;
    return isTestProgrammeCode(programmeCodeOverride ?? mapping.programmeCode);
  });
}

/**
 * Whether a form's submissions go to CaMS, so the application tracker can find
 * their reference: the recipe has a webhook processor with a `mapping` (a
 * mapped case payload), not a generic POST (#3046). The confirmation email's
 * tracker link and the chat's status lookup (#3419) both key off this.
 */
export function sendsToCams(
  processors: readonly { type: string; config?: unknown }[],
): boolean {
  return processors.some(
    (p) =>
      p.type === "webhook" &&
      Boolean((p.config as { mapping?: unknown } | undefined)?.mapping),
  );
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
      indexFields(contract),
    ),
    submitted_at: submittedAt,
    ...(higherRisk !== null &&
      higherRisk !== undefined && { higher_risk: higherRisk }),
    ...(contract && { form_id: contract.formId }),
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
  };
}
