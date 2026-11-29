-- Manual reversal of 0013_programme_content.sql. NEVER applied automatically: db:migrate only
-- runs db/migrations, and this script refuses to run until the session confirms it (below).
--
-- ⚠ DATA WARNING. Dropping shows.programme_content removes every subtitle, credit, cast list and
-- full synopsis that admins wrote after 0013 was applied. You normally do NOT need this script:
-- the previous application version runs fine on the 0013 schema (it ignores the two extra
-- columns), so an app rollback (Cloudflare → previous deployment) needs no schema rollback.
-- Prefer restoring the pre-migration Neon backup branch only if the schema itself is at fault.
--
-- If you must run it: take a Neon backup branch first, then in psql:
--   SET festival.confirm_rollback_0013 = 'yes';
--   \i db/rollback/0013_down.sql
-- Before anything is dropped, every programme's content and version is copied (append-only)
-- into programme_content_rollback_backup, which this script never drops, so nothing is lost.
-- Titles and short summaries (shows.title/title_bn/synopsis/synopsis_bn), products, prices,
-- inventory, bookings, tickets, payments and accounts are untouched.
--
-- To restore later (after re-applying 0013 with npm run db:migrate):
--   UPDATE shows s SET programme_content = b.programme_content, version = s.version + 1
--   FROM (SELECT DISTINCT ON (show_id) show_id, programme_content
--         FROM programme_content_rollback_backup ORDER BY show_id, backed_up_at DESC) b
--   WHERE s.id = b.show_id AND s.programme_content = '{}'::jsonb;
-- (only programmes without newer content are filled; version + 1 makes any open editor reload).
-- Every save is also in the audit log: audit_events.detail->'content' for actions
-- 'show.create' / 'show.update' holds what was submitted, so any earlier version can be recovered.
BEGIN;

DO $$
BEGIN
  IF coalesce(current_setting('festival.confirm_rollback_0013', true), '') <> 'yes' THEN
    RAISE EXCEPTION 'Refusing to roll back 0013 (it removes admin-written programme content). Read db/rollback/0013_down.sql, take a backup, then run: SET festival.confirm_rollback_0013 = ''yes'';';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS programme_content_rollback_backup (
  backed_up_at timestamptz NOT NULL DEFAULT now(),
  show_id uuid NOT NULL,
  programme_content jsonb NOT NULL,
  version int NOT NULL
);
INSERT INTO programme_content_rollback_backup(show_id, programme_content, version)
SELECT id, programme_content, version FROM shows;

ALTER TABLE shows DROP CONSTRAINT IF EXISTS shows_programme_content_object;
ALTER TABLE shows DROP COLUMN IF EXISTS programme_content;
ALTER TABLE shows DROP COLUMN IF EXISTS version;
DELETE FROM schema_migrations WHERE name = '0013_programme_content.sql';

COMMIT;
