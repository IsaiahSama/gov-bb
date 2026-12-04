# 0141. Hidden answers count as empty when conditions are judged

**Date:** 2026-12-02
**Status:** Accepted
**Related:** [#3948](https://github.com/govtech-bb/gov-bb/issues/3948) (this
decision), [ADR 0067](./0067-field-visibility-is-evaluated-not-render-tracked.md)
(keep-but-hide), [#4001](https://github.com/govtech-bb/gov-bb/issues/4001)

## Context

Form state keeps an answer when its step or field hides (keep-but-hide, ADR
0067), so it comes back if the step shows again. Conditions still read that
answer, so a stale answer could show or skip a later step. On BYAC, an
under-18 date of birth with "my parent is my emergency contact" ticked, then a
corrected 18+ date of birth, hid the parent step and still skipped the
emergency contact step. The forms app and the API also judged conditions with
separate code, so they could disagree.

## Decision

An answer on a hidden step or a hidden field counts as empty for every
condition after it. Form state keeps it.

`evaluateFormConditions` in `packages/form-conditions` walks steps and fields
in order. Once a step or field hides, it drops that answer from a working copy
of the values, so nothing after it can read it. It returns what is left as
`visibleValues`. The API and the forms app both use this one walk, and per-answer
titles, labels, hints and confirmation markdown are resolved from
`visibleValues`.

## Consequences

- A recipe no longer has to repeat every condition above a field: hiding a
  step or field is enough to stop its answer driving anything later.
- A condition that targets a later step or field still reads that answer as it
  stands, because the walk has not judged it yet. No recipe does this today.
  [#4003](https://github.com/govtech-bb/gov-bb/issues/4003) would make
  validate-recipes reject it.
- Stripping hidden answers from the submission is unchanged.
