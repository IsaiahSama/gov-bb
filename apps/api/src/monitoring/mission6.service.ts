import { Injectable } from "@nestjs/common";
import { DataSource } from "typeorm";
import { FormDefinitionsService } from "@/forms/form-definitions/form-definitions.service";
import {
  isTestApplicant,
  parseNamedTestInboxes,
  type IdentityAnswers,
} from "./mission6-test-rule";

/** One service in one month (Barbados time, `YYYY-MM`). */
export interface Mission6ApplicationsRow {
  formId: string;
  month: string;
  applications: number;
  /** Internal only: how many were left out as team tests. */
  leftOutAsTests: number;
}

export interface Mission6PaymentsRow {
  formId: string;
  month: string;
  payments: number;
  /** Total settled, in BBD, rounded to cents. */
  amountBbd: number;
  /** Internal only: how many payments were left out as team tests. */
  leftOutAsTests: number;
}

/**
 * Feedback survey (exit-survey) responses for satisfaction (Mission 6, 6.6
 * and 6.8): how many responses in a month gave each combination of answers.
 * The combination is kept, not each question on its own, because "satisfied"
 * needs both answers of the same response. Counts only: no comments, no
 * submission ids.
 */
export interface Mission6SurveyRow {
  month: string;
  /** The form the feedback is about (one of our form ids), or null when none was recorded or it isn't one of our forms. */
  service: string | null;
  ease: SurveyEase | null;
  clarity: SurveyClarity | null;
  technicalProblem: "yes" | "no" | null;
  responses: number;
}

export interface Mission6Report {
  generatedAt: string;
  /** formId → the form's title, for every form that appears below. */
  services: Record<string, string>;
  applications: Mission6ApplicationsRow[];
  payments: Mission6PaymentsRow[];
  survey: Mission6SurveyRow[];
  /**
   * Internal only: survey responses about our own `e2e-` forms, left out.
   * The team's own feedback on real forms can't be told apart: the survey
   * asks for no name or email.
   */
  surveyLeftOutAsE2e: number;
}

// The exit survey's answer values (recipes/exit-survey.json, unchanged since
// June 2026). Anything else is returned as null, never passed through.
export const SURVEY_FORM_ID = "exit-survey";
const EASE = [
  "very-easy",
  "easy",
  "neither",
  "difficult",
  "very-difficult",
] as const;
const CLARITY = [
  "very-clear",
  "clear",
  "neither",
  "unclear",
  "very-unclear",
] as const;
type SurveyEase = (typeof EASE)[number];
type SurveyClarity = (typeof CLARITY)[number];
const oneOf = <T extends string>(
  allowed: readonly T[],
  v: unknown,
): T | null =>
  typeof v === "string" && (allowed as readonly string[]).includes(v)
    ? (v as T)
    : null;
// The service comes from the "Give feedback" link's ?source=, which a citizen
// can edit. So a value is passed on only when it is one of our forms (see
// surveyCounts); this pattern is the first, cheap check.
const FORM_ID = /^[a-z0-9][a-z0-9-]{0,99}$/;

// The applicant's identity answers: every answer whose field id mentions
// email or name, keyed "<stepId>.<fieldId>" (top-level answers by field id).
// Only these leave the database, never the full answers. A v2 row (#7) is
// read the same way: its page and question keys are today's step and field
// ids, and a repeating page is a list, which is skipped like a repeatable step.
// A repeated question's answer is a list too: it comes out as its JSON text,
// and isTestApplicant checks each address in it.
const IDENTITY_SQL = `(
  select jsonb_object_agg(k, v) from (
    select step.key || '.' || kv.key as k, kv.value as v
    from jsonb_each(case when jsonb_typeof(fs.values) = 'object' then fs.values else '{}'::jsonb end) step
    cross join lateral jsonb_each_text(case when jsonb_typeof(step.value) = 'object' then step.value else '{}'::jsonb end) kv
    where kv.key ~* '(email|name)'
    union all
    select top.key, top.value #>> '{}'
    from jsonb_each(case when jsonb_typeof(fs.values) = 'object' then fs.values else '{}'::jsonb end) top
    where jsonb_typeof(top.value) = 'string' and top.key ~* '(email|name)'
  ) ids
)`;

// Applications: submissions that reached the MDA (submitted, processing or
// complete). Drafts, unpaid and errored submissions are not applications.
// Dated by created_at (when the applicant pressed submit), not submitted_at:
// that is what the September services report used, so the figures stay
// comparable. For a paid form, a citizen who submits on 31 Oct and pays on
// 2 Nov is an October application with a November payment.
// created_at is UTC; Barbados is UTC-4 all year.
const APPLICATIONS_SQL = `
  select fs.form_id as "formId",
         to_char(fs.created_at - interval '4 hours', 'YYYY-MM') as month,
         ${IDENTITY_SQL} as identity
  from form_submissions fs
  where fs.status in ('submitted', 'processing', 'complete')`;

// Payments: successful EzPay transactions with a real (numeric) transaction
// number. The unique index on transaction_number makes each transaction count
// once. A payment EzPay settled for a different amount (payments.status
// 'mismatched') still counts, with the EzPay amount: the money was received,
// and the September services report counted these too. date_settled is EzPay's own Barbados local time, stored as given, so
// it is NOT shifted.
const PAYMENTS_SQL = `
  select p.form_id as "formId",
         to_char(pt.date_settled, 'YYYY-MM') as month,
         pt.amount::text as amount,
         ${IDENTITY_SQL} as identity
  from payment_transactions pt
  join payments p on p.id = pt.payment_id
  left join form_submissions fs on fs.id = p.submission_id
  where pt.status = 'success'
    and pt.transaction_number ~ '^[0-9]+$'
    and pt.date_settled is not null`;

// Survey responses that reached the service (the same statuses as an
// application), dated the same way. Each answer is read where the recipe puts
// it (step id, then field id), or top level for an older flat submission. A
// v2 response keeps those keys as its page and question keys (#7).
const SURVEY_SQL = `
  select to_char(fs.created_at - interval '4 hours', 'YYYY-MM') as month,
         coalesce(fs.values #>> '{difficulty-rating,referring-service}', fs.values ->> 'referring-service') as service,
         coalesce(fs.values #>> '{difficulty-rating,difficulty-rating}', fs.values ->> 'difficulty-rating') as ease,
         coalesce(fs.values #>> '{clarity-rating,clarity-rating}', fs.values ->> 'clarity-rating') as clarity,
         coalesce(fs.values #>> '{technical-problems,technical-problems}', fs.values ->> 'technical-problems') as "technicalProblem"
  from form_submissions fs
  where fs.form_id = $1
    and jsonb_typeof(fs.values) = 'object'
    and fs.status in ('submitted', 'processing', 'complete')`;

interface SurveyRaw {
  month: string;
  service: string | null;
  ease: string | null;
  clarity: string | null;
  technicalProblem: string | null;
}

interface ApplicationRow {
  formId: string;
  month: string;
  identity: IdentityAnswers;
}

interface PaymentRow extends ApplicationRow {
  amount: string;
}

const byFormThenMonth = (
  a: { formId: string; month: string },
  b: { formId: string; month: string },
) => a.formId.localeCompare(b.formId) || a.month.localeCompare(b.month);

/**
 * Count-only figures for the Mission 6 reporting page: applications and
 * payments by service and month, with team tests left out. No personal data
 * leaves this service: the identity answers are only used to apply the test
 * rule.
 */
@Injectable()
export class Mission6Service {
  constructor(
    private readonly dataSource: DataSource,
    private readonly formDefinitions: FormDefinitionsService,
  ) {}

  async report(): Promise<Mission6Report> {
    const namedInboxes = parseNamedTestInboxes(
      process.env.TEST_APPLICANT_EMAILS,
    );
    const [appRows, payRows, forms] = await Promise.all([
      this.dataSource.query<ApplicationRow[]>(APPLICATIONS_SQL),
      this.dataSource.query<PaymentRow[]>(PAYMENTS_SQL),
      this.formDefinitions.findAll(true),
    ]);
    // Our forms: the ones the API lists, plus any with applications, so
    // feedback about a retired form still counts.
    const ourForms = new Set([
      ...forms.map((f) => f.formId),
      ...appRows.map((r) => r.formId),
    ]);
    const survey = await this.surveyCounts(SURVEY_FORM_ID, ourForms);

    const applications = new Map<string, Mission6ApplicationsRow>();
    for (const r of appRows) {
      const key = `${r.formId}|${r.month}`;
      const row = applications.get(key) ?? {
        formId: r.formId,
        month: r.month,
        applications: 0,
        leftOutAsTests: 0,
      };
      if (isTestApplicant(r.identity, namedInboxes)) row.leftOutAsTests++;
      else row.applications++;
      applications.set(key, row);
    }

    const payments = new Map<string, Mission6PaymentsRow & { cents: number }>();
    for (const r of payRows) {
      const key = `${r.formId}|${r.month}`;
      const row = payments.get(key) ?? {
        formId: r.formId,
        month: r.month,
        payments: 0,
        amountBbd: 0,
        leftOutAsTests: 0,
        cents: 0,
      };
      if (isTestApplicant(r.identity, namedInboxes)) {
        row.leftOutAsTests++;
      } else {
        row.payments++;
        row.cents += Math.round(Number(r.amount) * 100);
      }
      payments.set(key, row);
    }

    const titles = new Map(forms.map((f) => [f.formId, f.title]));
    const services: Record<string, string> = {};
    for (const { formId } of [...applications.values(), ...payments.values()]) {
      services[formId] = titles.get(formId) ?? formId;
    }

    for (const r of survey.rows) {
      if (r.service && !services[r.service]) {
        services[r.service] = titles.get(r.service) ?? r.service;
      }
    }

    return {
      generatedAt: new Date().toISOString(),
      services,
      applications: [...applications.values()].sort(byFormThenMonth),
      payments: [...payments.values()]
        .map(({ cents, ...row }) => ({ ...row, amountBbd: cents / 100 }))
        .sort(byFormThenMonth),
      survey: survey.rows,
      surveyLeftOutAsE2e: survey.leftOutAsE2e,
    };
  }

  /**
   * Survey responses by month, service and combination of answers. Feedback
   * about one of our own `e2e-` forms is left out and only counted. The
   * team's own feedback on real forms can't be told apart (the survey asks
   * for no name or email), so it is counted like anyone's. The service is
   * passed on only when it is one of `ourForms`; anything else a citizen
   * could have put in the link becomes null. Public so the Postgres smoke
   * spec can point it at its own form id.
   */
  async surveyCounts(
    formId: string,
    ourForms: ReadonlySet<string>,
  ): Promise<{ rows: Mission6SurveyRow[]; leftOutAsE2e: number }> {
    const raw = await this.dataSource.query<SurveyRaw[]>(SURVEY_SQL, [formId]);
    const rows = new Map<string, Mission6SurveyRow>();
    let leftOutAsE2e = 0;
    for (const r of raw) {
      const shaped =
        typeof r.service === "string" && FORM_ID.test(r.service)
          ? r.service
          : null;
      // Checked on the shape, so feedback on an e2e form we don't list is
      // still left out.
      if (shaped?.startsWith("e2e-")) {
        leftOutAsE2e++;
        continue;
      }
      const service = shaped && ourForms.has(shaped) ? shaped : null;
      const row: Mission6SurveyRow = {
        month: r.month,
        service,
        ease: oneOf(EASE, r.ease),
        clarity: oneOf(CLARITY, r.clarity),
        technicalProblem: oneOf(["yes", "no"] as const, r.technicalProblem),
        responses: 0,
      };
      const key = [
        row.month,
        row.service,
        row.ease,
        row.clarity,
        row.technicalProblem,
      ].join("|");
      const e = rows.get(key) ?? row;
      e.responses++;
      rows.set(key, e);
    }
    // Month, then service, then each answer; a missing value sorts last.
    const by = (a: string | null, b: string | null) =>
      a === b ? 0 : a === null ? 1 : b === null ? -1 : a.localeCompare(b);
    return {
      leftOutAsE2e,
      rows: [...rows.values()].sort(
        (a, b) =>
          by(a.month, b.month) ||
          by(a.service, b.service) ||
          by(a.ease, b.ease) ||
          by(a.clarity, b.clarity) ||
          by(a.technicalProblem, b.technicalProblem),
      ),
    };
  }
}
