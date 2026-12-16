# 03 — Database Migration Guide

**Migration:** `db/migrations/0014_physical_handover.sql`
**Rollback (manual, guarded):** `db/rollback/0014_down.sql`
**Not executed against production.** Everything below was run on isolated loopback PostgreSQL databases only.

## What it changes

Additive only. Four new tables and their indexes:

| Table | Purpose | Rows created by the migration |
|---|---|---|
| `operations_settings` | Single row of switches: `handover_enabled` (default **false**), `online_booking_open`, `daily_booking_open`, `season_booking_open` (default **true**), who/when changed, `version` | 1 (defaults) |
| `physical_handovers` | One row per confirmed handover (reference `PH-…`, customer and staff copied at the time, method QR/EMAIL, verification, `request_id` UNIQUE + `request_digest`, quantities) | 0 |
| `physical_handover_items` | One row per handed-over unit; `UNIQUE (ticket_id, unit_key)` prevents any double handover | 0 |
| `scan_handover_events` | Central log of 14 event types (lookups, handovers, failures, scanner and sales switches) | 0 |

Unchanged: `users`, `bookings`, `tickets`, ticket credentials (QR), entitlements, `payments`, refunds, `pools`, allocations, `admissions`, `scan_requests`, `audit_events`, every sequence, primary key and constraint. Existing QR codes remain valid. **No historical handover is created**: every existing ticket starts as "not yet collected", including tickets already admitted to a programme (admission ≠ handover).

## Effect of deploying it

Nothing visible changes until an administrator acts: the scanner is disabled and online booking stays open. The existing server switches `ALLOW_PUBLIC_SALES` and `SEASON_TICKET_SALES_ENABLED` keep working on top.

Code tolerates the migration not being applied yet (`operationsSettingsReady`): sales stay open and the scanner reports disabled, so deploy order is safe either way. The recommended order is migrate → deploy.

## Verification (performed locally)

`tests/integration-migration-0014.test.ts`:

1. Builds a database at migration 0013 with real-shaped data (users, bookings, tickets, credentials, payments, pools, admissions), records row counts and checksums, applies 0014, and verifies every pre-existing table has the same row count and the same md5 over all rows, no handover row is invented from historical admissions, defaults are as above and the singleton `CHECK` refuses a second settings row.
2. Applies the guarded rollback: refuses without `SET handover.rollback_confirmed = 'yes'`; with it, drops only the four tables and leaves all existing data intact; re-applying 0014 works.

Full suite runs every migration from an empty database (`scripts/migrate.ts`).

## Pre-flight checks before production (operator)

```sql
-- 1. Confirm the target and that 0014 is not yet applied
SELECT current_database(), max(name) FROM schema_migrations;
-- 2. Make sure none of the new names exist
SELECT to_regclass('operations_settings'), to_regclass('physical_handovers'),
       to_regclass('physical_handover_items'), to_regclass('scan_handover_events');
-- 3. Snapshot counts to compare afterwards
SELECT (SELECT count(*) FROM bookings) bookings, (SELECT count(*) FROM tickets) tickets,
       (SELECT count(*) FROM payments) payments, (SELECT count(*) FROM admissions) admissions;
```

Take a Neon branch/snapshot first (point-in-time restore is the primary rollback).

## Apply

```
DATABASE_URL=… DIRECT_DATABASE_URL=… npm run db:migrate
```

(The runner applies pending files in order inside a transaction and records them in `schema_migrations`.) The migration takes short locks on new objects only plus a foreign-key reference to `users`, `tickets` and `bookings` (`SHARE ROW EXCLUSIVE` while the constraints are created — run outside peak booking time).

## Post-checks

```sql
SELECT handover_enabled, online_booking_open, daily_booking_open, season_booking_open FROM operations_settings;
-- expect: false, true, true, true
SELECT count(*) FROM physical_handovers;            -- 0
SELECT count(*) FROM scan_handover_events;          -- 0
-- repeat the counts from pre-flight step 3: identical
```

## Rollback

1. Preferred: leave the tables (they are inert while the scanner is disabled) and redeploy the previous code.
2. If the tables must go: back them up (`pg_dump --data-only -t physical_handovers -t physical_handover_items -t scan_handover_events -t operations_settings`), then in one session `SET handover.rollback_confirmed = 'yes'; \i db/rollback/0014_down.sql`. It removes only the four new tables.
3. Disaster: Neon point-in-time restore to the pre-migration snapshot.

## Migrations 0015 and 0016 (added later, additive only)

| Migration | What it adds | Needed for |
|---|---|---|
| `0015_admin_read_indexes.sql` | Indexes `payments_booking` (payments.booking_id) and `refunds_booking` (refunds.booking_id). No data written. | **The admin reliability fix** (Scanner Management / handover summary 503s, doc 29). Apply first. |
| `0016_collection_register.sql` | Sequence `collection_register_seq`, table `collection_register_numbers` (append-only via a trigger). Empty when applied; numbers are assigned on the first register print (doc 30). | The Print Collection Register button only. Until applied, the button answers "needs database update 0016"; nothing else is affected. |

- Both were applied locally to a 5,000-line synthetic copy at 0014. Every existing table was byte-identical afterwards (row count and md5 of all rows); only `schema_migrations` gained its two rows. **Neither has been applied to production.**
- Apply the same way as 0014: `npm run db:migrate -- --dry-run`, then `--confirm-host=<exact host>`, after confirming in the Neon console which branch owns the endpoint. `CREATE INDEX` on `payments` and `refunds` briefly blocks writes to those two small tables, so apply outside a sales peak.
- Rollback: the code works without either migration (the indexes only speed reads, and the register refuses clearly without 0016). If needed, `DROP INDEX payments_booking, refunds_booking;`. Keep `collection_register_numbers` (the numbers are meant to be permanent). Never truncate it.
