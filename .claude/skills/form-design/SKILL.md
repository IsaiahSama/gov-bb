---
name: form-design
description: Use when creating a new form, editing an existing form, adding/removing/changing fields, steps, validations or behaviours on a form, or publishing a new version of a form recipe on the Government of Barbados forms platform.
---

# Form Design

Create and edit Government of Barbados form recipes (service contract JSON) — guardrails first, then the repo's file conventions.

## Step 1 — Read the guardrails BEFORE designing anything

**REQUIRED:** Read [guardrails.md](guardrails.md) before proposing or writing any field. It is the single source of truth for component selection, validation defaults, blocks, layout, and the critical rules (kebab-case ids, unique fieldIds, email processor, etc.). ALL of it applies here. It began as the retired Form Builder AI's system prompt, so it still speaks of PDFs, tools and SQL; the table below says how those parts apply here.

If that file is missing or moved, STOP and tell the user — never proceed from memory.

Do not skip the read because the change "is just one field." The most common unaided mistake is a guardrail violation on a small edit — e.g. a radio with 3 options (Rule 8: radio is for exactly 2 options; 3+ means select).

Three adaptations to the guardrails' rules in this context:

| guardrails.md says                                  | In this skill                                                                                                                       |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Output recipe in a ```json chat block / SQL wrapper | Write a `.json` recipe file in the repo; the SQL section does not apply                                                             |
| Single-shot, never ask questions                    | Conversational — ask the designer when genuinely ambiguous; still apply guardrails deterministically where they answer the question |
| Create-only (PDF → recipe)                          | Editing existing forms is in scope (edit the recipe file in place)                                                                  |

## Step 2 — File layout

Recipes are flat files, one per form: `apps/api/src/forms/form-definitions/recipes/<formId>.json`.

**Before any edit, check the file's `schemaVersion`.** The folder holds two formats while forms are converted to v2:

- **No `schemaVersion`:** a v1 recipe. Follow the rest of this skill as written.
- **`"schemaVersion": 2`:** a v2 definition. Follow [Editing a v2 definition](#editing-a-v2-definition) instead of the v1 shapes here and in guardrails.md. Never add a v1 key to it. Skip Step 4's local walk: the forms app doesn't render v2 forms yet (it returns 501). Say in the PR that the form's smoke spec is stale until it does.

- **New form:** create `recipes/<form-id>.json`.
- **Edit:** change the file in place.

There is no `version` field and no version bumping. Versioned recipe directories were retired — if you find guidance elsewhere describing `recipes/<formId>/<version>.json` or minor-version bumps, it predates that change and does not apply.

Invariants (enforced at API boot — a violation aborts deploys):

- `formId` inside the JSON must equal the filename minus `.json`.
- `stepId`s must be unique within a recipe, and authored `fieldId`s unique within a step.
- Every component `ref` must resolve.

Optional fields: set `"required": {"value": false}` explicitly. Omitting the rule does NOT make a field optional — generic primitives (and many named components, e.g. `components/address`) inherit `required: true` from the registry, so omission silently ships a mandatory field. The renderer derives a muted "(optional)" label suffix from `value: false`; never write "(optional)" into `label` or `hint` text — it would render doubled.

Required fields: give every required field a `required.error` that names it — the house pattern is `"{Label} is required"`, e.g. `"required": {"value": true, "error": "Date of endorsement is required"}`. Every `components/generic-*` primitive except `generic-tel` ships the generic `"This field is required"` as its base message, so omitting `error` silently ships an error that names no field. That message is also the error-summary link text, so it must read correctly standing alone.

## Step 3 — Verify

After every edit, to a v1 recipe or a v2 definition:

```bash
pnpm validate-recipes
```

This schema-validates every recipe file and checks the invariants above. On a v2 definition it runs the checks the API runs before it loads one (`scripts/v2-definition-guards.ts`), except `checkServable` (see Logic rules below): the v2 schema, `id` against the file name, `validateDefinition` against the v2 registry (unknown components and override keys, file questions without `fileTypes`, ids that a rule or processor names but the form doesn't hold, CAMS references), and a `required.message` that names each required question. It also warns when a file of either format is not in canonical form: `pnpm validate-recipes --write` rewrites it. It is the fastest gate and the one to reach for first — nothing else in the repo catches invalid recipe JSON, since the format check (which skips recipes), lint, build and type check all pass on a malformed recipe.

For the full spec suite behind it:

```bash
pnpm exec nx run api:test
```

Filtering that to a single spec trips the repo's global coverage thresholds, so if you want just the invariants, disable coverage for the run:

```bash
pnpm exec vitest run recipe-invariants --coverage.enabled=false
```

Fix failures before presenting the work as done.

## Step 4 — Create or update the form's smoke test

**REQUIRED when you change what a form submits:** if your edit adds, removes or renames a step, a field, an option or a conditional, the form must leave with a smoke spec that agrees with the new recipe. Smoke specs live at `apps/forms/e2e/smoke/<formId>.smoke.spec.ts` and walk the real form step by step with the shared helpers in `apps/forms/e2e/helpers/smoke.ts` (`openSmokeForm`, `expectStep`, `fillField`, `fillDate`, `selectRadio`, `selectDropdown`, `tickCheckbox`, `advance`, `submitAndConfirm`, …).

**A v2 definition:** skip this step's local walk. The forms app returns 501 for a v2 form until the v2 renderer lands, so the walk can't pass. Say in the PR that the form's smoke spec is stale until then.

- **A spec exists:** update it. Add, remove or rename the steps, fields, options, conditional branches and test data your edit changed, and update the spec's header comment that describes the form. Update it also for a copy-only edit, if the spec asserts the text that you changed.
- **No spec, and you changed the shape of the form:** create one. Copy the structure of a spec for a form of a similar shape (for example `term-leave-application.smoke.spec.ts`). Cover each step to the confirmation screen.
- **No spec, and you changed only copy:** a new spec is not necessary. Tell the designer that the form has no spec.

Take field ids from the recipe's **effective** fieldIds, not just `overrides.fieldId`. A field can also get its id from a registry component default (`components/first-name` → `first-name`) or from block expansion (`blocks/personal-information`).

This step is mandatory. No other check finds a stale spec:

- Smoke specs have no type check and no lint.
- A recipe-only change makes only `api` nx-affected, never `forms`.
- After a deploy, CI smokes four specs from a hand-written list in `deploy-sandbox.yml`. Each PR preview smokes only `jobstart-plus-programme`.

Thus CI runs four specs; the rest never run in CI. A stale spec fails much later than the edit that broke it, or it never fails.

Verify the spec in two steps.

**Parse check.** This command finds the spec. It opens no browser and submits nothing:

```bash
cd apps/forms && SMOKE_BASE_URL=http://localhost:3000 pnpm exec playwright test --config playwright.smoke.config.ts --list <formId>
```

`--list` does not start the dev server, so the URL is necessary but unused. A spec that fills a field you removed passes this check. Thus the parse check is not sufficient.

**Local walk.** Start the API on the host (`pnpm dev:api`). Then walk the real form (Playwright starts the forms app for you):

```bash
cd apps/forms && SMOKE_BASE_URL=http://localhost:3000 pnpm exec playwright test --config playwright.smoke.config.ts <formId>
```

This is the only check that shows that the spec agrees with the recipe. Do this before you present the work as done. The walk submits to your local API, so its processors run unless you also set `SMOKE_SUBMISSION_TOKEN` to the value in `apps/api/.env`.

**Deployed environments.** A smoke run against a deployed environment submits a real application. `SMOKE_SUBMISSION_TOKEN` makes the API drop all processors, so the run sends no email and no webhook (ADR 0087). Do not run a smoke against a deployed environment without the approval of the designer.

The Form Builder writes `Publish form:` PRs without this skill, so those PRs can make a spec stale.

## Editing a v2 definition

This section is a bridge until the skill is rewritten for v2 (#36). The contract is `packages/form-types/src/v2/`, one file per concern. Each file's header comment gives its rules and says how v1 converts. #5's worked example, `packages/form-types/src/v2/fixtures/apply-for-offensive-matter-licence.json`, shows most parts below. Copy its shapes, not the JSON in guardrails.md.

guardrails.md still decides what to ask and how to word it: component choice (CATEGORY 0 to 5), the copy rules (CATEGORY 6) and the declaration (Rule 17). CATEGORY 0b, CATEGORY 5 and Rule 17 apply as written. v2 has no `components/generic-*` and no `blocks/…`. Where guardrails says to use a generic, write an inline question of that `kind`. Where it says to use a block, place each of its child components as a ref. Its JSON shapes, id rules and behaviours are v1's. The v2 schema is strict, so a v1 key (`formId`, `stepId`, `fieldId`, `validations`, `behaviours`, `meta`, `recipientField`) fails it.

- **Ids and keys** (`ids.ts`). The form's `id` equals the file name. Pages are `steps`, each with `id`, `title`, `role` and `elements`. Every page, element and calculated value has a kebab-case `id`, unique across the whole form, not just its page. Rules and processors name an element by its id alone, never `"step.field"`. A `key` names the answer in the submission and defaults to the id. If you rename an id that has no `key`, add `"key": "<old id>"` so the submitted answer keeps its name. A rename must also update every reference to the id: rules, processors (`cams.applicant`, `excludeSteps`, `catchmentRouting`), `layout.under`, address-lookup `targets`, and every `{ "answer": "<id>" }` reference in calculated values, validation bounds, messages and processor expressions. `validate-recipes` reports any you miss as `unknown-reference`. A page id is also its `?step=` URL: a `key` keeps the answers, not the URL.
- **Pages** (`pages.ts`). `role` is `questions`, `review`, `declaration` or `confirmation`, in that order. The review page is written in the file; the platform does not add it. A repeating page has `repeat` (`min`, `max`, `addLabel`, `itemLabel`).
- **`kind`** (`questions.ts`). An element is an inline question (`"type": "question"` with a `kind`), a component ref (`"type": "question"`, `"ref": "components/<name>"`, optional `overrides`) or content (`"type": "content"`, written inline: there is no `components/content`). `kind` replaces v1's field type: `text`, `long-text`, `email`, `phone`, `number`, `date`, `time`, `file`, `opening-hours`, `address-lookup`, `boolean`, `choice` or `hidden`. One `choice` kind covers radios, dropdowns and checkboxes: set `config.selection` (`single` or `multiple`) and `config.presentation` (`radio`, `dropdown`, `checkboxes` or `accordion`). Each option has `id`, `label` and `value`. A ref with no `id` takes its component's name. Overrides can't change `kind`. Refs resolve in the v2 registry, `REGISTRY_COMPONENTS_V2` (`packages/registry/src/v2-components.ts`).
- **Logic rules** (`logic.ts`, `expressions.ts`). Conditions sit in one form-level `logic` list, never on an element. A rule has an `id`, a `when` condition and `actions`. v1's `fieldConditionalOn` becomes `"visible": false` on the element plus a `setVisible` rule; `stepConditionalOn` does the same on a page; `optionalIf` becomes a `setRequired` rule, and the question keeps its `required` with a message. A condition names an option by its id: `{ "op": "selected", "question": "<id>", "option": "<option id>" }`. A rule inside a repeating page has a `scope`. The API serves only `setVisible`, `setRequired`, `setLabel`, `setHint` and `setTitle` for now, and no `mode: "calculator"` (`checkServable`). `validate-recipes` does not check this, but `pnpm exec nx run api:test` does: `recipe-invariants.spec.ts` runs the loader's own checks. A form that reached the API anyway would be dropped, and the loader logs "Failed to load recipe".
- **The validation list** (`validation.ts`). `required` is `{ "value": true, "message": "…" }`: `message`, not `error`, and it names the question. Every other rule is an entry in an ordered `validation` list: `{ "id", "type", "message", … }`. The order is the order errors show. Some types are renamed (v1's `min` and `max` are `minimum` and `maximum`); the table in validation.ts maps each one. On a ref, `overrides.validation` patches the component's rules by id, and `null` removes one.
- **Processors** (`processors.ts`). `email`, `webhook`, `cams` and `payment`. The applicant's receipt is an `email` with `"recipient": { "answer": "<email question id>" }`. A value that depends on answers is an expression. A webhook names its endpoint and secret by `FORM_WEBHOOK_…` env var, never a literal URL or key.

## Common mistakes

| Mistake                                                                    | Fix                                                                                                   |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Adding a `version` field, or a `recipes/<formId>/` directory               | Recipes are flat `recipes/<formId>.json` files, edited in place                                       |
| Renaming a recipe file without changing `formId` (or vice versa)           | The filename minus `.json` and the `formId` must match, or the API aborts at boot                     |
| Radio with 3+ options                                                      | Select for 3+; radio only for exactly 2 (Rule 8)                                                      |
| Repurposing a semantic component (e.g. `date-of-birth` for an expiry date) | Use the generic primitive with fieldId + label override (CATEGORY 0)                                  |
| `fieldConditionalOn`/`optionalIf` value set to a display label             | Values are always lowercased + kebab-cased option values (`"christ-church"`, never `"Christ Church"`) |
| Rediscovering conventions from loader source code                          | Everything you need is in guardrails.md + this skill                                                  |
| You change a recipe and leave its smoke spec stale or absent               | Create or update `apps/forms/e2e/smoke/<formId>.smoke.spec.ts` to agree with the new form (Step 4)    |
| Adding v1 keys (`fieldId`, `validations`, `behaviours`) to a v2 definition | Check `schemaVersion` first (Step 2), and write v2 shapes (Editing a v2 definition)                   |
