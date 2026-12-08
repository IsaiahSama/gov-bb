-- When each person finished the editor's guided tour (#4076); null until
-- they do, so everyone who signed in before this sees it once. IF NOT
-- EXISTS: a revert never drops the column, so a re-land must not fail on it.
ALTER TABLE "auth_user" ADD COLUMN IF NOT EXISTS "tour_completed_at" timestamp (3) with time zone;
