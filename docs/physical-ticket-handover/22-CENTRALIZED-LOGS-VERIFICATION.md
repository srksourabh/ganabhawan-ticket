# 22 · Centralized logs verification

The scanners' **Handover Dashboard** and the admin **Scan & Handover Logs** both read
`scan_handover_events` / `physical_handovers` through `src/lib/handover-log.ts`. There is one log; no
per-device copy. Times are shown in IST.

## What each row says

`eventOutcome(type, detail)` turns each record into one of:

| Outcome | Recorded when |
|---|---|
| QR scanned (first time) | first QR lookup of that ticket's QR |
| QR scanned again (previously scanned) | repeat QR lookup, nothing changed |
| QR scanned: this ticket was already handed over | lookup of a QR whose ticket is collected |
| Invalid or cancelled QR | unknown/forged/cancelled QR |
| Email lookup | lookup by email |
| Handover: partial (N remaining) / Handover: complete (all tickets collected) | confirmed handover; collection state computed in the same transaction |
| Concurrent handover conflict (blocked) | another desk handed over a selected ticket meanwhile |
| Already handed over (attempt blocked) | resubmission of collected tickets |
| Ineligible ticket attempt (blocked) | ineligible ticket submitted |
| Handover interrupted or failed | server/database failure |

Each row also has **Collection status** "X of Y handed over · Z remaining" at that moment. The new
facts are stored in the existing `detail` jsonb column — **no migration**.

Summary cards: totals plus *QR scanned again (not collected)*, *Scans of already handed-over
tickets*, *Partial handovers*, *Complete handovers*, *Concurrent conflicts*. CSV: earlier columns
unchanged, appended Outcome, Collection status, Eligible tickets, Handed over, Remaining.

## Verification

- `tests/integration-handover-workflow.test.ts` "central log": three staff, all outcomes appear with the
  right staff and collection status; summary counts (partial 1, complete 1, concurrent 1, repeat 1);
  **My Handovers** filter; CSV columns; per-ticket CSV with 5 rows.
- `tests/integration-handover-concurrency.test.ts`: at every load level the reported totals equal the
  database, and every handover has its event and `audit_events` record (0 missing, 0 orphan).
- Six-browser run (doc 19): Scanner Five's dashboard and the admin log both list all six staff and the
  same 14 records (`07-centralized-staff-dashboard.png`, `08-centralized-admin-logs.png`).
- Rehearsal activity stays in the isolated rehearsal database and never reaches production reports
  (`tests/rehearsal-guard.test.ts`, doc 16).
