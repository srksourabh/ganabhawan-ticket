# 16 · Sales and inventory isolation report

**Question:** can generating or using the QR rehearsal kit touch production sales, inventory,
payments, revenue, refunds, admissions or handovers?
**Answer: no.** The kit only ever writes to a separate, freshly created local database named
`rehearsal_*`, and refuses to start otherwise. **No production database connection was opened at
any point during this work** — not for writes, and not for reads.

## 1. How isolation is enforced (before any write)

`scripts/rehearsal/guard.ts` (tested by `tests/rehearsal-guard.test.ts`, 6 tests):

| Check | Refuses |
|---|---|
| Explicit `REHEARSAL_CONFIRM=isolated-local-rehearsal` | any run without it (`NODE_ENV` is never relied on) |
| `REHEARSAL_DATABASE_URL` host | anything but `127.0.0.1`, `localhost`, `::1` |
| Provider names in the URL | Neon, AWS, Supabase, Render, Railway, Heroku, Azure, Google Cloud SQL, … |
| Database name | anything not matching `rehearsal_[a-z0-9_]+` (e.g. `neondb`, `festival`) |
| Shell environment | `DEPLOY_ENV=production/staging`, `NODE_ENV=production`, `APP_MODE=live`, Cloudflare/Vercel variables, a non-local `DATABASE_URL`/`DIRECT_DATABASE_URL` |
| After connecting | a different database name, a non-loopback server address, or a missing `rehearsal_environment_marker` table (only `--reset` creates it, in a database it just created) |

The generator and the rehearsal server then set `DATABASE_URL` and `DIRECT_DATABASE_URL` to the
rehearsal database **in-process**, so `.env.local` (which names production) is never used for the
database. Every external service is replaced: an in-process Razorpay stand-in (no network: any
unexpected URL throws), no email or SMS keys, placeholder Clerk keys, no Razorpay secrets on the
server (purchases there fail with `CONFIG_INVALID`). Rehearsal customers use `@example.test`
addresses; no email is sent.

Demonstrated refusals (2026-12-10):
```
REHEARSAL_DATABASE_URL=postgres://x:y@ep-demo.aws.neon.tech/rehearsal_x  → "names a hosted database provider"  (exit 2)
REHEARSAL_DATABASE_URL=postgres://…@127.0.0.1:54341/gate_audit           → "the database name must look like rehearsal_<name>" (exit 2)
REHEARSAL_DATABASE_URL=postgres://…@127.0.0.1:54341/rehearsal_unmarked   → refused (database does not exist / has no marker)
```

## 2. Snapshot evidence: other databases before and after a rehearsal run

Two other local databases on the same PostgreSQL server stood in for "a live sales database":
`handover_ui` (synthetic sales incl. handovers, migration 0014 applied) and `gate_audit`
(synthetic sales, **no** migration 0014 — the shape production has today). A read-only snapshot
(`SET default_transaction_read_only = on`; the query in §4) was taken, then
`npm run rehearsal:reset` was run (drop/create `rehearsal_ganabhawan`, migrate, buy A–J, render),
then the snapshot was taken again.

| Measure | handover_ui before | after | gate_audit before | after |
|---|---|---|---|---|
| Allocation (seats) | 1500 | 1500 | 300 | 300 |
| Available | 1446 | 1446 | 292 | 292 |
| Sold (committed) | 54 | 54 | 8 | 8 |
| Held | 0 | 0 | 0 | 0 |
| Bookings (confirmed / cancelled) | 25 / 1 | 25 / 1 | 5 / 1 | 5 / 1 |
| Active tickets | 46 | 46 | 7 | 7 |
| Captured payments | 26 | 26 | 6 | 6 |
| Revenue (₹) | 22,200 | 22,200 | 5,500 | 5,500 |
| Refunds (count / ₹) | 0 / 0 | 0 / 0 | 1 / 500 | 1 / 500 |
| Admissions | 1 | 1 | 4 | 4 |
| Physical handovers | 4 | 4 | (no table) | (no table) |
| Users | 22 | 22 | 8 | 8 |
| Newest booking | 12:26:13 | 12:26:13 | 09 Dec 13:14 | 09 Dec 13:14 |

Result: **identical, field for field** (`diff` of the two snapshot files: no difference). Everything
the rehearsal created is in `rehearsal_ganabhawan` only (13 bookings, 18 active tickets, 23 seats
sold out of 810, ₹7,900 synthetic captured, 1 refund — none of it anywhere else).

## 3. Reporting

Sales and revenue reports, the booking sheet and the admin dashboard read the database the server
is connected to. Rehearsal rows exist only in `rehearsal_*`, so they can appear only on the
rehearsal server — never in production reports. The historical 12-ticket inventory gap was not
touched (no inventory or historical booking row was modified on any database; on production
nothing was even read).

## 4. Owner check on production (read-only, optional)

To confirm with your own eyes, run this **read-only** query on production before and after the
real-device rehearsal (e.g. in the Neon SQL editor with a read-only role); the two results should
be identical apart from genuine sales made in between:

```sql
SET default_transaction_read_only = on;
SELECT json_build_object(
 'pools_allocation', (SELECT coalesce(sum(allocation),0) FROM pools),
 'pools_held', (SELECT coalesce(sum(held),0) FROM pools),
 'pools_sold', (SELECT coalesce(sum(committed),0) FROM pools),
 'pools_available', (SELECT coalesce(sum(allocation-held-committed),0) FROM pools),
 'bookings_by_status', (SELECT json_object_agg(status,n) FROM (SELECT status,count(*) n FROM bookings GROUP BY status) x),
 'tickets_active', (SELECT count(*) FROM tickets WHERE status='ACTIVE'),
 'payments_captured', (SELECT count(*) FROM payments WHERE state='CAPTURED'),
 'revenue_captured_paise', (SELECT coalesce(sum(amount),0) FROM payments WHERE state='CAPTURED'),
 'refunds', (SELECT count(*) FROM refunds),
 'admissions', (SELECT count(*) FROM admissions),
 'users', (SELECT count(*) FROM users),
 'newest_booking', (SELECT max(created_at) FROM bookings));
```
