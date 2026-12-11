# Converters and in-memory documents

The form editor imports and exports **FormDefinitionV2**, the application's JSON contract for pages, questions, content, calculations and conditional logic. It is a custom form definition; the JSON Schema standard for answer-data validation is a separate concept. Form drafts use versioned Markdown. Service page drafts have a separate ordinary Markdown/YAML contract. Lexical holds each visual editing representation.

| Converter | Input | Result |
| --- | --- | --- |
| [`lexicalToFormMarkdown(state, definition)`](../src/converters/lexical-to-form-markdown.ts) | Serialized form Lexical state | Canonical form Markdown |
| [`formMarkdownToLexical(source, definition)`](../src/converters/form-markdown-to-lexical.ts) | Form Markdown bytes | Optional `state`, `original` source and diagnostics |
| [`lexicalToFormSchema(state, definition, editor?)`](../src/converters/lexical-to-form-schema.ts) | Existing Lexical EditorState | `ready` with native schema, or `blocked` with `schema: null` and located diagnostics |
| [`formSchemaToLexical(value, definition)`](../src/converters/form-schema-to-lexical.ts) | Unknown parsed JSON | Isolated prepared state, or blocked result retaining original data |
| [`lexicalToLegacySsb(state, definition, editor?)`](../src/converters/lexical-to-legacy-ssb.ts) | Existing Lexical EditorState | `schema` or `null`, with compatibility diagnostics |
| [`pageMarkdownToLexical(source, definition)`](../src/converters/page-markdown-to-lexical.ts) | Page Markdown and YAML | Visual prepared state, or intact source-only document with diagnostics |
| [`lexicalToPageMarkdown(state, definition)`](../src/converters/lexical-to-page-markdown.ts) | Serialized page Lexical state | Original bytes before edits; normalized page Markdown after edits |

Form converters and `createFormDraftCodec(runtime)` are exported from `src/forms`; page converters and `createPageDraftCodec(definition)` are exported from `src/pages`. The kebab-case files in `src/converters` expose each conversion boundary without single-file directories; page implementations remain in `src/pages/converters.ts`.

Form Markdown import returns diagnostics and no state when preparation fails. Page import throws `SourceError` for invalid metadata; unsupported body syntax instead returns a valid source-only document. Callers must handle these outcomes separately.

Every operation receives the installed form or page definition. The kernel does not import domains or converters. `src/forms/formats/native/schema` owns pure form types, validation, structural references and semantic comparison.

## Page contract

`createPageDraftCodec(definition)` adapts page conversion to the shared in-memory source contract. `prepare` returns `mode: "visual"` with serialized editor state for supported content, or `mode: "source"` with no state for unsupported content. Both preserve the original source. Invalid YAML metadata throws `SourceError` and leaves the last committed document intact.

Modules own Markdown import, export and preview handlers. The installed GovBB page preset supports standard text, headings, links, hard breaks, nested and multi-block lists, tables, blockquotes, separators, notice/details/action directives and Start-link markers. An implicit Start destination remains implicit; `form_id` and explicit URLs are retained. Page conversion never calls form schema conversion.

Metadata keeps its YAML representation, including unknown keys, comments and absent fields. The title is page metadata; the body does not gain a duplicate heading. Description and introduction remain separate. Untouched documents encode to their exact original bytes; visual edits can normalize formatting. Unsupported HTML and specialist components stay wholly in source mode instead of producing a partial editable projection. Preview renders supported nodes without injecting raw HTML.

The [page fixtures](../tests/fixtures/pages/README.md) pin 16 frozen originals with SHA-256 hashes. Tests check three visual documents before and after metadata edits, export and reload, and verify exact preservation of the 13 source-only documents. Integration tests also read every api_v2 seed page from `apps/api_v2/src/seed-data/estate.json` and check conversion preservation as that content changes.

## Native contract

The JSON import and export are the engine's v2 definition (`v2.FormDefinition` in `@govtech-bb/form-types`), and the canvas declares no definition type of its own. Validation runs the contract's `v2.validateDefinition` first, which checks the shape, ids and keys, references, repeat scopes and display formats, each issue at its path. The canvas then refuses, where it is, what it can't keep yet (a callout's further paragraphs; a link to a context) and what no installed module supports, and makes its own checks: value types, dependency cycles, layout order and a rule's page.

The canvas keeps every validation rule and message the contract allows (#272). The number and file upload settings edit `maxDecimalPlaces` and `maxTotalFileSize` as they edit the other limits. A bound that is an expression, such as `minimum` on another answer, has no control: the number settings say what it is, and edits leave it as it is. Turning on Min number or Max number adds a literal bound alongside it, and both are checked. A rich-text message, such as one that shows an answer, is shown fixed in the error messages menu. Edits to other settings and Turn into keep both the message and an expression bound; only Reset to default replaces the message. Export fills in default wording only for a blank message, so it never replaces a rich-text one.

A definition has `schemaVersion: 2`, stable identity, title, mode, locale, time zone, settings and an ordered `steps` array. Each step is a page holding its ordered `elements`: questions and content. Conditional logic rules and calculated values sit at form level, in `logic` and `calculated`. The editor still edits a form as one flat run of blocks, with a page boundary before each page's elements; only import and export group them into steps. Page roles are questions, review, declaration, confirmation and result. Question IDs address logic; question keys name submitted answers. Option IDs address choices while their values remain typed strings, numbers or booleans. Keys follow the v2 contract's scopes: a page's key is unique in the form, a question's on its page, and a calculated value's on its repeating page or else in the form.

The canvas groups rules in logic blocks and shows each logic block and calculated value on a page. Export lists them at form level in document order. A rule or calculated value on a repeating page takes that page as its `scope`, so it still runs once per entry. A `goTo` names the page it leaves (`from`), and `setCompletionEnabled` names its page (`target`). `setLabel` and `setHint` change a question's label or hint, and `setTitle` a page's heading; each value is rich text, and for one target the last matching action wins. A rule id used again in the form takes the next free suffix (`show-page`, `show-page-2`), because v2's rule ids are unique across the form. The suffixes follow document order, so moving a rule can swap two rules' ids, which is harmless: nothing refers to a rule by id. Import places each one back by a fixed rule, in order. One with a scope, or a rule whose `goTo` or `setCompletionEnabled` names a page, sits on that page. Any other rule sits on the page of the first thing it changes, if that page doesn't repeat, isn't before the previous rule's page and isn't past the next page a rule names. Anything else sits on the first page that doesn't repeat, at or after the previous one's page. A page holds its calculated values, then one logic block of its rules, after its elements. So a round trip can move a block on the canvas, but it keeps the meaning and the order.

Some properties live only in the editing document, and export leaves them there: a page boundary's `type: "page"`; a repeating page's key, which the editing document keeps in `repeat.key` and the definition as the page's own `key` (left out when it is the page id); a calculated value's `name` and `visible`; and the notification settings, which export writes as email processors (an applicant's to its answer, the department's to `{ context: "departmentEmail" }` or `{ contact: "email" }`, none for one turned off). Import reads the first unlabelled email with a plain-text subject to an answer as the applicant's, and the first such email to the department or contact address as the department's.

A component ref (`{ type: "question", ref: "components/<name>", overrides }`) is shown and edited as the question it places, merged with the contract's `applyOverrides` against `REGISTRY_COMPONENTS_V2`; the canvas checks it as that question, where the ref is (#74). The editing document keeps the ref and the overrides it was imported with in the question's native state, as `component`, so a Markdown draft keeps them too. Export writes the ref, never the merged copy, with the overrides the question now needs: a property that differs from the component's, `required`, `config` and `parts` field by field, and validation rules and options patched by id, `null` for one removed. An edit back to the component's value drops its override. An override written on import that still means the same is kept as written, down to a patched rule's or option's fields, so an unedited form round-trips and a redundant override still pins its value against a registry change; so is an `id` or `key` the ref wrote though it was the default. A message nobody wrote is worded from the label, as for an inline question, and written as an override. A copied ref keeps its component's option ids, which belong to the question. A change no override can say, such as removing a component's hint or changing its kind, blocks export at the question; the canvas can't yet turn a ref into an inline question. An unknown ref blocks import at its `ref`, and the original JSON is kept; one in a Markdown draft blocks export at the question. Logic that reads or shows a ref question is form logic, as for any question; an override carries none.

The canvas keeps a definition's processors on the form's metadata, unchanged, and neither shows nor edits them (#69). Export writes each back where it was, so the definition round-trips as written (#69); the two notification emails are written from the settings in their own places, and one the definition didn't send goes last. Renaming a question or page renames it in the processors that read it, as everywhere else the canvas holds a reference; any other edit leaves them alone, so a processor that reads a removed question is refused at export by the contract's reference check.

Any other email stays an ordinary processor the canvas doesn't show, which has two edge cases. A second applicant or department email still sends while that setting is off, and on the next import becomes the setting. And turning a setting on beside a labelled or expression-subject email to the same recipient sends two emails: the applicant gets two receipts. Export also names a choice's presentation, and gives a rule id the contract refuses (a camelCase converted id, a new rule's UUID) a kebab-case one: nothing names a rule.

Import refuses what the canvas can't author or show, each at the rule or value:

- a `goTo` that leaves a repeating page without that page's scope (the contract's `repeat-continue`);
- a rule whose `goTo` and `setCompletionEnabled` name different pages (`rule-page`);
- a block under a choice question itself, not one of its options (`layout-kind`): the canvas draws a choice's options as its lines, so the block would read back as under the last option. A block under any other question, such as what a show-hide reveals, shows nested under it (#280);
- a `logic` or `calculated` order the canvas can't show page by page, such as a `goTo` from a later page listed before one from an earlier page, or a value for the form after one for a repeating page that ends the form ("The canvas can't place this in its order").

All answer-dependent behavior belongs in visible logic blocks. Expressions, ordered rules/actions and inline answer/calculation references are structured data. Editor previews are authoring aids: this repository does not implement respondent submission, notification delivery or calculator deployment.

The seven complete native forms are in [tests/fixtures/forms/v2](../tests/fixtures/forms/v2), with independent examples under `examples`. Source-derived forms, branch cases and calculator vectors live in [tests/fixtures/forms/source](../tests/fixtures/forms/source). The manifest pins local regression evidence and records identity mappings and deliberate differences. Independent test interpreters compare these saved cases and vectors; they are not production runtimes.

## Preservation and readiness

Export reads current editable labels, hints, page headings, options and feature state. It allocates no IDs and changes no selection, document or history. Import validates before hydration, builds through installed mappings, re-exports in a disposable configured editor and checks semantic equality.

Only equivalent rich-text segmentation is normalized: adjacent text runs with the same formatting may be combined. `false`, zero, empty strings, intentionally omitted properties, submitted values and array order retain their meaning. The one order the check allows to change is a page's elements', when every element stays placed the same: export writes an element placed under another (`layout.under`) right after it, as the canvas shows it, so one the form lists further down the page, as v1's `buildFieldGroups` allows, comes back moved up (#281). It never changes the order logic is judged in. Rules are judged in element order (v2 `logic.ts`, "Order"), so import refuses, at the rule, a move that puts a rule's target and a question it reads on that page the other way round, including what it reads through calculated values and their `setValue` rules. What the move does change is everything else that follows element order: the review page's rows, the submission summary in the emails and in the CAMS case's `sections`, the key order of `form_data`, and the audit trail's list of each page's questions. The nested element's row moves up to just after its host's. A failed check names the first property it lost, at its path.

Unavailable modules, unknown properties, broken references, cycles, unsupported versions and incomplete native expressions block runnable export. Known incomplete widgets remain Markdown-saveable drafts. Module-specific mapping callbacks receive the configured nodes and own their custom settings/configuration. A native-only module does not need SSB handlers.

Custom validation/reference failures return located diagnostics. Import failures retain the original value and release temporary editor ownership. Passing a live editor owned by a different definition is a programming error and throws without mutating either editor.

Markdown keeps per-node native bindings in the existing source-state extension and structured widget payloads in visible JSON fences. It does not conceal a complete form JSON document in one blob. Source controls and canvas controls update the same data. Markdown anchors can change without changing native IDs or submitted keys.

## Explicit source conversion

The configured preparation path attempts an idempotent native-binding upgrade for existing Markdown v2 as well as v1. It preserves supported formulas and wording structurally. Unknown legacy properties and sequential accumulator semantics that cannot be mapped faithfully keep the original editable legacy payload and located conversion issues.

A successful explicit source conversion reports `migrated: true` and the exact `migrationOriginal`. This is converter evidence, not browser migration or a durable backup. The in-memory store uses the explicitly supplied source or conversion result; no old draft keys are read or written.

## Reusable host operations

The reusable **JSON** dialog ([`FormJsonDialog`](../src/host/form-json-dialog.tsx)) downloads native JSON or stages a file for review. It retains uploaded bytes in memory without replacing the canvas. Unapplied/invalid source, serialization errors and read-only state block stale-canvas operations. Snapshot-bound tokens reject imports if the editor changes during file reading.

`DraftStore.replacePrepared` validates and prepares the candidate, checks its captured snapshot token, then applies one undoable replacement in memory. Rejected or failed replacements preserve available prior/candidate data for download. There is no journal, cleanup/retry transaction, autosave or browser recovery.

The workspace's Add document operation creates API start/supporting pages only. Reusable form editors, registry creation and native import/export remain available to embedding hosts and test-only fixtures. Registry creation allocates fresh identities; ordinary JSON import preserves authored identities.

Generic editing state receives explicit source and codec/prepared-state contracts; it imports no native schema. Content-only editors can inject a different codec. Host read-only state remains independent of source pauses.

## Checks

From `apps/editor_v2`, run `pnpm test`, `pnpm test:types`, `pnpm check:boundaries` and `pnpm check:coverage`. The coverage matrix checks installed capabilities and their tests. Use `native-form-schema.mjs` with the [browser runner](DEVELOPMENT.md#browser-checks) to check JSON import and export in the UI. Keep legacy fixture expectations fixed unless the format changes intentionally.
