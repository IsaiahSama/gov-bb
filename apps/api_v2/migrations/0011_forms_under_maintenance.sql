-- Whether each form is down for maintenance (#4035); false, so every form
-- stays open until someone sets it. IF NOT EXISTS: a revert never drops the
-- column, so a re-land must not fail on it.
ALTER TABLE "forms" ADD COLUMN IF NOT EXISTS "under_maintenance" boolean DEFAULT false NOT NULL;
