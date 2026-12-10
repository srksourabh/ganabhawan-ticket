# 09 — Production Deployment Runbook

**Status: not executed.** Nothing has been pushed, merged, migrated or deployed. This is the procedure for the owner after independent review.

## 0. Preconditions

- [ ] Independent code review of `atul/gate-scanning-system` approved.
- [ ] Decisions confirmed: season pass = one collection unit; email lookup policy; treatment of unrecorded-mode tickets (04).
- [ ] CI green on the PR (tests, typecheck, lint, `build:vinext`, bundle-secrets check).
- [ ] Outside peak booking time.

## 1. Back up

- Create a Neon branch / note the point-in-time restore timestamp.
- Record the counts from `03-DATABASE-MIGRATION-GUIDE.md` pre-flight step 3.

## 2. Migrate (before deploying code)

```
DATABASE_URL=<prod pooled> DIRECT_DATABASE_URL=<prod direct> npm run db:migrate
```

Run the post-checks in 03: `handover_enabled = false`, booking switches `true`, new tables empty, existing counts unchanged.

## 3. Deploy

No new migration for the final workflow: the new statuses are stored in the existing `detail` column of
`scan_handover_events` (migration 0014). No new environment variable is required; `ENTRY_POLICY` must stay
**unset** (physical-ticket-only entry).

Merge via the normal PR flow; CI deploys the Worker after main CI passes. The code also runs safely if step 2 has not happened yet (scanner off, sales open).

## 4. Smoke test (production, no customer impact)

1. `/` and `/catalogue` load; programmes on sale as before.
2. `/admin` → **Booking Sales Management** shows all switches open; **Scanner Management** shows Disabled; **Scan & Handover Logs** empty.
3. `/gate/login` with a scanner account → "Physical ticket collection is currently closed…"; Handover Dashboard opens.
4. `/gate/admission` shows **Entry by physical ticket only**, and a QR admission attempt is refused (423 `DIGITAL_ADMISSION_DISABLED`). This is the default: **leave `ENTRY_POLICY` unset** in production (doc 21). Do not set it to `digital-qr` unless management decides to return to QR entry.
5. Do **not** enable the scanner in production until the rehearsal (step 5).

## 5. Rehearsal before opening the collection desk

1. Enable **Physical Ticket Scanning** with a reason ("rehearsal").
2. On the actual collection phone(s): sign in, scan a genuine ticket belonging to staff/owner (live payment), check the overview, hand over one ticket, check the success screen and the dashboard on a second device.
3. Scan the same QR again → "QR Previously Scanned" (remaining tickets still collectable); try the same ticket on the second device → "Collection Conflict", nothing recorded.
4. Hand over the rest → "All Physical Tickets Handed Over"; scan again → "Already Handed Over", button disabled.
5. Disable the scanner if the desk is not opening yet.

## 6. Closing online booking (when decided)

Admin → Booking Sales Management → close **Online Booking** (or Daily / Season / a programme) with a reason. Verify on a phone that the catalogue shows "Online Booking Closed". Payments already in progress still complete — check **Sold tickets** / reconciliation over the next hour as usual.

## 7. Rollback

| Problem | Action |
|---|---|
| Handover misbehaves | Disable **Physical Ticket Scanning** (instant, server-enforced). |
| Closure shown by mistake | Reopen the switch. |
| Code defect | Redeploy the previous Worker version. The new tables are inert. |
| Tables must be removed | Back up, then the guarded `db/rollback/0014_down.sql` (see 03). |
| Data damage | Neon point-in-time restore (the migration itself does not modify existing data). |

## 8. Monitoring during the festival

- Scanner Management metrics and the Scan & Handover Logs (HANDOVER_FAILED, HANDOVER_DUPLICATE_BLOCKED spikes).
- Collection report → customers with tickets still to collect.
- Existing payment reconciliation, unchanged.
