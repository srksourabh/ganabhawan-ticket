-- 0013: bilingual programme content, edited by admins (Admin → Dramas → Edit).
-- Additive only: two new columns on shows, both with constant defaults, so every existing row
-- stays valid and keeps every value it has. No row is updated or deleted; no existing column is
-- renamed, dropped, retyped or rewritten; no other table is touched. Products, prices,
-- inventory, bookings, tickets, payments, customers and staff accounts are unaffected.
--
--   shows.title / title_bn          unchanged: the programme title (bookings, tickets, carts use it)
--   shows.synopsis / synopsis_bn    unchanged: the short summary
--   shows.programme_content         NEW. English and Bengali subtitle, original play / source,
--                                   adaptation, director, full synopsis (sanitized rich text,
--                                   no length limit), cast and additional credits.
--                                   Shape: src/lib/programme-content.ts. Existing rows read as
--                                   '{}' ("not written yet": the public page then shows exactly
--                                   what it showed before).
--   shows.version                   NEW. Bumped by every programme edit, so a stale editor cannot
--                                   overwrite someone else's newer save (409 instead).
--
-- On PostgreSQL 11+ adding a column with a constant default is a catalogue-only change (no table
-- rewrite). It still needs a brief exclusive lock on shows: lock_timeout makes the migration fail
-- (and roll back, changing nothing) instead of queueing live traffic behind a long transaction;
-- simply run it again. Safe to re-run: every statement is idempotent.
--
-- The application works with or without this migration (bilingual details can be saved only
-- after it), so code and schema may be deployed in either order.
--
-- Reverse with db/rollback/0013_down.sql — read its warning first: it removes the content
-- admins wrote (after copying it to a backup table).
SET LOCAL lock_timeout = '5s';

ALTER TABLE shows ADD COLUMN IF NOT EXISTS programme_content jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE shows ADD COLUMN IF NOT EXISTS version int NOT NULL DEFAULT 1;

-- IF NOT EXISTS would silently keep a same-named column of another type: refuse instead.
DO $$
BEGIN
  IF (SELECT data_type FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'shows' AND column_name = 'programme_content') IS DISTINCT FROM 'jsonb'
  OR (SELECT data_type FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'shows' AND column_name = 'version') IS DISTINCT FROM 'integer' THEN
    RAISE EXCEPTION '0013: shows.programme_content must be jsonb and shows.version integer; an existing column has another type. Nothing was changed.';
  END IF;
END $$;

-- Only this migration's own constraint (re-created so a re-run is harmless). Every existing row
-- holds the default '{}', an object, so the check cannot reject existing data.
ALTER TABLE shows DROP CONSTRAINT IF EXISTS shows_programme_content_object;
ALTER TABLE shows ADD CONSTRAINT shows_programme_content_object CHECK (jsonb_typeof(programme_content) = 'object');
