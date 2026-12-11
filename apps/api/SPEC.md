# `@govtech-bb/api` — Application Specification

The **`api`** app is the NestJS backend for the gov-bb Modular Forms platform. It exposes a REST API for retrieving published form definitions, persisting in-progress drafts, accepting finalised submissions, and dispatching those submissions to downstream processors (email confirmations, OpenCRVS forwarding, spreadsheet export, EzPay-gated payment collection).

This document captures the **intended feature set** of the application — what the API does for its callers and operators, not how each piece is wired internally.

> Companion to the monorepo-level [`/SPEC.md`](../../SPEC.md), which covers workspace layout, tooling, and shared packages.

---

## 1. Purpose

A single backend service that:

1. **Serves form definitions** — hydrates JSON form schemas stored in Postgres into fully-resolved contracts that frontend renderers (`apps/forms`) can consume.
2. **Manages form drafts** — lets clients save, resume, and abandon in-progress submissions, pinned to a specific form version.
3. **Accepts submissions** — validates payloads against the pinned form contract, persists them with an idempotency guarantee, and routes them through a configurable processor pipeline.
4. **Coordinates payment-gated submissions** — when a form declares a `payment` processor, the API integrates with the EzPay payment gateway, returning a hosted payment URL to the client and resuming downstream processing on a verified callback.
5. **Exports observability and operational signals** — OpenTelemetry traces and metrics, structured logs, health endpoints, and rate-limited entry points so the service can be safely operated in production.

---

## 2. Public HTTP Surface

All responses are wrapped in a uniform envelope (`{ status, message, data, statusCode, meta? }`) produced by `common/response.ts`. OpenAPI/Swagger documentation is served at **`GET /api-docs`** with bearer-auth scaffolding (the bearer enforcement itself is **not yet implemented** — see open questions).

### 2.1 Health

| Method | Path | Notes |
|---|---|---|
| `GET` | `/health` | Liveness probe. Returns `"OK"`. Throttling is bypassed (`@SkipThrottle`). |

### 2.2 Form Definitions  *(tag: `Form Definitions`)*

| Method | Path | Description |
|---|---|---|
| `GET` | `/form-definitions` | List the latest version of every published form (`{ formId, title }[]`). |
| `GET` | `/form-definitions/:formId` | Fetch the hydrated `ServiceContract` for a form. Accepts `?version=` to pin a specific version; otherwise returns the most recently created version. Processors are **stripped from the response** by default so the client never sees server-only config. |

Form definitions are stored as **recipes** (lightweight refs into the component registry) and **hydrated** on read into full schemas. Form versions are immutable — once a `(formId, version)` row exists, its `schema` does not change.

### 2.3 Form Drafts  *(tag: `Form Drafts`)*

| Method | Path | Description |
|---|---|---|
| `POST` | `/form-drafts` | Create a draft. The client supplies the `draftId` (so resuming is idempotent across devices/refreshes); the API pins `formVersion` at creation time. Calling `POST` with an existing `draftId` returns the existing draft unchanged. |
| `GET` | `/form-drafts/:draftId` | Read a draft (values + `lastActivePage` + status). |
| `PATCH` | `/form-drafts/:draftId` | Merge supplied `values` into the stored values (per-step shallow merge); update `lastActivePage`; refresh `lastActiveAt`. Rejects updates to drafts whose status is `abandoned`. |
| `DELETE` | `/form-drafts/:draftId` | Marks the draft `abandoned`. Returns `204 No Content`. |

Drafts have a **7-day inactivity TTL**. A daily cron job (`@Cron(EVERY_DAY_AT_MIDNIGHT)`) deletes drafts that are either marked `abandoned` or whose `lastActiveAt` is older than the TTL.

### 2.4 Submissions  *(tag: `Submissions`)*

| Method | Path | Description |
|---|---|---|
| `POST` | `/submissions` | Validate, persist, and dispatch a form submission. Requires the `Idempotency-Key` request header. Body is size-limited to **1 MiB** by `SubmissionPayloadSizePipe`. |
| `GET` | `/submissions/:reference/status` | Where an application has got to, for the chat (#3419). Public and unauthenticated, like the application tracker: the reference is the access. `200` with `data.kind` `found` (`status`, `updatedAt`, `formId`), `untracked` (`receivedAt`, `formId`), `sending` (`receivedAt`, `formId`) or `not_found`; `503` when the tracker can't answer. The chat sends `X-Chat-Caller-Token` to be throttled as one caller (§6.2). |

Submission semantics:

- **Idempotency.** The `Idempotency-Key` header is mandatory and stored uniquely. A retry with the same key for the same form returns the original submission's `id`, `referenceCode`, `formId`, `status` and `submittedAt` (`200`), never its `values` or `meta` (#187) (until #199 also `createdAt`, `updatedAt`, `idempotencyKey`, `values: {}` and `meta: null`, for forms bundles built before #187), or `202` if it is still being processed; a key already used by another form gets `409` (#182).
- **Optimistic concurrency.** The insert is a plain insert backed by the unique constraint on the key, so two in-flight retries cannot create duplicate rows: the loser answers as a replay of the winner (the same trimmed `data`) and runs no side effects.
- **Validation.** The submission pipeline runs in this order:
  1. **Shape expansion** — `expandSubmission` walks the contract and the payload to produce instance lists for repeatable steps, surfacing shape errors (e.g. instance count > step `max`).
  2. **Condition evaluation** — `evaluateFormConditions` (from `@govtech-bb/form-conditions`) computes the set of active vs hidden steps and fields, including per-instance visibility for repeatable steps.
  3. **Field validation** — only active fields on visible steps are validated against the contract's validation rules; repeatable steps additionally enforce the `min` count.
  4. **Normalisation** — `normalizeForStorage` strips values that belong to hidden steps/fields so persisted data matches what the user actually saw.
- **Audit trail.** Each row stores a `meta` object (`SubmissionAuditTrailV2`) recording the format of the definition it was validated against (`formSchemaVersion`, `1` or `2`, #47; absent on older rows, which read as `1`), pinned form version, draft id, visible/hidden step and field ids (per-instance for repeatables), visited pages, and the submission timestamp. V1 trails remain readable for backward compatibility.
- **Status lifecycle.** `submitted` (no payment) or `pending_payment` → `submitted` (after a successful EzPay callback). The schema also defines `draft`, `processing`, `complete`, `error` states; the latter three are not all written today but exist on the enum.
- **Deferred response.** If the form contract contains a `payment` processor, the response includes a `meta.deferred` block with the hosted EzPay URL, payment id, amount, and description so the client can redirect the user.
- **Trackable.** `meta.trackable` says whether the form sends to CaMS (`sendsToCams`), for the chat's receipt. Always true or false on a new submission. A replay works it out again from the recipe, and leaves it out if the recipe no longer resolves.

Status lookup semantics:

- **Reference.** Trimmed and uppercased, then matched exactly. Unknown, malformed and payment-pending (no `submitted_at`) all answer `not_found`, so a guess learns nothing extra.
- **Not CaMS.** A form whose recipe doesn't send to CaMS answers `untracked`.
- **CaMS.** The status comes from the application tracker's `GET /status/{reference}`, passed through unmapped (`received`, `in_progress`, `approved`, `rejected`, `closed`). With no tracker record, `cams_delivered_at` decides (#3714). The mapped webhook stamps it the first time CaMS accepts the hand-off (a 2xx). Stamped: `found` + `received` as of that moment, because the department has the application; a tracker record can be missing for a case CaMS has, since each ministry's cases from before it published statuses were never backfilled and the outbox takes a moment. Not stamped: `sending`, with `receivedAt` = `submitted_at`, because the hand-off is still under way, failed (operators are alerted) or was refused for good (`unknown_programme`, `file_threat_found`). It never says `received` until CaMS has accepted the application. Submissions from before the column existed were stamped with their `submitted_at`, so they keep the `received` they had. A smoke submission runs no webhook on a real programme, so on a CaMS form it answers `sending`; only one whose mapped webhook sends a reserved `E2E_` test programme code (`smokeAllowedProcessors`, #3533) is handed off and stamped. Whether a form goes to CaMS is read from its recipe as it is now, not as it was at submit time, so when a form moves from email to CaMS, its email-era submissions from after #3714 have no stamp and, with no tracker record, answer `sending` although the department has them by email. When moving a form, stamp them once, bounded to before the move so hand-offs that fail afterwards stay unstamped: `UPDATE "form_submissions" SET "cams_delivered_at" = "submitted_at" WHERE "form_id" = '<form>' AND "cams_delivered_at" IS NULL AND "submitted_at" IS NOT NULL AND "submitted_at" < '<time of the move, in UTC>'`. `submitted_at` has no time zone and is written from the API's clock, which is UTC, so a time given in Barbados time would end the bound 4 hours early.
- **Deleted recipe.** The tracker decides: a record answers `found`, none answers `untracked`.
- **Tracker failures.** Not configured, an address with no AWS region in its hostname, unreachable, slower than 5 s, a non-2xx or an unreadable body all answer `503`. The log line gives the reason, never the reference.

### 2.5 Payments  *(tag: `Payments`)*

| Method | Path | Description |
|---|---|---|
| `POST` | `/payments/ezpay/webhook` | EzPay server-to-server callback. Verified by HMAC signature (`X-EzPay-Signature` header, over the raw request body) when `EZPAY_WEBHOOK_VERIFY_SIGNATURE=true`: a missing or wrong signature is refused with `403` and never reaches payment confirmation. Otherwise returns `200 { acknowledged: true }` whatever the payment's outcome (paid, failed, pending, unknown reference). An error while confirming it propagates. When a paid submission can't be sent on because its form definition is gone (#229, which also alerts Slack), the route answers `404` for a v1 form and `500` for a v2 form. Other errors, such as EzPay's `check_api` being unreachable or a database error, answer `5xx`. EzPay may retry; its retry policy, including for a `404`, isn't documented here. The route is exempt from rate limiting because throttling EzPay's retries would drop legitimate callbacks. |
| `GET` | `/payments/ezpay/redirect` | EzPay post-payment **return redirect** (browser GET, configured merchant-side as the return URL). EzPay appends `rid` (our payment reference), `tx` (transaction number) and `payment_status`. Confirms the payment via the same verify-and-finalise core as the webhook — so a return alone is enough to finalise and send emails even if the webhook isn't configured — then `302`-redirects the citizen to the form's confirmation page (`${FORMS_BASE_URL}/forms/<formId>/?step=submission-confirmation&payment=success\|failed`). Confirmation is idempotent with the webhook; errors never block the citizen (logged, redirect proceeds). Exempt from rate limiting. |

---

## 3. Domain Modules

### 3.1 Form Definitions Module
- Read-only API. Lists and hydrates published form schemas.
- Hydration delegates to the **Registry** to resolve component/block refs.
- Strips server-side `processors` from outbound payloads unless the caller is the submission pipeline (which needs them for dispatch).

### 3.2 Form Drafts Module
- CRUD for client-managed draft ids.
- Pins the form version at draft creation so the form schema cannot drift under a user mid-flow.
- Owns the 7-day cleanup cron.

### 3.3 Submissions Module
The largest module. Houses:
- **Controller** — `POST /submissions` with payload-size pipe + tiered rate limit.
- **Status controller and service** — `GET /submissions/:reference/status`. `TrackerLookupClient` calls the application tracker's lookup API, SigV4-signed for `execute-api`.
- **Pipeline service** — expand → evaluate conditions → validate → fold errors → normalize.
- **Service** — idempotency check, transactional insert, payment-gating split, event emission.
- **Processor framework** — pluggable `ISubmissionProcessor` interface with five built-in implementations (see §4).
- **Async listener** — `submission.created` event handler that resolves processor configs (Expressions) and dispatches non-gating processors either in-process or onto SQS.
- **SQS producer / consumer** — durable async processing path with retry and DLQ semantics. Toggled by `SQS_ENABLED`.

### 3.4 Registry Module
- Resolves component/block refs (`components/<id>`, `blocks/<id>`) used inside form **recipes**.
- Two-tier lookup: in-memory **builtins** first (≈35 components, 8 blocks shipped with the API), then a database-backed **custom components** table cached for 60 s.
- Supports per-form **overrides** — recipes can override display fields on a built-in (`label`, etc.) without forking it; `fieldId` and `htmlType` cannot be overridden.

### 3.5 Payments Module
- **EzPay client** — wraps `ezpay_receivecart`, `check_api`, and `transactions_api` endpoints. Per-department API keys are resolved via `DepartmentKeyResolver` (parsed from the `EZPAY_DEPARTMENT_API_KEYS` JSON env var).
- **Webhook service** — verifies the EzPay status, reconciles the amount, writes a `payment_transactions` row, and on success transitions the linked submission from `pending_payment` to `submitted` (in a `FOR UPDATE` transaction) and re-emits `submission.created` to dispatch non-gating processors.
- **Reconciliation service** — every 5 minutes pulls the last 24 h of EzPay transactions, finds any local payments whose status hasn't converged, and replays them through the webhook handler. Guarded by a Postgres advisory lock so multiple API tasks don't double-process.
- **Abandoned-payment cleanup** — daily cron that marks `pending`/`initiated` payments older than 72 h as `cancelled`. It then reports paid-not-sent submissions (#229): every `success` payment whose submission is still `pending_payment` an hour after the payment last changed goes to Slack in one message (the oldest 50, then a count). It reports, never retries, and repeats daily until someone resolves the row. A Postgres advisory lock lets only one API task post.

### 3.6 Expressions Module
- Thin wrapper around `@govtech-bb/expressions` (JSON Logic + Luxon).
- Resolves dynamic processor configs at runtime (e.g. an `amount` that depends on the submission values) and re-validates the resolved shape against `resolvedProcessorSchema` — so a misbehaving rule fails with a typed error instead of crashing inside a processor.

### 3.7 Email Module
- **Template service** — loads compiled Handlebars templates from `src/email/templates/` keyed by filename. Ships with `submission-confirmation.hbs`; new forms can drop in a template whose basename matches their `formId`.
- **Body builder** — derives a section-per-step rendering context from the form contract and submission payload, honouring the audit trail's visibility info, formatting `select`/`radio`/`checkbox` values via their option labels, and caching contracts in-process for 10 minutes (form versions are immutable, so this is safe).

### 3.8 Telemetry Module
- Bootstraps the OpenTelemetry Node SDK in `tracing.ts` **before** Nest boots (auto-instrumentations + OTLP HTTP exporters for both traces and metrics). Telemetry is silently disabled if `OTEL_EXPORTER_OTLP_ENDPOINT` or `OTEL_SERVICE_NAME` is unset.
- Exposes a `MetricsService` with named counters: `form.submissions.total`, `form.submissions.duplicates`, `form.validation.failures`, `http.errors.total`.

---

## 4. Submission Processors

Processors are declared per-form (inside the contract's `processors` array) and dispatched after the submission row is persisted. Each implements `ISubmissionProcessor` with a string `type` and an optional `gatesPipeline: true` flag.

| Type | Behaviour | Gating |
|---|---|---|
| `email` | Sends a confirmation email via **AWS SES v2** to a recipient field resolved from the submission values. Body is rendered from a form-specific Handlebars template, falling back to a generic table layout. | No |
| `opencrvs` | `POST`s the submission payload to a configured OpenCRVS endpoint with an `X-Idempotency-Key` header (the submission id) so OpenCRVS dedupes retries. | No |
| `spreadsheet` | Appends the submission to an `.xlsx` workbook (file path configured per form). Idempotent — skips the row if the submission id is already present. | No |
| `webhook` | Generic outbound `POST` of the submission to an HTTP endpoint. The URL comes from either an env var (`config.endpoint.env` + optional `path` — operator deploy config) or a literal `config.url` in the recipe; a recipe-supplied literal must clear an SSRF guard (`https` only, no private/loopback/link-local hosts). Two payload modes: the default **envelope** (`{event, version, timestamp, data}`) or a flattened **mapped** case payload when `config.mapping` is set. Auth is `hmac` (signs the body), `apiKey` (header from env var), or `none` (plus a legacy inline-secret path). Sends `X-Idempotency-Key` (submission id + entry index) so each entry retries independently; skips (logs a warning) when a required env var is unset. | No |
| `payment` | Creates an EzPay payment, persists a `payments` row with status `initiated`, and returns the hosted EzPay URL to the client in the response's `meta.deferred` block. Downstream non-gating processors run **only after** the EzPay webhook confirms `Success`. | **Yes** |

**Dispatch flow:**
1. The synchronous `SubmissionsService` splits processors into gating vs non-gating.
2. If a gating processor exists (currently only `payment`), it runs inline so the response can carry the deferred URL; non-gating processors are not emitted yet.
3. Otherwise, `submission.created` is emitted on the in-process EventEmitter.
4. `SubmissionProcessorListener` resolves processor configs (Expressions), and for each non-gating processor either:
   - **`SQS_ENABLED=true`** — enqueues a `SubmissionSqsMessage` onto the shared queue. The `SqsConsumerService` long-polls (20 s), routes by `processorType`, deletes on success, and lets SQS auto-retry/DLQ on failure. Malformed messages are deleted. A message whose type has no registered handler (only on deploy skew, since the listener never queues one) is retried like a delivery failure, then dead-letters with the terminal-failure Slack alert, so it can be redriven once the handler is back.
   - **Direct path** — invokes the processor in-process, logging failures (no automatic retry).

   In both modes, an entry whose type has no registered handler is not sent: the listener records it with `markProcessorsFailed` and sends the terminal-failure Slack alert (never for a smoke submission). Gating entries are never recorded or alerted here.

   A v2 entry that can't be resolved is not sent either: the listener records it with `markProcessorsFailed` and sends the terminal-failure Slack alert, with a fixed reason and no value (#252). That happens to one entry when it has a Missing or Invalid value, such as an MDA email's recipient, or a config that fails v2's resolved schema, such as a subject that is Invalid or isn't text. It happens to every non-gating entry when the form's v2 definition can't be loaded (missing, or a database error) or its logic throws; that alert has its own reason, and one with no handler gets the no-handler alert instead. As in the consumer, only a webhook, CAMS or email entry is alerted, never the citizen's receipt (a bare `{ answer }` recipient), and never a smoke submission. An email subject expression that evaluates to Missing, empty or only whitespace isn't a failure: the email is sent with the default subject, as when none is set (#239). A literal subject is sent as typed.

---

## 5. Persistence

PostgreSQL via TypeORM. Migrations live under `src/database/migrations/` and run automatically on boot before the app accepts traffic. `DB_SYNCHRONIZE` is gated to development only.

| Table | Purpose |
|---|---|
| `custom_components` | DB-backed registry entries surfaced by `RegistryService` (cached in-process for 60 s). |
| `form_drafts` | Client-managed `draft_id`, pinned `form_version`, merged values, last active page, status, `last_active_at`. |
| `form_submissions` | Final submissions. Unique on `idempotency_key`; carries `values`, `meta` audit trail, status, `submitted_at`. |
| `payments` | One row per gated submission (unique on `submission_id`). Tracks provider, department, payment code, expected amount, provider token/URL, status. |
| `payment_transactions` | Append-only transactions reported by EzPay (unique on `transaction_number`); preserves the raw provider response. |

Production deployments verify the database TLS certificate; the `DB_SSL_CA` env var can point at a PEM file or contain the PEM directly (for RDS regional CA bundles).

---

## 6. Cross-Cutting Concerns

### 6.1 API hygiene
- **Helmet** with CSP disabled (the API only serves Swagger UI; the web app applies CSP at the Amplify layer).
- **CORS** restricted to `CORS_ORIGIN` (comma-separated list supported). Production env validation forbids `*` or `localhost`.
- **Global ValidationPipe** with `whitelist: true` and `forbidNonWhitelisted: true` — unknown fields are rejected.
- **Global response interceptor** that respects the envelope's `statusCode`, and a **global exception filter** that converts every error into the same envelope, tags the active OTEL span with the error, and increments error counters.
- **Body limit** of 1 MiB at the Express layer plus a 1 MiB pipe on `POST /submissions`. The submission DTO additionally caps instance counts at 500 per step and 2000 total.

### 6.2 Rate limiting
Three tiers configured globally (`short`/`medium`/`long`) and tuned per controller:

| Route | short | medium | long |
|---|---|---|---|
| Default (`@nestjs/throttler` global) | 5 / 10 s | 60 / 60 s | 1000 / 1 h |
| `/form-definitions/*` | 20 / 10 s | 120 / 60 s | (default) |
| `/form-drafts/*` | 5 / 10 s | 30 / 60 s | (default) |
| `POST /submissions` | 3 / 10 s | 10 / 60 s | 50 / 1 h |
| `GET /submissions/:reference/status` | (default) | (default) | (default) |
| `GET /submissions/:reference/status` with a valid `X-Chat-Caller-Token` | 50 / 10 s | 300 / 60 s | 3000 / 1 h |
| `/health`, `/payments/ezpay/webhook`, `/payments/ezpay/redirect` | bypassed | bypassed | bypassed |

The status lookup is on the global default per IP, except for the chat (#3623). Every chat lookup comes from the chat's server, so per IP the whole chat would share one client's limit. A lookup carrying `X-Chat-Caller-Token` equal to `CHAT_CALLER_TOKEN` is counted on one counter for the whole chat, whatever address it comes from, with the higher limits above. A missing or wrong token is limited per IP, on the same counter as before. The chat limits each of its own users itself (govtech-bb/govbb-chatbot#173). The rule is on this route only (`chat-caller-throttle.ts`), so the token raises no other limit. Unset `CHAT_CALLER_TOKEN` ⇒ nobody gets the chat limit.

The counters are per-process and in-memory — multi-task deployments rely on AWS WAF as the authoritative rate limiter.

### 6.3 Observability
- OpenTelemetry SDK boots in `tracing.ts` (must be imported first in `main.ts`).
- Filesystem and DNS auto-instrumentations are disabled to reduce noise.
- A `TracingInterceptor` decorates every request span; the exception filter records errors on the active span.
- Metrics flush every 30 s over OTLP HTTP.

### 6.4 Configuration & env validation
- `ConfigModule` is global, loads typed config namespaces (`app`, `database`, `email`, `spreadsheet`, `sqs`, plus `EZPAY_*` direct reads), and validates the environment with **Joi** at boot.
- Joi rules enforce: production CORS safety, mandatory database creds, conditional SQS vars (only required when `SQS_ENABLED=true`), conditional EzPay webhook secret, and required EzPay base URL + department-keys JSON.
- `FORMS_BASE_URL` — public forms site origin the EzPay return redirect bounces the citizen to. When empty it falls back to the first `CORS_ORIGIN` entry (the forms site on every deployed env), so it only needs setting if the two diverge.
- `API_V2_URL` — api_v2 origin. When set, `GET /services` lists api_v2's `GET /catalog` (cached 60 s per instance, last good copy on a failed refresh, `503` on a cold failure) with api_v2's visibility, ignoring `service_status`; the read sends `RECIPE_PREVIEW_TOKEN` as `x-preview-token`, so the two secrets must match. When empty, the build-time snapshot + `service_status` (#3249).
- `LANDING_BASE_URL` — public landing site origin, substituted into a recipe's `{landingUrl}` confirmation token so authored links to a service page point at this environment's landing site. Both confirmation surfaces sit off the landing origin (the page is served from the forms host; an email has no base URL at all), so a root-relative link would be broken on each. When empty, `@govtech-bb/form-conditions` substitutes the shared prod fallback `https://alpha.gov.bb` — the same fallback the forms app's `VITE_LANDING_URL` uses, so page and email can't diverge.

### 6.5 Boot sequence (`main.ts`)
1. Import `./tracing` first to initialise OTEL before any Nest code.
2. Create the Nest app with `rawBody: true` (needed for EzPay HMAC verification on the webhook).
3. Apply Helmet, CORS, global filter / interceptors / pipes.
4. **Run pending TypeORM migrations** before binding the port — idempotent because TypeORM tracks applied migrations.
5. Build the Swagger document and mount it at `/api-docs`.
6. `app.listen(API_PORT)`.

### 6.6 Scheduled work
| Job | Cadence | Owner |
|---|---|---|
| Expired draft cleanup | Daily at midnight | `FormDraftsService.cleanupExpired` |
| Abandoned payment cleanup | Daily at 02:00 | `AbandonedPaymentCleanupService` |
| EzPay reconciliation | Every 5 minutes | `PaymentReconciliationService` (advisory-locked) |

### 6.7 Deployment
- Multi-stage Dockerfile builds the API in the monorepo context, drops to a non-root `app` user, embeds the AWS RDS global CA bundle for TLS verification, and exposes port `3001`.
- Migrations and Handlebars templates are explicitly copied into the runtime image.
- The image is deployed to **AWS Fargate** via the monorepo's GitHub Actions workflows (`deploy-sandbox.yml`, `deploy-prod.yml`).

---

## 7. Configuration Surface (environment variables)

Required:
- `DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, `DB_NAME`
- `EZPAY_BASE_URL`, `EZPAY_DEPARTMENT_API_KEYS` (JSON map of department → API key)

Optional / conditionally required:
- `API_PORT` (default `3001`), `CORS_ORIGIN` (default `http://localhost:3000`; production-only safety check forbids `*` and localhost)
- `DB_SYNCHRONIZE`, `DB_LOGGING`, `DB_SSL_CA`
- `OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_ENDPOINT` (both required for telemetry to be enabled)
- `SES_REGION`, `SES_FROM_ADDRESS` (default `noreply@gov.bb`), `SES_CONFIGURATION_SET`
- `SPREADSHEET_EXPORT_DIR` (defaults to `<cwd>/exports`)
- `SQS_ENABLED`, `SQS_REGION`, `SQS_QUEUE_URL`, `SQS_ENDPOINT` (LocalStack)
- `SQS_MAX_RECEIVE_COUNT` (default `3`; must mirror the queue's AWS-side redrive policy — the consumer uses it to detect the terminal attempt that fires the operator alert)
- `SLACK_ALERTS_WEBHOOK_URL` (Slack incoming webhook for operator alerts: a submission dispatch that permanently failed, #2168; a processor with no registered handler, #224; a v2 entry that can't be resolved, #252; a paid submission not sent on, #229. Unset ⇒ silent no-op, logged once at boot)
- `EZPAY_WEBHOOK_VERIFY_SIGNATURE`, `EZPAY_WEBHOOK_SECRET`
- `TRACKER_LOOKUP_API_URL` (the application tracker's lookup API, its `lookup_api_endpoint`. Calls are SigV4-signed with the task role, except to `localhost`. Unset ⇒ CaMS status lookups answer `503`; everything else works)
- `CHAT_CALLER_TOKEN` (the chat's caller token, #3623: the same value as the chat's `chat-caller-token` secret. Status lookups carrying it are throttled as one caller, §6.2. Unset ⇒ every lookup is throttled per IP. Never logged)

---

## 8. Notable Conventions & Invariants

- **Form versions are immutable** once written. Drafts and submissions store a pinned `formVersion` so schema drift cannot break user flows.
- **Recipes vs schemas** — the database stores lightweight recipes (refs into the Registry); only hydrated schemas are returned over the wire.
- **Idempotency** is enforced at three layers — client-supplied `draftId` for drafts, `Idempotency-Key` header for submissions, `submissionId` reused as the OpenCRVS dedupe key and as the spreadsheet uniqueness column.
- **Visibility is normalised**, not just rendered — hidden steps/fields are stripped from persisted values, and the audit trail records exactly which fields the user saw.
- **Repeatable steps are first-class** throughout the pipeline: per-instance validation, per-instance audit trail, and per-instance email rendering.
- **All endpoints return the same envelope** (`{ status, message, data, statusCode, meta? }`); errors flow through the same shape via `GlobalExceptionFilter`.

---

## 9. Open Questions / Not Yet Resolved

The following items showed up during exploration but I could not confidently classify them as features vs scaffolding. Flagging here for the team to clarify:

1. **Authentication / authorisation.** Swagger is set up with `addBearerAuth` and controllers carry `@ApiBearerAuth`, but I could not find a `JwtAuthGuard` or any guard that actually verifies a bearer token — only the global `ThrottlerGuard` is registered. **Is the API meant to be authenticated, and if so by what mechanism (JWT? IAM SigV4? an upstream API gateway?)** Or is auth deliberately handled at the WAF/ALB layer and the bearer tag is just decorative for now?
2. **Submission statuses `draft`, `processing`, `complete`, `error`.** The `FormSubmissionStatus` enum defines these but the code only writes `submitted`, `pending_payment` (and reads `processing` defensively). Are these reserved for upcoming features (async pipeline state machine?) or stale leftovers?
3. **Pre-v2 audit-trail support (`SubmissionAuditTrailV1`).** The email body builder has a compatibility branch for V1 trails. Is V1 still produced anywhere, or can it be retired?
4. **Public form definition listing.** `GET /form-definitions` returns every published form with no filtering, no pagination, and no auth. Intended behaviour, or a stub awaiting publish-state filtering / catalogue-style discovery?
5. **Per-form `processors` strip on `GET /form-definitions/:formId`.** Processors are removed from the response unless `includeProcessors=true` is passed by an internal caller. The HTTP controller never sets the flag, so external clients can never request processors. Is that the permanent contract (processors are private), or is there a future read path that exposes them to authenticated callers?
6. **EzPay reconciliation lock key.** Hardcoded to `91337` (`RECONCILIATION_LOCK_KEY`). Probably fine, but worth confirming the value doesn't collide with any other advisory-lock convention in the org.
7. **SES configuration set + multi-region.** `email.region` defaults to `us-east-1`. Is there a deliberate region choice for Barbados-bound traffic, or is this just the SDK default that nobody has revisited?
8. **Spreadsheet processor file location.** It writes to a local directory inside the container (`<cwd>/exports`). On Fargate that is ephemeral. Is the spreadsheet processor production-active (in which case it needs durable storage / S3) or development-only?

---

## 10. Mapping to Source

Quick orientation for reviewers:

| Concern | Path |
|---|---|
| Bootstrap | `src/main.ts`, `src/tracing.ts`, `src/app.module.ts` |
| Forms | `src/forms/form-definitions/`, `src/forms/form-drafts/`, `src/forms/submissions/` |
| Submission processors | `src/forms/submissions/processors/` |
| EzPay client | `src/forms/submissions/processors/payment/ezpay/` |
| Payments domain (webhook, reconciliation, cleanup) | `src/payments/` |
| Component registry | `src/registry/` (built-ins in `src/registry/builtins/`) |
| Email rendering | `src/email/` (templates under `src/email/templates/`) |
| Expressions | `src/expressions/` |
| Persistence / migrations | `src/database/` |
| Telemetry | `src/telemetry/`, `src/tracing.ts` |
| Env / config | `src/config/` |
| Common envelope, errors, filter, interceptors | `src/common/` |
