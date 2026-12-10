# 01 — Implementation Summary

> **Final remediation (10 Dec 2026):** a follow-up round fixed the review findings (shared
> desk/door eligibility, staff-bound lookups, database-failure handling, outdated e2e tests,
> closure wording) and added the QR rehearsal kit. See `13-FINAL-REMEDIATION-REPORT.md` and
> docs 14–18. Statements below describe the first implementation round and are kept as written.

Branch: `atul/gate-scanning-system` (local commits only; nothing pushed, merged or deployed).

## What was built

| Area | Result |
|---|---|
| **Physical ticket handover** (`/gate`) | Staff scan a customer's QR code (or search the customer's email), see every ticket the customer owns grouped by programme with season passes separate, select tickets with a green checkmark (Select All / Clear Selection), press **Handover Physically**, confirm, and get **Physical Tickets Handed Over Successfully** with a `PH-…` reference. Already-collected tickets are shown as such; "Already Scanned" and "All Physical Tickets Already Handed Over" states exist. |
| **Handover Dashboard** (`/gate`, second tab) | Central log for all staff and devices: summarised row per handover with expandable details, filters (date, event type, staff, customer, booking, programme), **My Handovers**, server-side pagination and sorting, periodic refresh. |
| **Programme admission** | Unchanged in behaviour, moved to the protected route `/gate/admission` (link on `/gate`). Hardened (see Security). |
| **Scanner Management** (admin tab) | Global **Physical Ticket Scanning** switch, default **disabled**, enforced by the server (every `/api/handover/*` write and lookup returns 423 when disabled). Metrics (awaiting collection, handed over, successful handovers, staff active) and full setting history with who/when/why. No programme, gate or time window. |
| **Booking Sales Management** (admin tab) | Master **Online Booking** switch plus **Daily tickets** and **Season passes** switches (master overrides both), per-programme close (existing performance sales controls) and per-season-pass close (existing "on sale" flag) without unpublishing. Every change is logged centrally. |
| **Customer closure messaging** | "Online Booking Closed" / "Online booking has been closed. Please contact Ganabhawan Hall directly." (approved wording, updated in `e2c8d1b`) in English and Bengali on home, catalogue, programme detail (daily seats and season sections), booking page, cart and checkout. Sold out, online closed, cancelled and unavailable are distinct states. |
| **Backend booking enforcement** | Holds and payment orders refuse new purchases when closed (`ONLINE_BOOKING_CLOSED`, 409), under the commerce advisory lock. Payments already made complete through callback, webhook and reconciliation (never blocked). |
| **Scan & Handover Logs** (admin tab) | Log, breakdowns, collection report (customers with tickets still to collect), CSV export (summary rows or one row per ticket) with spreadsheet-formula protection, IST timestamps and a generation header. |
| **Security fixes** | 18.1 staff login never puts credentials in the URL (POST form, submit disabled until hydrated). 18.2 scan/handover request ids are bound to the original request (reuse with different content → 409). 18.3 handover and admission refuse cancelled/refunded bookings. 18.4 compact cookie banner on staff routes; staff pages reserve its height. 18.5 real database integration tests. |
| **QR reading** | The scanner decodes frames itself (native BarcodeDetector, else zxing at four orientations and half size). Plain zxing 0.23 missed ~1 in 13 ticket QR codes; see `07-TEST-RESULTS.md`. |
| **Database** | One additive migration `0014_physical_handover.sql` (4 new tables). Rollback `db/rollback/0014_down.sql` (guarded). No existing table touched. |

## What the handover never does

It does not change prices, allocations, pools, bookings, payments, refunds, tickets, QR credentials or admissions; it does not admit anyone to a programme or use an admission allowance. This is verified by tests that snapshot pools/bookings/payments/admissions before and after a handover (`tests/integration-physical-handover.test.ts`, and the browser walkthrough check `no-inventory-booking-payment-admission-change`).

## Commits (oldest first)

```
229a481 feat(db): add physical ticket handover and scanner management schema
0752177 fix(db): name the booking switches daily/season_booking_open
c05503c feat(admin): add scanner and online-booking operation settings
3ae54fa feat(sales): enforce online booking closure on every purchase path
0c5a7e3 feat(handover): customer lookup, eligibility and atomic physical handover
a245c5c feat(handover): central scan and handover log, reports and CSV export
f88f285 feat(handover): scanner API endpoints
c2fe1cd feat(admin): scanner, booking sales and handover log admin endpoints
765ccf9 fix(admission): bind scan request ids and refuse cancelled or refunded bookings
43bc782 test(handover): integration and concurrency tests for physical handover
bd8b31a test(sales): booking closure enforcement tests
0cb29d4 test(db): migration 0014 preserves existing data
c6499d8 feat(gate): physical ticket handover scanner at /gate
3f50df2 feat(admin): Scanner Management, Booking Sales Management and Scan & Handover Logs tabs
c6cb10f fix(security): keep staff credentials out of URLs and the cookie banner off staff controls
e3b60f3 test(admission): accept any string as a scan request id in the hardening test
7b4cfea feat(storefront): explain online booking closure on every purchase page
ce9ddcb fix(gate): read every ticket QR the scanner is shown
a40c21a fix(gate): size the email-verification radio buttons as controls
c0b367f fix(gate): keep ticket rows inside their card on phones
32d0b9c fix(storefront): call the pass "All Together" in the closure notice
(+ docs commit)
```

## Decisions and assumptions (need owner confirmation)

1. **One season pass = one physical collection unit.** A pass is handed over once (`unit_key = 'TICKET'`). The schema allows a per-programme policy later (`unit_key = show id`) without migration.
2. **Email lookup requires an identity check.** Staff must record either a booking reference given by the customer or that the customer showed the booking confirmation; the QR path is self-verifying.
3. **Payment mode gate.** Only tickets whose payment mode matches the server's live/test mode are eligible. Development payments, test payments on a live server and payments with no recorded mode are ineligible and shown with the reason — an administrator must verify those manually (see `04-ADMIN-OPERATING-GUIDE.md`).
4. **Hall contact details.** No phone number or address was invented. The closure notice links to the organisation email already configured (`ORGANISATION_EMAIL`).
5. **Scanner default disabled; sales default open** — deploying the migration changes nothing visible until an administrator acts.

## Not done / out of scope

- No offline handover (deliberately: it cannot be made safe against double handover).
- No production migration, deployment or push.
- Historical tickets are not marked as handed over; no historical handover record was fabricated.
