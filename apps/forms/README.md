# @govtech-bb/forms

Multi-step modular forms SPA for Barbados government services. Vite + TanStack Router + TanStack React Form + Zod.

```bash
pnpm dev      # start on port 3000
pnpm test     # run Vitest unit tests
pnpm build    # production build
```

See [`.env.example`](./.env.example) for environment variables.

## Testing

```bash
pnpm test          # Vitest unit tests
pnpm test:e2e      # Playwright E2E vs a local dev server + the synthetic
                   # `master` form, with mocked submissions (no backend)
pnpm test:smoke    # Live smoke: drives REAL DB-backed forms end-to-end and
                   # SUBMITS FOR REAL against a deployed environment
```

The **live smoke** suite (`e2e/smoke/`, run via `playwright.smoke.config.ts`) is
kept out of the normal `test:e2e` / `nx test` run. `SMOKE_BASE_URL` names the
target environment and is **required** — a smoke run submits for real, so there
is deliberately no default to fall back on:

```bash
# Against the deployed sandbox:
SMOKE_BASE_URL=https://forms.sandbox.alpha.gov.bb pnpm exec nx run forms:test:smoke

# Against a local stack (Vite :3000 + API :3001 pointed at a real S3 bucket
# via `aws sso login`). Vite is started for you if nothing is already serving
# that URL; the API you still start yourself:
SMOKE_BASE_URL=http://localhost:3000 pnpm --filter @govtech-bb/forms test:smoke

# Just the temp-teacher form:
pnpm --filter @govtech-bb/forms exec playwright test \
  --config playwright.smoke.config.ts temp-teacher-application.smoke.spec.ts
```

**In CI:** the `temp-teacher-application` and `vendor-registration` smoke specs
run automatically after a sandbox forms deploy — see the `smoke-test-temp-teacher`
and `smoke-test-vendor-registration` jobs in
[`deploy-sandbox.yml`](../../.github/workflows/deploy-sandbox.yml), which call the
reusable [`forms-smoke.yml`](../../.github/workflows/forms-smoke.yml) workflow.
Each submits a real application (recipient `testing@govtech.bb`) on every forms
deploy.

## Analytics (Umami)

The forms app sends pageview and curated form-funnel events to [Umami Cloud](https://umami.is/) when configured.

### Enabling

Set `VITE_UMAMI_WEBSITE_ID` (and optionally `VITE_UMAMI_SRC`) in the deploy environment. See [`.env.example`](./.env.example) for the contract. When the variable is unset (including in local `pnpm dev`), no script is loaded and no events are sent — keeping dev traffic out of the dataset.

### How it works

- **Script injection** happens in `src/main.tsx`, gated on `VITE_UMAMI_WEBSITE_ID`. `loadUmamiScript` (`src/lib/umami-script.ts`) adds it with `UMAMI_SCRIPT_ATTRIBUTES` from `@govtech-bb/analytics`: `data-auto-track="false"` so pageviews come from a single deterministic source — the TanStack Router subscriber — and `data-exclude-search="true"` so Umami records URLs without the query string, which carries the `?preview=` token.
- **Pageviews** fire from `trackPageviewsOnPathChange(router)` (`src/lib/pageviews.ts`), called in `src/main.tsx`. It subscribes to the router's `onRendered` event, as landing does, and counts one page view per pathname change, the first load included. A change to only the `?step=` search param is not a page view, in Umami or in `/journey`. With auto-track off, Umami's tracker never updates the URL it read at load, so `trackPageview` and `trackEvent` pass it the current path (never the query string) and the previous path as the referrer (#3586). Forms has one route, so every step reports `/forms/<id>`. Step progress reaches Umami through the `form-step-*` events.
- **Form-funnel events** are fired from React effects and event handlers, never from `data-umami-event` attributes. See the helper at [`src/lib/analytics.ts`](./src/lib/analytics.ts) (`trackEvent`, `trackPageview`) — both no-op when `window.umami` is absent.

### Event taxonomy

A small fixed set of event names; high-cardinality dimensions (`form`, `step`, `field`, `reason`) go in event data. This keeps Umami's dashboard sane — every new form/step/field doesn't add a new metric.

Every event, with its data and where it fires, is listed in the [event catalogue](../../docs/analytics/event-catalogue.md). Add a row there when you add an event to `TrackingData`: a landing test (`apps/landing/src/lib/event-catalogue.test.ts`) fails without one.

### Privacy

The forms app handles PII. The analytics layer enforces:

- **Never captured:** field values, field labels, free-text field input, filenames.
- **Always OK:** field IDs (stable, code-defined via `field.fieldId`), step IDs, form IDs, MIME types, file sizes in KB, validation reason categories.

If a future form ever uses a `field_id` that contains user-supplied content, revisit before adding it to events.
