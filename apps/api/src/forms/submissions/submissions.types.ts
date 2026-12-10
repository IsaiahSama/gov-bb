import type { FormSubmissionEntity } from "@/database/entities/form-submission.entity";
import type { CatchmentResolution } from "@/catchment/catchment-routing.service";
import type { Processor, SubmissionValues } from "@govtech-bb/form-types";

// SubmissionValues now lives in @govtech-bb/form-types (the browser↔backend wire
// shape, single-sourced — #1399). Re-exported here so the many api consumers
// that import it from this module keep working.
export type { SubmissionValues };

export type FieldErrorMap = Record<string, string[]>;

export interface RepeatableStepErrors {
  _step?: string[];
  instances: FieldErrorMap[];
}

export type StepErrorBundle = FieldErrorMap | RepeatableStepErrors;
export type ValidationErrorBundle = Record<string, StepErrorBundle>;

export function isRepeatableStepErrors(
  v: StepErrorBundle,
): v is RepeatableStepErrors {
  return typeof v === "object" && v !== null && "instances" in v;
}

/** Legacy audit-trail shape — only emitted by rows persisted before v2. */
interface SubmissionAuditTrailV1 {
  schemaVersion: 1;
  pinnedFormVersion: string;
  draftId: string | null;
  activeStepIds: string[];
  hiddenStepIds: string[];
  activeFieldIds: Record<string, string[]>;
  hiddenFieldIds: Record<string, string[]>;
  visitedPages: number[];
  submittedAt: string;
}

/**
 * activeFieldIds / hiddenFieldIds are `string[][]` for repeatable steps
 * (one entry per instance), `string[]` otherwise.
 *
 * A v2 form's trail (`formSchemaVersion: 2`, #57) has the same fields, read
 * as its answers are grouped (#7): by page key, then question key, never by
 * id. What was shown is what the v2 runtime's logic decided.
 * - activeStepIds, hiddenStepIds: every page's key, shown or hidden. A page
 *   a goTo skips is hidden.
 * - activeFieldIds, hiddenFieldIds: every page's question keys, shown or
 *   hidden, so a hidden page lists all its questions as hidden. A repeating
 *   page always has one list per entry, even for one entry, and `[]` for
 *   none. A question repeat is one key: its answer is the list.
 */
export interface SubmissionAuditTrailV2 {
  schemaVersion: 2;
  /** Null post-#1196 when a submission resolves the canonical recipe (no
   *  pinned version); a semver string for pre-cutover / draft-sourced rows. */
  pinnedFormVersion: string | null;
  draftId: string | null;
  activeStepIds: string[];
  hiddenStepIds: string[];
  activeFieldIds: Record<string, string[] | string[][]>;
  hiddenFieldIds: Record<string, string[] | string[][]>;
  visitedPages: number[];
  submittedAt: string;
  /** The definition format the submission was validated against (#47): 1 for
   *  a v1 recipe, 2 for a v2 definition. Not this trail's own `schemaVersion`.
   *  Rows and queued messages from before #47 have none: read it with
   *  `formSchemaVersionOf`. */
  formSchemaVersion?: 1 | 2;
}

export type SubmissionAuditTrail =
  | SubmissionAuditTrailV1
  | SubmissionAuditTrailV2;

/** A submission's definition format; one from before the stamp was v1, and
 *  so is a row with no `meta` (the column is nullable). */
export const formSchemaVersionOf = (
  meta: SubmissionAuditTrail | null | undefined,
): 1 | 2 => (meta?.schemaVersion === 2 ? (meta.formSchemaVersion ?? 1) : 1);

export interface SubmissionCreatedEvent {
  submissionId: string;
  /** Human-readable reference code (e.g. "JPP-20260604-130732-9JZRZC").
   *  Prefer this over `submissionId` wherever a citizen-visible reference is
   *  displayed or emailed. */
  referenceCode: string;
  formId: string;
  /** Optional post-#1196 (version retired): absent → canonical recipe,
   *  present → pinned legacy version for an in-flight item. */
  formVersion?: string;
  idempotencyKey: string;
  processors: Processor[];
  values: SubmissionValues;
  meta: SubmissionAuditTrail;
  /**
   * Position of the single `processors[]` entry this event addresses. Set on
   * every dispatch path (SQS + direct) under per-entry dispatch — a handler
   * acts on exactly `processors[processorIndex]`. Optional only for the type:
   * the full snapshot stays on the payload so the index keeps
   * `${submissionId}:${index}` idempotency keys meaningful.
   */
  processorIndex?: number;
  /**
   * True when this submission came from the live smoke matrix (see
   * SubmitDto.isSmokeSubmission). Carried on the event so that any
   * `submission.created` consumer which triggers a real side-effect off
   * `formId`/config (rather than the `processors[]` the choke point filters) can
   * short-circuit on it. Today the only side-effect dispatcher is
   * `SubmissionProcessorListener` (`processors[]`-driven), so the choke-point
   * filter is sufficient — but a future formId-driven consumer must gate here
   * (#1252; ADR 0087 + its #3533 amendment).
   */
  isSmokeSubmission?: boolean;
  /**
   * Confirmed-payment details, present only on the event emitted after a
   * successful payment (PaymentWebhookService.fireDownstream). Surfaces the
   * amount received and EzPay transaction ID on the MDA/reviewer email.
   * Absent on non-payment submissions.
   */
  payment?: SubmissionPaymentSummary;
  /**
   * The polyclinic catchment resolved from the event location (coordinates →
   * point-in-polygon, else parish). Present only for forms with a
   * `catchmentRouting` block; drives webhook programme_code + the
   * `catchment.mdaEmail` recipient. Serialisable so it survives the SQS hop.
   */
  resolvedCatchment?: CatchmentResolution;
}

/** Confirmed-payment details carried on a post-payment `submission.created`
 * event and rendered on the MDA/reviewer confirmation email. */
export interface SubmissionPaymentSummary {
  /** Amount received, pre-formatted for display (e.g. "$50.00"). */
  amountReceived: string;
  /** EzPay transaction number. */
  transactionId: string;
}

/**
 * Emitted by the `PaymentProcessor` the moment an EzPay payment session is
 * freshly initiated for a submission (before the citizen pays). Drives the
 * pre-payment "payment required" email. Carries everything the email needs so
 * the listener never has to re-read the submission.
 */
export interface PaymentRequiredEvent {
  /** The citizen's email, resolved from the payment processor config. */
  customerEmail: string;
  formId: string;
  /** Optional post-#1196 (version retired): absent → canonical recipe. */
  formVersion?: string;
  referenceCode: string;
  submissionId: string;
  /** Amount due, in dollars. */
  amount: number;
  /** What the payment is for (the payment processor's description). */
  description: string;
  /** The EzPay-hosted payment page URL. */
  paymentUrl: string;
}

export interface SubmitDto {
  idempotencyKey: string;
  formId: string;
  /** Optional post-#1196: pre-cutover clients still send it; new ones omit it
   *  and the recipe resolves to the canonical file. */
  formVersion?: string;
  draftId?: string;
  values: SubmissionValues;
  /**
   * Set by the controller only when a request carries a valid
   * `X-Smoke-Submission` token (see SMOKE_SUBMISSION_TOKEN). When true the
   * service drops the processor array at the choke point — the submission still
   * persists, validates, and gets a reference code, but no email or
   * payment-gating processor runs. Lets the post-deploy live smoke matrix
   * exercise the real submit path without firing real side-effects (#1252).
   *
   * One exception (#3533, amends ADR 0087): a mapped (CaMS) webhook whose
   * sent programme code (the catchment-resolved code when the form is
   * catchment-routed, else `mapping.programmeCode`) is a reserved test code is
   * KEPT, so E2E J4 (#3011) can follow a submission into a CaMS test programme.
   * See `smokeAllowedProcessors` in `processors/webhook-mapping.ts`. Email,
   * payment, and any webhook on a real programme code are still dropped, so a
   * smoke submission never creates a real case, emails a citizen, or opens a
   * payment.
   */
  isSmokeSubmission?: boolean;
  /**
   * Set by the controller only when a request carries a valid
   * `X-Recipe-Preview` token (see RECIPE_PREVIEW_TOKEN). When true the
   * submission bypasses the #1646 visibility gate so a published-but-flagged
   * (non-public) form resolves and submits normally for a reviewer — today's
   * `?preview=` link (#1682). Fail-closed: absent/invalid token → undefined.
   */
  bypassVisibility?: boolean;
  /**
   * The browser tab's journey ID, set by the controller only when the
   * `X-Journey-Id` header holds a UUID (#3507). Logged on the
   * `submission_accepted` line, so it can be joined to the journey's
   * `form-submit` event. Never stored.
   */
  journeyId?: string;
}

type SubmitOutcome = "created" | "duplicate" | "in_progress";

export interface SubmitResult {
  outcome: SubmitOutcome;
  /** The stored row on a new submission. A replay sends only the fields
   *  clients read, never the stored answers or audit trail (#187), plus
   *  empty `values`/`meta` placeholders for older forms bundles until #199. */
  data:
    | FormSubmissionEntity
    | Pick<
        FormSubmissionEntity,
        | "id"
        | "referenceCode"
        | "formId"
        | "status"
        | "submittedAt"
        | "createdAt"
        | "updatedAt"
        | "idempotencyKey"
        | "values"
        | "meta"
      >;
  message: string;
  statusCode: number;
  /**
   * Name of the polyclinic the coordinate-based catchment router resolved for
   * this submission (e.g. "Maurice Byer Polyclinic"). Surfaced so the
   * confirmation page can tell the applicant which Environmental Health
   * Department their request went to. Absent when the form has no catchment
   * routing or nothing resolved. Never carries the MDA email.
   */
  resolvedPolyclinic?: string;
  /**
   * The routed polyclinic's single contact line (name + phone + email), shown
   * on the confirmation page in place of the full clinic list (#254). Absent
   * when the form has no catchment routing or nothing resolved — the page then
   * reads the shared all-clinics fallback.
   */
  resolvedPolyclinicContact?: string;
  /**
   * Whether the form sends to CaMS, so the application tracker can find this
   * reference and the chat's receipt can offer tracking (#3419). Read from the
   * recipe. Always set on a new submission; absent on a replay whose recipe no
   * longer resolves (unknown, not false).
   */
  trackable?: boolean;
  deferred?: {
    paymentUrl: string;
    paymentId: string;
    amount: number;
    description: string;
  };
}
