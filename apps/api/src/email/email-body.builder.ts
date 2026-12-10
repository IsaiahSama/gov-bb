import { Injectable } from "@nestjs/common";
import { AppError } from "@/common/errors";
import { ConfigService } from "@nestjs/config";
import { OnEvent } from "@nestjs/event-emitter";
import NodeCache from "node-cache";
import MarkdownIt from "markdown-it";
import { DateTime } from "luxon";
import {
  type ContactDetails,
  type ServiceContract,
  type SubmissionValues,
  v2,
} from "@govtech-bb/form-types";
import {
  interpolateConfirmationMarkdown,
  resolveConditionalMarkdown,
} from "@govtech-bb/form-conditions";
import {
  type LogicResult,
  type PlacedForm,
  type RichTextContext,
  polyclinicContactItems,
  resolveRichText,
  segmentsToHtml,
} from "@govtech-bb/form-runtime";
import {
  type SummarySection,
  buildSubmissionSections,
  buildSubmissionSectionsV2,
  summaryValueToText,
} from "@govtech-bb/submission-summary";
import { FormDefinitionsService } from "../forms/form-definitions/form-definitions.service";
import {
  deriveHigherRiskSelection,
  deriveHigherRiskSelectionV2,
} from "../forms/submissions/derive-higher-risk";
import { readBackV2 } from "../forms/submissions/read-back-v2";
import {
  type SubmissionCreatedEvent,
  type SubmissionPaymentSummary,
  formSchemaVersionOf,
} from "../forms/submissions/submissions.types";

/** TTL for cached form contracts (seconds).
 *
 * The cache is keyed by `formId` alone. A form's recipe changes on a deploy,
 * or, with `RECIPE_SOURCE=api_v2`, when api v1 installs a new set from api_v2
 * without one (#3214); that install empties this cache (`forgetContracts`).
 * The TTL is a safety net that bounds memory.
 */
const CONTRACT_CACHE_TTL_SECONDS = 600; // 10 minutes

// Renders the form's authored confirmation markdown to HTML for the citizen
// email. Default options escape raw HTML in the source (html: false) — the
// content is trusted (recipe-authored) but there's no reason to allow inline
// markup, and it keeps the output to the headings/lists/emphasis authors use.
const markdownRenderer = new MarkdownIt();

// Steps suppressed from the notification email, per form. The in-chat
// `chat-feedback` form's declaration is auto-confirmed by the chat on the
// user's behalf — the recipe requires it (and the form-builder regenerates it
// on every republish), but the user never sees or confirms it (ADR 0084).
// Surfacing a "Declaration: I confirm" row the user never actually agreed to
// would be misleading, so it's dropped from the feedback email. Scoped per
// formId: a real application keeps its declaration in the MDA email as an
// audit record that the applicant did confirm it.
const SUPPRESSED_STEPS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["chat-feedback", new Set(["declaration"])],
]);
// The same for a v2 form (#67), by page role rather than step id (pages.ts).
const SUPPRESSED_ROLES: ReadonlyMap<
  string,
  ReadonlySet<v2.Page["role"]>
> = new Map([["chat-feedback", new Set(["declaration" as const])]]);

/** The part of the body built from the form's v1 contract or v2 definition. */
type EmailBody = Pick<
  EmailTemplateContext,
  "formTitle" | "sections" | "markdownHtml"
>;

const toEmailSection = (section: SummarySection): EmailSection => ({
  title: section.title,
  fields: section.fields.map((field) => ({
    label: field.label,
    value: summaryValueToText(field.value),
  })),
});

const higherRiskSection = (higherRisk: boolean): EmailSection => ({
  title: "Higher-risk assessment",
  fields: [
    {
      label: "Higher-risk items selected",
      value: higherRisk ? "Yes" : "No",
    },
  ],
});

type Item = { id: string; content: v2.RichText; items?: Item[] };

/**
 * A v2 confirmation page's content blocks as the email's HTML (#67), in
 * place of v1's markdown: the blocks and list items logic shows, each
 * reference filled and all text escaped (`segmentsToHtml`). A
 * `polyclinicContact` list takes `polyclinicContactItems`, as the
 * confirmation page does. An email has no callout or expandable, so their
 * text shows as paragraphs.
 */
function blocksToHtml(
  blocks: v2.ContentBlock[],
  {
    logic,
    context,
    polyclinicContact,
  }: {
    logic: LogicResult;
    context: RichTextContext;
    polyclinicContact?: string;
  },
): string {
  const html = (richText: v2.RichText) =>
    segmentsToHtml(resolveRichText(richText, context));
  const paragraph = (richText: v2.RichText) => {
    const inner = html(richText);
    return inner ? `<p>${inner}</p>\n` : "";
  };
  const list = (tag: string, items: string[]) =>
    items.length > 0 ? `<${tag}>\n${items.join("")}</${tag}>\n` : "";
  const block = (b: v2.ContentBlock): string => {
    if (!logic.visible[b.id]) return "";
    switch (b.kind) {
      case "heading":
        return `<h${b.config.level}>${html(b.content)}</h${b.config.level}>\n`;
      case "paragraph":
        return paragraph(b.content);
      case "callout":
      case "expandable":
        return (
          paragraph(b.content) + (b.config?.blocks ?? []).map(block).join("")
        );
      case "list": {
        const tag = b.config.ordered ? "ol" : "ul";
        const shown = logic.items[b.id] ?? {};
        // A nested list starts on its own line, as markdown-it writes it.
        const items = (entries: Item[]): string[] =>
          entries
            .filter((item) => shown[item.id])
            .map((item) => {
              const nested = list(tag, items(item.items ?? []));
              return `<li>${html(item.content)}${nested && `\n${nested}`}</li>\n`;
            });
        return (
          paragraph(b.content) +
          list(
            tag,
            Array.isArray(b.config.items)
              ? items(b.config.items)
              : polyclinicContactItems(polyclinicContact).map(
                  (item) => `<li>${html(item)}</li>\n`,
                ),
          )
        );
      }
    }
  };
  return blocks.map(block).join("");
}

export interface EmailField {
  label: string;
  value: string;
}

export interface EmailSection {
  title: string;
  fields: EmailField[];
}

/** An uploaded file delivered as a signed download link instead of an
 * attachment (e.g. when it would push the message over the SES size limit). */
export interface EmailFileLink {
  name: string;
  url: string;
}

export interface EmailTemplateContext {
  formTitle: string;
  submissionId: string;
  submittedAt: string;
  /** submittedAt split into Barbados-local date (dd/MM/yyyy) and time (HH:mm)
   * for the reviewer/MDA summary table. */
  submittedDate: string;
  submittedTime: string;
  processedAt: string;
  /** Four-digit year of `processedAt`, for the footer copyright line. */
  year: string;
  sections: EmailSection[];
  /** The form's authored confirmation guidance (`markdownContent` on the
   * submission-confirmation step) rendered to HTML — the same copy shown on
   * the live confirmation page. Undefined when the form authors none. Emitted
   * with a triple-stache: the source is trusted, recipe-authored content. */
  markdownHtml?: string;
  /** Set by the email processor, not by `build` — link delivery is a
   * per-recipient decision the builder has no visibility into. */
  fileLinks?: EmailFileLink[];
  /** Set by the email processor (config-derived), not by `build`: the public
   * department name (citizen acknowledgement) and the absolute coat-of-arms
   * image URL. */
  departmentName?: string;
  coatOfArmsUrl?: string;
  /** Set by the email processor, not by `build`: true when the form syncs to
   * CaMS via a mapped webhook, so the tracker can find the reference. */
  trackable?: boolean;
  /** Confirmed-payment details, forwarded from the post-payment
   * `submission.created` event. Rendered on the MDA/reviewer confirmation
   * email; undefined for non-payment submissions. */
  payment?: SubmissionPaymentSummary;
}

/**
 * Builds the rendering context for the generic `submission-confirmation`
 * email template from the submission payload.
 *
 * **Contract caching** — form contracts are fetched from the database once
 * per `formId:version` pair and cached in-process for
 * `CONTRACT_CACHE_TTL_SECONDS`. Because a published version is immutable,
 * the cached value is always correct, making repeated email sends (retries,
 * bulk submissions) cheap.
 *
 * **New forms work automatically** — context is derived entirely from the
 * service contract's steps and field labels, so any form created through the
 * dashboard is supported without code changes.
 *
 * **Field value formatting:**
 * - `radio` / single `select` — option label looked up from `options` list
 * - `checkbox` / multi `select` (`multiple: true`) — selected option labels joined with ", "
 * - `date`      — `{ day, month, year }` object formatted as e.g. "5 June 2026"
 * - `file`      — uploaded filenames joined with ", " (name falls back to the
 *   key's basename; items without a durable `key` are skipped — the file
 *   bytes are never inlined, only acknowledged by name)
 * - `show-hide` — skipped (layout-only; carries no user data)
 * - all others  — coerced to string
 *
 * **Visibility rules** mirror the form-runner:
 * - Steps absent from `activeStepIds` or in `hiddenStepIds` are omitted
 * - Fields absent from `activeFieldIds[stepId]` (when the key exists) or in
 *   `hiddenFieldIds[stepId]` are omitted
 * - When `activeFieldIds[stepId]` is **undefined** (e.g. future form versions
 *   that don't record per-field visibility) every non-hidden field is shown —
 *   a safe default that avoids silently empty emails
 * - Sections whose every field resolved to an empty value are omitted
 */
@Injectable()
export class EmailBodyBuilder {
  private readonly contractCache = new NodeCache({
    stdTTL: CONTRACT_CACHE_TTL_SECONDS,
  });
  /** Goes up on each install, so a read that spans one is not cached. */
  private contractGeneration = 0;

  constructor(
    private readonly formDefinitionsService: FormDefinitionsService,
    private readonly config: ConfigService,
  ) {}

  async build(payload: SubmissionCreatedEvent): Promise<EmailTemplateContext> {
    const { formTitle, sections, markdownHtml } =
      formSchemaVersionOf(payload.meta) === 2
        ? await this.bodyV2(payload)
        : await this.bodyV1(payload);
    const { meta, submissionId, referenceCode } = payload;

    const processedAt = new Date().toISOString();

    // Reviewer/MDA summary shows the submission moment in Barbados local time
    // (AST, UTC-4, no DST) split into date + time.
    const submitted = DateTime.fromISO(meta.submittedAt, {
      zone: "utc",
    }).setZone("America/Barbados");

    return {
      formTitle,
      // referenceCode is required on the event; ?? is defensive for payloads predating the field.
      submissionId: referenceCode ?? submissionId,
      submittedAt: meta.submittedAt,
      submittedDate: submitted.toFormat("dd/MM/yyyy"),
      submittedTime: submitted.toFormat("HH:mm"),
      processedAt,
      year: processedAt.slice(0, 4),
      sections,
      ...(markdownHtml && { markdownHtml }),
      ...(payload.payment && { payment: payload.payment }),
    };
  }

  /**
   * A v2 form's body (#67), from its definition, the stored answers and the
   * audit trail (`readBackV2`). The same sections and higher-risk signal as
   * the CAMS case, and the confirmation page's content blocks as its
   * guidance. Its declaration page is left out of the email for the forms
   * in `SUPPRESSED_ROLES`.
   */
  private async bodyV2(payload: SubmissionCreatedEvent): Promise<EmailBody> {
    const definition = await this.resolveDefinition(payload.formId);
    const { logic, context } = readBackV2(definition, payload);

    const roles = SUPPRESSED_ROLES.get(definition.id);
    const suppressed = new Set(
      definition.steps.flatMap((page) =>
        roles?.has(page.role) ? [v2.effectiveKey(page)] : [],
      ),
    );
    const sections: EmailSection[] = buildSubmissionSectionsV2({
      definition,
      logic,
      context,
    })
      .filter((section) => !suppressed.has(section.stepId))
      .map(toEmailSection);
    const higherRisk = deriveHigherRiskSelectionV2(definition, payload.values);
    if (higherRisk !== null) sections.push(higherRiskSection(higherRisk));

    const confirmation = definition.steps.find(
      (page) => page.role === "confirmation",
    );
    const markdownHtml = confirmation
      ? blocksToHtml(confirmation.elements as v2.ContentBlock[], {
          logic,
          context: {
            ...context,
            landingUrl: this.config.get<string>("app.landingUrl"),
          },
          polyclinicContact: payload.resolvedCatchment?.polyclinicContact,
        })
      : undefined;
    return { formTitle: definition.title, sections, markdownHtml };
  }

  private async bodyV1(payload: SubmissionCreatedEvent): Promise<EmailBody> {
    const contract = await this.resolveContract(payload.formId);

    const { meta, values } = payload;

    const suppressedSteps = SUPPRESSED_STEPS.get(contract.formId);

    // Ordering, section titles, field labels, option/date rendering and the
    // visibility filtering are shared with the mapped case webhook and the
    // printed confirmation through @govtech-bb/submission-summary. What stays
    // here is email-specific: the per-form step suppression below, and
    // flattening file nodes to the filename list this template renders.
    const sections: EmailSection[] = buildSubmissionSections({
      contract,
      values: values as SubmissionValues,
      visibility: meta,
    })
      .filter((section) => !suppressedSteps?.has(section.stepId))
      .map(toEmailSection);

    // Derived reviewer signal (#2065): when the form has a checkbox-accordion
    // field, surface whether any higher-risk category was selected so reviewers
    // can decide how the set-up is inspected. Null = the form has no such field,
    // so the section is omitted entirely rather than always reporting "No".
    const higherRisk = deriveHigherRiskSelection(
      contract,
      values as SubmissionValues,
    );
    if (higherRisk !== null) sections.push(higherRiskSection(higherRisk));

    // Authored confirmation guidance lives on the submission-confirmation step
    // regardless of step visibility, so read it straight off the contract
    // rather than the filtered `sections` (which only carry answered fields).
    // It's the same markdown the live confirmation page renders; parsing it
    // synchronously (marked.parse returns a string when async isn't enabled)
    // keeps the email copy in step with the page.
    const confirmationStep = contract.steps.find(
      (s) => s.stepId === "submission-confirmation",
    );
    // Fill any per-answer passages the body declares (#2068) — the inspection
    // wording, an organiser-only officer-request paragraph — from the submitted
    // values, using the same resolver the confirmation page resolves with, so
    // the branch in this email matches the branch on screen. Runs before token
    // interpolation below so a conditional passage may itself carry
    // `{polyclinic}` / `{landingUrl}`.
    const rawMarkdown = confirmationStep
      ? resolveConditionalMarkdown(confirmationStep, values as SubmissionValues)
      : undefined;
    // Substitute the resolved polyclinic into the `{polyclinic}` token so the
    // email names the polyclinic the request went to, and the landing origin
    // into `{landingUrl}` so an authored link to a service page is absolute —
    // an email has no base URL, so a root-relative href is simply dead. Shared
    // with the live confirmation page via interpolateConfirmationMarkdown so
    // the email and page copy can't drift (#2201).
    const markdownContent = interpolateConfirmationMarkdown(rawMarkdown, {
      polyclinic: payload.resolvedCatchment?.polyclinic,
      polyclinicContact: payload.resolvedCatchment?.polyclinicContact,
      landingUrl: this.config.get<string>("app.landingUrl"),
    });
    const markdownHtml = markdownContent
      ? markdownRenderer.render(markdownContent)
      : undefined;

    return { formTitle: contract.title, sections, markdownHtml };
  }

  /**
   * Resolves the responsible MDA's `contactDetails` from the form's service
   * contract, reusing the same per-`formId:version` contract cache as `build`.
   *
   * Used by the email processor to deliver to a `contactDetails.*`
   * recipientField (e.g. the MDA notification email) rather than to an address
   * the applicant submitted. Returns `undefined` when the contract carries no
   * `contactDetails` (it is optional) — the caller decides how to handle that.
   */
  async resolveContactDetails(
    payload: SubmissionCreatedEvent,
  ): Promise<ContactDetails | undefined> {
    const contract = await this.resolveContract(payload.formId);
    return contract.contactDetails;
  }

  /**
   * Fetches the form's service contract through the same per-`formId` cache as
   * `build`. Public so the email processor can walk the contract's file fields
   * when gathering upload attachments.
   */
  async resolveContract(formId: string): Promise<ServiceContract> {
    const cached = this.contractCache.get<ServiceContract>(formId);
    if (cached) return cached;
    const generation = this.contractGeneration;

    // Bypass the visibility gate (#2125): this builds the email for an
    // already-created submission, so the published contract must resolve
    // regardless of the form's current visibility (e.g. a draft/preview form).
    const contract = await this.formDefinitionsService.findByFormId({
      formId,
      bypassVisibility: true,
    });
    // An install during the read makes this contract stale: use it, don't keep it.
    if (generation === this.contractGeneration) {
      this.contractCache.set(formId, contract);
    }
    return contract;
  }

  /**
   * A v2 form's definition, whatever its visibility, as `resolveContract`
   * reads v1's. `findV2ByFormId` keeps each loaded definition's form, so
   * this needs no cache of its own. Public for the email processor (#22).
   */
  async resolveDefinition(formId: string): Promise<PlacedForm> {
    const form = await this.formDefinitionsService.findV2ByFormId({
      formId,
      bypassVisibility: true,
    });
    if (!form) throw AppError.notFound("Form definition", { formId });
    return form.definition;
  }

  /** api v1 now serves another set of recipes from api_v2 (#3214). */
  @OnEvent("form-recipes.installed")
  forgetContracts(): void {
    this.contractGeneration += 1;
    this.contractCache.flushAll();
  }
}
