-- The five online forms retired for good in #4011 leave their pages as
-- information. Landing labels a page "Digital service" when it has a form or
-- its frontmatter says `service_type: digital`. Editors make the rest of the
-- change in the editor: they clear the form, replace the body and delete the
-- `/start` steps, so this leaves those alone. The editor has no control for
-- `service_type`, so this changes it. A save
-- sends the page's frontmatter, so an open revision keeps 'digital' and would
-- write it back when published: open revisions of these pages change too, and
-- so do rejected ones, which can be submitted again as they are. When the
-- live page changes too, its `updated_at` moves and the rejection closes, as
-- for any live change; a rejected revision stays open only when the live
-- page no longer said 'digital'.
-- Only a value that still says 'digital' changes, so it runs again as a
-- no-op, and a database without these pages is left alone. The page's
-- history records the change as `system`, and "Last updated" moves, as for
-- any frontmatter change.
UPDATE "content_pages"
SET "frontmatter" = jsonb_set("frontmatter", '{service_type}', '"information"')
WHERE "url" IN (
    '/travel-id-citizenship/post-office-redirection-individual',
    '/travel-id-citizenship/post-office-redirection-business',
    '/travel-id-citizenship/post-office-redirection-deceased',
    '/work-employment/apply-for-conductor-licence',
    '/work-employment/register-summer-camp'
  )
  AND "frontmatter" ->> 'service_type' = 'digital';
--> statement-breakpoint
UPDATE "page_revisions" AS "revision"
SET "fields" = jsonb_set("revision"."fields", '{frontmatter,service_type}', '"information"')
FROM "content_pages" AS "page"
WHERE "revision"."page_id" = "page"."id"
  AND "page"."url" IN (
    '/travel-id-citizenship/post-office-redirection-individual',
    '/travel-id-citizenship/post-office-redirection-business',
    '/travel-id-citizenship/post-office-redirection-deceased',
    '/work-employment/apply-for-conductor-licence',
    '/work-employment/register-summer-camp'
  )
  AND "revision"."status" IN ('draft', 'submitted', 'rejected')
  AND "revision"."fields" -> 'frontmatter' ->> 'service_type' = 'digital';
