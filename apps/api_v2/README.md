# api_v2

The markdown content API uses Node, Fastify, Drizzle and its own PostgreSQL database. Citizen page resolution stays public. The editor's reads and writes require a Google Workspace account with a verified email on an allowed domain, authenticated by BetterAuth.

## Run locally

Create `gov_bb_v2`, then copy `.env.example` to `.env` and fill in the authentication settings. `pnpm dev` loads `.env` when it exists; the built server (`pnpm start`) reads only its environment. From this directory:

```sh
pnpm dev
```

In the Workspace's Google Cloud project, under **Google Auth Platform**, create a **Web application** OAuth client. The consent screen's audience must be **Internal**. Add this authorized redirect URI:

```text
http://localhost:3020/api/auth/callback/google
```

Use `http://localhost:3000` for the editor and set its public `VITE_API_ORIGIN` to `http://localhost:3020`. Use `localhost` consistently; mixing it with `127.0.0.1` changes the browser's cookie context. The editor offers unauthenticated visitors **Continue with Google** and starts OAuth only when they choose it, then returns them to their original editor URL. Authentication does not move or clear existing browser drafts.

Generate `BETTER_AUTH_SECRET` with `openssl rand -base64 32` and keep it stable. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` from the OAuth client, and `GOOGLE_ALLOWED_DOMAINS` to the Workspace domains whose accounts may sign in (`govtech.bb`). The provider requests only `openid`, `email` and `profile`. Missing credentials or an empty domain list prevent startup in every environment.

For local development only, `AUTH_BYPASS=true` skips sign-in. BetterAuth is not started, so the credentials above are unused and placeholders will do, and every editor request runs as a fixed local developer. Pair it with the editor's `VITE_AUTH_BYPASS=true`. Under the bypass `API_V2_ADMIN_EMAILS` may be left empty, since the local developer holds every role; otherwise startup refuses without it. Because a bypassed API admits any caller, startup refuses it in production and whenever `EDITOR_ORIGIN` is not `localhost` or `127.0.0.1`, and a bypassed API listens on `127.0.0.1` only. The developer is added to `auth_user` at startup, so their edits are recorded against them. #3342 replaces the bypass with a real local session.

| Variable                                           | Purpose/default                                                                                                                                                                                                         |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD` | `localhost`, `5432`, `postgres`, `postgres`                                                                                                                                                                             |
| `DB_NAME`                                          | `gov_bb_v2`                                                                                                                                                                                                             |
| `DB_SSL_CA`                                        | Optional PEM contents or CA file path; production uses verified TLS                                                                                                                                                     |
| `PORT`                                             | `3020`                                                                                                                                                                                                                  |
| `SEED`                                             | `true` loads the committed estate snapshot on boot. Local development only: an additive seed on every boot brings back a page an editor deleted, so no deployed environment may set it, and production refuses to boot  |
| `BETTER_AUTH_URL`                                  | Required public API URL: an origin, or an origin and the base path every route is mounted under (`/v2`, #3745)                                                                                                          |
| `EDITOR_ORIGIN`                                    | Required editor origin; the exact credentialed CORS and write-origin allowlist                                                                                                                                          |
| `BETTER_AUTH_SECRET`                               | Required secret of at least 32 characters                                                                                                                                                                               |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`         | Required server-side Google OAuth client credentials                                                                                                                                                                    |
| `GOOGLE_ALLOWED_DOMAINS`                           | Required comma-separated Workspace domains whose verified accounts may sign in, such as `govtech.bb`                                                                                                                    |
| `AUTH_BYPASS`                                      | Local development only: `true` skips sign-in (see above)                                                                                                                                                                |
| `PREVIEW_SECRET`                                   | Optional; the site's preview token. Unset, every preview read is refused                                                                                                                                                |
| `LANDING_SECRET`                                   | Optional; landing's token. Landing sends it as `x-landing-token` and is then not rate-limited. Unset, nobody is exempt                                                                                                  |
| `API_V2_ADMIN_EMAILS`                              | Required unless `AUTH_BYPASS=true`: comma-separated emails granted `admin` and `editor` whenever they sign in (see Roles). Startup refuses an empty list, since without an admin nobody can grant `approver` (ADR 0134) |
| `REVIEW_NOTIFICATIONS`                             | `off` (default), `log` or `ses`: whether review steps email people (see Review emails). `log` writes each email to the log instead, for local runs and tests; production refuses it                                     |
| `SES_FROM_ADDRESS`                                 | Required when `REVIEW_NOTIFICATIONS=ses`: the verified SES sender, as apps/api's `SES_FROM_ADDRESS`. Startup refuses `ses` without it                                                                                   |
| `SES_REGION`                                       | Optional SES region; falls back to `AWS_DEFAULT_REGION`, then `us-east-1`                                                                                                                                               |

Production requires HTTPS API/editor origins on the same site, such as separate subdomains of the same organizational domain. Cookies are host-only, HttpOnly, Secure on HTTPS, and SameSite=Lax; API requests from the editor include credentials. Do not enable broad cookie domains or permissive CORS. Register the production API's exact `/api/auth/callback/google` URI on that environment's OAuth client, and no other environment's. Forwarded Host headers do not determine callback URLs; the configured origin does. This change does not configure hosting, DNS, or a reverse proxy.

## Boundaries

`main.ts` is the composition root. It parses configuration, creates one logger and pool, connects, migrates and seeds, then constructs the adapters (`PostgresPages`, BetterAuth or the local bypass), the services over them, and the HTTP app, and on shutdown closes the app before the pool. `src/test-db.ts` composes the same graph for tests.

| Layer             | Directory                  | Owns                                                                                                                                                                                          |
| ----------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Domain            | `src/modules`              | Page shapes and write rules (placement, publication, redirects), what a viewer may see, categories and what they list, service grouping, search text, auth admission. Pure: no I/O, no clock. |
| Application       | `src/services`             | One use case each (`PageResolution`, `SiteNavigation`, `PageEditing`, `CategoryEditing`, `EditorIndex`, `EditorAccess`), with the ports it needs declared beside it.                          |
| Outbound adapters | `src/adapters`             | `PostgresPages` (all content SQL, including the recursive hierarchy reads and the live page write), BetterAuth, the local bypass.                                                             |
| Inbound adapters  | `src/routes`, `src/app.ts` | Zod request/response contracts, the HTTP mapping of each result.                                                                                                                              |

Adapters do I/O and make no decisions, with one exception (ADR 0137). `PostgresPages.writeLivePage` is the only way to write a live page, for both create and save. It runs the steps in order: it writes the page, files the page's uncategorised sub-pages under its category, updates its redirects and re-cuts its search chunks from the saved body. This way no caller can get the order wrong or forget to re-index. The redirect decisions it applies come from `src/modules/page-redirect-history.ts`.

Category HTTP handlers live in `src/routes/categories.ts`. Its editor plugin is registered inside `src/routes/editor.ts`, so employee, Origin and no-store checks apply before validation. Its public plugin is registered inside `src/routes/site.ts`, so preview admission, cache policy and ETags remain separate from employee access. Both reuse the parent scope's request identity reader; category rules and SQL stay in their existing domain, service and storage owners.

Route plugins receive their services and request identity readers explicitly through plugin options; nothing is decorated onto the Fastify instance and nothing is autoloaded, so dependencies are visible at registration. Expected failures are `Result` values that routes map to status codes; only defects throw. ESLint enforces the direction: domain and services cannot import Fastify, drizzle, pg, BetterAuth, adapters or routes, and routes cannot import infrastructure.

On both first and returning sign-ins, the API admits a Google account only when the ID token's `email_verified` is true, its `hd` (hosted domain) claim is on `GOOGLE_ALLOWED_DOMAINS`, and the email's domain matches `hd`. A personal Gmail account has no `hd` and is refused. The `hd` authorize parameter only steers Google's account chooser, so the claim is checked on the server. Password login and client-supplied ID-token sign-in are disabled. Existing users can link Google through the same verified email only after passing the Workspace check; provider trust never bypasses email verification. OAuth tokens are discarded before account persistence. Sessions expire absolutely after eight hours; reads do not extend them. Session cookies are checked against PostgreSQL on every protected request, so revocation takes effect immediately. Workspace changes, such as a suspended account, are checked on the next Google sign-in; existing application sessions must be revoked when immediate removal is required.

BetterAuth has four core tables: `auth_user`, `auth_session`, `auth_account`, and `auth_verification`. BetterAuth reads and writes them through its Drizzle adapter, over the tables defined in `schema.ts`, which the migrations are generated from. The e2e suite checks them against the installed BetterAuth schema. Sessions without a linked GitHub account were revoked when sign-in briefly moved from Google to GitHub (6 Oct 2026). User IDs, accounts, content, audit history, and browser drafts were preserved. Every session without a linked Google account was revoked when sign-in moved to Google (#3412), so nobody kept a session the Workspace check never admitted; users, accounts and roles stayed. A Google sign-in links to an existing user, keeping their user ID, roles and history, only when their verified Google email equals the user's email. The GitHub account links, which can never sign in again, were deleted. A GitHub-era user whose email isn't their Workspace address is moved by `API_V2_EMAIL_MOVES` (#3418): comma-separated `old=new` pairs, applied on every boot before sign-in is served. A move keeps the user ID; if the person already signed in with Google, that new user is dropped when it has no history, and both are left alone (logged as `conflict`) when it has. Set it per environment, outside this public repo, and remove it once everyone has moved.

### Roles

Signing in decides who is an employee; roles decide what they can do (ADR 0134). Roles are rows in `user_roles` (migration `008_user_roles`, numbered after #3340's 006 and 007), read on every request, so a revocation applies to the employee's next request.

- `reader` reads all the content. Every signed-in employee holds it without a row in `user_roles`, and nobody can grant or revoke it (ADR 0134, amended for #3697).
- `editor` writes: creating, saving and deleting pages. A new user holds only `reader` at their first sign-in: they can read the editor but not write until an admin grants `editor` (ADR 0134, amended for #3412). Under GitHub sign-in api_v2 granted it by default, and migration `009_default_editor_role` granted it once to everyone who had signed in before; those grants stay.
- `approver` changes what citizens see: changing a page's `visibility`, deleting a `public` page, adding, moving, renaming or deleting a hidden `start` sub-page of a `public` page (it decides whether that page's Start link shows), rejecting or publishing a pending revision, and creating, editing, reordering and deleting categories, so landing shows only category changes an approver made (#3201). These are direct actions, with no request waiting for a second approver, except that an approver can't make public content they changed (see Making a page public). An editor who isn't an approver can make every other edit, and submit a revision for review.
- `admin` lists employees and grants and revokes roles (`/editor/employees…`), recording who granted each. An admin can also give a role by email to someone who hasn't signed in yet (`/editor/waiting-roles…`, body `{ email, role }`, on an allowed sign-in domain): it waits in `waiting_roles` and becomes theirs with their first request, when the session check moves it to `user_roles`. An admin or an approver creates data collections (`POST /collections`, #3681). A signed-in employee whose email `API_V2_ADMIN_EMAILS` lists is granted `admin` and `editor`, with no grantor, if they lack them, so a listed admin can write as well as grant roles; an admin cannot revoke a listed admin's roles for good.

What each role lets a person do is one table, `ROLE_PERMISSIONS` in `src/modules/permissions.ts`, the only place that ties a role to a permission. The editor scope's `onRequest` hook only says who is asking. Each service decides what they may do: it calls `authorize(actor, permission)` before it reads or writes, and a store opens a write transaction only with the grant that check returns, so a write that skips its check doesn't compile. A refusal is a 403 `{error: "forbidden", message}`, whose message names what was refused and the roles that allow it, and the database is unchanged. Reads stay open to every signed-in employee, except the list of people, which needs `people:read`. `src/route-auth.test.ts` sends a valid request to every write route as an employee who holds only `reader`, and fails if any of them writes. Fastify checks a request's shape before the service runs, so someone without the permission who sends a malformed request gets a 400, not a 403; nothing is read or written either way.

Every role given or taken away adds a row to `change_events` (#3705, migration `0004_role_history`), so a revoke leaves a record after its `user_roles` row is gone. A change to `user_roles` is entity kind `user_role`, under the person's user id, with the row as its snapshot. A role given by email is `waiting_role`, under the waiting row's id and never the address, since a snapshot can be redacted but an entity id can't. The actor is the admin, from the people service's `app.user_id`. With no admin behind it, the actor is `system`: the roles `API_V2_ADMIN_EMAILS` gives, and a first sign-in moving a waiting role to `user_roles`, which is logged once, as a `user_role`, with the giver still in its snapshot's `granted_by`. A waiting role the person holds already is logged as its `waiting_role` taken away. Role events aren't content: page history leaves them out, and so do `GET /site-version` and the editor's `GET /version`.

### Making a page public

Making a page public approves its content, so the self-approval rule (ADR 0134) applies to it as it does to a revision (#3201). A save that makes a page public is a 403, and nothing is written, when the approver changed the page's content since it was last public, or ever when it never was: in an earlier save, or in this one. Another approver makes it public. Who changed it comes from the page's `change_events`: the actor of each `created`, `updated`, `published`, `unpublished` or `reverted` entry since the last one whose snapshot is public, counting only entries whose row differs from the one before in more than `visibility` and its stamps (and, for a sub-page, its category, which follows its parent's when a write above it carries it along), so an approver who only took the page out of public view, or moved it between Draft and Preview, may still make it public. Creating a page as `public` needs the approver role, and is refused to an approver for the same reason, so outside `AUTH_BYPASS` nobody creates a page as `public`: create it as Preview or Draft. Under `AUTH_BYPASS` the rule is relaxed, as it is for revisions. So an approver can't skip review by taking a public page private, editing it and making it public again, nor by deleting it and creating it again as `public`.

Unpublishing a page and deleting a `public` page stay direct approver actions: they take content away from citizens rather than show them unreviewed content. Deleting a Preview or Draft page needs only the editor role (#3187), unless it is a `start` sub-page of a `public` page: that is an approver's, because removing it can show the page's Start link.

Under `AUTH_BYPASS` the local developer holds every role. `GET /editor/me` returns the signed-in employee, their roles and their permissions; the editor decides what to offer from the permissions. It also returns `tourCompletedAt`, when they finished the editor's guided tour or null, from api_v2's own `auth_user.tour_completed_at` column, which BetterAuth isn't told of, so its user-update endpoint can't set it. `POST /editor/me/tour` sets it to now for the caller, whatever their roles; a second call keeps the first time (#4076). `GET /editor/roles` describes every role in words.

### Write preconditions and cutover

All existing-content writes require the version displayed by the editor. Versions
are positive JavaScript-safe integers issued by the database; compare them for
equality, never increment or derive them from timestamps. Page/category PUTs and
review commands send `expected_version` in JSON. Page/category/record DELETEs
send it as a canonical decimal query value. Category reorder and record writes
use the additional baselines documented below.

Authentication and Origin checks still run first. Missing or malformed
versions return 400, without looking up the target. With valid input, missing targets return 404 and stale versions return
409 `version_conflict`, including stale no-ops. Business conflicts such as
`under_review`, `not_submitted`, `record_exists` and `category_in_use` retain
their existing codes.

Do not restore timestamp fallback or write ETags. If a response is lost, retry only the immutable original request
with its original versions. Before resending, the editor reads the target. If it
already stands exactly as the request would have left it, with the same content
and the review state that request gives, the request is confirmed and not sent
again. A matching value doesn't prove this client wrote it, but nothing is left
to write. Never adopt a fresh version and resubmit. Public representations and
public ETags remain version-free.

### Pending revisions

A save that keeps a `public` page public, whoever sends it, approvers included, goes into the page's pending revision in `page_revisions` (migration `010_page_revisions`, #3198). The live row, its search chunks and every site read stay as they were until an approver publishes the revision (#3199). A page has at most one open revision, and a later save updates it. The revision keeps the fields as the save sent them, the live `updated_at` it was saved over, who started it, and everyone who saved to it, since none of them may approve it (ADR 0134). It is refused with the same field-level 422s as a live save, and it goes when its page is deleted.

The editor reads and saves the working copy. `GET /pages/:id` and the save response lay the revision over the live page, set `pending_revision`, and return the enclosing page's numeric `version`. Send that version as `expected_version` on the next write. `updated_at` remains a display timestamp. `GET /pages/:id/revision` returns the revision with the page's version, or 404 when there is none.

Editor page responses also include `last_edited_by: { id, name } | null` (#3171), from the page's highest `version_no` change event joined to `auth_user`. Review steps count; pending-revision saves do not create events, so this may not identify the working copy's last saver or the author of its `updated_at`. A system event returns `{ id: "system", name: "System" }`. No event returns null; an event whose actor's name is unavailable keeps its id with `name: null`, as history does. Public page, category, catalog and search reads never include attribution, even for signed-in callers.

A save to a page that is not public writes the page as before. Changing `visibility` stays a direct approver action (ADR 0134): an approver's save that takes a public page out of public view changes only the live row's `visibility`. The other fields it sends are ignored and the live content stays, so revision content never reaches `content_pages` that way, to be made public again without review. It closes the page's open revision, keeping the rule that only a public page has one: a draft is dropped, and a revision waiting for review is marked `discarded` with the approver and the time (migration `015_revision_discarded`, #3203), so an urgent takedown needs no rejection first. The page's history then reads `discarded` followed by `unpublished`, both by the approver. A rejected revision retires as the live page moves on. An approver who then edits the page while it is not public can't make it public themselves (see Making a page public). A revision save writes no `change_events` entry, because the live page did not change; its review steps are recorded (see below).

### Editing site pages

`GET /editor/site-pages` lists uncategorised root pages (`parent_id` and `category_id` are null), including drafts and previews, for signed-in employees. It returns `{ pages: [{ id, title, url, visibility }] }` ordered by title, with stored live metadata rather than pending revision fields. The editor shows them under Site pages, separately from Services.

Open and save these pages through the existing `/pages/:id` endpoints. Public-page edits still create pending revisions, and writes require the same roles and `expected_version`. No page type, migration or re-import is needed. `/services` and `/services/:id` retain their category requirement and exclude these pages.

### Reviewing a revision

Migration `011_revision_review` (#3199) adds the review statuses and who moved a revision through them. A revision goes `draft` → `submitted` → `rejected` or `published`, or `discarded` when an approver unpublishes the page while it waits (`015`, #3203):

- `POST /pages/:id/revision/submit` (editor role) sends the page's draft for review and records the submitter. With no draft it is a 404; already submitted, a 409 `under_review`. A rejected revision can be submitted again as it is: it is copied into a new submitted revision with the same `updated_at` (its content hasn't changed), and the rejected one keeps its comment as history. The copy's `contributors` are the rejected round's plus its submitter, and a new draft saved over a rejected revision inherits them the same way, so whoever submitted an earlier round still can't approve it.
- `POST /pages/:id/revision/reject` (approver role) takes `{ comment, expected_version }`, with a comment of 1 to 2000 characters after trimming. The live page is unchanged. The rejected revision is kept with its comment and the rejecter, and the editor keeps working from it: `GET /pages/:id` lays it over the live page with `pending_revision: { status: "rejected", comment }`. The next save starts a new draft beside it, carrying its contributors over, since it starts from their content. A live write retires a rejection: it no longer shows once the live page has moved past the version it was saved over.
- `POST /pages/:id/revision/publish` (approver role) approves and publishes in one transaction: the revision's fields are checked again as a save checks them (placement, a url a category owns, and the database's own refusals), since its parent, its category or its url can have changed while it waited. A stale revision is a 422 naming the field, and nothing changes. Otherwise the revision is marked `published` with the approver and the time (an `approved` `change_events` entry), then the live row is written, its search chunks re-cut and an `updated` (or `published`) entry appended, both by the approver.

Submit and publish take `{ expected_version }`; reject takes `{ comment, expected_version }`. Every command checks the page's version under its row lock before review-state rules. Missing versions return 400; stale versions return 409 `version_conflict`. With a current version, publish and reject return 404 when nothing waits for review and 409 `not_submitted` for a draft. Submit, reject, publish and revision saves all advance the page version, even when the live content is unchanged.

**Self-approval** (ADR 0134): the approver who publishes or rejects a revision must not be its submitter or one of its `contributors`; otherwise it is a 403. It is allowed only under `AUTH_BYPASS`, where `main.ts` passes `allowSelfApproval` to `PageEditing` so one developer can try the whole flow.

**One open revision.** A page has at most one revision that is `draft` or `submitted` (`page_revisions_open_page_id_key`). Editors keep working while a change waits (#3203). A save to a submitted revision updates it in place and it stays in the review queue. Like every save, it requires the page's `expected_version`. The saver joins its `contributors`, so whoever changes a waiting revision cannot approve it. The page version advances, and an approver holding the earlier version receives 409 `version_conflict` on publish or reject.

`GET /pages/:id/revision`, and the submit and reject responses, carry `changes`: `{ field, live, proposed }` for each page field whose proposed value differs from the live page's, in field order. Publish returns the page as it now stands.

`GET /revisions?status=submitted` is the review queue (#3202): every revision waiting for review, the longest-waiting first, each with its `page_id`, its proposed `title` and `url`, `submitted_by` and the submitter's name, `submitted_at` and its `updated_at`. Like every read it is open to any signed-in employee, so an approver who holds no other role sees what to review.

### Review emails

Review steps email the people who need to act or know (#3267). When an editor submits a change, every user with the `approver` role gets an email, except the submitter and anyone who changed it, since none of them may decide on it. When an approver publishes or rejects it, the submitter gets one. Publishing is the approval: there is no separate approve step, so "approved" means published. Each email has the page's title and a link to the editor, never the page's content: `/reviews/:pageId` for an approver, and the page's own screen, `/services/:serviceId/:pageId`, for the submitter, which shows a rejection's comment (a page outside any service links to its review screen when rejected, and to the services list when published). Addresses come from `auth_user` and `user_roles`.

Emails go after the review step commits, through the `ReviewNotifier` port `PageEditing` depends on. A failed lookup or send is logged, without the address, and the step still succeeds; SES calls are bounded by short timeouts and one retry, since the step's response waits for them. The `log` mailer does write addresses to the log, which is why production refuses it. `REVIEW_NOTIFICATIONS` turns them on per environment and picks the mailer (`log` or `ses`); they are off by default. Sending through SES needs the ECS task role to be allowed `ses:SendEmail` from the sender.

## Database

Generated from the migrated database by `src/erd.ts`; do not edit it by hand. `src/erd.test.ts` fails when it no longer matches the migrations.

<!-- ERD:START: generated by src/erd.test.ts, do not edit -->

```mermaid
erDiagram
  auth_account {
    text id PK
    text accountId
    text providerId
    text userId FK
    text accessToken "nullable"
    text refreshToken "nullable"
    text idToken "nullable"
    timestamptz accessTokenExpiresAt "nullable"
    timestamptz refreshTokenExpiresAt "nullable"
    text scope "nullable"
    text password "nullable"
    timestamptz createdAt
    timestamptz updatedAt
  }
  auth_session {
    text id PK
    timestamptz expiresAt
    text token UK
    timestamptz createdAt
    timestamptz updatedAt
    text ipAddress "nullable"
    text userAgent "nullable"
    text userId FK
  }
  auth_user {
    text id PK
    text name
    text email UK
    bool emailVerified
    text image "nullable"
    timestamptz createdAt
    timestamptz updatedAt
    timestamptz(3) tour_completed_at "nullable"
  }
  auth_verification {
    text id PK
    text identifier
    text value
    timestamptz expiresAt
    timestamptz createdAt
    timestamptz updatedAt
  }
  categories {
    uuid id PK
    varchar(100) slug UK
    varchar(200) title
    text description "nullable"
    uuid parent_id FK "nullable"
    int4 position
    int8 version
    timestamptz(3) created_at
    timestamptz(3) updated_at
  }
  change_event_counters {
    varchar(40) entity_kind PK
    text entity_id PK
    int4 last_version
  }
  change_events {
    uuid id PK
    varchar(40) entity_kind "unique (entity_kind, entity_id, version_no)"
    text entity_id
    int4 version_no
    int8 event_order "nullable"
    change_action action
    jsonb snapshot
    int4 snapshot_version "nullable"
    text actor FK
    timestamptz(3) occurred_at
    int4 restored_from "nullable"
  }
  collection_records {
    uuid id PK
    varchar(100) collection_key FK "unique (collection_key, record_key)"
    varchar(200) record_key
    jsonb data
    int8 version
    timestamptz(3) created_at
    timestamptz(3) updated_at
  }
  content_pages {
    uuid id PK "unique (id, category_id)"
    varchar(512) url UK
    varchar(200) slug
    uuid category_id FK "nullable"
    uuid parent_id FK "nullable"
    varchar(300) title
    text description "nullable"
    page_visibility visibility
    varchar(100) form_id "nullable"
    text body_markdown
    jsonb frontmatter
    timestamptz(3) published_at "nullable"
    timestamptz(3) content_updated_at
    int8 version
    timestamptz(3) created_at
    timestamptz(3) updated_at
  }
  data_collections {
    uuid id PK
    varchar(100) key UK
    varchar(200) title
    varchar(100) record_key
    jsonb schema
    int4 schema_version
    timestamptz(3) created_at
    timestamptz(3) updated_at
  }
  forms {
    uuid id PK
    varchar(100) form_id UK
    json recipe
    bpchar(64) recipe_sha256
    int8 version
    timestamptz(3) created_at
    timestamptz(3) updated_at
    bool under_maintenance
  }
  page_redirects {
    uuid id PK
    varchar(512) source_url UK
    varchar(512) destination_url
  }
  page_revisions {
    uuid id PK
    uuid page_id FK
    text status
    jsonb fields
    timestamptz(3) live_updated_at
    text created_by
    text[] contributors
    text submitted_by "nullable"
    timestamptz(3) submitted_at "nullable"
    text decided_by "nullable"
    timestamptz(3) decided_at "nullable"
    text comment "nullable"
    timestamptz(3) created_at
    timestamptz(3) updated_at
  }
  search_chunks {
    uuid id PK
    uuid page_id FK "unique (page_id, ordinal)"
    int4 ordinal
    text heading "nullable"
    text body
    tsvector tsv "generated"
  }
  user_roles {
    text user_id PK, FK
    text role PK
    text granted_by "nullable"
    timestamptz(3) granted_at
  }
  waiting_roles {
    uuid id PK
    text email "unique (email, role)"
    text role
    text granted_by
    timestamptz(3) granted_at
  }
  auth_user ||--o{ auth_account : "userId -> id"
  auth_user ||--o{ auth_session : "userId -> id"
  categories |o--o{ categories : "parent_id -> id"
  auth_user ||--o{ change_events : "actor -> id"
  data_collections ||--o{ collection_records : "collection_key -> key"
  categories |o--o{ content_pages : "category_id -> id"
  content_pages |o--o{ content_pages : "parent_id, category_id -> id, category_id"
  content_pages |o--o{ content_pages : "parent_id -> id"
  content_pages ||--o{ page_revisions : "page_id -> id"
  content_pages ||--o{ search_chunks : "page_id -> id"
  auth_user ||--o{ user_roles : "user_id -> id"
```

<!-- ERD:END -->

## HTTP surface

| Method   | Path                                   | Access                                                                 |
| -------- | -------------------------------------- | ---------------------------------------------------------------------- |
| GET      | `/pages?url=…`                         | Site page resolution (public, or preview with the token)               |
| GET      | `/categories`                          | Site category tree                                                     |
| GET      | `/categories/:slug`                    | A category's subcategories and root pages                              |
| GET      | `/categories/:c/:s`                    | A subcategory's root pages                                             |
| GET      | `/catalog`                             | Every visible page (sitemap, service lists)                            |
| GET      | `/site-version`                        | Opaque token that moves on any content change; the site polls it       |
| GET      | `/search/documents`                    | Every visible page with its search text in chunks                      |
| GET      | `/collections/:key/records`            | A data collection and its records (public, without edit versions)    |
| GET      | `/form-recipes`                        | Every form recipe, for api v1; needs the form recipes token            |
| GET      | `/docs`                                | Public API reference (Scalar)                                          |
| GET      | `/docs/openapi.json`                   | Public OpenAPI document                                                |
| GET      | `/health`                              | Load balancer check: 200 while the process serves; never hits the DB   |
| GET      | `/health/db`                           | 200 if the database answers in 2 s, else 503; not for the ALB          |
| GET      | `/pages/:id`                           | Employee; includes drafts and previews, with any pending revision      |
| GET      | `/pages/:id/revision`                  | Employee; a public page's pending revision, with its `changes`         |
| GET      | `/pages/:id/history`                   | Employee; the page's changes and review steps, newest first            |
| GET      | `/revisions?status=submitted`          | Employee; the review queue: revisions waiting for an approver          |
| GET      | `/services`                            | Employee service index, grouped by `parent_id`                         |
| GET      | `/editor/site-pages`                   | Employee; uncategorised root pages in every visibility                 |
| GET      | `/services/:id`                        | Employee; one service's pages with their roles, entry first            |
| GET      | `/editor/categories`                   | Employee; every shared category, counts, address protection and stamps |
| POST     | `/editor/categories`                   | Approver; append a category or subcategory                             |
| PUT      | `/editor/categories/:id`               | Approver; edit with body `expected_version`                          |
| PUT      | `/editor/categories/order`             | Approver; reorder a complete expected sibling snapshot                 |
| DELETE   | `/editor/categories/:id`               | Approver; delete an empty category with query `expected_version`                |
| GET      | `/collections`                         | Employee; every data collection with its field list and record count   |
| POST     | `/collections`                         | Admin or approver; create a collection and its field list              |
| GET      | `/collections/:key/records/:recordKey` | Employee; coherent versioned `{ collection, record }` snapshot |
| POST     | `/collections/:key/records/:recordKey` | Editor; add a record                                         |
| PUT      | `/collections/:key/records/:recordKey` | Editor; replace data with record and collection versions              |
| DELETE   | `/collections/:key/records/:recordKey` | Editor; delete a record with query `expected_version`                      |
| GET      | `/version`                             | Employee change token                                                  |
| POST     | `/pages`                               | Employee create; as `public`, refused (approver under `AUTH_BYPASS`); a hidden `start` sub-page of a `public` page, approver only |
| PUT      | `/pages/:id`                           | Editor save with body `expected_version`; public pages save to a revision |
| DELETE   | `/pages/:id`                           | Employee delete; a `public` page, or a hidden `start` sub-page of one, approver only |
| POST     | `/pages/:id/history/:version/restore`  | Editor; save a history version's fields as a new change (ADR 0135)     |
| POST     | `/pages/:id/revision/submit`           | Editor; submit the draft revision for review                           |
| POST     | `/pages/:id/revision/reject`           | Approver, not its author or submitter; reject with a `comment`         |
| POST     | `/pages/:id/revision/publish`          | Approver, not its author or submitter; publish it to the live page     |
| GET      | `/editor/me`                           | Employee; who is signed in, with their roles                           |
| POST     | `/editor/me/tour`                      | Employee; record that they finished the editor tour (204, once)        |
| GET      | `/editor/employees`                    | Admin; everyone who has signed in, with their roles                    |
| PUT      | `/editor/employees/:id/roles/:role`    | Admin; grant a role                                                    |
| DELETE   | `/editor/employees/:id/roles/:role`    | Admin; revoke a role                                                   |
| GET/POST | `/api/auth/*`                          | BetterAuth's Google/session protocol                                   |

Missing, expired, or revoked sessions produce JSON 401 responses; disallowed employees or write origins produce 403; unavailable session verification produces 503. The API does not redirect protected content requests to Google. The editor handles navigation. Authenticated writes require `Origin: <EDITOR_ORIGIN>`. Auth/session/editor responses use `Cache-Control: no-store` and do not receive ETags. Page, category and collection record write audit rows record the authenticated user ID, never a caller-supplied actor, and commit with the write they record.

The database writes the history itself: a trigger (`record_change`, migration `007`) adds a `change_events` row for every insert, update and delete of a content table (`content_pages`, `categories`, `data_collections`, `collection_records`, `page_redirects`), including the sub-pages a parent's move carries with it. Its `actor` is the transaction's `app.user_id`, which the editor's writes set (transaction-local, so a pooled connection never carries it into the next request), or `system`, a user with no account, when nothing set it: the seed, the import, raw SQL. `actor` references `auth_user`, so a user with history cannot be deleted. An update that changes nothing but `updated_at` is not recorded; a page going public is `published` and one leaving public is `unpublished`. The snapshot is the row as stored. A new content table attaches `record_change` in the migration that creates it, or `migrate.test.ts` fails.

Review is recorded the same way (`record_review`, migration `013`): when a page's revision changes status, the page's own history gets `submitted` (a first submission or a resubmission), `rejected`, `approved` (on publish) or `discarded` (unpublished while waiting, migration `015`), by the transaction's user, numbered after the page's last event. The snapshot is the revision row, so it names the submitter (`submitted_by`), the approver or rejecter (`decided_by`) and a rejection's `comment`. A page's history therefore holds two snapshot shapes under `entity_kind = 'content_page'`: review events (`submitted`, `rejected`, `approved`, `discarded`) store a `page_revisions` row, whose `snapshot->>'id'` is the revision's id (the page's is `snapshot->>'page_id'`), and every other event stores a `content_pages` row. Anything that rebuilds a page's state from its history must filter on `action`. A publish then logs the live write as `updated` (or `published`) by the same approver, so a page's history reads who submitted a change, who approved it, and when it went live. Saves to a revision, draft or submitted, are not recorded.

Restoring a version is a new change, never a rewind (ADR 0135, #3231). `POST /pages/:id/history/:version/restore` (editor role; the page's `expected_version` in JSON, 400 without it and 409 `version_conflict` when stale) reads the named entry's snapshot and saves its fields over the page as it stands now, keeping the page's current `visibility`, through the same rules as `PUT /pages/:id`. Every earlier entry stays. On a page that isn't public the write is live, and `record_change` logs it as `reverted` with the version it brought back in `change_events.restored_from` (migration `022_restored_from`); the restore sets `app.restored_page` and `app.restored_from` for its transaction, so only that page's update is `reverted`, and a sub-page the save files under its category is `updated`. On a public page the restore goes into the pending revision, to be submitted and approved like any other change, so the live write is logged as an approved `updated` and no `reverted` entry is written. A review step, a deletion, a redacted entry or a snapshot that doesn't parse as the page's fields is a 409 `not_restorable`; a version the page doesn't have is a 404. `GET /pages/:id/history` returns `restored_from` on each entry.

Public site reads (`/pages?url=`, `/categories…`, `/catalog`, `/search/documents`, `/collections/:key/records`) send `public, max-age=60, stale-while-revalidate=300, stale-if-error=86400`; unknown public URLs send `public, max-age=10`. `/site-version` sends `public, max-age=5`: landing checks it at most every 5 s and expires its cached pages when it moves, so a publish shows within seconds rather than after the pages' max-age. ETags and 304s remain available for public reads. These routes do not look up or refresh employee sessions.

The editor loads record detail through authenticated `GET /collections/:key/records/:recordKey`, which returns `{ collection, record }` from one database snapshot, with the record's version. It never derives a write baseline from the public record list. PUT sends `{ data, expected_version }` and returns the same envelope, including for a no-op. POST sends `{ data }` and returns the created versioned record. DELETE needs the record's `expected_version` query parameter. Collection definitions have no edit version: nobody can change one once it is created, so a record write is validated against the current definition.

`POST /collections` creates a collection from `{ key, title, record_key, schema: { fields } }` (#3681). It needs `admin` or `approver`. The key follows `CollectionKey`; there must be at least one field, each with a key no other field has, a label and a type from `FIELD_TYPES`; and `record_key` must name one of its `slug` fields, since a record's key is a slug in its url. A refusal is a 422 `validation_failed` whose `errors` name each field by path (`key`, `title`, `schema.fields`, `schema.fields.1.type`, `record_key`), and a taken key is a 409 `collection_exists` naming `key`; neither writes anything. The `record_change` trigger records the create in `change_events` against the employee.

A field's type sets the kind of value a record holds for it (#3782, ADR 0140): `text`, `slug` and `email` hold a string; `number` a finite JSON number, decimals allowed (a rate such as `0.1725`); `boolean` `true` or `false`; `date` a string holding a real calendar date as `YYYY-MM-DD`; and `list` an array of up to `LIST_MAX_ITEMS` (50) strings, each trimmed, not blank and up to `LIST_ITEM_MAX` (300) characters. Nested data is flattened into fields of these types; there is no JSON type, and a field's type can't change once the collection exists. A value of the wrong kind, such as `"12"` in a number field or `2026-13-40` in a date field, is a 400 `validation_failed` naming the field, and nothing is written. Records are stored in `collection_records.data` as `jsonb`, so each value keeps its JSON type and no migration was needed.

Preview: the site's server sends its `PREVIEW_SECRET` as `x-preview-token`, and the same reads then include `preview` content. Those responses are `no-store` with no ETag, so preview content never enters a shared cache. A wrong token, or any token when `PREVIEW_SECRET` is unset here, is a 401 rather than a quiet fall-back to the public view. `draft` content is only ever served to the editor.

The hierarchy is `parent_id`, not the url. A page is served only when it and every page above it are visible; its breadcrumbs are its category (and parent category, for a subcategory), then the pages above it; a category lists only the pages at its root (`parent_id` null), so `start` steps and sub-pages never appear in a listing. A sub-page must share its parent's category (moving the parent moves its sub-pages), a page cannot sit beneath itself, and a page with sub-pages cannot be deleted: each is a field-specific 422.

`GET /pages?url=` returns `{url, frontmatter, body_markdown, form_id, hide_start_links, breadcrumbs, category, subcategory}`. `category` and `subcategory` are slugs, null when the page has none. `hide_start_links` is true when the page has `start` sub-pages and the viewer can see none of them. `visibility` is `preview` when the page or any page above it is preview; the site shows its review banner and `noindex` from it (#3246). Whether a form is open is the forms API's to say: `form_id` is a name, and the site asks the forms API for the form's status. The API serves markdown as written; the site owns sanitization and rendering. Editor writes return field-specific 422s for invalid references or duplicates, 409 for a stale supplied version, and stamp `published_at` only on first publication. `content_updated_at`, the site's "Last updated" line, is moved by a trigger only when the title, description, body, frontmatter or form changes, so a visibility change or a move keeps it (migration `016_content_updated_at`, #3105). A save replaces the page, so it sends every field; only `parent_id` may be left out, which keeps the page's parent. Changing `url` moves that page alone; its sub-pages keep theirs. Public moves create redirects at publication (see below). Each write still records an append-only audit snapshot (see above); `GET /pages/:id/history` lists them read-only, newest first, with who made each change and which fields it changed (#3423); a restore adds an entry and removes none (see above). A request its route's schema refuses (a missing field, an id that is not a UUID, an explicitly malformed version, a url over 512 characters, a title over 300) is a 400; Fastify's own refusals keep their status (a body that is not JSON is a 415), and an unknown route is a JSON 404.

### Page paths

`PageUrl` requires a root-relative path with non-empty segments, no trailing
slash, query, fragment, backslash, whitespace or control characters. The limits
are 512 characters overall and 200 in the last segment. Validation rejects bad
input rather than rewriting it. Publishing revalidates the stored revision's URL;
restoring history applies the same field schema.

Before deploying tighter page-path rules, validate read-only exports of
`content_pages.url` and `page_revisions.fields.url` for draft, submitted and
rejected revisions with `PageUrl.safeParse` from `src/modules/page.ts`. Review
and correct invalid rows before rollout: editor response schemas enforce the
rules too, so those rows may no longer open in the editor. Do not normalize URLs
in bulk, reimport the estate or rewrite history. Historical versions that fail
the current schema stay in history but cannot be restored.

### Page redirect maintenance

Migration `025_page_redirects` adds independent source/destination paths with a
UUID audit identity. There is no page foreign key or expiry, so deleting a page
does not delete its incoming rules. Changes use `entity_kind = 'page_redirect'`
and advance the existing site version without appearing in page revision history.

Publication records a move only when the destination and its ancestors are
public. Pending revisions, never-public Draft/Preview URLs and hidden edits do
not create redirects. A newly public page clears a rule at its address; a draft
replacement leaves that rule intact. Unpublishing or deleting a destination
keeps incoming rules. Publishing or reparenting an ancestor applies these rules
to newly public descendants without changing their URLs.

`PostgresPages.recordPageRedirectMove` removes a rule at the destination,
retargets incoming rules and upserts the source while preserving its audit ID.
The live page write (`writeLivePage`, ADR 0137) captures former addresses
before writing the page, validates paths with `PageUrl`, and refuses to reclaim
another page's, category's or redirect's source. Page, redirect, revision and
audit changes commit in the same actor-bearing transaction under the shared
content lock. Seed/import takes that lock too and clears rules only for newly
inserted, publicly reachable pages.

Republication can recover the last verifiably public URL after hidden renames.
Migration `026_change_event_order` gives new audit inserts a unique
`event_order`; with the content lock held, it orders page mutations across
records. Transaction-start timestamps and per-page version numbers cannot do
that. Existing events remain null and are never backfilled or renumbered.
Recovery stays within the record's latest creation, reads historical ancestry,
ignores review snapshots, and skips sources whose public reachability or later
ownership cannot be proved. Missing order, missing history, redaction and
unsupported snapshots do not become guessed redirects. Publication still
succeeds when recovery must omit a former URL.

Pause edits and imports during migration/writer cutover. Do not import redirect
rules or add a writer that bypasses the content lock and publication checks.
Destinations must remain terminal, never another rule's source.

Public reads select the stored rule before the exact page in one database
statement. This applies to preview readers too: a Draft/Preview replacement
does not override a public redirect. The API returns 301 with the stored
`Location` and `{ redirect }` body without looking up the destination.
Following it still applies normal page visibility, so the destination can return
404 while the rule remains stored. Unsafe or self-referential rules return 404.
Bare-slug guessing runs only when neither a rule nor an exact page exists.

API redirects use the public read cache policy, or `no-store` for preview,
and vary on `x-preview-token`. They have no ETag and never return 304.
Landing's browser-facing 301 uses `Cache-Control: no-store` so a cached
permanent redirect cannot prevent later source reuse. Rule audit changes
advance the site version and expire landing's server cache, including cached
earlier sources changed by flattening. HTTP freshness does not expire stored
rules.

#### Redirect rollout and rollback

Merging API changes into `main` runs
[Deploy api_v2 to Sandbox](../../.github/workflows/deploy-api-v2-sandbox.yml)
from Deploy Sandbox.
Agree the cutover window before merging; a rolling deployment alone does not
stop an old instance from accepting edits.

1. Pause editor writes and imports, and let in-flight writes finish.
2. Deploy the API. `main.ts` runs migrations before opening its HTTP listener.
   Confirm the `page_redirects` table and the `change_events.event_order`
   column exist, the expected image is serving, and all old writer instances
   have drained. Do not backfill `event_order` or reimport content.
3. Deploy landing's `no-store` redirect change. With an approver and agreed
   test paths, publish A, then move it to B and C. Check that A and B both
   return 301 directly to C, with matching `Location` and `{ redirect }`, and
   C returns the public page. Check landing's final 301 has
   `Cache-Control: no-store`.
4. Publish a replacement at A and check that A serves the new page after
   landing's site-version refresh. A draft replacement must leave the rule
   intact. Deleting the test destination leaves incoming rules stored, so
   choose test paths knowing those rules persist.
5. Resume normal writes only after these checks and the old-instance drain.

If rollback is needed, pause writes again first and keep the additive schema
and audit data. An old binary neither serves nor maintains these redirects;
keep edits and imports paused until a redirect-aware version is restored.

### Category management

The one shared list serves category management, every page picker and every content
type. `GET /editor/categories` returns `{ categories: [...] }` with each parent
followed by its ordered children. Rows contain `id`, `parent_id`, `title`, `slug`,
nullable `description`, `url`, `position`, `services`, `reserved_route` and
`updated_at`, `version` and `last_edited_by`. Attribution uses the category's latest change event
and the same nullable author shape as editor pages. Service counts match `/services`
roots, including unpublished work.
Public category reads expose none of the private counts or editor metadata.
The former taxonomy endpoint is removed without an alias.

Create/update send all four fields:
`{ title, slug, parent_id, description }`; update also requires `expected_version`. Unknown keys are refused. Titles and
descriptions are trimmed; blank descriptions become null. Names need not be
unique; slugs must be globally unique, lower-case hyphenated words of at most
100 characters. Renaming a title never changes the slug. Empty categories may
change slug/parent, but any assigned page, subcategory or reserved app-route
anchor blocks address changes. Names and descriptions remain editable at anchors.

Create and reparent append to the current destination under the shared content
write lock. Update requires `expected_version` in its body; delete requires it in the query.
Reorder sends `{ parent_id, expected: [{ id, version }], ordered_ids }` for the
complete sibling group and returns `{ categories: [...] }` in saved order.
Missing or malformed fields, versions or ID sets are 400;
field rules are 422; stale membership or versions are 409 `version_conflict`. Occupied deletion is 409 `category_in_use` with
`blockers: { pages, subcategories, reserved_route }`. The page blocker counts
all pages, not just services. No operation cascades deletion or moves page URLs.
A missing category target is 404; successful deletion is 204.

All category writes and page create/save/delete transactions take the same
advisory lock before row locks. They check page/category URL collisions in both
directions, including drafts and empty categories. Existing page operations
otherwise retain their behavior. App-owned route/asset reservations and category
anchors are explicit in `src/modules/category.ts`, with landing route coverage
in its test. The complete contract is [ADR 0132](../../docs/decisions/0132-category-write-rules.md).

Do not automatically retry a mutation whose response was lost or was a 5xx.
The write may already have committed. Refresh and reconcile the saved slug/fields,
sibling order or deleted ID first; a changed timestamp alone does not prove success.

Category writes are recorded by the change history trigger against the
signed-in employee and advance `/version`. A save that changes nothing keeps
the category's `updated_at` and `last_edited_by`, so other editors' copies stay current. The editor's persisted category controls are
tracked in #3178, landing integration in #3179, and sandbox acceptance in #3180.

`search_chunks` holds each page's body split at its headings, as plain text, rewritten in the same transaction as every save. Rejoined, a page's chunks are exactly the text landing's search indexes today (`search-text.test.ts` checks every seeded page), so moving search onto the API does not move its ranking. The generated `tsv` column and its GIN index are there for server-side search and are not read yet.

The seed is a committed snapshot of legacy markdown and the category taxonomy, subcategories included, with each sub-page's parent. Every page keeps its frontmatter `publish_date` as `published_at`, public or not, so going public later keeps that date. Inserts are additive and idempotent and never replace authored changes. It runs only with `SEED=true`, because an additive insert also brings back a page an editor deleted. Each page and category it adds gets a `created` entry by `system` in the audit log, which also moves the editor's change token. Regenerate it with `pnpm seed-data` (or `pnpm generate:seed-data` from the root) when intentionally updating the snapshot. The import (see "Importing the estate" below) reports `source`, a sha1 of the snapshot's categories and pages computed at import time. It is not stored in `estate.json`, so content PRs don't all rewrite one shared line and conflict. CI's "Generated Files Up To Date" job regenerates the snapshot on every PR and, when it differs, commits the regen back to the PR branch, or fails when it can't push. So a content change can't merge with a stale `estate.json`.

## Upgrading StormReady contacts in an existing estate (#3261)

The generated snapshot converts StormReady's legacy contact grid to headings and `::contact` blocks. The static page keeps its old markup so it still works without api_v2. New estates seed the four records from `src/seed-data/stormready-contacts.ts`.

An existing estate needs a targeted update. Neither a normal seed nor `import-estate --force` adds records to an existing collection; a force import also deletes authored pages and pending revisions. Do not use it for this update. `import-collections` adds them (see "Importing collections into an existing estate" below).

1. Deploy the contact-block code first. Then run `import-collections`, dry run first, to add the missing records below to `contacts`. It adds each key that is missing and skips, by name, a key whose current details differ from these; check those details rather than overwriting them with `--force`.

   | Key | Name | Phone |
   | --- | --- | --- |
   | `dem-emergency-line` | DEM Emergency Line | `246-438-7575` |
   | `barbados-met-office` | Barbados Met Office | `246-535-0021` |
   | `police-emergency` | Police | `211` |
   | `bwa-water-outages` | BWA (water outages) | `246-426-3990` |

2. Find StormReady's page id through `GET /services` and read `GET /pages/:id` with an employee session. Save a copy of that response. If it has a pending revision, coordinate with its author before changing it.
3. Apply `convertStormReadyContacts` from `src/seed-data/stormready-contacts.ts` to that response's current `body_markdown`. It changes only the known contact grid and refuses different labels, numbers or markup. If it refuses, compare the live contacts with the records and reconcile them before proceeding. Do not replace the whole body with the seed snapshot. Save through `PUT /pages/:id`, retaining every other save field and sending the read `updated_at` as `if-updated-at`, plus the employee session and editor `Origin`. A 409 means reread and review the concurrent change.
4. Open the page in editor_v2 and verify all four contacts and an unchanged save. Submit the revision and have another approver publish it. Check the public page's labels and telephone links, including Police's `tel:211`, then record the deployment and update in #3261.

## Importing the estate (once per environment)

Each deployed database gets the estate once, by a command rather than by `SEED`. It is compiled into the image beside `main.js`, so it runs with the task's own database settings:

```sh
node dist/src/import-estate.js --forms-api <origin> [--dry-run] [--force "<reason>"]
```

Locally, from this directory, run `pnpm import-estate --forms-api https://forms.api.sandbox.alpha.gov.bb --dry-run` (or without `--dry-run`); it reads `.env` like `pnpm dev`. Do not add a `--` separator: this pnpm forwards it literally and tsx then rejects the flag.

Before it touches the database, the command reads that environment's `service_status` (see "Each environment's service_status" below) and prints `service_status: N rows from <url>`, then one JSON line listing every page whose visibility the overlay changed: `{"visibility_changes":[{"url":"…","from":"preview","to":"public"},…]}`. Both lines come before `database:` and so before any refusal. The command then migrates, prints `database: <name> host: <addr>` before writing anything, then one JSON line: `{"mode":"dry-run"|"import"|"replace","source":"<content sha1>","reason":"<reason>"|null,"existing":N,"actors":{…},"revisions":N,"categories":N,"documents":N,"collections":N,"records":N}`. It refuses, with exit code 1, when `content_pages` already has rows: `content_pages has N rows (history actors: …; revisions: N); refusing. Pass --force "<reason>" to replace them.` `revisions` counts the rows in `page_revisions`: pending editor saves, which write no history event, so the actor histogram cannot show them, and which `--force` deletes. `--force` deletes every row of `search_chunks`, `page_revisions` (the pending revisions of the pages it replaces), `content_pages` and `categories` and then imports, all in one transaction, so the history records each replaced page and category as `deleted` by `system`; `change_events` is never emptied. The transaction holds a lock on `content_pages` until it commits or rolls back, so editor saves stall for the few seconds it takes; public reads keep seeing the old content until it commits. `--dry-run` does the real work and rolls it back, so its counts and errors are real. `--force` keeps `data_collections` and `collection_records`, and records are seeded only into a new collection, so a replace normally reports `"collections":0,"records":0`; that is expected. On an occupied database a plain `--dry-run` refuses (after printing `visibility_changes`), so `--dry-run --force "<reason>"` is the only way to see the JSON line before the real run. Every imported page's and category's `created` history entry is by `system`; the source hash and the `--force` reason are in the JSON line, not the history.

### Each environment's service_status

The snapshot's visibility is the markdown frontmatter's. Each environment's admins have since set services `enabled`, `disabled` or `form_disabled` in feature flagging, and landing applies that at request time; after cutover landing ignores it for api_v2 pages (#3125), so the import applies it instead (#3188, ADR 0110's mapping):

| `service_status` | Imported visibility                                      |
| ---------------- | -------------------------------------------------------- |
| `enabled`        | `public` (raises a `draft` or `preview` page)            |
| `disabled`       | `preview` (lowers a `public` page, raises a `draft` one) |
| `form_disabled`  | the frontmatter level, unchanged                         |
| no row           | the frontmatter level, unchanged                         |

A page's key is its `form_id`, or its `content_slug` (landing's registry slug) when it has no form. A `/start` page that carries its parent's `form_id` shares its parent's row; one without a form (e.g. `calculate-severance-pay/start`) keys on its own slug, keeps its own level and is not listed in `visibility_changes`, but is still hidden whenever its parent is, because a page is served at the most restrictive level of itself and its ancestors. A row that matches no page is ignored. `published_at` stays the frontmatter `publish_date` whatever the level; an undated page is dated now only if it imports `public`.

The two pages landing nests under `find-an-open-pharmacy` without nesting their url (`free-or-subsidised-medication` and `prescription-colours`, `NESTED_WITHOUT_URL` in `scripts/build-seed-data.ts`) work the same way: if a `disabled` row for `health-and-emergency-services/find-an-open-pharmacy` lowers it to `preview`, both are hidden from the public too, though `visibility_changes` does not list them unless their own rows change them. Landing kept them public in that case; api_v2 hiding them is deliberate (#3525).

`--forms-api` is required. A missing flag, a network error, a non-2xx answer or a body that is not the `{"status":"success","data":[{slug,status}]}` envelope exits 1 before the database is opened, so nothing is written.

Before every run, confirm in the Amplify Console that the environment's feature_flagging branch has no `EDITOR_V2_URL` set. If it is set, stop: that environment is past cutover, where a `disabled` row hides only the form (ADR 0110, "After cutover"), and the overlay would wrongly lower the page. The importer cannot detect this.

`--forms-api` is that environment's api v1 origin, the same value as its `VITE_FORMS_API_URL`:

| Environment | `--forms-api`                                               |
| ----------- | ----------------------------------------------------------- |
| sandbox     | `https://forms.api.sandbox.alpha.gov.bb`                    |
| staging     | `https://api.staging.alpha.gov.bb`                          |
| prod        | prod's `VITE_FORMS_API_URL`; confirm it at #3230 before use |

### Per environment

Sandbox re-imports while no editor has written there (#3234). Staging (#3229) and prod (#3230) import after `v2-rewrite` merges into `main` (#3131), inside the #3164 cutover windows. Every run imports the snapshot on the deploying branch at the deployed commit.

No workflow runs step 5's check on a schedule. `check-estate-drift.yml` ran it against sandbox until sandbox's cutover (#3311), then against staging until #3227 deleted it after staging's cutover, because from then on the database is the source of truth.

The variables each environment needs, and where each value comes from, are listed in [docs/v2-environment-variables.md](../../docs/v2-environment-variables.md). Check them before a cutover.

1. Pick the snapshot: the content you want is merged, and the api_v2 deploy of that commit has finished, so the running image carries its `estate.json`. Note the commit sha. The `source` the import reports is a sha1 of that commit's parsed `estate.json` (`ESTATE_SOURCE` in `src/seed-data/index.ts`), not of the file's bytes, so `sha1sum estate.json` will not match it.
2. Set up the shell for the environment, then confirm the task definition does not set `SEED`. Sandbox's no longer does (since revision `api-v2-sandbox:9`, alpha-infra#748); staging's and prod's (#3130) must never set it. If it does, stop: production mode refuses to boot with it (#3052). The staging and prod cluster and service names follow sandbox's pattern; confirm them against #3130's task definitions.

   ```sh
   export AWS_PROFILE=<your profile>
   export AWS_REGION=ca-central-1
   ENV=sandbox
   CLUSTER=modular-forms-$ENV
   SERVICE=api-v2-$ENV
   aws ecs describe-task-definition --task-definition "$SERVICE" --query 'taskDefinition.containerDefinitions[0].environment'
   ```

3. Run the command inside the live container with ECS Exec (needs the AWS Session Manager plugin and credentials for the account). The deployed image has no `psql`, so every database step goes through the command. First confirm the running task's image is tagged with the sha you noted in step 1 (the deploy tags images with the commit sha); an older image imports an older snapshot. Dry run first; read the `visibility_changes` line, the `database:` line and the counts; then the real run.

   ```sh
   TASK=$(aws ecs list-tasks --cluster "$CLUSTER" --service-name "$SERVICE" --query 'taskArns[0]' --output text)
   aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$TASK" --query 'tasks[0].containers[?name==`api-v2`].image' --output text
   aws ecs execute-command --cluster "$CLUSTER" --task "$TASK" --container api-v2 --interactive --command /bin/sh
   ```

   Then, inside that shell, set the environment's origin from "Each environment's service_status" above, and on an empty database:

   ```sh
   FORMS_API=<origin>
   node dist/src/import-estate.js --forms-api "$FORMS_API" --dry-run
   node dist/src/import-estate.js --forms-api "$FORMS_API"
   ```

   and on a database that already has content, only after the check in "A database that already has content" below:

   ```sh
   node dist/src/import-estate.js --forms-api "$FORMS_API" --dry-run
   node dist/src/import-estate.js --forms-api "$FORMS_API" --dry-run --force "<env>: re-import from <branch> <deployed sha>"
   node dist/src/import-estate.js --forms-api "$FORMS_API" --force "<env>: re-import from <branch> <deployed sha>"
   ```

   A one-shot form also works when the command needs no quoting, e.g. `--command "node dist/src/import-estate.js --forms-api <origin> --dry-run"`; for a forced run as a one-shot, wrap it as `--command "/bin/sh -c 'node dist/src/import-estate.js --forms-api <origin> --force \"<reason>\"'"` and confirm the quoting on sandbox before relying on it.

4. Record it on the import issue (#3234, #3229 or #3230): paste the refusal line, if there was one, the `visibility_changes` line, the dry run's JSON line and the real run's JSON line, which names the `source` hash and any `--force` reason. The `change_events` rows it wrote are by `system` and carry `occurred_at`.
5. Check every page from your machine, on a checkout of the sha from step 1 (the check reads that checkout's `estate.json`). Each page's expected level is its `estate.json` level, overlaid with the environment's `service_status` as the import did, then made as restrictive as any page above it. Per page, `GET /pages?url=` without and with the `x-preview-token` header must give 200/200 for `public`, 404/200 for `preview` and 404/404 for `draft`, and every 200 must carry a title, a body and that `visibility`. The token is the task's `PREVIEW_SECRET`; read it into the environment so it stays out of shell history and the process list:

   ```sh
   read -rs PREVIEW_SECRET; export PREVIEW_SECRET
   FORMS_API=<origin>   # the same origin as step 3, set again on your machine
   pnpm --filter @govtech-bb/api-v2 check-import --base-url https://<api origin> --forms-api "$FORMS_API"
   ```

   No `--` before the flags (pnpm forwards it and tsx rejects it). Each failing page prints `FAIL <url> expected <level>: no token <status>, token <status>`, with the problem in brackets after a 200 whose body is wrong (a status of `ERR …` is a network error). Then one `<level>: <n> pages, <n> failing` line per level, and a last line with the failure count and the snapshot's `source` hash, which must match the import's. It exits 1 on any failure. `preview token refused` means `PREVIEW_SECRET` is wrong, or unset on the API, and `rate limited` means the site routes' 1,000-requests-a-minute limit was hit; both stop the run at once. Paste the output on the import issue with step 4's lines.

   The check also compares each page it can read with the token with the snapshot: `body_markdown`, `title`, `description`, `category`, `subcategory`, `form_id` and `parent`, for public and preview pages. Draft pages 404 even with the token, so only their status is checked. A snapshot page that 404s with the token is reported as `missing`, and a page that `/catalog` lists with the token but the snapshot does not have is reported as `extra`. `/catalog` doesn't list `start` steps or pages under a hidden parent, so neither is reported as `extra`. Each difference prints `DIFF <url> <field>: snapshot <excerpt> api_v2 <excerpt>`, `DIFF <url> missing` or `DIFF <url> extra`, then `<n> differences in <m> pages compared` comes before the last line. It exits 1 on any difference as well as any failure. There is no transform list, because the snapshot already carries the StormReady conversion.

   For `sync-estate`'s input (see "Drift before cutover" below), add `--json` and redirect stdout:

   ```sh
   pnpm -s --filter @govtech-bb/api-v2 check-import --json --base-url https://<api origin> --forms-api "$FORMS_API" > differences.json
   ```

   Only `{"source","differences"}` goes to stdout, and the rows go to stderr. `-s` keeps pnpm's banner out of the file. A run that stops (`preview token refused`, `rate limited`, `catalog: <status> from <origin>`, or a `service_status` error) writes nothing to stdout and exits 1, so an empty `differences.json` means the check failed. A page whose read failed (a 5xx, a network error or a 301) is a `FAIL` row and is not compared, so exit 1 with `"differences":[]` is not a clean result.

6. Just before the landing switch (#3227 for staging, #3228 for prod), run step 5's command again. Use a checkout of the commit the environment's api_v2 runs now (read the running image's tag with step 3's `describe-tasks` command), not step 1's sha, so anything merged since the import shows. Resolve any difference before switching: with "Drift before cutover" below on a database editors have written to, or by the rules in "A database that already has content". Paste the output on the switch issue.

### A database that already has content

#3095 contains the sandbox rehearsal and snapshot evidence; #3234 tracks the later refresh. The production `SEED` guard is implemented (#3052). An open issue is not a reason to repeat an import. Verify the target task definition and recorded source/actor evidence before any separately approved environment work.

Run `--dry-run`: it refuses an occupied database and shows the actor histogram of every recorded page and category event. A histogram containing only `system` does not prove that no editor has changed content: category edits made before migration `007` left no events, and migration `007` rewrites legacy non-user actors to `system`. Do not use the histogram alone as permission to replace an estate. Only run `--force "<reason>"` after separately verifying that no editor-owned content will be overwritten and obtaining approval for the replacement. If editors have written, or that cannot be established, do not replace: preserve editor-owned data; fix forward in the editor, or use an approved RDS point-in-time recovery to a moment before the bad import. The same rule is the rollback rule after a bad import.

An editor has written if any of these holds:

- **(a)** the refusal's `history actors:` lists any actor other than `system`. Only `system` is a machine actor; editors are recorded by their `auth_user` id, which `007` kept.
- **(b)** the refusal's `revisions:` is not 0. A pending save writes no history event (see "Pending revisions"), and `--force` deletes it.
- **(c)** on sandbox only, a category was edited between #3351 (28 Oct 2026, 00:24 UTC) and sandbox's deploy of #3340 running migration `007` (merged 28 Oct 2026, 19:21 UTC), when category edits left no event. #3234 checks this with a one-off query.

If any holds, stop, record it on the import issue, and fix forward.

### Drift before cutover

When the snapshot changes after an environment's import, the database falls behind it, and `import-estate` can't help without deleting editors' work. `sync-estate` (#3711) brings the database up to the snapshot through the editor API, so each change is recorded against you and goes through review. If no editor has written to the database (see "A database that already has content"), a forced re-import is simpler.

Use it only before the environment's cutover: #3311 for sandbox, #3227 for staging. After cutover, the database is the source of truth and any difference is editors' work, so run the check only (ADR 0129).

What it does:

- It reads the check's `--json` output, and refuses one made from a different `estate.json`.
- For each page with a field difference, it reads `GET /pages/:id` and then `GET /pages/:id/history`. If anyone but `system` ever changed the page, or the page has a pending revision, it reports a `conflict` and leaves the page as it is. Otherwise it saves the snapshot's fields with `PUT /pages/:id` and the page's `version`, keeping the page's visibility. A non-public page is written at once. On a public page the save is a pending revision, which the script submits; an approver other than you publishes it (ADR 0134).
- For each snapshot page api_v2 doesn't have, drafts included, it creates the page, before any update at its snapshot visibility after the `service_status` overlay. Nobody may create a page public that they wrote, so a public one is created as `preview`, and an approver other than you makes it public.
- A snapshot page api_v2 has but doesn't serve (`missing` in the check) is a `conflict`: its visibility, or a page above it, differs. So is a url that `GET /editor/page-paths` lists but the script can't find an id for.
- A page api_v2 serves that the snapshot doesn't have (`extra` in the check) is reported as `removed`. It is never deleted.

Its limits:

- It doesn't see changes to a draft page's fields, or to any page's frontmatter (`lede`, `keywords` and the others), visibility or `published_at`, because the check doesn't compare them. An update does write the snapshot's frontmatter.
- It can't tell a page that is new in the snapshot from one an editor deleted or moved to another url: there is no history to read for a url with no page. It creates both. Check every `create` row of the dry run with the editors before `--apply`.
- A created page gets no `published_at` from the snapshot; it is dated when it first goes public.
- It doesn't create categories: a page whose category api_v2 lacks is `failed`.
- A page you synced before is a `conflict` the next time, because your earlier change is in its history.

1. **Check.** On a checkout of the commit the environment's api_v2 runs now (step 6 above), write the differences:

   ```sh
   read -rs PREVIEW_SECRET; export PREVIEW_SECRET
   FORMS_API=<origin>
   pnpm -s --filter @govtech-bb/api-v2 check-import --json --base-url https://<api origin> --forms-api "$FORMS_API" > differences.json
   ```

   Exit 1 with `DIFF` rows is what you expect. A `FAIL` row, or an empty `differences.json`, is not: fix that first.

2. **Sign in.** Sign in to editor_v2 with an account that has the editor role. In the browser's developer tools, open the cookies of the api_v2 origin and copy the session cookie (`__Secure-better-auth.session_token` on https) as `<name>=<value>`. Read it into the environment, so it stays out of shell history and the process list:

   ```sh
   read -rs EDITOR_SESSION; export EDITOR_SESSION
   ```

3. **Dry run.** It only reads. `--editor-origin` is the API's `EDITOR_ORIGIN`. pnpm runs the script in `apps/api_v2`, so give `--differences` as an absolute path:

   ```sh
   pnpm --filter @govtech-bb/api-v2 sync-estate --base-url https://<api origin> --editor-origin https://<editor origin> --forms-api "$FORMS_API" --differences "$PWD/differences.json"
   ```

   It prints one row per snapshot page, `update`, `create`, `conflict` or `unchanged`, then a `removed` row for each `extra` page, with the reason after a colon. Then the counts, the pages an approver must make public, and `Dry run: nothing was written.` A refused request is a `failed` row and exits 1; a wrong or expired session (`refused EDITOR_SESSION`), a role without `editor`, or differences from another snapshot stop the run before any write. Only writes check the Origin, so the dry run can't catch a wrong `--editor-origin`: with `--apply`, it makes every write a `failed` row with a 403. Talk to the editors of each `conflict` page: fix it with them in the editor, never with `import-estate --force`.

4. **Apply.** Run step 3's command with `--apply`. The rows read `updated` and `created`, and the last line is `N revisions waiting for approval, M from this run`. If saving a public page worked but submitting it didn't, its `failed` row says so: submit that draft revision in the editor.
5. **Approve.** An approver other than you publishes each revision in editor_v2's review queue, and makes public each page the run listed.
6. **Check again.** Run step 1's command. What is left is the `conflict` and `removed` pages, until you and the editors resolve them; then it exits 0. Paste the outputs of steps 1, 3, 4 and 6 on the issue.

### The markdown freeze

`apps/landing/src/content` freezes at the prod import. Until then it stays editable, and CI keeps `estate.json` current on every PR. `apps/landing` reads api_v2 when `VITE_API_V2_URL` is set and falls back to the markdown otherwise; deleting the directory is part of retiring the v1 content path (#3165).

There is one switch: the GitHub repository variable `CONTENT_FREEZE=true`. #3236 adds the check that, while it is set, fails any PR into `main` that edits `apps/landing/src/content/**/*.md` or either `categories.ts`. Turn it on as step 0 of the prod import, **before** the prod deploy whose snapshot is imported; a content PR merged in between is otherwise lost. Turn it on only **after** `v2-rewrite` has merged into `main` (#3131): that merge PR edits landing markdown, so the check fails it while the freeze is on. A repository admin runs:

```sh
gh variable set CONTENT_FREEZE --body true   # on
gh variable delete CONTENT_FREEZE            # off
```

The "Generated Files Up To Date" job (#3136) stays on: it also regenerates a v1 file (`services-index.generated.ts`) and writes only generated files, so the freeze check never trips on it, and with the markdown frozen its `estate.json` regen is a no-op. From then on `estate.json` no longer tracks the prod database; it is read only by local `SEED` and fresh imports. After the prod import, content changes go through the editor only.

## Importing collections into an existing estate (#3783)

`import-estate` creates the seed's data collections (`src/seed-data/collections.ts`) only in a database it loads for the first time. `import-collections` brings a database that already has its estate up to the same seed, so a collection or record added to the seed later reaches every environment. It is compiled into the image beside `import-estate.js` and runs the same way:

```sh
node dist/src/import-collections.js [--dry-run] [--force "<reason>"]
```

Locally, from this directory, run `pnpm import-collections --dry-run` (or without `--dry-run`); it reads `.env` like `pnpm dev`. No `--` separator.

What it does, in one transaction:

- It creates each seed collection the database does not have, with all its records, and adds each seed record an existing collection does not have, except one that was deleted (below).
- It skips each stored record whose data differs from the seed, which is an editor's change, and names it. `--force "<reason>"` replaces those records with the seed's.
- It skips a seed record that an existing collection does not have when `change_events` shows that key deleted from that collection (#4073), and names it in `skipped` too. Any logged delete counts: an editor's, or an operator's SQL delete, which the trigger logs by `system`. `--force` does not add it back: it only replaces stored records. To bring one back, add it in the editor. A record deleted and then added again is stored, so the rule above applies to it. A delete whose history event was redacted no longer names its key, so that record comes back.
- It refuses, with exit code 1, when a stored collection's field list or record key differs from the seed's, names each one with both field lists, and writes nothing. It never changes a field list: change the seed to match the stored one.
- It never deletes, and never touches pages, categories, redirects or revisions.
- Every write is checked as the editor's would be (`parseNewCollection`, `parseRecord`), and the `record_change` trigger records it in `change_events` by `system`. A second run with no seed change writes nothing.
- It holds `data_collections` and `collection_records` against writes until it commits, so an editor's collection save waits for it; reads carry on.

It migrates, prints `database: <name> host: <addr>` before writing anything, then one JSON line: `{"mode":"dry-run"|"import"|"replace","reason":"<reason>"|null,"collections_created":N,"created":["<collection>",…],"records_added":N,"added":["<collection>/<record>",…],"records_skipped":N,"skipped":["<collection>/<record>",…],"records_replaced":N,"replaced":[…]}`. `--dry-run` does the real work and rolls it back, so its counts and refusals are real; `--dry-run --force "<reason>"` shows what a replace would do.

### Running it in an environment

Sandbox runs it whenever a deploy adds seed collections or records. Staging and prod get every seed collection at their cutover import (#3229, #3230); after that, they run it the same way. Every run imports the seed on the deployed commit.

1. Note the commit sha of the deploy that carries the seed change, and wait for that api_v2 deploy to finish.
2. Set up the shell as in "Importing the estate", step 2 (`AWS_PROFILE`, `AWS_REGION`, `ENV`, `CLUSTER`, `SERVICE`), then find the running task, confirm its image is tagged with the sha from step 1, and open a shell in it:

   ```sh
   TASK=$(aws ecs list-tasks --cluster "$CLUSTER" --service-name "$SERVICE" --query 'taskArns[0]' --output text)
   aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$TASK" --query 'tasks[0].containers[?name==`api-v2`].image' --output text
   aws ecs execute-command --cluster "$CLUSTER" --task "$TASK" --container api-v2 --interactive --command /bin/sh
   ```

3. Inside that shell, dry run first. Read the `database:` line and the counts. For each record in `skipped`, check it in the editor. If it is there, its details differ from the seed: decide whether the editor's change stays. If it is not there, it was deleted (the record's history shows by whom), and it stays deleted.

   ```sh
   node dist/src/import-collections.js --dry-run
   node dist/src/import-collections.js
   ```

   Only to replace the skipped records that are there, after deciding the editor's changes must go:

   ```sh
   node dist/src/import-collections.js --dry-run --force "<env>: <why> (<deployed sha>)"
   node dist/src/import-collections.js --force "<env>: <why> (<deployed sha>)"
   ```

4. From your machine, on a checkout of the sha from step 1, compare the environment's collections with the seed through the public `GET /collections/:key/records`. The API marks those reads cacheable for a minute (`max-age=60`, `stale-while-revalidate=300`), so wait a minute after the import, and if a difference names a record the run just wrote, wait and run the check again:

   ```sh
   pnpm --filter @govtech-bb/api-v2 check-collections --base-url https://<api origin>
   ```

   It prints one line per difference (`<collection>: collection missing`, `<collection>: field list differs. …`, `<collection>/<record>: record missing` or `record differs from the seed`), then `N differences in M seed collections`, and exits 1 on any. After a run it reports 0, except for the records the run skipped: a deleted one shows as `record missing`. Records the seed does not have are editors' and are not differences.

5. Paste the dry run's and the real run's JSON lines and the check's output on the issue that added the seed change.

## Importing form recipes (#3212)

`import-forms` copies api v1's form recipe files (`apps/api/src/forms/form-definitions/recipes`) into the `forms` table. The table holds v1 recipes and v2 definitions (`schemaVersion: 2`) alike, each as its file's text (#96). The files stay the one source while only files can change a form, so every run makes the table match the files in the image: the build copies them to `dist/form-recipes`. It is compiled into the image beside the other imports:

```sh
node dist/src/import-forms.js [--dry-run] [--folder <dir>]
```

Locally, from this directory, run `pnpm import-forms --dry-run` (or without `--dry-run`); it reads `.env` like `pnpm dev`, and reads the recipes from `apps/api`. No `--` separator. `--folder` reads the recipe files from another folder instead; the recipes chain check uses it for a set that mixes v1 and v2.

What it does, in one transaction:

- It adds each recipe the table does not have, updates each one whose text differs from its file, and removes each one whose file is gone. A second run with no file change writes nothing.
- It stores the file's text as written, in a `json` column: api v1 runs a field's validation rules in the order the file lists them, and `jsonb` would re-sort them. So a change in spacing or key order alone is a change.
- `recipe_sha256` is the SHA-256 of that text, and a check constraint refuses a row whose hash is not its own text's.
- It refuses, with exit code 1, a folder with no recipe files, a file that is not JSON, a recipe whose `formId` (a v2 definition's `id`) is not its file name (api v1 would not load either) and a form id longer than `forms.form_id`, and writes nothing. A dry run refuses the same files.
- The `record_change` trigger records each change in `change_events` by `system`, under the entity kind `form`. Those events don't move `GET /site-version`.
- It holds `forms` against other writes until it commits; reads carry on.

It prints `database: <name> host: <addr>`, then one JSON line: `{"mode":"dry-run"|"import","files":N,"added":["<form id>",…],"updated":[…],"removed":[…]}`. `--dry-run` reads each stored recipe's hash and prints what an import would change; it writes nothing. Neither mode migrates, unlike the other imports: the API migrates when it starts, so run this once the API of the same build is up.

`GET /form-recipes` returns the table to a caller that sends `FORM_RECIPES_SECRET` as `x-form-recipes-token` (#3213): every recipe with its hash, in form id order, with an ETag of the body. The preview token does not open it, and without the secret set it refuses everyone. No environment runs the import yet, and api v1 does not read the route: it still serves its files.

## History protection

`change_events_no_mutate` rejects ordinary updates and all deletes. The
controlled redaction exception is described below. Migration `017` adds
`change_events_no_truncate`, a statement-level trigger that also rejects emptying
the table with `TRUNCATE`, even when it has no rows. Ordinary inserts still work.

These guards do not stop a table owner from disabling triggers. The API currently
uses the same database credentials for migrations and requests. Separate owner
and runtime roles, credentials and migration startup are follow-up work tracked
from #2968; the runtime role should only read and insert history rows.

## Snapshot formats

Migration `018` adds `change_events.snapshot_version`. Existing events stay null,
which means their format is unknown. New events default to `1`, covering both
`record_change` and `record_review` without rewriting either trigger.

Version `1` identifies the table-row formats in use when this migration lands.
Use `entity_kind` and `action` to identify the source table, then the format number
to interpret its row. Review actions still hold revision rows, not page rows.
A migration that changes an audited table's row shape must bump the default.
Do not backfill old events or assume a null label means one particular format.

## Removing sensitive history snapshots

Migration `019` allows one exception to the append-only history rule. An operator
can replace an event's entire snapshot with
`{"redacted":true,"reason":"<ticket>","by":"<operator>"}`. Its ID, entity, version
number, action, author and timestamp stay unchanged. A removal notice cannot be
rewritten, and events still cannot be deleted.

Redaction also preserves `snapshot_version`. It describes the removed snapshot,
not the removal notice. Readers must check `snapshot.redacted === true` before
using `snapshot_version` to choose a parser.

This is an operator command, not an API endpoint. It uses the API's configuration
and verified database TLS settings, but does not run migrations. Use authorized
database credentials. The `app.redacting` transaction setting is an explicit
switch, not an administrator permission check; `--by` records the name the
operator supplies. Database-role separation is not part of this change.

Before running it:

1. Remove the sensitive text from the source page or record so another save
   cannot copy it into history again.
2. Check retained page revisions, other history versions, search copies, caches,
   logs and backups. This command changes none of them and is not a complete
   data-erasure procedure.
3. Identify each affected event by its ID. To list a page's event IDs without
   printing its content, query `id, version_no, action, actor, occurred_at` from
   `change_events`, filtered by `entity_kind = 'content_page'` and its
   `entity_id`.
4. Use a ticket reference for the reason. Do not repeat the sensitive text there.

From `apps/api_v2`, inspect one event first:

```sh
pnpm redact-change-events --event-id "<event UUID>" --reason "incident-42" --by "<operator>"
```

Check the printed database and event metadata, then repeat with `--apply`:

```sh
pnpm redact-change-events --event-id "<event UUID>" --reason "incident-42" --by "<operator>" --apply
```

In the deployed image, use `node dist/src/redact-change-events.js` with the same
arguments. Do not add a `--` separator to the pnpm command. Without `--apply`,
nothing is written. A missing or already-redacted event exits non-zero. The
command never prints snapshot content and commits the replacement in one
transaction.

Repeat for every affected event. Then refresh the editor's history and check that
the content is gone. History keeps the original author, action and date, removes
a redacted rejection's comment, and does not compare fields across a missing
snapshot. The history count and timestamps do not change, so the version poll is
not a redaction notification.

Self-approval checks still count the author of a redacted content event. If the
last public snapshot was removed, the check may include earlier contributors
too. Another approver who did not contribute must publish the page.

## Operations and tests

SIGINT/SIGTERM drain HTTP requests before closing the shared pool; startup failures also release acquired resources. JSON logs omit cookies, OAuth callback query parameters, provider tokens and raw driver error objects. The exact warning `idle database connection dropped` remains the operational alarm marker; its safe `code` identifies the failure. Public content failures continue to use the existing 500 response, while authentication outages fail closed with 503.

The server's pool gives a request's query 5 s and a new connection 2 s, and keeps its sockets alive with TCP keepalive. Boot migrations run on a pool of their own, with 10 min a statement. Postgres enforces the same query limits (`statement_timeout`), so a query that times out also stops on the server instead of keeping a connection open after the pool has replaced it. A database that goes quiet without hanging up (a failover or partition) therefore answers 500 `internal_error` from the driver's "Query read timeout" instead of hanging. A query waiting on a lock counts too, so editor writes fail after 5 s while `reindex-search` holds the content lock for longer than that. The jobs (`import-estate`, `import-collections`, `reindex-search`, `redact-change-events`) have no query limit.

The site routes (`/pages`, `/categories…`, `/collections/:key/records`, `/site-version`, `/catalog`, `/search/documents`) are limited to 1,000 requests a minute per client, answering 429 beyond it; editor, auth and `/docs` routes are not limited. `trustProxy` trusts only private-address peers (the ALB), so the client is the address the ALB forwards and a client's own `X-Forwarded-For` entries are ignored. Buckets are in memory, per task. Landing is exempt: its server sends `LANDING_SECRET` as `x-landing-token`, and such requests skip the limit and carry no `x-ratelimit-*` headers. It has to be, because landing reads `/pages` on every uncached page view (and a category listing on every category page view, and `/site-version` on its poll) from a few shared egress addresses, so its rate follows citizen and bot traffic and no limit can be sized above it (#3129). With `LANDING_SECRET` unset, nobody is exempt.

[ADR 0139](../../docs/decisions/0139-api-v2-generates-migrations-from-schema.md) records the change from hand-written DDL to schema-generated migrations. To change the schema, edit `src/schema.ts`, run `pnpm db:generate --name=<what-changed>` from this directory, and commit the SQL, snapshot and journal changes in `migrations/`. `src/migrate.test.ts` checks for schema changes without migrations. For triggers, functions and data fixes, use `pnpm db:generate --custom --name=<what>` and separate SQL statements with `--> statement-breakpoint`.

Drizzle applies all pending migrations in one transaction before the HTTP listener opens. A PostgreSQL advisory lock serializes concurrent boots. Applied migrations are recorded in `drizzle.__drizzle_migrations`. The database role needs `CREATE` on the database on every boot: Drizzle executes `CREATE SCHEMA IF NOT EXISTS "drizzle"` even when the schema already exists. Pre-creating it does not remove that privilege requirement.

- Never edit or delete a merged migration. Undo it with a new one. If a code revert removed a migration, restore its original journal entry rather than generating it again under a new timestamp, which would replay it on databases that already applied it.
- Keep journal timestamps strictly increasing. The date test checks only journal order; it cannot detect an older entry inserted before one a database already ran. At boot, the runner checks the ledger too and refuses any journal entry at or before the latest applied timestamp that has no ledger row, logging `MIGRATION_JOURNAL_GAP`. Regenerate unmerged branch migrations against current trunk before merging. If the guard fires on a merged release, stop deployment and reconcile its migration history; do not mark skipped SQL as applied.
- Adding an enum value and using it in SQL needs a commit between the two statements. Separate releases are not enough if a database skips the first release: both migrations would still run in one transaction. This runner does not provide that commit boundary. Defining a function that references the value is safe; executing it in the same batch is not.

`0000_baseline` and `0001_triggers` replace the 26 hand-written scripts (`001_init` through `026_change_event_order`, available in git history). On an existing database, the runner records these two as applied and keeps `schema_migrations` for rollbacks. It refuses databases missing `026_change_event_order`; run the last release with hand-written migrations first. `0002_legacy_rollback` records the old migration names on fresh databases too: without them, rolling back to an older API would replay `002_markdown_pages` and drop collection records. Keep this ledger until deployments can no longer roll back to the hand-written runner. Older migration names elsewhere in this README refer to that history.

Migration `024` gives pages, categories and collection records numeric edit versions from one noncycling sequence, capped at JavaScript's maximum safe integer. These identities are separate from timestamps and audit event numbers. Editor snapshots include them; public projections and audit snapshots do not.

A trigger on `page_revisions` bumps the page's version on every insert, update or delete, so revision writes and review steps invalidate open editors without changing the page's dates or history. Never reset the sequence below an issued identity.

```sh
pnpm exec nx run api_v2:build
pnpm exec nx run api_v2:test:types
pnpm exec nx run api_v2:test
DB_HOST=localhost pnpm exec nx run api_v2:e2e
```

Unit/integration tests run against PostgreSQL (`DB_HOST` etc., defaulting to `localhost:5432` as `postgres`/`postgres`): the global setup migrates one template database per run and each test clones it, dropping it afterwards. There is no skip; with no database the run fails and says so. CI's Test job provides a `postgres` service. PostgreSQL e2e creates and drops uniquely named scratch databases and exercises the compiled Node process, migrations, cookie sessions, session expiry/revocation, origin protection, audit identity, pool recovery and shutdown. Test sessions are created through the real BetterAuth internal adapter in test code; no production login bypass exists. The e2e suite skips when `DB_HOST` is unset. OAuth provider admission and the sign-in handshake are tested without live Google credentials; deployment still requires a real Google sign-in and TLS smoke check.

`openapi.json` is a file snapshot of the document the running app generates from its route schemas (`src/routes/contracts.ts`), so `src/openapi.test.ts` fails when the two differ. It is served at `/docs/openapi.json`, with a browsable reference at `/docs`. Update it from this directory with `pnpm exec vitest run src/openapi.test.ts -u`.

The editor's `apps/editor_v2/src/api/openapi.d.ts` snapshot also includes endpoint descriptions. After changing the API spec, regenerate that snapshot from the repository root with `pnpm --dir apps/editor_v2 exec vitest run src/api/openapi.test.ts -u`, then run `pnpm --dir apps/editor_v2 test`.

The diagram under "Database" is the same kind of snapshot, of the tables the migrations create, so `src/erd.test.ts` fails when a migration changes a table without it. Refresh it from this directory with `pnpm exec vitest run src/erd.test.ts -u`.
