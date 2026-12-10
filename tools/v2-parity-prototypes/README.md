# v2 parity prototypes (not part of the build)

Throwaway scripts written while building and reviewing the v2 contract (epic #5) in the fork. They prove that v1 → v2 conversions keep behaviour. They are kept here as a starting point for the converter (#31) and the parity harness (#32). They were run with `pnpm exec tsx` from a checkout of `remove-form-builder` at the time, and some hard-code worktree paths: adjust before reuse. Nothing here is imported, built or tested by CI.

| File | What it proves | From |
| --- | --- | --- |
| `convert-84.mts` | Converts every field of the 95 recipes (hydrated via `apps/api/src/registry/hydrate-form.ts`) to v2 by the questions.ts table and parses it: 2,836 fields parse, the only failures are the empty `generic-*` registry placeholders | #84 / PR #140 |
| `layout-parity-84.mts`, `layout-parity-review.mts` | v2 `layout.under` matches the forms app's `buildFieldGroups` nesting: 0 differences over 2,754 fields | #84 / PR #140 |
| `rejects2-84.mts` | Prints the zod issue for each reject case, so each fails for its intended reason | #84 / PR #140 |
| `prove-8.mts` | v1 `applyFieldOverrides` vs v2 `applyOverrides` for all 1,728 component refs: 0 differences | #8 / PR #143 |
| `prove-instr.mts`, `prove-noerr.mts` | Show `prove-8` can fail (per override key), and count the `required` restatements without a message | #8 review |
| `d6.mjs`, `d6neg.mjs` | v2 date-count rules (D6) vs v1 Luxon `diff`: 0 mismatches over ~600,000 date pairs, both directions | #68 / PR #125 |
| `path2.js`, `path3.js` | Fuzz of webhook `endpoint.path` (2M paths): none change host or climb above the base | #9 / PR #135 |
| `diff.spec.ts`, `diff-51.spec.ts` | Old v1 answer readers vs the shared `answers.ts`: 0 differences over 9,369 paths on validated submissions | #51 / PR #141 |
| `pr134-parity.ts` | All 95 recipes convert to v2 pages that pass `pagesSchema` (role order, repeats) | #86 / PR #134 |
