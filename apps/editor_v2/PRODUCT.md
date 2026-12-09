# Product scope

The GovBB editor is an internal web tool for the GovTech Barbados service team and ministry content authors. It supports long authoring sessions with keyboard access, contextual controls and the GovBB visual identity. Page and form editors can also be embedded in another host.

## Scope

Authors can write service pages and existing site information pages, save or publish them to the content API, and preview supported content. The workspace groups an entry page, an optional start page and supporting pages. Browser-only services, pages, forms and calculators are not workspace flows.

The editor opens on api_v2's Services list, with search, category/status filters, sorting and pagination. A title opens the service at its entry page; its path opens landing. The sidebar lists API pages beneath their parents and shows visibility. Pages toggles the sidebar, whose preference is remembered; narrow screens use a drawer. Create service creates a preview-only API entry page under a category. Add document creates a preview-only start or supporting page. Delete page removes the selected API page after its children are gone; it retains no browser draft.

Site pages lists existing information pages such as Terms & Conditions and What we mean by alpha. These pages have no service category or parent. They open directly in the same page editor, with the same preview, unsaved-work guards, history and review workflow. Category assignment and service creation/child-page controls are not offered here. Delete page removes the open site page and returns to the list; only approvers can delete a public one. Edits to a public site page stay in a pending revision until an approver publishes them.

The side menu names the editor's screens: Content holds Services, Site pages and Review queue, and Manage holds Categories and Collections. Inside a service it folds to a rail of icons beside the service's pages; narrow screens open it as a drawer from Menu. Categories lists the shared api_v2 records in order, each subcategory under its parent, with its address and directly filed services, including unpublished work. Categories, Services filters, Create service and page settings all use that same list.

The editor owns content authoring and conversion, including common page metadata. Saving a public page publishes its changes. Reusable form authoring remains available to embedding hosts, but has no replacement server integration in this workspace. Form-wide settings panels, form-check dashboards, submissions, scheduling and respondent execution remain outside scope.

## Categories

Every admitted editor can add, edit, reorder and delete categories through the API. Changes survive reload. There are two levels, categories and subcategories, with no separate lists per content type. New categories and ones moved to another parent go last among their new siblings. Services filters use slugs, so renaming a category does not lose its services. Known categories appear by their current name even when empty; an old title-valued bookmark remains visible as an unmatched filter that the author can clear.

Editing a name never changes its address automatically. A category's slug or parent can change only while it has no pages or subcategories and is not an app-route anchor. Those same blockers prevent deletion. Draft and preview pages count too. Category changes never delete content, move page URLs or create redirects.

A stale edit, deletion or reorder is refused rather than overwriting another author's change. Dialogs retain their typed input through refreshes and failures. An unanswered save may already have succeeded, so the editor checks the saved state before offering a retry.

Landing integration is tracked in #3179, category change events in #3169, private last-editor attribution in #3171 and sandbox acceptance in #3180.

## Collections

Collections hold facts many pages repeat, such as a department's contact details, as records in api_v2. An admin or an approver adds a collection from Collections with Add collection: its title, its key, its fields (each a key, a label and a type from api_v2's list) and the slug field whose value names each record. Its fields can't be changed once it's added. Anyone else sees Add collection turned off, with the reason. The new collection opens, with the focus on Add record. A field holds text, a slug, an email address, a number, a yes or no, a date or a list of text (#3782). Collections lists each one with its record count, and a collection's screen shows its records in a table, a column per field. A record is added, changed or deleted in a dialog, one field per entry in the field list under its label, each with a control that suits its type: a text box, a number box, a date box, a tick box, or a list editor that adds, removes and moves items up and down. Every control works by keyboard alone and shows where the focus is. Saving is explicit and replaces the whole record; a blank field, an empty list or a box nobody has ticked or unticked is left out. A date box holding part of a date stops the save, through the browser's own check, rather than saving the record without its date. A record keeps the key it was added with. `/collections/<key>?record=<record key>` opens that record's dialog, so a page's block can link to the record it shows.

A field api_v2 refuses shows its reason under the field, and the dialog keeps what was typed. A save over a version someone else replaced offers the same choice as a page: keep this version, load the saved one or download this one. A deletion is asked first and refused if the record has changed since it was read.

## Page authoring

Pages support headings, paragraphs, inline formatting, links, hard breaks, blockquotes, separators, nested lists, tables, notices, details, action buttons and contact details, which show a record from a collection. Authors arrange the body freely. The title is edited above the body and stored in YAML frontmatter. The introduction is edited directly beneath the title. A collapsed Page details section on the separator summarises current values and edits description, categories, subcategory, visibility, publication date and form ID. Category options come from the host. A page from the content API offers api_v2's categories: a service's entry page takes one category and an optional subcategory, and its sub-pages are filed with it. Embedded page editors can also retain imported categories, with the first primary. A page from the content API also shows its path, and the server's publication date read-only.

Page details and body share undo history. They reach the API only through explicit Save or Publish changes; typing never saves or publishes. A successful save acknowledges only the submitted snapshot, leaving edits made during the request unsaved. When someone saves a newer version first, the author chooses whether to keep theirs, load the saved version or download theirs, rather than either being overwritten. The editor checks the content API for changes every 30 seconds and when its window regains focus, refreshing its lists and flagging an open page saved elsewhere. Optional fields stay absent until edited, and clearing one removes its key. Unfamiliar imported values and specialist frontmatter are retained.

Approvers can choose Public or Preview link only in visibility settings; other authors see the current visibility read-only. Existing draft pages remain hidden through unrelated edits and saves, and remain listed and filterable as "Draft (hidden)". Until a visibility change is saved, an approver can select Draft again without undoing later edits. After a successful Public/Preview save, Draft is no longer offered as a choice; shared undo remains available.

New services, start pages and supporting pages are created in Preview with an empty body. Valid preview-token holders can see them immediately, including a new Start link when its parent is visible. This is intentional; the API's existing ancestor-visibility rules still apply.

Original Markdown is retained exactly until a visual edit. Edits preserve unknown metadata, intentionally absent fields, content structure and destinations. A page with unsupported HTML, specialist content or invalid YAML opens read-only, its saved content unchanged. Pages have no Markdown source editing.

Page-to-form associations are explicit. Import preserves `form_id` and button URLs; editing Form ID does not rewrite button destinations. The Details body component is a reader-operated disclosure.

## Editable site preview

Preview page opens the normal public-page layout inside the CMS, on the same URL, under the page's own bar and nothing else. Edit content, a toggle in that bar, makes its title, introduction and body editable with the same working copy and undo history; pressing it again shows the public rendering. Close preview returns to the writer. None of these actions saves or publishes. Links, feedback and application actions cannot navigate or submit from preview; About this preview says so. Form availability is unknown in the CMS, so reading view hides Start actions rather than inventing a live one; editing shows them as buttons. Renderer failures retain the working copy. See [Site preview](docs/SITE-PREVIEW.md) for configuration and browser requirements.

## Reusable form authoring

These capabilities belong to the reusable editor and test-only hosts, not a production workspace route.

Forms support text, numbers, email, phone, dates, times, choices, boolean answers and file uploads, plus address lookup, opening hours and grouped checkbox categories. Validation, repetition, disabled fields and number/time increments are block settings. Visible Conditional logic blocks and calculated values support application and calculator definitions.

- Question wording and hints are edited on the canvas. Logic selectors use that wording; internal aliases are an advanced setting.
- Error messages are Default, worded from the question's current label (“Enter your National ID number”), until the author writes a Custom one; Reset to default goes back. Export fills in each default.
- A page's menu acts on the whole page, folded or not: Move up, Move down, Duplicate with its questions, Merge with previous page, and Delete, which names the questions that go and offers Undo. Page 1 stays first.
- Insertion menus offer complete questions. Beneath a label with no answer, they offer answer inputs to complete it. A question label can serve as the page heading on a page that asks one question.
- Conditional logic blocks own answer-dependent visibility, required state and wording. They can target questions, content and pages. Follow-up insertion creates these same rules; indentation controls layout.
- Selecting a new Show target also hides it initially, in one undo step. Existing visible targets can be hidden from the logic block. Hidden question parts without a Show rule have a Make visible action. Removing a rule preserves the target's visibility state, and recovery respects remaining rules.
- Confirmation pages confirm completion and explain what happens next. They retain their purpose during conversion. Calculator result pages have a separate role and remain editable.
- The Form registry supplies developer-defined questions, groups, pages and complete forms in native JSON. Insertions become independent editable copies. Embedding hosts can create independent complete forms; authors do not add registry definitions through the UI. “Team blocks” and “GovBB fields” remain search aliases.
- Duplicating a question gives it independent field and block identities while retaining its answer values. Copying an option into an existing question allocates a distinct submitted value.

## Drafts and conversion

Pages use Markdown with YAML frontmatter. Forms use native v2 JSON for exchange and versioned form Markdown for editable drafts. Installed modules own their fields, controls and conversion behavior.

Each open page has an in-memory working copy and undo history. Leaving unsaved work asks first. Cancel keeps it; confirmed departure removes it and its undo session. Internal navigation and sign-out wait for pending saves.

When browser storage is available, the editor keeps a recovery copy of unsaved page changes. After a reload or crash, the page opens from the API and lets the author restore that copy or confirm its discard. Restore is one undo step, including the version the recovered changes were based on. Older-version recovery cannot overwrite a newer server version. Undo returns to the version held before recovery, not one fetched in the background. Recovery stays in this browser without undo history until saved or discarded. Old browser draft keys remain untouched.

Reusable JSON import validates and checks preservation before Apply. Failed imports retain the input in memory; stale asynchronous reads cannot replace newer edits. Invalid/unapplied source or read-only state blocks import/export. Replacement failure retains the prior and candidate inputs for in-session download, not durable recovery.

Incomplete form content remains editable and saveable; JSON export reports what needs repair. Legacy SSB export uses a separate compatibility adapter. Converter changes must preserve authored values, references, unknown data and recovery paths.

## Interface

Use GovBB tokens, Figtree and branding from `@govtech-bb/frontend`. Follow the [terminology guide](docs/TERMINOLOGY.md): sentence case, hints below labels, “(optional)” for optional questions, no required-field asterisks, and “Continue” between pages.

WCAG 2.2 AA is the accessibility target. Provide keyboard access, visible focus and meaning that does not depend on colour alone.

The app uses TanStack Start in SPA mode, React 19, Lexical 0.51, Base UI and Tailwind 4, with Phosphor icons. Development and builds run on Node 24 with pnpm. See [Development](docs/DEVELOPMENT.md) for checks and known issues.
