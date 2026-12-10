import { Injectable, Logger } from "@nestjs/common";
import { HttpService } from "@nestjs/axios";
import { v2, type WebhookMapping } from "@govtech-bb/form-types";
import type {
  ISubmissionProcessor,
  ProcessorOutput,
} from "./submission-processor.interface";
import {
  formSchemaVersionOf,
  type SubmissionCreatedEvent,
} from "../submissions.types";
import { sign } from "./webhook-signature";
import { assertSafeUrl, UnsafeUrlError } from "./url-safety";
import { sanitizeForLog } from "@/common/log-sanitize";
import { buildMappedCasePayload } from "./webhook-mapping";
import { HttpPostError, idempotencyKey, timedPost } from "./http-post";
import { NonRetryableError } from "./non-retryable-error";
import { WebhookConfigError } from "./webhook-errors";
import { WebhookDestinationsService } from "@/forms/webhook-destinations/webhook-destinations.service";
import { FormDefinitionsService } from "../../form-definitions/form-definitions.service";
import { deriveHigherRiskSelection } from "../derive-higher-risk";
import { FormSubmissionRepository } from "../form-submission.repository";

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_SIGNATURE_HEADER = "X-Webhook-Signature";

interface WebhookEndpoint {
  env: string;
  path?: string;
}

/** A base URL plus a path on it, as an endpoint names them. */
const endpointUrl = (base: string, path = "") => {
  const relative = path.replace(/^\/+/, "");
  return relative
    ? new URL(relative, base.endsWith("/") ? base : `${base}/`).toString()
    : base;
};

/** The generic webhook's body, for v1 and v2 forms alike. */
const envelope = (payload: SubmissionCreatedEvent) =>
  JSON.stringify({
    event: "submission.created",
    version: "1",
    timestamp: new Date().toISOString(),
    data: {
      submissionId: payload.submissionId,
      formId: payload.formId,
      formVersion: payload.formVersion,
      values: payload.values,
      meta: payload.meta,
      submittedAt: payload.meta.submittedAt,
    },
  });

/** A failed request's code, such as ECONNREFUSED; never its message. */
export const errorCode = (err: unknown) => {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === "string") return code;
  return err instanceof Error ? err.name : "unknown";
};

type WebhookAuth =
  | { scheme: "hmac"; secret: string; signatureHeader?: string }
  | { scheme: "apiKey"; header: string; secretEnv: string }
  | { scheme: "none" };

/**
 * Generic outbound webhook. Two payload modes:
 *  - default "envelope": posts the raw submission ({event,version,data}).
 *  - "mapped" (when `config.mapping` is set): posts a flattened case payload
 *    ({code, programme_code, applicant, form_data, submitted_at}) built from the
 *    recipe's declarative field mapping — the generic replacement for the old
 *    case-management processor, with no form-specific logic baked into the API.
 *
 * A mapped (case-management) webhook carries **no** destination in the recipe:
 * its URL + `X-API-Key` secret resolve per-MDA from the `MDA_WEBHOOK_DESTINATIONS`
 * secret via the `form_config → mda_contact` ministry key (#1920/#2020), and a
 * miss fails loud (→ DLQ). A generic (envelope) webhook still takes its
 * endpoint/url + auth from the recipe/env.
 */
@Injectable()
export class WebhookProcessor implements ISubmissionProcessor {
  readonly type = "webhook" as const;
  private readonly logger = new Logger(WebhookProcessor.name);

  constructor(
    private readonly http: HttpService,
    private readonly destinations: WebhookDestinationsService,
    private readonly formDefinitions: FormDefinitionsService,
    private readonly submissions: FormSubmissionRepository,
  ) {}

  async process(payload: SubmissionCreatedEvent): Promise<ProcessorOutput> {
    if (formSchemaVersionOf(payload.meta) === 2) return this.processV2(payload);

    // Per-entry dispatch (issue #95): act on exactly the entry addressed by
    // processorIndex. Defaults to 0 for direct single-entry invocation.
    const index = payload.processorIndex ?? 0;
    const cfg = (payload.processors[index]?.config ?? {}) as Record<
      string,
      unknown
    >;

    const mapping = cfg["mapping"] as WebhookMapping | undefined;
    const method = (cfg["method"] as string | undefined) ?? "POST";
    const timeoutMs =
      (cfg["timeoutMs"] as number | undefined) ?? DEFAULT_TIMEOUT_MS;

    // Resolve the destination. A mapped (case-management) webhook resolves its
    // URL + secret per-MDA from MDA_WEBHOOK_DESTINATIONS (via form_config →
    // mda_contact ministry key) and fails loud (→ DLQ) on any miss. A generic
    // webhook takes its endpoint/url from the recipe/env.
    let url: string;
    let apiKeySecret: string | null = null;
    if (mapping) {
      const dest = await this.destinations.resolveWebhookDestination(
        payload.formId,
      );
      if (!dest) {
        throw new WebhookConfigError(
          `[webhook] no MDA destination for form "${sanitizeForLog(
            payload.formId,
          )}" — check its form_config ministry key and MDA_WEBHOOK_DESTINATIONS`,
        );
      }
      url = dest.url;
      apiKeySecret = dest.secret;
      // Ops-provided endpoint: SSRF guard (#287) before dispatch — require https
      // and refuse a host resolving to an internal address.
      await assertSafeUrl(url);
    } else {
      const resolved = this.resolveUrl(cfg, payload.submissionId);
      if (!resolved) return { kind: "completed" };
      url = resolved.url;
      // Only a recipe-supplied literal url is attacker-controllable; an
      // env-sourced endpoint is operator deploy config, so it is exempt.
      if (resolved.fromRecipe) await assertSafeUrl(url);
    }

    // Resolve the hydrated contract once when a mapping is present — reused for
    // the higher-risk signal (#2065) and to resolve option value-slugs to
    // display labels in form_data (#842). Bypass visibility (#2125):
    // dispatching for an already-created submission, so the published contract
    // must resolve even for a non-public (draft/preview) form. Mirrors the
    // email processor's contract access.
    const contract = mapping
      ? await this.formDefinitions.findByFormId({
          formId: payload.formId,
          bypassVisibility: true,
        })
      : null;

    // Derived reviewer signal (#2065): only mapped payloads carry it, and only
    // for forms with a checkbox-accordion field (deriveHigherRiskSelection
    // returns null otherwise, so the flag is omitted).
    const higherRisk = contract
      ? deriveHigherRiskSelection(contract, payload.values)
      : null;

    // Serialize once: the signature is computed over the exact string sent.
    const body = mapping
      ? JSON.stringify(
          buildMappedCasePayload({
            mapping,
            values: payload.values,
            referenceCode: payload.referenceCode,
            submittedAt: payload.meta.submittedAt,
            higherRisk,
            programmeCodeOverride: payload.resolvedCatchment?.programmeCode,
            contract: contract ?? undefined,
            // Already in hand — the labelled sections (#2587) cost no extra
            // I/O, and the audit trail is what keeps a branch-skipped question
            // out of the case rather than blank in it.
            visibility: payload.meta,
          }),
        )
      : envelope(payload);

    // Reserved headers are applied last so author-supplied custom headers cannot
    // override Content-Type, the auth header, or the idempotency key. The key
    // carries the index so each entry retries independently.
    const customHeaders = (cfg["headers"] as Record<string, string>) ?? {};
    const headers: Record<string, string> = {
      ...customHeaders,
      "Content-Type": "application/json",
      "X-Idempotency-Key": idempotencyKey(payload.submissionId, index),
    };
    if (mapping) {
      // Per-MDA API key from the resolved destination (sent as X-API-Key).
      headers["X-API-Key"] = apiKeySecret as string;
    } else if (!this.applyAuth(cfg, headers, body, payload.submissionId)) {
      return { kind: "completed" }; // auth configured to use env that isn't set
    }

    if (mapping) {
      // Mapped payloads carry applicant PII (name/email/phone in the body), so
      // we log only non-PII routing metadata — never the body. sanitizeForLog
      // strips control chars (log injection, CWE-117) from the env-sourced URL
      // and the reference code.
      this.logger.log(
        `[webhook] POST ${sanitizeForLog(url)} code=${sanitizeForLog(
          payload.referenceCode,
        )} programme=${
          payload.resolvedCatchment?.programmeCode ?? mapping.programmeCode
        } bytes=${body.length}`,
      );
    }

    await timedPost(this.http, url, body, { headers, timeoutMs, method });

    // CaMS has the case now. The status lookup reads this when the tracker has
    // no record yet (#3714). A failed write throws, so SQS retries the
    // hand-off, which CaMS treats as the same case. If it still fails on the
    // last attempt, the DLQ alert reads as a failed delivery although CaMS has
    // the case: a redrive is harmless and stamps it. (With SQS off, nothing
    // retries, and the application answers "sending" until it is re-sent.)
    if (mapping) await this.submissions.markCamsDelivered(payload.submissionId);

    this.logger.log(
      `[webhook] Delivered submission ${payload.submissionId} to ${url}`,
    );
    return { kind: "completed" };
  }

  /**
   * A v2 form's webhook (#19). It posts v1's envelope. `data.values` holds the
   * answers as #7 stores them: by page key, then question key, a repeating
   * page's entries as a list, and calculated values under `_calculated`.
   * `data.meta` is the audit trail, with `formSchemaVersion: 2`.
   *
   * - The entry is parsed again with v2's resolved schema, so a queued
   *   snapshot still holds an env-named endpoint and an API key paired with
   *   its own endpoint (#206, #208). One that fails is dropped, not retried:
   *   its snapshot can't change.
   * - The endpoint gets the https and public-host check, as CAMS's does.
   * - A missing endpoint or secret env var throws, so the delivery retries,
   *   then dead-letters with an alert. v1 skips it and reports success.
   * - Custom headers can't set a reserved header, in any letter case.
   * - Logs and errors name the env var, never the URL, a key or an answer:
   *   an endpoint without apiKey auth may still be named `…_KEY`.
   */
  private async processV2(
    payload: SubmissionCreatedEvent,
  ): Promise<ProcessorOutput> {
    const index = payload.processorIndex ?? 0;
    const id = payload.submissionId;
    const parsed = v2.resolvedProcessorSchema.safeParse(
      payload.processors[index],
    );
    if (!parsed.success || parsed.data.type !== "webhook") {
      const detail = parsed.success
        ? `type ${parsed.data.type}`
        : parsed.error.issues
            .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
            .join("; ");
      throw new NonRetryableError(
        `[webhook] processor ${index} of submission ${id} is not a v2 webhook: ${detail}`,
      );
    }
    const { endpoint, method, headers, auth, timeoutMs } = parsed.data.config;

    let url: string;
    try {
      url = endpointUrl(this.envV2(endpoint.env, id), endpoint.path);
      await assertSafeUrl(url);
    } catch (err) {
      if (err instanceof WebhookConfigError) throw err;
      // Retryable: a DNS lookup that failed may pass next time.
      const reason =
        err instanceof UnsafeUrlError ? err.reason : "is not a valid URL";
      throw new UnsafeUrlError(
        `[webhook] ${endpoint.env} ${reason} — submission ${id} not delivered`,
        reason,
      );
    }

    const body = envelope(payload);
    const reserved = [...v2.reservedWebhookHeaders];
    const authHeaders: Record<string, string> = {};
    if (auth && auth.scheme !== "none") {
      const secret = this.envV2(auth.secretEnv, id);
      const [name, value] =
        auth.scheme === "hmac"
          ? [
              auth.signatureHeader ?? DEFAULT_SIGNATURE_HEADER,
              sign(body, secret),
            ]
          : [auth.header, secret];
      reserved.push(name.trim().toLowerCase());
      authHeaders[name] = value;
    }
    const sent: Record<string, string> = {
      ...Object.fromEntries(
        Object.entries(headers ?? {}).filter(
          ([name]) => !reserved.includes(name.trim().toLowerCase()),
        ),
      ),
      "Content-Type": "application/json",
      "X-Idempotency-Key": idempotencyKey(id, index),
      ...authHeaders,
    };

    try {
      await timedPost(this.http, url, body, {
        headers: sent,
        timeoutMs: timeoutMs ?? DEFAULT_TIMEOUT_MS,
        method,
      });
    } catch (err) {
      const why =
        err instanceof HttpPostError
          ? `answered HTTP ${err.status}`
          : `failed (${errorCode(err)})`;
      // oxlint-disable-next-line preserve-caught-error -- the cause holds the URL, headers and the endpoint's reply, which may echo answers; none may reach a log.
      throw new Error(
        `[webhook] ${endpoint.env} ${why} — submission ${id} not delivered`,
      );
    }

    this.logger.log(`[webhook] Delivered submission ${id} to ${endpoint.env}`);
    return { kind: "completed" };
  }

  /** A v2 webhook's env var, which must be set. */
  private envV2(name: string, submissionId: string): string {
    const value = process.env[name];
    if (!value)
      throw new WebhookConfigError(
        `[webhook] ${name} not set — submission ${submissionId} not delivered`,
      );
    return value;
  }

  /** Literal `url` (recipe-supplied), or `endpoint.env` (base) + optional
   * `path` (operator deploy config). `fromRecipe` tells the caller whether the
   * url is attacker-controllable and so must pass the SSRF guard. Returns null
   * (and skips) when an env-sourced endpoint isn't configured. */
  private resolveUrl(
    cfg: Record<string, unknown>,
    submissionId: string,
  ): { url: string; fromRecipe: boolean } | null {
    const endpoint = cfg["endpoint"] as WebhookEndpoint | undefined;
    if (endpoint) {
      const base = process.env[endpoint.env];
      if (!base) {
        this.logger.warn(
          `[webhook] ${endpoint.env} not set — skipping submission ${submissionId}`,
        );
        return null;
      }
      return { url: endpointUrl(base, endpoint.path), fromRecipe: false };
    }
    const url = cfg["url"] as string | undefined;
    if (!url) {
      this.logger.warn(
        `[webhook] No url/endpoint configured — skipping submission ${submissionId}`,
      );
      return null;
    }
    return { url, fromRecipe: true };
  }

  /** Applies the configured auth to `headers`. Returns false when an env-sourced
   * key isn't set (caller skips). */
  private applyAuth(
    cfg: Record<string, unknown>,
    headers: Record<string, string>,
    body: string,
    submissionId: string,
  ): boolean {
    const auth = cfg["auth"] as WebhookAuth | undefined;
    if (auth) {
      if (auth.scheme === "hmac") {
        headers[auth.signatureHeader ?? DEFAULT_SIGNATURE_HEADER] = sign(
          body,
          auth.secret,
        );
      } else if (auth.scheme === "apiKey") {
        const key = process.env[auth.secretEnv];
        if (!key) {
          this.logger.warn(
            `[webhook] ${auth.secretEnv} not set — skipping submission ${submissionId}`,
          );
          return false;
        }
        headers[auth.header] = key;
      }
      return true;
    }
    // Legacy inline HMAC secret.
    const secret = cfg["secret"] as string | undefined;
    if (secret) {
      const signatureHeader =
        (cfg["signatureHeader"] as string | undefined) ??
        DEFAULT_SIGNATURE_HEADER;
      headers[signatureHeader] = sign(body, secret);
    }
    return true;
  }
}
