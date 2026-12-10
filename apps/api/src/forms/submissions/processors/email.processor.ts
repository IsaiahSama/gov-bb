import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { SendEmailCommand } from "@aws-sdk/client-sesv2";
import MailComposer from "nodemailer/lib/mail-composer";
import type Mail from "nodemailer/lib/mailer";
import Handlebars from "handlebars";
import { SesMailer } from "@/email/ses-mailer";
import { EmailTemplateService } from "@/email/email-template.service";
import {
  EmailBodyBuilder,
  type EmailFileLink,
} from "@/email/email-body.builder";
import { FilesService } from "@/files/files.service";
import { submissionKeyPrefix } from "@/files/submission-key";
import {
  classifyRecipientField,
  CONTACT_DETAILS_PREFIX,
  type RecipientKind,
  v2,
} from "@govtech-bb/form-types";
import type {
  ISubmissionProcessor,
  ProcessorOutput,
} from "./submission-processor.interface";
import {
  formSchemaVersionOf,
  type SubmissionCreatedEvent,
} from "../submissions.types";
import { readAnswer } from "../answers";
import { FormConfigService } from "@/forms/form-config/form-config.service";
import { CatchmentContactService } from "@/catchment/catchment-contact.service";
import { NonRetryableError } from "./non-retryable-error";
import { sendsToCams } from "./webhook-mapping";
import { redactPii } from "@/common/log-sanitize";
import { NotificationLogRepository } from "../notification-log.repository";
import { SUBMISSION_ID_TAG } from "../sqs/ses-event.types";
import { NotificationOutcome } from "@/database/entities/notification-log.entity";

// The detailed reviewer/MDA email: full field-by-field summary of the
// submission. Used for every recipient kind except the citizen.
const CONFIRMATION_TEMPLATE = "submission-confirmation";

// The citizen acknowledgement (the "submitted" recipient): a lightweight
// "we received your submission" with the reference and a short what-happens-next
// note, deliberately omitting the field-by-field dump that the reviewer copy
// carries — email is forwardable and retained, so the applicant's own answers
// don't need to ride along.
const RECEIVED_TEMPLATE = "submission-received";

// SESv2 SendEmail accepts messages up to 40 MB (after base64), but messages
// over 10 MB are bandwidth-throttled. Base64 inflates attachment bytes by
// 4/3, so a 7 MB raw budget (~9.3 MB encoded plus body and MIME framing)
// keeps sends near the throttle-free tier with ample headroom under the hard
// cap. Files beyond the budget are delivered as signed download links in the
// body instead.
const ATTACHMENT_BUDGET_BYTES = 7 * 1024 * 1024;

// TTL for signed download links embedded in the email body. A presigned URL
// is a bearer credential and email is forwardable and retained indefinitely,
// so this is deliberately much shorter than the 7-day upload-flow default —
// long enough to span a weekend before a reviewer opens the notification.
const EMAIL_LINK_TTL_SECONDS = 72 * 60 * 60;

/**
 * Splits a resolved recipient into one SES destination per inbox.
 *
 * mda_contact.mda_email (and so `config.mdaEmail`) may hold several inboxes as
 * one comma-separated string. SES needs one ToAddresses entry per address: a
 * comma inside a single entry is rejected outright ("Illegal address"), losing
 * the notification for every inbox at once (gov-bb #2301/#2302). Entries are
 * trimmed, empties dropped, and duplicates collapsed case-insensitively, keeping
 * the first spelling.
 */
export function splitRecipients(recipient: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of recipient.split(",")) {
    const address = raw.trim();
    const key = address.toLowerCase();
    if (!address || seen.has(key)) continue;
    seen.add(key);
    out.push(address);
  }
  return out;
}

/**
 * Who a v2 email goes to, as v1's kinds (processors.ts): an `{ answer }` is
 * the applicant's receipt, `departmentEmail` the MDA inbox from
 * `form_config` (v1's `config.mdaEmail`), `{ contact: "email" }` the form's
 * public contact, and a string a fixed address. `unknown` for anything else,
 * which the v2 schema refuses.
 */
export function recipientKindV2(recipient: unknown): RecipientKind | "unknown" {
  if (typeof recipient === "string") return "literal";
  if (typeof recipient !== "object" || recipient === null) return "unknown";
  if ("answer" in recipient) return "submitted";
  if ("contact" in recipient) return "contact";
  if ("context" in recipient) return "config";
  return "unknown";
}

/** An email entry's recipient, and what its format reads for the email. */
interface Recipient {
  kind: RecipientKind;
  /** Names the recipient in errors: v1's recipientField, or a v2 question
   *  id or kind. A v2 fixed address is named by its kind, not written out. */
  label: string;
  resolve(): Promise<{ recipient: string | undefined; defaulted: boolean }>;
  subject: string | undefined;
  formTitle(): Promise<string>;
  /** Page (step) key → its file questions' keys. */
  fileFields(): Promise<Map<string, Set<string>>>;
}

@Injectable()
export class EmailProcessor implements ISubmissionProcessor {
  readonly type = "email" as const;
  private readonly logger = new Logger(EmailProcessor.name);
  private readonly defaultRecipient: string;
  private readonly requireResolvedRecipient: boolean;

  constructor(
    config: ConfigService,
    private readonly mailer: SesMailer,
    private readonly templateService: EmailTemplateService,
    private readonly emailBodyBuilder: EmailBodyBuilder,
    private readonly filesService: FilesService,
    private readonly formConfigService: FormConfigService,
    private readonly catchmentContactService: CatchmentContactService,
    private readonly notificationLog: NotificationLogRepository,
  ) {
    this.defaultRecipient =
      config.get<string>("email.defaultRecipient") ?? "testing@govtech.bb";
    this.requireResolvedRecipient =
      config.get<boolean>("email.requireResolvedRecipient") ?? false;
  }

  async process(payload: SubmissionCreatedEvent): Promise<ProcessorOutput> {
    // Per-entry dispatch (issue #95): act on exactly the entry addressed by
    // processorIndex. Defaults to 0 for direct single-entry invocation;
    // production dispatch (listener/consumer) always sets it.
    //
    // Per-entry idempotency is solved by construction: a failed send throws and
    // SQS retries only this entry's message, so a sibling email (e.g. the
    // applicant confirmation vs. an MDA notification) is never re-sent on the
    // other's retry. The single entry can still re-send itself on retry —
    // inherent to SES at-least-once delivery, with no dedup available — which is
    // out of scope here.
    const index = payload.processorIndex ?? 0;
    const entry = payload.processors[index];

    // Defensive: per-entry dispatch never invokes us without a matching entry,
    // but a corrupted/out-of-range index should be a no-op, not a throw.
    if (!entry) return { kind: "completed" };

    const cfg = (entry.config ?? {}) as Record<string, unknown>;

    await this.processEntry(
      payload,
      formSchemaVersionOf(payload.meta) === 2
        ? this.recipientV2(payload, entry, index)
        : this.recipientV1(payload, cfg),
    );

    return { kind: "completed" };
  }

  /** A v1 entry: `recipientField` is a path or a reserved token. */
  private recipientV1(
    payload: SubmissionCreatedEvent,
    cfg: Record<string, unknown>,
  ): Recipient {
    const recipientField = cfg["recipientField"] as string | undefined;
    if (!recipientField) {
      // Config error: a recipe with no recipientField will never succeed on
      // retry, so fail non-retryably.
      throw new NonRetryableError(
        `No recipientField configured for submission ${payload.submissionId}`,
      );
    }

    // Classify once: recipient resolution and the uploads gate below both
    // derive from `kind` so they can never disagree. See classifyRecipientField
    // (@govtech-bb/form-types) for the literal/contact/config/submitted rules.
    const kind = classifyRecipientField(recipientField);
    // Cached, so naming the form costs no extra fetch on the MDA path
    // (uploads/body already resolve it).
    const contract = () =>
      this.emailBodyBuilder.resolveContract(payload.formId);
    return {
      kind,
      label: recipientField,
      resolve: async () => {
        if (kind === "config") return this.resolveConfigRecipient(payload);
        let recipient: string | undefined;
        if (kind === "literal") recipient = recipientField;
        else if (kind === "contact")
          recipient = await this.resolveContactRecipient(
            payload,
            recipientField,
          );
        else if (kind === "catchment")
          recipient = await this.resolveCatchmentRecipient(payload);
        else
          recipient = this.resolveSubmittedRecipient(payload, recipientField);
        return { recipient, defaulted: false };
      },
      subject: cfg["subject"] as string | undefined,
      formTitle: async () => (await contract()).title,
      fileFields: async () =>
        FilesService.collectFileFieldsByStep(await contract()),
    };
  }

  /**
   * A v2 entry (#22), checked again with v2's `resolvedProcessorSchema`, as
   * the listener checks the snapshot. The listener evaluates the subject
   * (#218) and an expression recipient, such as a lookup on the school,
   * which arrives as the address it picked (#247). So an entry still holding
   * an expression was never evaluated; the snapshot can't change, so it
   * fails non-retryably. The audience follows the recipient's kind, as in
   * v1: a picked address is a fixed one, and gets the MDA summary.
   */
  private recipientV2(
    payload: SubmissionCreatedEvent,
    entry: unknown,
    index: number,
  ): Recipient {
    const parsed = v2.resolvedProcessorSchema.safeParse(entry);
    if (!parsed.success || parsed.data.type !== "email")
      throw new NonRetryableError(
        `Email processor[${index}] on submission ${payload.submissionId} is not a resolved v2 email`,
      );
    const { recipient, subject } = parsed.data.config;
    const kind = recipientKindV2(recipient) as RecipientKind;
    const definition = () =>
      this.emailBodyBuilder.resolveDefinition(payload.formId);
    return {
      kind,
      label:
        typeof recipient === "object" && "answer" in recipient
          ? recipient.answer
          : kind,
      resolve: async () => {
        if (kind === "config") return this.resolveConfigRecipient(payload);
        let address: unknown;
        if (typeof recipient === "string") address = recipient;
        else if ("answer" in recipient)
          // #51's reader. It reads nothing on a repeating page, which the
          // definition check refuses anyway (repeat-scope).
          address = readAnswer(payload.values, {
            reference: recipient,
            form: await definition(),
          });
        else address = (await definition()).settings.contact?.email;
        return {
          recipient: typeof address === "string" ? address : undefined,
          defaulted: false,
        };
      },
      subject,
      formTitle: async () => (await definition()).title,
      fileFields: async () =>
        FilesService.collectFileFieldsByPage(await definition()),
    };
  }

  private async processEntry(
    payload: SubmissionCreatedEvent,
    target: Recipient,
  ): Promise<void> {
    // `recipient` and `defaulted` are declared out here so the catch block
    // can attribute the failure to the right recipient/outcome.
    const { kind, label: recipientField } = target;
    let recipient: string | undefined;
    let defaulted = false;

    // Wrap resolution + send so any failure (unresolved recipient or an SES
    // delivery error) throws. The caller surfaces it (SQS retry → DLQ / error
    // log) instead of silently dropping an undelivered email. Every terminal
    // outcome is also recorded to notification_log (best-effort) so an
    // undelivered MDA notification is visible and recoverable, never silent.
    try {
      ({ recipient, defaulted } = await target.resolve());

      const toAddresses = recipient ? splitRecipients(recipient) : [];
      if (!recipient || toAddresses.length === 0) {
        // Config error: the recipient resolved to nothing (e.g. a misconfigured
        // path, an empty contactDetails value, or a list of only commas). This
        // won't fix itself on retry, so fail non-retryably. NOTE: a resolver that
        // *throws* (DB/infra down) is a transient failure — it propagates to the
        // catch below and is re-wrapped as a normal, retryable error.
        await this.recordOutcome(
          payload,
          kind,
          NotificationOutcome.NO_RECIPIENT,
          { error: `Could not resolve recipient at "${recipientField}"` },
        );
        throw new NonRetryableError(
          `Could not resolve recipient at "${recipientField}"`,
        );
      }

      // A recipe can set its own subject; otherwise the default depends on the
      // audience. The citizen ("submitted") gets a generic acknowledgement; the
      // MDA/reviewer gets a notification naming the form (matching the detailed
      // template's heading).
      let subject = target.subject;
      if (!subject) {
        if (kind === "submitted") {
          subject = "Your form submission has been received";
        } else {
          subject = `A new submission has been received for ${await target.formTitle()}`;
        }
      }

      // Uploaded files travel only on MDA/reviewer emails. The citizen
      // confirmation ("submitted" recipient) stays lightweight: the citizen
      // already has their own files.
      const { attachments, fileLinks } =
        kind !== "submitted"
          ? await this.collectUploads(payload, await target.fileFields())
          : { attachments: [], fileLinks: [] };

      // Citizen ("submitted") gets the lightweight acknowledgement; every
      // other recipient (MDA/reviewer) gets the detailed summary.
      const templateId =
        kind === "submitted" ? RECEIVED_TEMPLATE : CONFIRMATION_TEMPLATE;
      const htmlBody = await this.resolveHtmlBody(
        payload,
        templateId,
        fileLinks,
      );
      const textBody = this.buildTextBody(payload, fileLinks);

      // Content.Simple cannot carry attachments, so sends with attachments
      // switch to a raw MIME message (issue #658). Attachment-free sends keep
      // the simple path unchanged.
      const content =
        attachments.length > 0
          ? {
              Raw: {
                Data: await this.buildRawMessage(
                  recipient,
                  subject,
                  htmlBody,
                  textBody,
                  attachments,
                ),
              },
            }
          : {
              Simple: {
                Subject: { Data: subject, Charset: "UTF-8" },
                Body: {
                  Text: { Data: textBody, Charset: "UTF-8" },
                  Html: { Data: htmlBody, Charset: "UTF-8" },
                },
              },
            };

      const result = await this.mailer.client.send(
        new SendEmailCommand({
          FromEmailAddress: this.mailer.from,
          // One entry per inbox. The raw MIME `To:` header above keeps the
          // comma-joined string, which is valid there; notification_log keeps
          // it too, so the Delivery view still shows the full list.
          Destination: { ToAddresses: toAddresses },
          Content: content,
          // EmailTags are forwarded to the SES event destination (SNS/EventBridge).
          // The submissionId tag also marks the send as tracked, so the
          // SesEventConsumer never discards its events as untracked.
          EmailTags: [{ Name: SUBMISSION_ID_TAG, Value: payload.submissionId }],
          ...(this.mailer.configurationSet && {
            ConfigurationSetName: this.mailer.configurationSet,
          }),
        }),
      );

      // Record the accepted send. A non-prod config.* recipient that fell back
      // to the default test inbox is flagged DEFAULTED (distinct from a real
      // SENT) so it stays queryable; the SES MessageId is the reconciliation key
      // a future SES-event consumer uses to fill delivery_status on this row.
      await this.recordOutcome(
        payload,
        kind,
        defaulted ? NotificationOutcome.DEFAULTED : NotificationOutcome.SENT,
        { recipient, providerMessageId: result.MessageId ?? null },
      );

      this.logger.log(
        `[email] Confirmation sent to ${redactPii(recipient)} for submission ${payload.submissionId}`,
      );
    } catch (err) {
      // A config error (unresolved recipient) is non-retryable — rethrow it
      // untouched so the consumer drops the message instead of retrying (its
      // outcome was already recorded above). Any other failure (SES delivery,
      // resolver/DB exception, or a prod missing-MDA recipient) is transient:
      // record it and wrap it as a normal error so SQS retries → DLQ.
      if (err instanceof NonRetryableError) throw err;
      const reason = err instanceof Error ? err.message : String(err);
      await this.recordOutcome(payload, kind, NotificationOutcome.FAILED, {
        recipient: recipient ?? null,
        error: reason,
      });
      throw new Error(
        `Failed to send email for recipientField "${recipientField}" on submission ${payload.submissionId}: ${reason}`,
        { cause: err },
      );
    }
  }

  /** Best-effort write of a send outcome to notification_log. Delegates to
   *  NotificationLogRepository.record, which never throws — the log must not
   *  become a new failure mode for email sending. */
  private recordOutcome(
    payload: SubmissionCreatedEvent,
    recipientKind: string,
    outcome: NotificationOutcome,
    fields: {
      recipient?: string | null;
      error?: string | null;
      providerMessageId?: string | null;
    } = {},
  ): Promise<void> {
    return this.notificationLog.record({
      submissionId: payload.submissionId,
      formId: payload.formId,
      referenceCode: payload.referenceCode,
      recipientKind,
      recipient: fields.recipient ?? null,
      outcome,
      error: fields.error ?? null,
      providerMessageId: fields.providerMessageId ?? null,
    });
  }

  /**
   * Resolves a recipient from submitted answer values.
   *
   * recipientField format: "stepId.fieldId". Only its first two segments are
   * read, as v1 did. On a repeatable step that yields `undefined`, for
   * "stepId.0.fieldId" too, which the caller treats as an unresolved
   * recipient.
   */
  private resolveSubmittedRecipient(
    payload: SubmissionCreatedEvent,
    recipientField: string,
  ): string | undefined {
    return readAnswer(
      payload.values,
      recipientField.split(".", 2).join("."),
    ) as string | undefined;
  }

  /**
   * Resolves the MDA recipient for the reserved "catchment.mdaEmail" token: the
   * catchment resolved at submission time (coordinate/parish routing) names the
   * serving polyclinic, and its inbox is read from `catchment_contact` here, at
   * send time, so a rotated address takes effect for anything still queued.
   *
   * Returns undefined when nothing resolved or that polyclinic has no stored
   * inbox — the caller then fails this entry NO_RECIPIENT (non-retryable),
   * isolated to this email by per-entry dispatch.
   */
  private async resolveCatchmentRecipient(
    payload: SubmissionCreatedEvent,
  ): Promise<string | undefined> {
    const polyclinic = payload.resolvedCatchment?.polyclinic;
    if (!polyclinic) return undefined;
    const email =
      await this.catchmentContactService.resolveMdaEmail(polyclinic);
    return email ?? undefined;
  }

  /**
   * Resolves a recipient from the form's service-contract contactDetails
   * (e.g. the MDA notification address). The recipientField after the
   * "contactDetails." prefix names the key to read (today only `email`).
   * Returns `undefined` when the contract has no contactDetails or the
   * requested key is absent/non-string. The caller (`processEntry`) then
   * throws for this entry; `process()` collects the failure and continues so
   * a sibling applicant email still sends (ADR 0014), then re-throws an
   * aggregated error so the unresolved recipient is surfaced, not silently
   * dropped.
   */
  private async resolveContactRecipient(
    payload: SubmissionCreatedEvent,
    recipientField: string,
  ): Promise<string | undefined> {
    const key = recipientField.slice(CONTACT_DETAILS_PREFIX.length);
    const contactDetails =
      await this.emailBodyBuilder.resolveContactDetails(payload);
    const value = contactDetails?.[key as keyof typeof contactDetails];
    return typeof value === "string" ? value : undefined;
  }

  /**
   * Resolves a recipient for the reserved "config.*" token from the
   * per-environment `form_config` → `mda_contact` directory (the private MDA
   * notification address). Returns `{ recipient, defaulted }`.
   *
   * On a **resolved miss** — no row (e.g. sandbox, or a freshly-migrated recipe
   * with no production row yet), no/deleted contact, or a blank `mda_email`:
   *   - if `MDA_REQUIRE_RECIPIENT` is set (production), it **throws a *retryable*
   *     error** so the send dead-letters and is recoverable by redrive once the
   *     recipient is configured — never silently misrouting a real MDA
   *     notification to the default test inbox (the summer-camp incident);
   *   - otherwise (non-prod), it degrades to the default test inbox with
   *     `defaulted: true` so the caller records the fallback rather than it
   *     being silent.
   *
   * A genuine infrastructure failure (DB unreachable) is *not* a resolved miss:
   * it propagates so the send retries (SQS → DLQ).
   */
  private async resolveConfigRecipient(
    payload: SubmissionCreatedEvent,
  ): Promise<{ recipient: string; defaulted: boolean }> {
    const mdaEmail = await this.formConfigService.resolveMdaEmail(
      payload.formId,
    );
    if (mdaEmail) return { recipient: mdaEmail, defaulted: false };

    if (this.requireResolvedRecipient) {
      throw new Error(
        `No MDA recipient configured for form "${payload.formId}" (config.* recipient) and MDA_REQUIRE_RECIPIENT is set — refusing to default to the test inbox`,
      );
    }

    return { recipient: this.defaultRecipient, defaulted: true };
  }

  /**
   * Gathers the submission's uploaded files for an MDA/reviewer email.
   * Files are attached while their combined raw size stays within
   * ATTACHMENT_BUDGET_BYTES (in submission order); the rest become signed
   * download links so the message never exceeds the SES size limit. A file
   * with unknown size (0) is linked rather than risking the budget.
   *
   * Failures here (contract fetch, S3 download) propagate — the entry fails
   * loudly and the SQS retry path re-attempts, rather than silently sending
   * the notification without the citizen's documents.
   */
  private async collectUploads(
    payload: SubmissionCreatedEvent,
    fileFields: Map<string, Set<string>>,
  ): Promise<{
    attachments: Mail.Attachment[];
    fileLinks: EmailFileLink[];
  }> {
    const entries = FilesService.collectFileEntries(fileFields, payload.values);

    // Uploaded keys are always issued under the submission's own form prefix
    // (see buildSubmissionKey). A submitted key outside it is forged — emailing
    // its bytes (or a signed link) would let a submitter exfiltrate another
    // form's object, so it is skipped entirely, never linked.
    const keyPrefix = submissionKeyPrefix(payload.formId);

    const attachments: Mail.Attachment[] = [];
    const fileLinks: EmailFileLink[] = [];
    let used = 0;
    for (const entry of entries) {
      if (!entry.key.startsWith(keyPrefix)) {
        this.logger.warn(
          `[email] Skipping file with foreign key ${JSON.stringify(entry.key)} on submission ${payload.submissionId}`,
        );
        continue;
      }
      // entry.size is client-reported, so it only pre-filters files that
      // can't fit; the budget itself is enforced on the actual downloaded
      // byte count — a lying size cannot push the message over the SES limit.
      if (entry.size > 0 && used + entry.size <= ATTACHMENT_BUDGET_BYTES) {
        const content = await this.filesService.getObjectBytes(entry.key);
        if (used + content.length <= ATTACHMENT_BUDGET_BYTES) {
          attachments.push({
            filename: entry.name,
            content,
            contentType: entry.type,
          });
          used += content.length;
          continue;
        }
      }
      fileLinks.push({
        name: entry.name,
        url: await this.filesService.getSignedReadUrl(
          entry.key,
          EMAIL_LINK_TTL_SECONDS,
        ),
      });
    }
    return { attachments, fileLinks };
  }

  /** Builds an RFC 2822 raw message — SES Content.Simple cannot carry
   * attachments, so attachment sends go through Content.Raw. */
  private async buildRawMessage(
    to: string,
    subject: string,
    html: string,
    text: string,
    attachments: Mail.Attachment[],
  ): Promise<Uint8Array> {
    const composer = new MailComposer({
      from: this.mailer.from,
      to,
      subject,
      text,
      html,
      attachments,
    });
    return composer.compile().build();
  }

  /**
   * Builds the HTML body for the confirmation email.
   *
   * Delegates to EmailBodyBuilder (which handles form contract fetching and
   * caching) then renders the given template (`templateId` — the citizen
   * acknowledgement or the detailed reviewer summary, chosen by recipient kind).
   * Falls back to a minimal inline table if either dependency is unavailable
   * or an error is thrown — ensuring the email is always sent.
   */
  private async resolveHtmlBody(
    payload: SubmissionCreatedEvent,
    templateId: string,
    fileLinks: EmailFileLink[] = [],
  ): Promise<string> {
    try {
      const ctx = await this.emailBodyBuilder.build(payload);
      if (fileLinks.length > 0) ctx.fileLinks = fileLinks;
      // Both templates carry the coat-of-arms branding. The department name and
      // tracker link are only used by the citizen acknowledgement, so resolve
      // them only for that template.
      ctx.coatOfArmsUrl = this.mailer.coatOfArmsUrl;
      if (templateId === RECEIVED_TEMPLATE) {
        ctx.trackable = sendsToCams(payload.processors);
        ctx.departmentName =
          (await this.formConfigService.resolveDepartmentName(
            payload.formId,
          )) ?? undefined;
      }
      const rendered = this.templateService.render(
        templateId,
        ctx as unknown as Record<string, unknown>,
      );
      if (rendered !== null) return rendered;
      this.logger.warn(
        `[email] Template render returned null for "${templateId}"`,
      );
    } catch (err) {
      this.logger.warn(
        `[email] Could not render confirmation template for form "${payload.formId}" — falling back to generic body`,
        err,
      );
    }

    return this.buildHtmlBody(payload, fileLinks);
  }

  private buildTextBody(
    payload: SubmissionCreatedEvent,
    fileLinks: EmailFileLink[] = [],
  ): string {
    const lines = [
      "Your submission has been received.",
      "",
      // referenceCode is required on the event; ?? is defensive for payloads predating the field.
      `Reference: ${payload.referenceCode ?? payload.submissionId}`,
      `Form:      ${payload.formId}`,
      `Submitted: ${payload.meta.submittedAt}`,
    ];
    if (fileLinks.length > 0) {
      lines.push(
        "",
        "Uploaded documents too large to attach (temporary download links):",
        ...fileLinks.map((l) => `- ${l.name}: ${l.url}`),
      );
    }
    return lines.join("\n");
  }

  private buildHtmlBody(
    payload: SubmissionCreatedEvent,
    fileLinks: EmailFileLink[] = [],
  ): string {
    // Citizen-supplied names/URLs are escaped with Handlebars' own escaper —
    // the same one the template path applies automatically.
    const esc = Handlebars.escapeExpression;
    const links =
      fileLinks.length > 0
        ? `\n      <p>Uploaded documents too large to attach (temporary download links):</p>
      <ul>${fileLinks
        .map((l) => `<li><a href="${esc(l.url)}">${esc(l.name)}</a></li>`)
        .join("")}</ul>`
        : "";
    // referenceCode is required on the event; ?? is defensive for payloads predating the field.
    return `
      <p>Your submission has been received.</p>
      <table>
        <tr><th>Reference</th><td>${payload.referenceCode ?? payload.submissionId}</td></tr>
        <tr><th>Form</th><td>${payload.formId}</td></tr>
        <tr><th>Submitted</th><td>${payload.meta.submittedAt}</td></tr>
      </table>${links}
    `.trim();
  }
}
