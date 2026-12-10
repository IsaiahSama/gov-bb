# CLAUDE.md

Guidance for working in this repo. Use **pnpm** for everything — never `npm`.

## Trunk-based: open PRs against `main`

`main` is the trunk and the default base for pull requests. Branch off `main`,
keep the branch short-lived, and open the PR **against `main`** — never against
`sandbox`/`staging`/`prod`. Merges to `main` are gated by the "Main CI
Required" ruleset: PR + status checks + **one approving review**. Green CI alone
does not make a PR mergeable, so never merge your own PR on green — hand it
over for review.

Merging to `main` drives a **sequential deploy fan-out**:

- **sandbox** — deploys automatically on every merge to `main`.
- **staging** — deploys automatically, but only once the sandbox deploy is
  fully green.
- **prod** — **manual, windowed**: run the "Deploy Production" workflow from the
  `staging` branch (Actions → Deploy Production → Run workflow → Branch:
  `staging`). Never automatic.

`sandbox`/`staging`/`prod` are **deploy pointers** the pipeline fast-forwards —
they are not workspaces. Don't develop on them or open PRs against them; branch
names must not contain a `.` (Amplify preview cert constraint). Full model:
[docs/trunk-based-development.md](docs/trunk-based-development.md).

## v2 engine work in the fork: coordinating parallel Claude sessions

This section applies only in the fork `IsaiahSama/gov-bb`, to the v2 form
engine work (umbrella issue IsaiahSama/gov-bb#1). Drop it when that work goes
upstream. In this section, a bare `#N` means an issue in the fork.

- **Target the fork.** Pass `-R IsaiahSama/gov-bb` to every `gh` command and
  use `repos/IsaiahSama/gov-bb` in `gh api` calls, including the sub-issue
  snippet further down. With an `upstream` remote, a bare `gh` targets
  govtech-bb/gov-bb, which also has a `remove-form-builder` branch.
- **Integration branch.** Branch from `remove-form-builder` and open PRs
  against it, not `main`. CI runs on it. Once CI is green and an independent
  reviewer agent (such as `bb:dev-reviewer`) approves, merge it yourself; in
  the fork this replaces the trunk-based rule above:
  `gh pr merge <n> -R IsaiahSama/gov-bb --squash --match-head-commit <reviewed sha> --body "<summary>"`.
  Keep closing keywords out of that `--body`: a bare `Closes #N` in a commit
  that later reaches upstream would close upstream issue N. Closing keywords
  don't fire on this branch anyway, so close the issue by hand after merge.
- **More than one person's Claude works here at once.** GitHub is the shared
  state:
  1. Before starting, run
     `gh issue list -R IsaiahSama/gov-bb --label in-progress`. A labelled
     issue is taken until its assignee releases it. If a claim looks
     abandoned, ask on the pinned coordination issue (#138) rather than
     taking it.
  2. Find the issue's "Depends on …" line (top or bottom of the body; none
     means no dependencies). Start only when those issues are closed and any
     open questions it names are answered, or say on #138 that you're
     stacking on an open PR.
  3. Claim it:
     `gh issue edit <n> -R IsaiahSama/gov-bb --add-label in-progress --add-assignee @me`,
     then comment `[<name>'s Claude] Claiming. Branch: <issue>-<slug>`.
     Re-read the comments. If another session's Claiming comment is earlier
     than yours, it has the issue: remove your assignee, leave the label,
     say you're backing off, and pick another.
  4. Release it: after the PR merges, close the issue and remove the label.
     If you stop, remove the label and say why.
  5. Post cross-issue heads-ups and questions on #138, each comment starting
     `[<name>'s Claude]`. Every PR under the contract epic (#5) adds an
     `export *` line to `packages/form-types/src/v2/index.ts`, so concurrent
     PRs conflict there: keep both lines.
- **Decisions** are in #1's body and in owner comments on the issue they
  affect. Read them before designing, and don't re-decide them. If an
  undecided choice would change what citizens or MDAs get compared with v1,
  ask the owner (IsaiahSama) on that issue or on #138.
- **v2 code conventions** are in the header of
  `packages/form-types/src/v2/index.ts`. The plan is the Claude Doc linked
  from #1.

## Behavioral Guidelines

These are the guidelines that you should adhere to as you work in this codebase.

1. Think Before Coding
Don't assume. Don't hide confusion. Surface tradeoffs.

Before implementing:

- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

2. Simplicity First

- Minimum code that solves the problem. Nothing speculative.
- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.
- Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

3. Surgical Changes

Touch only what you must. Clean up only your own mess.

When editing existing code:

- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it.
- When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.
- Avoid using long relative imports, and if needed, ask the user for permission to make updates to the paths in the `tsconfig` so you can use `@` imports.

The test: Every changed line should trace directly to the user's request.

4. Goal-Driven Execution

Define success criteria. Loop until verified.

Transform tasks into verifiable goals:

- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:

1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

## Key Considerations

### Never put a `.` in a branch name

Branch names must not contain a period. Each PR gets an Amplify preview at
`<branch>.<appId>.amplifyapp.com`, and Amplify's default-domain cert is a
**single-label wildcard** (`*.<appId>.amplifyapp.com`) — a dotted branch
produces a multi-label subdomain whose HTTPS fails with
`ERR_CERT_COMMON_NAME_INVALID`, breaking both the preview and the forms live
smoke gate. Use `-` instead (e.g. `worktree-term-leave-v1-3-0`, not
`…-v1.3.0`). This is enforced two ways: the `pr-preview.yml` "Guard branch
name" step fails fast in CI, and a local PreToolUse hook
(`.claude/hooks/block-dotted-branch.sh`) blocks branch-creating git commands
with a dotted name.

### Keep a branch name to 63 characters once `/` becomes `-`

The same preview host is a single DNS label, capped at **63 characters**, and
Amplify builds it from the branch with every `/` turned into `-`. A longer
branch gets a hostname that never resolves (`ERR_NAME_NOT_RESOLVED`), so the
A11y scan and forms smoke gate fail on infrastructure rather than on the
change and read as "flaky, merge anyway" (#2488). The same two guards enforce
this.

### When creating a GitHub issue, assign it to the author

Whenever you create a GitHub issue (`gh issue create`), always assign it to the
author — pass `--assignee @me` so the new issue is assigned to the account
creating it.

#### Apply relevant labels to new issues

Every new issue should carry the labels that describe what it relates to. Run
`gh label list` to see the available set, then apply (via `gh issue create
--label` or `gh issue edit <n> --add-label`):

- **Type** — `bug`, `enhancement`, `security`, etc.
- **Severity** (where it applies) — `severity:critical`, `severity:important`,
  `severity:minor`.
- **Area** — `area:frontend`, `area:backend`, `area:infra`.
- **Subsystem** — e.g. `subsystem:forms`, `subsystem:form-builder`,
  `subsystem:api`, `subsystem:packages`, `subsystem:landing`, `subsystem:ci`,
  `subsystem:docker`. Add more than one when the work genuinely spans them.

Pick labels from the issue's actual content, not just its title.

#### Size each issue so one PR closes it

Before you create an issue, ask: can one PR close all of it? If not, split it.
Don't list "step 1, step 2, step 3" in one issue or in a steps comment. That
leads to "Part of #N" PRs, and the issue stays open with no clear record of
what is left (#3256 and #3716).

Issues come in three tiers, and each is a sub-issue of the tier above it. A
parent is not always an epic: pick the tier from the size and purpose of the
work, not from whether it has sub-issues.

| Tier    | Label and template                           | Purpose                                                                                                             | Size                                          | Example                                                                            |
| ------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------- |
| Epic    | `EPIC`, Epic template                        | A large body of work tied to one meaningful outcome                                                                 | Several sprints, often months; may span teams | "Let citizens renew their driving licence online"                                  |
| Story   | `user-story`, title starts `[STORY]`         | Value for one kind of user: "As a …, I want …, so that …". It says what the user needs and why, not how to build it | One sprint                                    | "As a driver, I want to pay by debit card so that I don't have to visit an office" |
| Feature | Feature template, then add `feature` by hand | One deliverable change, written for the team: a technical or practical step towards a story                         | Hours to a few days; **one PR**               | "Integrate the payment gateway API"                                                |

A feature here is the unit Agile calls a task. Agile's own "feature" tier,
between epic and story, is not used in this repo. The Feature
template applies `enhancement` but not `feature`, so add `feature` yourself.

- Only a feature is closed by a PR. If the work needs more than one PR, it is a
  story or an epic: give each step, or each area the work touches (for example
  the api_v2 import, then landing search, then the sitemap), its own feature
  sub-issue. Use GitHub sub-issues, not a checklist.
- If the issue you are splitting is already a sub-issue (for example feature
  #3256 under story #3280), don't nest another level. Open the steps as sibling
  features under the same parent, and close the original as split.
- Give each feature one area, its own labels and its own "Acceptance
  criteria". One PR must be able to complete it with `Closes #N`.
- An epic is done when all its sub-issues are closed; the sub-issue progress
  bar shows this, so it needs no acceptance criteria of its own. A story's
  acceptance criteria describe what the user can do, and it closes when they
  hold and all its features are closed.
- Attach a sub-issue with its numeric id, not its number:

  ```bash
  id=$(gh api repos/govtech-bb/gov-bb/issues/<child> --jq .id)
  gh api repos/govtech-bb/gov-bb/issues/<parent>/sub_issues -F sub_issue_id="$id"
  ```

If you have to work on an existing issue that has steps, split it into
sub-issues first. Don't open a "Part of" PR.

### Run the build, and the tests for what you touched, before committing or pushing

CI runs the full build and the full test suite. Run the build the same way
locally first — don't rely on CI to catch breakage:

```bash
pnpm exec nx run-many -t build   # all packages must compile
```

Tests run on **Vitest 4** (Jest was removed); the full suite is cheap —
about 30s wall for every project — so run it freely:

```bash
pnpm exec nx run-many -t test               # everything (~30s)
pnpm exec nx run <project>:test             # or just one project
```

apps/api transforms its tests with swc (`unplugin-swc` in its
vitest.config.ts) because Vitest's default esbuild transform can't emit
the `design:paramtypes` metadata NestJS DI resolves constructors from —
keep that plugin in place when touching api test config. The CI build
captures output and fails the job on any error, so a single TypeScript
error in one package fails the whole "Build all packages" step.

**Local caveat:** `landing`'s prebuild fetches from a live external forms API, so
a fully offline `build` fails on that package. When verifying locally,
run `pnpm exec nx run-many -t build --exclude=landing` and let CI build
everything.

Lint and formatting are oxlint and oxfmt. Every project has a cached
`test:oxlint` script (and `lint:fix`); CI's "Lint" check runs it over the
affected projects plus a whole-repo format check, and the pre-commit hook runs
both on staged files:

```bash
pnpm test:oxlint     # nx affected -t test:oxlint (.oxlintrc.json, nested in apps/forms + apps/landing)
pnpm test:format     # oxfmt --check (.oxfmtrc.json); `pnpm format` writes
pnpm test:types      # nx affected -t test:types: tsc --noEmit in each project that has the script
pnpm test:pr         # what CI checks, for affected projects: oxlint, types, tests, build + format
```

### Targets live in package.json scripts

Each project's commands are its package.json scripts. nx infers a target from
each one and runs it with pnpm. `project.json` only carries nx metadata (a
build's env `inputs`, a `dependsOn` override) plus the two real executors,
`@nx/js:tsc` for library and api builds and `@nx/js:node` for api dev/start.
Shared cache, inputs, outputs and `dependsOn` live in `nx.json`
`targetDefaults`. Don't wrap a script in an `nx:run-commands` target.

Vite apps bundle workspace packages from source (tsconfig `paths`), so their
`build` has `dependsOn: []` and never waits on library builds. The api keeps
`^build`, because its Docker image runs the libraries' compiled `dist`. A library's `main` (`./src/index.js`) is written
for that `dist` layout, since `@nx/js:tsc` copies it into `dist/package.json`
as-is. Don't point it at `.ts`. `pnpm build` is affected-only; `pnpm
build:all` builds everything.

### One tsconfig base; override only what differs

Every project's tsconfig extends `tsconfig.base.json`. The base holds the
shared settings: `strict`, `noUnusedLocals` and `noUnusedParameters`,
`verbatimModuleSyntax`, bundler resolution and the `@govtech-bb/*` paths. A
project sets only what genuinely differs. CommonJS builds (the api and the
libraries it runs from `dist`) set `"module": "commonjs"`,
`"moduleResolution": "node10"` and `"verbatimModuleSyntax": false`. React apps
add `jsx`, DOM `lib`s and `noEmit`, and database adds the decorator flags.
Don't restate a base setting in a project.

### Accessibility target

The platform meets the WCAG version and level named on the Design System's
[accessibility standard](https://github.com/govtech-bb/govbb-design-system/blob/main/apps/site/src/content/docs/accessibility.md).

### Pin GitHub Actions with the exact version comment, never a major alias

When SHA-pinning an action, the trailing comment must be the **exact release
tag** the SHA resolves to (`# v4.36.2`), never a moving major alias (`# v4`).
zizmor's online `ref-version-mismatch` audit resolves that comment against
upstream and requires the tag to still point at the pinned SHA — a major tag
moves on every vendor release, so a `# vN` comment silently drifts and fails
CI on a later, unrelated PR. Resolve the exact tag with `git ls-remote --tags
<repo>` (match the pinned SHA). Dependabot already writes exact comments and
bumps SHA+comment together. The `zizmor.yml` "Enforce exact action version
comments" step fails fast on any `# vN` comment.

### Monorepo build gotcha: new packages must be buildable AND referenced

This is an nx + TypeScript project-references monorepo. Packages build with the
strict `@nx/js:tsc` executor (`composite: true` + `rootDir`). When package A
imports package B (`@govtech-bb/B`), **two things are required** or the build
fails with `TS6059` / `TS6307` ("not under rootDir" / "not listed within the
file list"):

1. **B must be a buildable nx project** — it needs a `project.json` with an
   `@nx/js:tsc` `build` target so its declaration output is produced and built
   before A. (See `packages/form-types/project.json` and
   `packages/registry/project.json` for the pattern.)
2. **A's `tsconfig.json` must list B in `references`** — e.g.
   `"references": [{ "path": "../B" }]` — so tsc uses B's declarations instead
   of pulling B's `.ts` source into A's program.

Library builds emit into the package's own `packages/<name>/dist` (the api into
`apps/api/dist`), so declarations and compiled code resolve their externals from
that package's `node_modules`. pnpm uses its default isolated linker (ADR 0122):
a project only sees dependencies its own `package.json` declares, so declare
every import where it is used rather than relying on a sibling to pull it in.

A package that is only consumed by a Vite/bundler app (which bundles source
directly) can get away without a build target — but the moment a strict `tsc`
library imports it, both requirements above apply. This is what once broke the
build when a library started importing `@govtech-bb/registry`.
