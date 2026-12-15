# 19 · Final physical ticket handover workflow

**Customer QR → staff scans QR → staff checks the purchased tickets → physical tickets handed over → customer enters with the physical tickets.**

The QR code is a *collection* credential. Scanning it only finds the customer. **Only a confirmed
handover marks a ticket as handed over.** A customer is "complete" only when every eligible,
purchased ticket has been handed over. The door accepts physical tickets only (doc 21).

## Statuses the scanner shows

Two independent lines are shown after every lookup (`StatusPanel` in `src/components/handover/ScanHandover.tsx`):

| Scenario | Scan line | Collection line | Can hand over? |
|---|---|---|---|
| A — first scan | **QR Successfully Scanned** | **Physical Tickets Not Yet Handed Over** | Yes |
| B — scanned again, nothing handed over | **QR Previously Scanned** (count, last time, staff) | **Physical Tickets Not Yet Handed Over** | Yes (never blocked by a repeat scan) |
| C — some handed over | First / previously scanned | **Physical Tickets Partially Handed Over** — Total · Handed over · Remaining | Yes, the remaining ones |
| D — handover completes it | — | Success screen: **Physical Tickets Handed Over Successfully** + **All Physical Tickets Handed Over**, totals, `PH-…` reference, date/time (IST), staff | — |
| E — scanned after complete | **QR Previously Scanned** | **Already Handed Over — All Physical Tickets Have Already Been Collected**; button disabled | No; server also refuses (no new handover record) |
| F — bought more later | Any | Counts include the new purchases; an old QR finds them | Yes, the new tickets |
| Email lookup | **Customer Found by Email** | as above | Yes (verification required) |

Per ticket: **Not Yet Handed Over** (empty box) · **Selected for Handover** (outlined square green ✓ on
white, dashed label) · **Already Handed Over** (filled round green ✓ on green, time, staff, reference) ·
**Ineligible** (red ✕ and reason). **Select All** selects only eligible, not-yet-handed-over tickets.
The All Together pass is one item.

Totals come from the database at the time of the lookup (`collectionSnapshot` in `src/lib/handover.ts`),
not from what the screen remembers, and are recomputed after every handover inside the same transaction.

## Server rules (not just buttons)

- Lookups are bound to the signed-in staff member and expire after 30 minutes.
- `performHandover` takes a per-customer advisory lock, then `FOR UPDATE` on the selected tickets only,
  rechecks eligibility and "already handed over" and writes all or nothing (`UNIQUE(ticket_id, unit_key)`
  is the final guard). A selected ticket handed over meanwhile → **Collection Conflict** (nothing written,
  list refreshed). The same request id retried → the original result, never a second handover.
- Scanner switched off → every lookup and handover refused (423), including in-flight confirmations.

## Screenshots (synthetic rehearsal data, six separate Chrome sessions, simulated camera)

Folder `final-workflow-screenshots/`. Produced by a scripted run against the local production build on
the isolated rehearsal database: 1 admin + 5 scanner accounts, each in its own browser with its own
session cookie and fake camera playing a rehearsal card. No real customer, credential or payment data.

| File | Shows |
|---|---|
| `01-first-scan.png` | A: QR Successfully Scanned, Not Yet Handed Over |
| `02-previously-scanned-not-handed-over.png` | B: second scanner, QR Previously Scanned, still collectable |
| `03a-handover-success-partial.png` | Partial handover success (3 of 5) |
| `03-partial-handover-selected-vs-collected.png` | C: Partially Handed Over; handed-over vs selected marks |
| `04-handover-success-complete.png` | D: All Physical Tickets Handed Over |
| `05-already-handed-over.png` | E: Already Handed Over, button disabled |
| `06a-before-confirm-same-customer.png` | Two desks, same customer, about to confirm |
| `06-concurrent-handover-conflict.png` | The losing desk: Collection Conflict, nothing written |
| `06b-concurrent-winner.png` | The winning desk |
| `06c-other-customer-same-moment.png` | A third desk, different customer, same moment: success |
| `07-centralized-staff-dashboard.png` | Scanner Five's dashboard showing all six staff |
| `08-centralized-admin-logs.png` | Admin Scan & Handover Logs: outcomes, collection status, cards |
| `09-multiple-scanner-sessions.png` | Five scanner sessions side by side |
| `10-door-physical-ticket-only.png` | `/gate/admission`: Entry by physical ticket only |

For the full-page captures the sticky header and selection bar were laid out in place (a capture-only
style), so they don't cover the panels; the app itself is unchanged.

This is browser automation on one computer, **not** a real-device test. Real phones: doc 14.
