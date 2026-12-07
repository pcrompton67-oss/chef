-- 009 · Evenings can be cancelled (issue #46).
-- Adds 'cancelled' to the statuses an evening may have. It only widens the
-- list: every status already allowed stays allowed, so the code already live
-- keeps working. Safe to run again.

DO $$
DECLARE c text;
BEGIN
  -- The old check on events.status (named events_status_check by Postgres).
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'events'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE events DROP CONSTRAINT %I', c);
  END LOOP;
END $$;

ALTER TABLE events ADD CONSTRAINT events_status_check
  CHECK (status IN ('draft', 'open', 'sold_out', 'closed', 'done', 'cancelled'));
