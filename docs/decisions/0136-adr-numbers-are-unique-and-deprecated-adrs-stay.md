# 0136. ADR numbers are unique, and deprecated ADRs stay

**Date:** 2026-11-10
**Status:** Accepted (amended 2026-11-30: when an ADR stops applying; amended 2026-12-07: how an ADR about v1 code is scoped)

## Context

An ADR in `docs/decisions/` took the next free number when it was written,
not when it merged. Parallel branches, and `main` and `v2-rewrite` adding
ADRs separately, kept picking the same number. By #3120, 32 numbers were
shared by 87 files, and "ADR 0074" could mean any of three decisions. A
reference in code, a test or a doc could only be decoded from its context
and git history.

Many ADRs are also about v1 apps that the v2 rewrite replaces: `apps/api`,
`forms`, `form_builder`, `form_builder_api`, and `landing`'s
static-markdown content. They read as current guidance for v2 work.

## Decision

**An ADR number names exactly one decision.** #3120 renumbered all 135 ADRs
to `0001`–`0135`, in the order they were first committed. It kept each slug
and rewrote every reference in the repo.

**A new ADR takes the next free number when it merges.** A branch's number
is provisional until then. If another ADR has merged with the same number,
the later merge renumbers its own ADR: the filename, the heading and every
reference to it.

**An ADR that stops applying stays where it is.** It is marked Deprecated,
with a date, a reason and its previous status. It is never deleted or
renumbered:

```text
**Status:** Deprecated (2026-11-30): `packages/ai-bedrock` is gone; `apps/form_builder_api` uses `@tanstack/ai-bedrock`. Kept as a historical record. Previously: Accepted
```

A superseded ADR keeps its Superseded status.

This covers `docs/decisions/` only. editor_v2 keeps its own series in
`apps/editor_v2/docs/decisions/`.

## Consequences

- An ADR number cited in a commit message, issue or PR before 2026-11-10 is
  an old number. The PR that closes #3120 has the old → new table to decode
  it. The repo's own references were all rewritten.
- A branch that adds an ADR may have to renumber it when it rebases. This
  is a merge-time step, not a CI check: a check would only turn the clash
  into rework after review.
- A merge from `main` into `v2-rewrite` brings in any ADR that `main` has
  added since, under `main`'s number. Each one takes the next free number
  above `v2-rewrite`'s set at that merge. References that `main` has added
  since cite old numbers too, so that merge also remaps them with the
  old → new table.

## Amendment (2026-11-30)

**An ADR stops applying only when the code it governs is gone, or `main`
no longer follows it.** Being about a v1 app is not enough. Mark an ADR
Deprecated only when its code is no longer on `main` or no longer runs
anywhere, or `main` has stopped following its rule, and no CI check or test
still enforces it. The status line names that reason.

**When another ADR replaces the rule, mark it Superseded by that ADR, not
Deprecated.** For example, 0062 and 0081 are Superseded by 0097, which
removed recipe versions.

#3120 marked 102 ADRs Deprecated because they were about v1 apps. But
`apps/api`, `apps/forms` and `landing` still deploy to prod, and
`form_builder` is still the live authoring tool. An audit against `main`
found that 96 of those ADRs still governed live code, so they were restored
to Accepted. 0062 and 0081 were marked Superseded by 0097. The other 4
stay Deprecated, and each status line now gives the real reason. Four ADRs
about `apps/chat`, which moved to the govbb-chatbot repo (#3739), were
deprecated, and 0123 was marked superseded.

The last Consequences bullet no longer applies: `v2-rewrite` has merged
into `main`.

`docs/decisions/README.md` lists every ADR by status. `pnpm adr-index`
regenerates it, and CI fails if an ADR has no status line.

## Amendment (2026-12-07)

**An ADR about v1 code that v2 replaces says so in its status line.** It
names the code it binds and the issue that removes that code, and says it
is not guidance for v2 work:

```text
**Status:** Accepted (restored 2026-11-30, scoped 2026-12-07) for `apps/form_builder`, until it is retired (#3222). It is not guidance for editor_v2 (ADR 0136).
```

**When the code it binds is gone from `main`, mark the ADR Superseded by
the ADR that records the replacement, or Deprecated if no ADR does.** The
issue in the status line is a pointer, and its closing alone changes
nothing. An issue can close before the code goes: #3218 closes when an ADR
records the decision about `form_builder`, but #3222 removes the app.

A security rule says instead that the replacement must meet the same rule.
An ADR whose rule v2 must also follow has no scope. Examples are the recipe
contract, which api_v2 stores and editor_v2 writes, shared packages, and
`apps/forms`, which v2 does not replace. Its status line says that it
applies to v2 work too.

#3120's purpose was to stop v1 rules from being read as guidance for v2
work. The 2026-11-30 amendment restored 96 ADRs to Accepted, and this
amendment gives each of them a scope, so that the restore does not undo
that purpose.
