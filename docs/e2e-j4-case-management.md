# E2E Journey 4 (submission → case management) runbook

Journey 4 (`journey-case-management` in `deploy-staging.yml`) submits a dedicated
non-public test form (`e2e-j4-case-check`) on **staging** with the smoke token,
follows its webhook into a **non-prod** case-management system (CaMS), asserts a
case was created (same reference code + the uploaded file copied), then removes
the test case. Background: #3011, #3861, ADR 0087.

**Status: runs on staging, not yet a gate.** The CaMS read + `removeTestCase`
endpoints are live (case-management#821) and staging is provisioned (#3899/#4002:
the `staging-e2e` key, the `isTest` programme, `MDA_WEBHOOK_DESTINATIONS["E2E"]`,
the DB rows). So `E2E_CAMS_API_KEY` is set and the journey **runs for real** on
each staging deploy — it no longer soft-skips.

A non-public form is **view-only unless its id is in staging's
`PREVIEW_SUBMISSION_FORM_IDS`** (ADR 0114): the `?preview=` token opens the form
but does **not** authorise its submit — the forms app drops the token from the
URL once the form unlocks, and the submit path does not read the preview cookie
(#1682). Until `e2e-j4-case-check` is added there (provisioning step 5), the
submit returns `400 "This recipe is an unpublished preview and cannot be
submitted"` and the journey is red — harmless today only because the job is
`continue-on-error`. (The #4027 diagnostic is what surfaced this body.)

It is **not yet a gate**: while it
is being stabilised (#4006) the job is `continue-on-error`, so a red J4 does not
fail the deploy. See [Re-arming the gate](#re-arming-the-gate). The run step keeps
an `exit 0` fail-safe only for the case where the key is somehow unset.

## Required environment

The run step sets these; the two tokens and the CaMS key come from the
`staging-e2e` GitHub Environment (deployable from `staging` and `main` only).

| Var | Value / source | Notes |
| --- | --- | --- |
| `SMOKE_BASE_URL` | `https://forms.staging.alpha.gov.bb` | Fixed staging forms host |
| `SMOKE_LANDING_URL` | `https://staging.alpha.gov.bb` | Fixed staging landing host |
| `PREVIEW_TOKEN` | `secrets.RECIPE_PREVIEW_TOKEN_STAGING` | Opens the non-public test form (`?preview=`); must match **staging's** recipe-preview token. This only **views** the form — submitting it needs the form in `PREVIEW_SUBMISSION_FORM_IDS` (provisioning step 5), not this token |
| `SMOKE_SUBMISSION_TOKEN` | `secrets.SMOKE_SUBMISSION_TOKEN_STAGING` | Marks the submit as a smoke submission (ADR 0087); the staging token (#3324) — must match staging's API `SMOKE_SUBMISSION_TOKEN`, or the API ignores the header and the run submits for real (not a smoke test) |
| `E2E_CAMS_BASE_URL` | `https://case-management-staging.alpha.gov.bb` | Staging CaMS base (non-prod) |
| `E2E_CAMS_API_KEY` | `secrets.E2E_CAMS_API_KEY` | CaMS `x-api-key` for the `E2E_` test programme; empty ⇒ the job soft-skips |

## Environment scope — staging only, never prod

A mapped webhook resolves its destination from `MDA_WEBHOOK_DESTINATIONS` for the
form's ministry key (`E2E`), so an `E2E_` smoke submission reaches **whatever
CaMS that key points at in the environment where `SMOKE_SUBMISSION_TOKEN` is
set**. J4 runs on staging, whose `E2E` destination must point at a **non-prod
CaMS**. Do **not** enable the smoke token in prod expecting zero CaMS traffic —
in prod an `E2E_` submission would post to the prod CaMS destination (ADR 0087).

**The CaMS E2E API key (`E2E_CAMS_API_KEY`) is staging-only — never issue or set
it on production.** It is the credential for the read / `removeTestCase`
endpoints (case-management#812), which ship with only the `isTest` fence (not a
scoped key) as the guard — so the shape agreed on #812 makes "the E2E key is
never issued on prod" a condition of that being safe. Nothing on prod reads it:
J4 runs only in `deploy-staging.yml`'s `journey-case-management` job, which takes
the key from the `staging-e2e` environment, so there is never a reason to create
one for prod.

## Provisioning (what arms the gate)

All these steps are per-environment and **staging-scoped** — none ship to prod.

0. **Create the `staging-e2e` environment first.** The CI job names it; if it
   doesn't exist, GitHub creates it on first run **without** protection rules.
   Create it up front, before putting any secret in it, with a deployment branch
   policy allowing **`staging`** (promoted runs — Deploy Staging runs on
   `staging`) and **`main`** (manual runs from the Actions tab), and no required
   reviewers. A `main`-only policy like `sandbox-e2e`'s would make GitHub refuse
   every promoted run and turn the staging deploy red once the job can start.
1. **CaMS machine contract + key (case-management#812).** CaMS exposes the read
   (`GET /api/cases/{code}`) and `removeTestCase` (`DELETE /api/cases/{code}`)
   endpoints over `x-api-key`, fenced to `isTest` programmes, and issues a
   non-prod E2E key (**never a prod one**). Register `E2E_J4_CASE_CHECK` as an
   `isTest` programme.
2. **`staging-e2e` secrets.** Set `E2E_CAMS_API_KEY` (the key from step 1) on the
   `staging-e2e` GitHub Environment. The job already reads
   `SMOKE_SUBMISSION_TOKEN_STAGING` (the existing staging smoke token, shared with
   `smoke-test-forms`) and `RECIPE_PREVIEW_TOKEN_STAGING`, so no env-level override is
   needed — just confirm both resolve to staging's values.
3. **`MDA_WEBHOOK_DESTINATIONS` entry.** Add an `E2E` key to staging's
   `MDA_WEBHOOK_DESTINATIONS` secret, pointing `url` at the non-prod CaMS
   `POST /api/cases` and `secret` at the forms intake key (see
   [docs/webhook-destinations.md](webhook-destinations.md)).
4. **Seed the staging DB rows.** `resolveWebhookDestination` walks
   `form_config → mda_contact.ministry_key`, and these rows live in the DB
   per-environment (never in the recipe, never via a migration — `form_config`
   is deliberately per-environment). Run this once against the **staging** DB:

   ```sql
   -- Test directory contact for the J4 test service (ministry key E2E).
   INSERT INTO mda_contact (label, title, telephone, email, mda_email, ministry_key)
   SELECT 'E2E test (case-management check)', 'E2E test service',
          '(246) 000-0000', 'testing@govtech.bb', 'testing@govtech.bb', 'E2E'
   WHERE NOT EXISTS (
     SELECT 1 FROM mda_contact WHERE label = 'E2E test (case-management check)'
   );

   -- Link the test form to that contact.
   INSERT INTO form_config (form_id, mda_contact_id)
   SELECT 'e2e-j4-case-check', id FROM mda_contact
   WHERE label = 'E2E test (case-management check)'
   ON CONFLICT (form_id) DO NOTHING;
   ```

   Do **not** run this on prod — the test form is `preview` (invisible), and an
   `E2E` row in prod would only make the boot-time webhook audit log a false
   "ministry E2E has no destination" error.
5. **Allow the test form to submit (`PREVIEW_SUBMISSION_FORM_IDS`).**
   `e2e-j4-case-check` is `visibility: preview` (non-public). Submitting a
   non-public form needs `bypassVisibility`, which the submit controller grants
   only from a forwarded `X-Recipe-Preview` header **or** this allowlist (ADR
   0114) — and the header never arrives, because the forms app drops `?preview=`
   from the URL once the form unlocks and the submit path does not read the
   preview cookie (#1682). So add `e2e-j4-case-check` to staging's
   `PREVIEW_SUBMISSION_FORM_IDS`. This env lives in the **staging API ECS task
   definition, managed by tofu in alpha-infra** (the gov-bb deploy only swaps the
   image), so it is set there, not in this repo. **Append** to the existing
   comma-separated list, e.g.
   `PREVIEW_SUBMISSION_FORM_IDS=apply-for-temporary-restaurant-permit,e2e-j4-case-check`.
   Leave prod empty (ADR 0114); the form is `preview` there anyway, so nothing
   changes on prod. The bypass only reaches non-public **published file** recipes
   (which `e2e-j4-case-check` is) — DB-only builder drafts stay unsubmittable.

## Re-arming the gate

Once the journey is green on staging, make J4 a real gate (tracked in #4008):

1. **Fail-closed key guard.** In the `journey-case-management` run step, replace
   the `exit 0` fail-safe (`echo "::warning::…"; exit 0`) with
   `echo "::error::E2E_CAMS_API_KEY is not set…"; exit 1`, matching Journey 3's
   `deploy-sandbox.yml` guard.
2. **Remove `continue-on-error: true`** from the `journey-case-management` job
   (added in #4006 while J4 stabilised). This is what makes a red J4 fail the
   Deploy Staging run. NOTE: do **not** rely on `summary.needs` — the `summary`
   job has `if: always()` and only writes a table, so adding J4 there gates
   nothing; the job's own result (once no longer tolerated) is the gate.
3. **Wire the prod gate.** Add a "Guard — staging passed Journey 4" step to
   `deploy-prod.yml`, mirroring the Journey 5 guard (it reads the staging job
   conclusion by name, `startswith("Journey 4")`), so prod won't deploy a commit
   whose staging J4 didn't pass.

## Open acceptance criteria (tracked until re-arm)

J4 now runs for real on staging, but it isn't a gate yet (the job is
`continue-on-error`), so two of #3011's acceptance criteria are still open and
live on #3861 until re-arm:

- **Tracker status (#3011 AC): not checked** — no non-prod tracker exists yet;
  recorded as a gap here per #3011's "or the gap is recorded" escape hatch.
- **First real run** (case created + reference match + files copied) proven
  green — currently blocked on provisioning step 5 (`e2e-j4-case-check` added to
  staging's `PREVIEW_SUBMISSION_FORM_IDS`, an alpha-infra change) — then the
  [re-arming](#re-arming-the-gate) steps (fail-closed guard, remove
  `continue-on-error`, the prod gate) — tracked in #4008.

## Related

- #3011 (J4 story), #3861 (this feature), #3862 (fail the run when CaMS refuses a
  payload — blocked on the intake contract #2842 / case-management#86).
- case-management#812 (the read + `removeTestCase` machine contract).
- ADR 0087 (smoke submission may webhook to a reserved `E2E_` test programme).
