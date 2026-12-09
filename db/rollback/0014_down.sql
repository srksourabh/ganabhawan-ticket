-- Manual reversal of 0014_physical_handover.sql. Not applied by db:migrate.
-- Removes ONLY the four tables 0014 created. Bookings, tickets, QR credentials, payments,
-- refunds, pools, admissions and audit_events are untouched (0014 never changed them).
-- Before running it, deploy code without the handover feature (or accept that the scanner
-- and sales controls fall back to their defaults: handover off, sales open).
--
-- WARNING: this deletes the physical handover records and the scan/handover log. Keep them first:
--   pg_dump --data-only -t physical_handovers -t physical_handover_items \
--           -t scan_handover_events -t operations_settings "$DIRECT_DATABASE_URL" > handover-backup.sql
-- (restore with psql after re-applying 0014).
--
-- Refuses to run unless the session confirms it:  SET handover.rollback_confirmed = 'yes';
BEGIN;
DO $$
BEGIN
  IF coalesce(current_setting('handover.rollback_confirmed', true), '') <> 'yes' THEN
    RAISE EXCEPTION 'Refusing to drop the handover tables. Back them up, then SET handover.rollback_confirmed = ''yes'';';
  END IF;
END $$;
DROP TABLE IF EXISTS scan_handover_events;
DROP TABLE IF EXISTS physical_handover_items;
DROP TABLE IF EXISTS physical_handovers;
DROP TABLE IF EXISTS operations_settings;
DELETE FROM schema_migrations WHERE name = '0014_physical_handover.sql';
COMMIT;
