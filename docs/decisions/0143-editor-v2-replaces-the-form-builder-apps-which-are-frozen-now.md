# 0143. editor_v2 replaces the form builder apps, which are frozen now

**Date:** 2026-12-07
**Status:** Accepted
**Related:** [#3218](https://github.com/govtech-bb/gov-bb/issues/3218) (this
decision), [#3156](https://github.com/govtech-bb/gov-bb/issues/3156) (the
epic), [#3215](https://github.com/govtech-bb/gov-bb/issues/3215) (the
editor_v2 form builder), [#3222](https://github.com/govtech-bb/gov-bb/issues/3222)
(removing the apps), [#4048](https://github.com/govtech-bb/gov-bb/pull/4048)
(proposed ADR 0142, form recipes live in the api_v2 database),
[ADR 0007](./0007-form-authoring-lives-in-form_builder.md)

## Context

Two apps build forms today. `apps/form_builder` is the editor, and
`apps/form_builder_api` is its backend, deployed to ECS as `form-builder`.
An author edits a recipe there, and publishing opens a GitHub PR that writes
the recipe file in `apps/api/src/forms/form-definitions/recipes/`. The same
flow writes start pages. The apps also have AI tools: building a form in a
chat, reading an uploaded document with Textract, and writing start-page text.

Epic #3156 moves recipes into the api_v2 `forms` table. `import-forms` makes
the table match the recipe files when it is run (#3212). api v1 reads the
table when an environment sets `RECIPE_SOURCE=api_v2` (#3214), and #3217 sets
that in staging and then prod. Proposed ADR 0142 (#4048) makes editor_v2 the
only writer of the table once editors can save recipes.

editor_v2 already has a form builder in `apps/editor_v2/src/forms`. It is not
yet connected to a route or to api_v2 (#3215). It keeps its own format,
`FormDefinitionV2` (editor_v2 ADR 0002), and has a `legacy-ssb` adapter that
writes the recipe shape api v1 reads.

Keeping both builders means building each feature twice. The old builder also
has a known fault: a publish can remove recipe settings that were edited by
hand, such as processors and address lookup (#2409).

## Decision

**The form builder in editor_v2 replaces `apps/form_builder` and
`apps/form_builder_api`.** It is the builder already in
`apps/editor_v2/src/forms`. #3215 connects it to a route and to api_v2.

**The old apps are frozen from 7 Dec 2026.**

- Nobody publishes a form or a start page through them.
- Nobody adds features or fixes bugs in them. A security fix is the only
  exception.
- An open issue about them is closed, or moved to the editor_v2 builder if
  the need is still real.
- They stay deployed, with their CI and the nightly publish journey
  (`e2e-nightly-form-builder-publish.yml`), until #3222 removes them.

**Until editor_v2 can save a form, a recipe change is a hand-edited PR** to
the recipe file. In an environment that reads recipes from api_v2, the change
goes live only when `import-forms` runs there after the release.

**These old features are not carried over for now:**

- AI form building, document reading and start-page text.
- Publishing through a GitHub PR. editor_v2 saves to api_v2.

A need for one of them gets its own issue under the editor_v2 builder.

## Alternatives considered

- **Keep the old builder until each environment switches to api_v2.**
  Authors would keep a builder until #3215 is done. But every change in the
  old apps until then is work that #3222 deletes, and its publish still has
  the #2409 fault. Rejected.
- **Point the old builder at api_v2.** This keeps the builder authors know.
  But there would still be two builders, and the old one is built around
  GitHub sign-in and GitHub PRs. Rejected.
- **Remove the apps now.** Removal changes the build, CI, deploy and
  infrastructure. #3222 does this as its own change. Rejected as part of this
  decision.

## Consequences

- Authors have no form builder until #3215 is done. Each form change needs a
  developer until then.
- Until #3215 is done, the #3217 runbook must say that `import-forms` is run
  in each switched environment after a release that changes a recipe file.
  No deploy workflow runs it.
- #3222 removes both apps, their build, CI and deploy steps, the nightly
  publish journey, and the infrastructure only they use. A form builder ADR
  that still governs their code stops applying then, when the code is gone
  (#3953).
- Docs that tell authors to use `apps/form_builder`, such as
  `docs/form-recipes.md`, change with #3224.
- AI help comes back only through a new issue for the editor_v2 builder. The
  guardrails in `docs/form-builder-ai-guardrails.md` then apply as a
  reference, not as code.
