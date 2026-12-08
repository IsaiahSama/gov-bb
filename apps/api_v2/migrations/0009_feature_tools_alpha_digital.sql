-- The four tools #4016 lists in /services. Landing lists a page there when
-- api_v2 gives it `stage: alpha`, and labels it a digital service when its
-- frontmatter says `service_type: digital`. #4016 added both to the seed
-- snapshot, which a database reads only when it is built, so sandbox and
-- staging never got them; the editor has no control for either. This adds
-- them to exactly these four pages. A save sends the page's frontmatter, so
-- an open revision would drop them again when published: open revisions of
-- these pages get them too. A key the page already has keeps its value, so
-- an editor's choice stands, the migration runs again as a no-op, and a
-- database without these pages is left alone. The page's history records
-- the change as `system`, and "Last updated" moves, as for any frontmatter
-- change.
UPDATE "content_pages"
SET "frontmatter" = jsonb_build_object('stage', 'alpha', 'service_type', 'digital') || "frontmatter"
WHERE "url" IN (
    '/bank-holiday-calendar',
    '/health-and-emergency-services/find-an-emergency-shelter',
    '/health-and-emergency-services/stormready',
    '/health-and-emergency-services/water-outages'
  )
  AND NOT ("frontmatter" ?& ARRAY['stage', 'service_type']);
--> statement-breakpoint
UPDATE "page_revisions" AS "revision"
SET "fields" = jsonb_set(
    "revision"."fields",
    '{frontmatter}',
    jsonb_build_object('stage', 'alpha', 'service_type', 'digital')
      || coalesce("revision"."fields" -> 'frontmatter', '{}')
  )
FROM "content_pages" AS "page"
WHERE "revision"."page_id" = "page"."id"
  AND "page"."url" IN (
    '/bank-holiday-calendar',
    '/health-and-emergency-services/find-an-emergency-shelter',
    '/health-and-emergency-services/stormready',
    '/health-and-emergency-services/water-outages'
  )
  AND "revision"."status" IN ('draft', 'submitted')
  AND NOT (coalesce("revision"."fields" -> 'frontmatter', '{}') ?& ARRAY['stage', 'service_type']);
