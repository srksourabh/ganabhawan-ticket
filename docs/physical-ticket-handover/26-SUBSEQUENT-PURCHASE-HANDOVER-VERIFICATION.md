# 26 · Tickets bought after a collection: verification

## Finding

**Implemented; was insufficiently tested. No code change needed.** Only one later-purchase case
(7 eligible, 5 handed over, 2 remaining) was tested before.

## Why it works (collection-status audit)

- Collection is recorded **per ticket / pass**: `physical_handover_items` with
  `UNIQUE(ticket_id, unit_key)` (migration 0014, line 77). Status is computed on every lookup from
  `LEFT JOIN physical_handover_items hi ON hi.ticket_id=t.id` (`src/lib/handover.ts:122`).
- There is **no** customer-level, QR-level, booking-level or programme-level "collected" flag
  anywhere (searched `src`, `app`, `scripts`, `db`). A new ticket has no item row, so it is
  *Not Yet Handed Over* regardless of earlier collections.
- Totals (`eligible`, `handedOver`, `remaining`) and the state (`NONE_COLLECTED` / `PARTIAL` /
  `ALL_COLLECTED`) are derived per lookup, never stored as the customer's status. The snapshot stored
  in a log event's `detail` describes that moment only and is never updated.
- No `UPDATE` / `DELETE` on `scan_handover_events`, `physical_handovers` or
  `physical_handover_items` exists in the code.
- A handover takes a per-customer advisory lock (`handover.ts:539`) and inserts only the selected
  tickets; the UNIQUE constraint is the final guard against double handover.

## Tests (`tests/integration-handover-repeat-purchases.test.ts`)

| Scenario | Result |
|---|---|
| 5 bought → 5 collected (5/5/0) → same QR again: *previously scanned*, all collected, nothing allowed | pass |
| +3 bought (2 bookings) → original QR, another original QR and a new QR all show **8 / 5 / 3**, *Partially Handed Over*; old 5 keep reference, staff (Desk A), time; new 3 *Not Yet Handed Over*, the only selectable ones | pass |
| Selecting an earlier ticket again → refused; collecting the 3 → **new** handover (different reference, Desk B, 3 items), 8/8/0 | pass |
| Earlier `physical_handovers`, `physical_handover_items` and **every** earlier log event (incl. the "5 of 5 collected" snapshot) byte-for-byte unchanged | pass |
| Central log: two transactions, 5 items (5·5·0) and 3 items (8·8·0); print summary 2 transactions / 8 tickets | pass |
| +2 more → **10 / 8 / 2** → collected, 3 transactions | pass |
| Same programme bought again (2 collected + 3 new = 5 separate tickets); a selection mixing collected + new is refused whole | pass |
| All Together pass after daily tickets collected; daily + second pass after a pass collected | pass |
| Later purchase with payment pending: not collectable (server refuses); after payment confirmation: collectable | pass |
| Screen left open while the customer buys more: only the selected tickets handed over; answer shows the new total (4/2/2); **Refresh** shows the new tickets | pass |
| Two desks, same new ticket → exactly one success, other `CONCURRENT`; different new tickets → both succeed | pass |
| One customer buys while another is being handed over → both complete | pass |
| Sales snapshots at 7 stages: only the two purchases change sales/inventory (+5, +3); handovers, scans, printing change nothing | pass |

## Browser walkthrough (synthetic, `print-and-repeat-screenshots/`)

`04` one QR, 5 programmes → `05` all 5 handed over → *3 more bought* → `06` original QR shows
5 collected (original `PH-…`, Priya Scanner) + 3 to collect → `07` only the 3 handed over → `08` admin
logs: two transactions → `09` printed report for the customer → `10` original QR: all 8 handed over.
Automated checks in `evidence/capture-repeat.mjs` (8/8 pass).
