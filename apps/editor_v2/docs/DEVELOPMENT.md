# Development

Start and Router are pinned together. Their history package restores the current URL when Back, Forward or multi-entry navigation is cancelled by the unsaved-work guard.

Run the app and the Nx checks from the repository root as shown in the [README](../README.md). The commands below run from `apps/editor_v2`.

## Focused checks

```sh
pnpm test
pnpm exec vitest run tests/pages
pnpm exec vitest run docs/examples
pnpm test:types
pnpm test:oxlint
pnpm format:check
pnpm check:boundaries
pnpm check:coverage
```

The page tests use both fixed [regression fixtures](../tests/fixtures/pages/README.md) and every api_v2 seed page in `apps/api_v2/src/seed-data/estate.json`. Nx tracks that file as a test input. Form tests use independent inputs and expected results described in the [fixture guide](../tests/fixtures/forms/README.md).

Update the documented demo after an intentional change to `src/presets/form-registry/demo.ts`:

```sh
pnpm generate:demo
pnpm exec vitest run docs/examples
```

`generate:demo` is the only command that refreshes the documented Markdown. Ordinary tests compare the checked-in example without writing it.

Use [Code quality](CODE-QUALITY.md) for formatting commands and the validation exceptions in the lint configuration.

## App shell and routes

TanStack Start builds a static shell and renders the workspace in the browser. Keep the root document safe to render during builds. Editing state belongs to the client-only workspace; browser storage holds only clipboard data, UI preferences and open pages' unsaved changes.

Routes use `/services`, `/services/$serviceId`, `/services/$serviceId/$documentId`, `/site-pages`, `/site-pages/$pageId` and `/categories`; `/` opens Services. Site pages reads `GET /editor/site-pages` and opens each page through the existing `GET /pages/:id` and `RemotePagePane`, without needing a service or cached list. Its content queries share invalidation with Services. Saves, pending revisions, version conflicts and history use the same page APIs; site pages do not have separate write endpoints. Old `/#/services/...` links are replaced on startup. Clean views are cached with per-page undo; dirty/error/pending views cannot be silently evicted. Leaving unsaved work asks before changing documents. Confirmed discard removes the copy and its undo session; navigation never flushes or saves.

Start generates `src/routeTree.gen.ts` during development and builds. Keep that file checked in so standalone typechecks work on a fresh checkout. It is excluded from linting and formatting; edit route files instead. Vitest uses its own configuration without the Start plugin.

`getRouter` composes the Better Auth client from the public API origin. The workspace layout checks the API session before rendering. `/auth` stays outside that layout so failed sign-ins and sign-out cannot create redirect loops. The client includes cookies on API calls; its origin is configured with `VITE_API_ORIGIN`, which must be HTTPS in production. Building the static shell does not contact the API or Google.

Categories follow [ADR 0132](../../../docs/decisions/0132-category-write-rules.md). One `categoriesQuery` reads `GET /editor/categories` for the Categories screen, Services filters, page settings and Create service. Filters use current category labels even when no services are filed under them, with service-derived labels while the category read is unavailable. The address keeps category slugs, not titles. `createEditorApi`'s category methods return a `CategoryResult` instead of throwing, with a tagged failure for each refusal and `CategoryOutcomeUnknown` for a write whose answer was lost or was a 5xx. Edits and deletions send the version their dialog opened with; a move sends its whole sibling group's versions, one move at a time per group. A dialog keeps its category and typed input through refreshes, conflicts and deletion; a lost answer is checked against an independent API read before anything is sent again. These checks do not join, retry or pause with the shared query, and another sibling group's write cannot cancel them. Confirmed writes invalidate `["content"]`. Category writes don't move `/version` until trigger-based change events land, so another session sees them on its next read.

Only the sign-in button starts OAuth. Initial admission and callback checks use contextual entry pending views; content preloads remain non-blocking, and the router has no blanket full-page loading component. `LoadingState` shows its label visibly and announces it once. Lists and page panes handle their own first-load and refresh states: transient network/5xx failures retain usable data, while session/access/deletion failures remain explicit without silently discarding open drafts. Unexpected route failures offer an app-owned retry, not a document reload.

## Browser checks

Start the app, then run the browser suites against the same URL. The editor's dev/build scripts include its preview assets. Only the public-page parity suites need a normal landing reference, defaulting to `http://127.0.0.1:3040`; see [Site preview](SITE-PREVIEW.md). No remote renderer or preview environment variable is needed:

```sh
PLAYWRIGHT_MODULE_PATH=/path/to/playwright-core \
  pnpm exec node scripts/browser/run.mjs http://localhost:3000/
```

The runner resolves an existing `playwright` or `playwright-core` installation, with `PLAYWRIGHT_MODULE_PATH` as an alternative. Chromium must be available to that installation. Each suite uses an isolated browser context.

`field-focus.mjs` compiles the shared Input, Textarea, NativeSelect and Select with the app's `index.css`, then uses Tab to check their normal and forced-colours focus indicators, and the arrow keys to check the highlighted row in the select's list. It runs in the default suite list and can also run without a server: `pnpm exec node scripts/browser/field-focus.mjs`. Set `FIELD_FOCUS_SCREENSHOTS` to a directory to capture each focus stop.

App UI suites supply employee/API responses at the HTTP boundary. `authentication.mjs` covers explicit sign-in, duplicate activation, delayed session/callback checks, deep-link return paths, outages, sign-out and cancelled expiry without revoking auth prematurely. It also captures transient framework-error screens and uncaught errors. Reusable form and page-canvas suites use `buildBrowserFixture` and `tests/browser/editor-host.tsx`, intercepted only by Playwright—not a production route. `openDemoForm` and `seedFormSource` supply explicit source; `reloadEditorFromSource` explicitly exports and reopens it to test conversion. A normal reload restores only fixture input. No production draft-storage seeding is needed. Real Google consent/cookies still require a deployment smoke test.

`remote-page-editing.mjs` checks explicit saves, version conflicts, undo/redo, safe preview links, the absence of history controls/requests and API reloads; `service-workspace.mjs` checks API creation/deletion and holds list/service/page/category responses to verify contextual loading without remounting the header. Run the auth and service-workspace suites against both development and production-built `dist/client` served with the documented `/_shell.html` rewrite; keep auth bypass off for these checks. `routing.mjs` checks cancelled links/Back/Forward, reload/tab-close warnings, recovery after a reload, recovery undo/redo, discard confirmation and clean-view eviction. `persistence-isolation.mjs` seeds malformed old keys and proves editing/lifecycle events neither read nor write them.

`categories.mjs` answers `/editor/categories` with a versioned fixture at the HTTP boundary. It checks loading, versioned keyboard moves with focus and announcements, app-route and in-use locks, refused slugs, renamed-category service links by slug, unmatched bookmark filters, the shared Create service and page settings pickers, a failed load and Try again, long names, and the 390px drawer and row menu. Touch contexts check 44px targets; fine-pointer geometry is not evidence of touch size.

`collections.mjs` answers api_v2's `/collections` routes with a versioned fixture at the HTTP boundary. It reaches Collections from the menu by keyboard, opens a collection's table and a record's dialog from its row, checks `?record=` in the address, a field refused by `validation_failed`, the stale-save choices, keyboard add and delete with focus returned, visible focus at each stop, and the table at 390px. Screenshots go to `/tmp/c3184-collections-*.png`.

`collection-create.mjs` answers `GET` and `POST /collections` and the new collection's record routes with a fixture that checks a create as api_v2 does. An approver adds a collection by keyboard only, with visible focus at each stop: a field the dialog refuses takes the focus, a taken key shows on Key, the new collection opens with the focus on Add record, and its first record is added. An editor without `admin` or `approver` sees Add collection turned off with the reason, and an admin doesn't. It also checks the dialog at 390px. Screenshots go to `/tmp/c3681-collection-create-*.png`.

`categories-live.mjs` is opt-in and never in the default list. It writes to a real api_v2 over a disposable database, with nothing intercepted. Follow the [API local setup](../../api_v2/README.md#run-locally), using that database, `SEED=false`, `AUTH_BYPASS=true`, `PORT=43107`, `BETTER_AUTH_URL=http://127.0.0.1:43107` and `EDITOR_ORIGIN=http://localhost:43108`. Start the editor in a separate terminal, then run the suite from this directory:

```sh
VITE_AUTH_BYPASS=true VITE_API_ORIGIN=http://127.0.0.1:43107 \
  pnpm exec vite dev --port 43108 --host localhost

# In another terminal, using an existing Playwright/Chromium installation:
PLAYWRIGHT_MODULE_PATH=/path/to/playwright-core \
  pnpm exec node scripts/browser/run.mjs http://localhost:43108 categories-live.mjs
```

Two browser contexts add, rename and order categories, reload, make a stale save, file a real service so a deletion is refused, and delete an empty category. They are two clients of the same bypass identity, not distinct authenticated employees. Screenshots go to `/tmp/c3107-categories-live-*.png`; uniquely named categories and draft services remain in the disposable database. Run mutation suites serially. Keep fixture and auth suites on a separate dev server with bypass off.

`site-pages-live.mjs` is opt-in the same way, with the same servers, but start api_v2 with `SEED=true` over a fresh disposable database so it holds the estate's three site pages as seeded. It opens each from Site pages, saves a Page details change and checks the body comes back byte for byte, types into the body, saves and reloads, and checks through api_v2 that both saves went into one draft revision while the public read stayed the same. It also opens the preview and history, and the list and a page at 390px. It reads api_v2 at `http://127.0.0.1:43107` unless given another origin after the editor URL. Each run leaves a revision on every site page, so give the next run a fresh database. Screenshots go to `/tmp/site-pages-live-*.png`. `site-pages.mjs` covers the same screens against fixtures and runs in the default list.

The live editor suite does not publish a page or prove landing propagation: landing integration is tracked in #3179 and sandbox acceptance in #3180.

Pass suite names after the URL to run a subset:

```sh
pnpm exec node scripts/browser/run.mjs http://localhost:3000/ page-writer.mjs service-workspace.mjs
```

Avoid editing source while checking undo and document switching: a development reload can reset in-memory editor history. The insertion/undo regression starts on a question page because confirmation pages reject answer insertion.

## Editable site preview checks

[Site preview](SITE-PREVIEW.md) documents the local design-system prose template. `scripts/browser/site-preview-smoke.mjs <cms-url>` needs only the editor. It opens and closes preview, checks unsaved edits and branding, and blocks all mutations and unexpected remote requests. The sandbox deploy runs it against the deployed UI with fixture API/auth responses.

`site-preview.mjs <cms-url> [landing-url]` checks public-page parity, inline editing, shared undo, style isolation, recovery and explicit saves against fixtures. `site-preview-parity.mjs <landing-url> [cms-url]` checks the local template against the ordinary mentor page at four widths. The default CMS URL is `http://127.0.0.1:3060`.

The writer fixture bundles the same local template and needs no preview setting in its build environment. Real employee sign-in and API authorization still need a manual deployment check; synthetic composition and narrow viewports do not replace assistive-technology or phone IME testing.

## Persistence and recovery

Unsaved edits live in memory. Pages also keep a recovery copy in browser storage. Save/Publish validates and sends the applied snapshot with the baseline's numeric `version` as `expected_version`. Failed requests preserve work for retry or download. HTTP 409 `version_conflict` preserves the draft and baseline until explicit discard-and-reload; uncertain retries retain the exact original request; background reads never silently advance the write token.

Apply is not Save. Invalid/unapplied source and serialization errors also count as unsaved work. Cancelled navigation/sign-out retains edits and undo. Pending saves block departure. A confirmed departure loses unsaved work; unload warnings are best-effort.

`workspace/unsaved-work.tsx` stores unsaved page Markdown, its base version and timestamp in `localStorage` under `govbb-editor:unsaved-work:<page id>`. Reopening the page loads the API content and asks whether to restore or discard the recovery copy. Discard requires confirmation. Restore waits for pending requests and uncertain requests that still need a retry.

An older-version restore stores `recoveredPageVersion` in the editor root's NodeState, not in Markdown. Undo and redo move this version with the recovered content. The save guard uses it to prevent overwriting a newer server version; undo returns to the pre-recovery baseline without adopting background reads. Unsupported pages have no visual undo history and retain the recovered version directly.

Saving or confirmed discard removes the recovery copy, unless a recovery offer is still unanswered. Edits made while an offer is unanswered take its place in storage only while they last: once the page has no unsaved changes again (undo, a save, or discard-and-reload), the offer goes back into storage and is offered again after a reload. Discarding the offer waits for a discard-and-reload to finish. A confirmed departure (Leave without saving, sign-out or an expired-session redirect) removes the stored copy of each page it discards, offer included, and deleting a page removes its copy. Departure discards only pages with unsaved changes, so copies for clean or closed pages stay in this browser after sign-out. Recovery is per browser, not per account, and does not preserve undo history. Blocked or full browser storage leaves edits in memory only.

The sidebar preference `govbb-editor:sidebar-collapsed` and clipboard storage remain. Old `govbb-editor:draft*`, `documents:*`, form/workspace and server-baseline records are left untouched and never loaded.

API types in `src/api/openapi.d.ts` come from `apps/api_v2/openapi.json`; regenerate after an API spec change with `pnpm exec vitest run src/api/openapi.test.ts -u`.

Native IDs, answer keys, option values and Markdown anchors remain distinct. Imports validate before Apply and retain failed input in memory. See [Converters](CONVERTERS.md).

## Source import migration

The naming refactor changes repository source paths and symbols, not HTTP APIs or saved data. Existing barrel paths (`src/editor`, `src/forms`, `src/pages`, `src/host`) remain. No tracked source consumers were found outside this app; unknown external source consumers must update their imports using the map below. No blanket compatibility aliases were added.

Paths below are relative to `src`. Symbols not listed as renamed keep their names.

| Previous source | Current source |
| --- | --- |
| `workspace/api-pages.ts` synchronization | `workspace/page-sync.ts`: `preparePageSave`; `api/writes.ts`: `ServerPageBaseline` and page write entries; `api/write-attempt.ts`: write outcomes and retry policy; browser baseline storage/seeding helpers removed |
| `workspace/api-pages.ts` service mapping | `workspace/service-pages.ts`: `apiPageDocument` → `pageDocumentFromApi`, `roleOf` → `inferServicePageRole`; local `serviceDocuments` joins removed |
| `workspace/api-pages.ts` Markdown helpers | `api/page-markdown.ts`: `fieldLabel` → `pageFieldLabel`; `restoredMarkdown` removed with saved-page history |
| `workspace/api-page.tsx` | `workspace/remote-page-pane.tsx`: `RemotePagePane`, private `RemotePageEditor`; baseline state is in memory |
| `workspace/api-service.tsx` | `workspace/service-nav.tsx`: `ServiceNav`, listing API pages only |
| `workspace/api-dialogs.tsx` | `workspace/remote-page-dialogs.tsx`: `ApiServiceDialog` → `CreateRemoteServiceDialog`, `ApiPageDialog` → `CreateRemotePageDialog`, `DeletePageDialog` → `DeleteRemotePageDialog` |
| `workspace/dialogs.tsx` | Local dialogs removed; API dialogs use `ui/form-dialog.tsx` and `ui/confirm-dialog.tsx` |
| Workspace model types only | `PageDocument` and `ServicePageRole`; local service/form models removed, reusable form schema unchanged |
| `api/client.ts` input types | `NewPage` → `CreatePageInput`, `SaveFields` → `SavePageInput`; transport method `EditorApi.savePage` unchanged |
| `api/page-markdown.ts` save conversion | `SaveFieldsResult` → `PageSaveInputResult`, `markdownToSaveFields` → `markdownToPageSaveInput` |
| `api/queries.ts` | `versionQuery` → `estateVersionQuery`; polling keys and timing unchanged; `historyQuery` removed |
| `converters/lexicalToMarkdown/index.ts` | `converters/lexical-to-form-markdown.ts`: `lexicalToMarkdown` → `lexicalToFormMarkdown` |
| `converters/markdownToLexical/index.ts` | `converters/form-markdown-to-lexical.ts`: `markdownToLexical` → `formMarkdownToLexical` |
| `converters/formSchemaToLexical/index.ts` | `converters/form-schema-to-lexical.ts` |
| `converters/lexicalToFormSchema/index.ts` | `converters/lexical-to-form-schema.ts` |
| `converters/lexicalToLegacySsb/index.ts` | `converters/lexical-to-legacy-ssb.ts` |
| `converters/pageMarkdownToLexical/index.ts` | `converters/page-markdown-to-lexical.ts`; still re-exports the page implementation |
| `converters/lexicalToPageMarkdown/index.ts` | `converters/lexical-to-page-markdown.ts`; still re-exports the page implementation |
| `forms/canvas/form-codec.ts` | `createDraftCodec` → `createFormDraftCodec` |
| `host/form-schema-ui.tsx` | `host/form-json-dialog.tsx`: `FormSchemaEditor` → `FormJsonDialog` |
| `ui/table/hook.ts` | `ui/table/table-hooks.ts`; exports unchanged |

Old browser draft/workspace/baseline/journal records are intentionally ignored, never migrated or cleaned up. Routes, API/schema contracts and app/package/Nx names remain unchanged. Locking, webhooks, server autosave and publication architecture are deferred.

Historical probes such as `rb4.mjs`, `step3-ui.mjs`, `step5-ui.mjs` and other numbered browser scripts are deferred pending confirmation of their use. They and legacy fixtures are not renamed or counted as passing regression checks.

## Known issues

- The Other switch can disagree with the option after that option is deleted. An ordinary Other choice with a conditional follow-up is available.
- Selecting Custom for a time increment does not retain a separate custom mode; the seconds editor remains visible.
- Checks for missing declaration or confirmation pages navigate to page 1 rather than the relevant insertion point.
- Require answer can target a field that is already required without a useful warning.
- Advanced → Internal alias can be edited in memory, but native JSON export rejects the `name` setting. Use the visible question label in logic selectors until aliases have a native mapping.
- The loud-music demo requires both National ID and passport even though its Details text presents them as alternatives. Its definition needs conditional requirements; the documented demo and example test currently preserve that behavior.

Address lookup and opening hours provide authoring examples, not live integrations. Calculator fixtures are regression data: NIS prototype rates have not been verified for production use, and severance cases use explicit complete-years and end-year inputs.
