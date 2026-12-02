-- A stored recipe gets what the other content tables get, from the functions
-- `0001_triggers` defines: a history entry for every change, by `system`
-- unless a transaction names a user; `updated_at` on every update; and an
-- edit version from the shared sequence. The history's snapshot is `jsonb`,
-- so it records that a recipe changed but not the order of its keys.

create trigger forms_record_change
  after insert or update or delete on forms
  for each row execute function record_change('form');
--> statement-breakpoint
create trigger forms_touch_updated_at
  before update on forms
  for each row execute function touch_updated_at();
--> statement-breakpoint
-- BEFORE triggers fire in name order; zz_ runs after the touch_* trigger.
create trigger zz_edit_version before insert or update on forms
  for each row execute function assign_edit_version();
