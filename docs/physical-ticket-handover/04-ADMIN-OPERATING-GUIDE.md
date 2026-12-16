# 04 — Admin Operating Guide

Sign in at `/admin/login` with your existing account. New tabs:

| Tab | Who sees it |
|---|---|
| **Booking Sales Management** | owner, inventory |
| **Scanner Management** | owner, inventory |
| **Scan & Handover Logs** | owner, inventory, finance, desk |

Staff accounts are created and managed exactly as before (Staff tab). Scanner staff use their existing email and password at `/gate/login`.

## Scanner Management

- **Physical Ticket Scanning** — one switch for the whole system. Default **Disabled**.
  - Disabled: staff can still sign in and view the Handover Dashboard; the scan screen shows "Physical ticket collection is currently closed. Please contact the administrator." and the server refuses every lookup and handover (HTTP 423), from any device.
  - Enabled: staff can hand over any eligible ticket. There is no programme, gate or time window.
- Add an optional **reason**; every change is recorded with your name and time in the history below the switch and in the central log (SCANNER_ENABLED / SCANNER_DISABLED).
- Disabling while a handover is being confirmed: that handover either completes before the switch changes or is refused — never half-recorded.
- Metrics: tickets awaiting collection, tickets handed over, successful handovers, staff active.

## Booking Sales Management

| Switch | Effect |
|---|---|
| **Online Booking** (master) | Closed → no new online purchase of anything. Overrides the two below. |
| **Daily tickets** | Closed → no new daily ticket purchase. |
| **Season passes** | Closed → no new season pass purchase. |
| Per programme (zone) | Close or reopen sales of one programme without unpublishing it. |
| Per season pass | "On sale" switch per pass. |

When closed, customers see **Online Booking Closed** — "Online booking has been closed. Please contact Ganabhawan Hall directly." (English and Bengali) on the home page, catalogue, programme details, booking page, cart and checkout. Sold-out, cancelled and unavailable items keep their own labels.

What closure does **not** do: it does not cancel bookings, release seats, refund, or block payments already made. A customer who has paid before the close receives tickets as normal (payment callback, webhook and reconciliation are never blocked). Customers holding seats at the moment of closure cannot start a new payment.

Closing asks for confirmation. Every change is logged (SALES_OPENED / SALES_CLOSED) and appears in the history list with name, time and reason.

**The four combinations**

| Online booking | Scanner | Use |
|---|---|---|
| Open | Disabled | Normal pre-festival selling (default after migration) |
| Open | Enabled | Collection desk open while still selling |
| Closed | Enabled | Final days: sell at the hall only, hand over online purchases |
| Closed | Disabled | Everything paused |

## Entry policy (physical ticket only)

Entry is by physical ticket only. This is a server setting (`ENTRY_POLICY`), not an admin switch: there is
no button for it, and no scanner or admin account can change it from the app. `/gate/admission` shows a
notice and every QR admission request is refused (HTTP 423 `DIGITAL_ADMISSION_DISABLED`). Turning the
handover scanner off does **not** turn door QR admission on. See doc 21 for the (deliberately
ops-only) way back.

## Scan & Handover Logs

The admin log and the scanners' Handover Dashboard read the **same** records. Each row has an **Event**
outcome (QR scanned first time / scanned again / ticket already handed over, invalid QR, email lookup,
handover partial with N remaining / complete, concurrent conflict, already handed over attempt,
ineligible attempt, interrupted) and a **Collection status** ("X of Y handed over · Z remaining").
Summary cards add *QR scanned again (not collected)*, *Scans of already handed-over tickets*,
*Partial handovers*, *Complete handovers* and *Concurrent conflicts*. The CSV gains the columns
Outcome, Collection status, Eligible tickets, Handed over, Remaining (appended; earlier columns unchanged).

- **Log**: every scanner event, one summary row per handover (expand for each ticket), filters by date (IST), event type, staff, customer, booking/ticket reference, programme, method.
- **Collection report**: totals, per programme, per staff, and **customers with tickets still to collect**.
- **Print Logs** (next to the filters, also on the scanners' Handover Dashboard): opens the browser's
  print dialog with a *Physical Ticket Handover Report* of **every** record matching the current filters
  (all pages, not only the one on screen). Choose a printer or **Save as PDF**. A4 landscape; the column
  headings repeat on every page; navigation, filters and buttons are not printed. The report header
  shows the festival, the IST time it was generated, who printed it, where from, and the filters. The
  summary counts records, handover transactions, tickets, daily tickets, All Together passes, partial
  and complete handovers; repeat scans are listed but never counted as handovers. More than 2,000
  matching records is refused with a request to narrow the filters (e.g. a date range) — the report
  is never silently cut short; use the CSV for larger extracts. Printing is read-only and is recorded
  in the audit log like an export. Doc 24.
- **Customers who buy again**: one QR (any of the customer's tickets, from any booking) shows every
  ticket and pass they bought. Collection is recorded per ticket, so tickets bought after an earlier
  — even complete — collection show as *Not Yet Handed Over* and are collected in a new, separate
  handover; earlier handovers and log rows are never changed. Docs 25–27.
- **Export CSV** (summary or one row per ticket). Cells that start with `= + - @`, tab or CR are prefixed with `'` so spreadsheets do not run them as formulas. Each export is itself audited. Maximum 50,000 rows per export (narrow the filter otherwise).

### Print Collection Register (Collection report)

Collection report → **Print Collection Register**:
- prints an A–Z desk register of every collectable booking line, with a tick box (ticked / half / empty), a permanent line number (#), what was paid and the customer's other line numbers;
- optional filters and a one-off collection-information line (venue, dates, hours) are printed on it;
- it is admin staff only, and each print is audited.

Details and the numbering rules: `30-COLLECTION-REGISTER-GUIDE.md`.

### When a panel cannot reach the server

- Scanner Management and the logs keep the last data they loaded and say **"Not current"**, with the time it was loaded. They never show zeros or a guessed state, and they retry on their own.
- While Scanner Management is "Not current", its switch is locked. Press **Retry now**, or wait for the next refresh.
- A catalogue error shows only on the catalogue tabs and has a **Retry** button.

## Tickets that cannot be handed over

The scanner shows the reason; staff cannot override it.

| Reason shown | Meaning | Admin action |
|---|---|---|
| Booking cancelled / refunded | Not valid | none |
| Payment pending | Not paid yet | wait for payment or reconciliation |
| Ticket revoked | Credential replaced or revoked | issue/resend through the existing flow |
| Development payment | Created by the development payment provider (not real money) | not a real sale |
| Test payment | Paid with Razorpay test keys on the live system | not a real sale |
| Payment mode not recorded | Old Razorpay booking without a recorded mode | verify the payment in the Razorpay dashboard; resolve through the existing finance process |
| Programme unavailable / ended | No published programme left on the ticket | none |

### Historical tickets created before launch (production audit, read-only)

The earlier gate audit (`docs/gate-scanning-audit/05-HISTORICAL-TEST-TICKET-AUDIT.md`, not committed) found 12 daily tickets and 2 season passes from pre-launch testing. Expected handover treatment — nothing was changed in production:

| Group | Tickets | Handover |
|---|--:|---|
| Development-provider daily tickets (2 of them already admitted to a programme in September) | 7 | **Not eligible** (development payment) |
| Razorpay daily tickets with no recorded payment mode | 3 | **Not eligible** until an admin verifies them |
| Live-paid daily tickets | 2 | **Eligible** |
| Season pass, development provider | 1 | **Not eligible** |
| Season pass, Razorpay test mode | 1 | **Not eligible** (live server) |

They are not cancelled, refunded or altered. The historical inventory gap is left as is.
