import * as fs from "node:fs";
import * as path from "node:path";
import { evaluateFormConditions } from "@govtech-bb/form-conditions";
import type { PlacedForm } from "@govtech-bb/form-runtime";
import type {
  ServiceContract,
  ServiceContractRecipe,
  WebhookMapping,
} from "@govtech-bb/form-types";
import { hydrateForm } from "@/registry/hydrate-form";
import { SubmissionPipelineService } from "@/forms/submissions/submission-pipeline.service";
import type {
  SubmissionCreatedEvent,
  SubmissionValues,
} from "@/forms/submissions/submissions.types";
import { V2_ID } from "./v2-definition";

/**
 * A v2 submission as POST /submissions stores it (#59): the pipeline's stored
 * answers and audit trail, sent on as the `submission.created` event.
 */
export async function submitV2(
  definition: PlacedForm,
  values: SubmissionValues,
  event: Partial<SubmissionCreatedEvent> = {},
): Promise<SubmissionCreatedEvent> {
  const pipeline = new SubmissionPipelineService(
    { findById: () => null } as never,
    { findV2ByFormId: async () => ({ definition }) } as never,
    { verifySubmissionFiles: async () => ({}) } as never,
  );
  const { normalizedValues, auditTrail } = await pipeline.run({
    idempotencyKey: "k",
    formId: definition.id,
    values,
  });
  return {
    submissionId: "sub-1",
    referenceCode: "REF-1",
    formId: definition.id,
    idempotencyKey: "k",
    processors: [],
    values: normalizedValues,
    meta: auditTrail,
    ...event,
  };
}

/**
 * Answers to #5's worked example and its v1 recipe alike: v2 keys equal v1's
 * step and field ids. Applying for another person shows the person's page and
 * the permission question; the business page and the person's address
 * questions stay hidden, with stale answers.
 */
export const WORKED_EXAMPLE_ANSWERS = {
  "applying-for": {
    "applying-for": "another-person",
    "has-permission": "yes",
  },
  "personal-and-contact-details": {
    "applicant-first-name": "Jane",
    "applicant-last-name": "Doe",
    "applicant-telephone": ["+1 246 418 1234", "+1 246 418 5678"],
    "applicant-email": "jane@example.com",
    "applicant-address-line-1": "1 Bay Street",
    "applicant-parish": "st-michael",
  },
  "person-details": {
    "person-first-name": "Grace",
    "person-last-name": "Hopper",
    "person-same-address": "yes",
    "person-address-line-1": "stale",
  },
  "business-details": { "business-name": "Stale Ltd" },
  "operator-address": {
    "operator-address-line-1": "2 Broad Street",
    "operator-parish": "christ-church",
    "operator-address-coordinates": "13.1,-59.6",
  },
  "vehicle-details": [
    { "application-type": "new", "vehicle-registration-number": "M 1234" },
    { "application-type": "renew", "vehicle-registration-number": "M 5678" },
  ],
  declaration: { "declaration-confirmed": "confirmed" },
};

/** The worked example's v1 recipe, hydrated, with its processors. */
export const v1Recipe = () => {
  const recipe = JSON.parse(
    fs.readFileSync(
      path.resolve(__dirname, `../recipes/${V2_ID}.json`),
      "utf8",
    ),
  ) as ServiceContractRecipe & {
    processors: { type: string; config: { mapping?: WebhookMapping } }[];
  };
  return { recipe, contract: hydrateForm(recipe) };
};

/**
 * The same answers as v1 stores them for `contract`: the shown values and
 * the visibility its audit trail records, submitted at `submittedAt`.
 */
export function submitV1(
  contract: ServiceContract,
  values: SubmissionValues,
  event: Partial<SubmissionCreatedEvent> & { meta: { submittedAt: string } },
): SubmissionCreatedEvent {
  const cond = evaluateFormConditions(contract, values);
  const perStep = (byInstance: Map<string, Set<string>[]>) =>
    Object.fromEntries(
      [...byInstance].map(([stepId, sets]) => [
        stepId,
        sets.length === 1 ? [...sets[0]] : sets.map((s) => [...s]),
      ]),
    );
  return {
    submissionId: "sub-1",
    referenceCode: "REF-1",
    formId: contract.formId,
    idempotencyKey: "k",
    processors: [],
    ...event,
    values: cond.visibleValues as SubmissionValues,
    meta: {
      schemaVersion: 2,
      pinnedFormVersion: null,
      draftId: null,
      activeStepIds: [...cond.activeStepIds],
      hiddenStepIds: [...cond.hiddenStepIds],
      activeFieldIds: perStep(cond.activeFieldsByInstance),
      hiddenFieldIds: perStep(cond.hiddenFieldsByInstance),
      visitedPages: [],
      submittedAt: event.meta.submittedAt,
    },
  };
}
