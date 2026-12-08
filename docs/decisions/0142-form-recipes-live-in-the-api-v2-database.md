# 0142. Form recipes live in the api_v2 database

**Date:** 2026-12-07
**Status:** Proposed
**Related:** [#3156](https://github.com/govtech-bb/gov-bb/issues/3156) (the
epic), [#3233](https://github.com/govtech-bb/gov-bb/issues/3233) (submissions,
out of scope), [ADR 0129](./0129-deployed-content-databases-are-loaded-once-then-written-only-by-the-editor.md)
(the same rule for pages)
**Will supersede**, when recipes switch in every environment (#3217) and the
recipe files are removed (#3221):
[0017](./0017-runtime-recipes-load-from-files-not-form_definitions-table.md),
[0026](./0026-unpublished-recipe-preview-is-secret-gated-per-request.md),
[0043](./0043-repo-recipe-integrity-guards-must-be-always-run.md),
[0091](./0091-recipe-publish-github-flow-is-shared-and-env-identified.md),
[0097](./0097-recipe-versioning-removed-one-flat-file-per-form.md),
[0119](./0119-recipe-files-have-one-canonical-serialization.md)

## Context

Each form's recipe is a file, `apps/api/src/forms/form-definitions/recipes/{formId}.json`
(ADR 0097). api v1 (`apps/api`) loads the files when it starts (ADR 0017). The
form builder publishes a change by opening a pull request (ADRs 0091, 0118,
0125). So a change to a form needs a pull request, a review, a merge and a
deploy to each environment.

#3156 moves the recipes into api_v2, so that editors change forms in
editor_v2 and a change needs no deploy. Submissions stay on api v1 until
#3233. So api v1 keeps the recipe contract (`ServiceContractRecipe`) and
everything it does after it reads a recipe.

These parts are on `main` already. None of them is switched on in staging or
prod:

- **A `forms` table in api_v2** (#3973): one row per form, with the recipe,
  `recipe_sha256` and an edit version. Every change goes into
  `change_events` under the entity kind `form`.
- **`import-forms`** (#3973) makes the table match the recipe files in the
  image. It adds, updates and removes rows. It is meant to run after each
  release, but no deploy workflow runs it yet. Only the CI check below runs
  it (`.github/scripts/form-recipes-chain.sh`).
- **`GET /form-recipes`** (#3976) gives every stored recipe to api v1. It
  needs `FORM_RECIPES_SECRET`, and it answers 401 to any other caller.
- **`RECIPE_SOURCE`** in api v1 (#3977): `files`, `shadow` (serve the files
  and report how api_v2 differs) or `api_v2` (serve api_v2's recipes).
- **A CI check** (#3978) that every recipe resolves the same from api_v2 as
  from its file.

No ADR records the decision these parts implement. Without one, ADRs 0017
and 0097 still read as the rule for where a recipe lives.

## Decision

**When an environment's switch is on, the api_v2 `forms` table is the one
source of truth for a form's recipe in that environment. The table has one
writer at a time: `import-forms` until editors can save recipes there, then
editor_v2 alone.**

1. **A recipe is stored as the text api v1 reads.** The column is `json`,
   not `jsonb`, because `jsonb` sorts an object's keys again, and api v1 runs
   a field's validation rules in key order. In #3973, 14 of the 95 recipes
   would have validated in a different order. `recipe_sha256` is the hash of
   the stored text, and a check constraint refuses a row whose hash does not
   match its text. Every writer produces the text with `serializeRecipe()`
   from `@govtech-bb/form-types`, as ADR 0119 requires of the files today.
   So a recipe has one byte form wherever it is stored.
2. **Each environment has one writer at a time.** Until editors can save
   recipes in an environment (#3215), the files are the only way to change a
   recipe. So `import-forms` makes the table match the files after each
   release there, in a switched environment too. From the time editors can
   save, editor_v2 is the only writer, and the import does not run in that
   environment again. It deletes every row that has no file, so it would
   delete a form created in editor_v2. #4041 removes the import, and then
   #3221 removes the files.
3. **Only api v1 reads the table.** It reads every recipe through
   `GET /form-recipes` with `FORM_RECIPES_SECRET`, once a minute. A recipe is
   never served to an anonymous caller, because it holds who a submission is
   emailed to. When api_v2 cannot answer, api v1 keeps the recipes it is
   serving: the files at a cold start, and the last complete set from api_v2
   after that. api v1 does not install a set that has a recipe it would
   refuse.
4. **The switch is made one environment at a time, with a way back.**
   `RECIPE_SOURCE` goes from `files` to `shadow` to `api_v2`. Before
   `shadow`, `import-forms` runs in that environment, by hand until a deploy
   workflow runs it. In `shadow` mode, an environment that was never
   imported reports every form as missing. Until the files are removed, the
   way back is `RECIPE_SOURCE=files`.
5. **api v1 keeps what it does after it reads a recipe.** This includes
   hydration, the visibility gate, tombstones (ADR 0021), processors and
   payment config from `form_config` (ADR 0059). The recipe contract does not
   change. The ADRs that govern it (for example 0020, 0036, 0064 and 0128)
   apply to recipes in api_v2 too.
6. **The record of a change is `change_events`, not a pull request diff.**

## Alternatives considered

- **Keep the files, and let editor_v2 open pull requests, as the form
  builder does.** Each change would still need a merge and a deploy, and
  removing that step is the purpose of #3156.
- **Store the recipe as `jsonb`.** It sorts keys again, so some recipes
  would validate in a different order (see Decision 1).
- **Let api_v2 serve recipes to the forms app directly.** api v1 would still
  need each recipe to process submissions. Two readers would split the
  visibility gate and processor resolution between two services.
- **One import, then refuse, as for pages (ADR 0129).** The files change on
  each release until editors can save, so the table would be out of date
  after the next recipe change.
- **Keep the import running after editors can save, with a guard that
  refuses to overwrite a recipe an editor changed.** The guard would not
  protect a form created in editor_v2, which has no file, so the import
  would delete it. Stopping the import (Decision 2) leaves one writer.

## Consequences

- A saved change reaches citizens within about a minute, with no deploy.
- A recipe change no longer goes through a pull request. The checks that run
  on a recipe file in CI (`validate-recipes`, ADRs 0043 and 0128) must run
  when editor_v2 saves a recipe, before api_v2 stores it.
- Once editors save recipes in an environment, the files no longer hold
  their changes. `RECIPE_SOURCE=files`, and api v1's cold-start fallback to
  the files, then serve recipes without those changes.
- A change to a recipe file marks api_v2 as affected in nx, so its CI and
  deploys run until #3221 (#3973).
- When this ADR is accepted and #3221 is done, the six ADRs listed under
  "Will supersede" become Superseded by this ADR. The form builder ADRs end
  when #3222 retires the apps, not with this ADR (ADR 0136).

## Open questions

These must have answers before the switch in prod (#3217):

- **Who can publish a recipe change?** Pages need an approver (#3166). A
  recipe change can alter where a submission is emailed, so it needs at
  least the same control.
- **How is a recipe restored?** The `change_events` snapshot is `jsonb`. It
  records that a recipe changed, but not its key order, so it cannot restore
  the exact text. Once editors save recipes in prod, the files are not a way
  back either.
- **How is an unsaved recipe previewed?** ADR 0026's secret-gated preview
  reads the form builder's `form_definitions` draft, which editor_v2 does
  not write.
- **What happens to `apps/form_builder` and `apps/form_builder_api`?** #3218
  records that decision in its own ADR.
