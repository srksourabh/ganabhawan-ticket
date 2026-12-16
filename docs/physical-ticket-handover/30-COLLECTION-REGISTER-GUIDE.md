# 30 — Physical Ticket Collection Register (Print Collection Register)

**Where:** Admin → Scan & Handover Logs → **Collection report** → *Physical Ticket Collection Register* → **Print Collection Register**.
The existing **Print Logs** button (Activity log) is unchanged.

**Who:** owner, inventory, finance, desk (`ADMIN_POLICY.collectionRegister`), enforced by the server
(`app/api/admin/handover-logs/register/route.ts` → `authenticated(...)`). Gate staff (scanner,
supervisor) get **403**; signed-out users get **401** (both tested end to end).

## What is printed (A4 landscape, black and white)

Header:

- Samatat Natyomela 2026 · Samatat Sanskriti / **Physical Ticket Collection Register**
- Optional **collection information** line, for example: venue, dates, hours, "bring photo ID".
  - This is not hard-coded. The field is pre-filled from the optional `COLLECTION_INFO` environment variable (lines separated by ` | `).
  - Before each print, the admin can edit it. The edit applies to that print only and is never saved.
- Generated: IST date and time, and the admin's name.
- Scope: "Complete register (no filters)", or each filter in words.
- Totals:
  - booking lines and customers
  - eligible tickets
  - amount paid
  - handed over and remaining
  - fully, partially and uncollected lines

Columns:

| Column | Source |
|---|---|
| Collection | Tick box: **ticked** = every ticket on the line handed over; **half-filled** = some; **empty** = none. An SVG box with the word "All"/"Part", no emoji, no colour. Comes only from committed `physical_handover_items`. |
| # | The line's **permanent register number** (see below). |
| Date / time (IST) | Booking time (`bookings.created_at`), with the booking reference underneath. |
| Name | Customer account name (fallback: booking holder name, email, mobile). |
| Email / mobile | Booking holder email/phone, else the account's verified contact — the same rule as the Booking Sheet. |
| Zone | Front block / Second block / First floor (the product zone: Premier / Superior / Balcony). |
| Type | Daily / All Together. |
| Show / breakup | Programme titles **as booked** (booking snapshot), and `historical unit price × qty`. |
| Qty | Tickets on the line (with "n not collectable" if, e.g., one ticket was revoked). |
| Paid | `bookings.total` — what was paid at the time (historical, never today's price). |
| Collected / Remaining | Handed-over / still-collectable tickets on the line. |
| Seq nos. (person) | Every register number of this customer (all of their collectable lines, whatever the filters). |

Order is **A–Z by customer** (one block per customer account; a thicker line separates customers).
Sorting is case-insensitive and accent-insensitive with numeric ordering (`Intl.Collator(['en-IN','bn-IN'], { sensitivity: 'base', numeric: true })`). Latin names come before Bengali names (script order), and ties are broken by contact, then account id, then register number. Order is stable from print to print (tested).

Lines with **nothing collectable** (cancelled, refunded, test or unverified payment, programme
ended) are **not listed but counted** on the printout ("N booking line(s) … are not listed").
Nothing is silently dropped. A register larger than 20,000 lines is **refused** with a reason (narrow the filters); it is never cut short.

## Filters (optional, printed on the register)

Customer (name, email, mobile or booking reference) · booked from / to (IST dates, inclusive) ·
programme · zone · type · collection status (not / partially / fully collected). Invalid values are
refused (400), never ignored. Totals are for the filtered lines.

## Permanent register numbers

- Stored in `collection_register_numbers` (migration **0016**, additive), one row per booking line,
  from the sequence `collection_register_seq`.
- **Assigned once**, when a register is first prepared after a booking is **confirmed**:
  - oldest booking first, ordered by booking time and then reference;
  - this is exactly the row order of the admin **Booking Sheet** (`/admin/sheet`, `booking-sheet.ts`).
- **Never renumbered, never reused, never deleted:**
  - a database trigger rejects any UPDATE or DELETE, which is tested;
  - a sequence value is never handed out twice;
  - a booking that is later cancelled or refunded keeps its number, and the printout counts it as excluded.
- **Concurrency-safe:** assignment runs under a transaction-scoped advisory lock. Ten simultaneous prints give each booking exactly one number, with no duplicates and no skips (tested).
- **Not `ROW_NUMBER()`:** numbers are stored rows, so filtering, sorting or new sales never change them.
- **New purchases get the next numbers; old lines keep theirs.** Example (tested end to end):
  - Buy 5 → line #1, 0/5 collected, empty box.
  - Hand over 3 → #1 shows 3/2, half-filled.
  - Hand over the other 2 → #1 shows 5/0, ticked.
  - Buy 3 more → new line #2 shows 0/3, empty; #1 is unchanged.
  - Totals: 8 tickets, 5 collected, 3 remaining. Both lines show "Seq nos. 1, 2".

### How were the manager's existing numbers generated?

The application never stored a register or sequence number before this change. The only lists staff
could print were:

- the Booking Sheet: confirmed bookings in booking-time order, with no number column;
- its CSV export.

Any number on the manager's existing list must therefore be either the row position in that sheet or CSV, or a hand-written number.

A first backfill reproduces the Booking Sheet row positions exactly: 1, 2, 3 … in the sheet's order (tested: `a first backfill numbers lines exactly as the Booking Sheet rows`). They stay identical for lines printed after that. They can differ from a list printed earlier in two cases:

1. A booking that was confirmed when the manager printed was cancelled or refunded before the first register print. It then gets no number, and later rows move up by one.
2. The manager numbered by hand, in another order.

**Release condition (open):** the manager's numbered dataset was not available to this work. Before relying on the printed numbers matching the manager's copy:

- obtain that list;
- after migration 0016 is applied, print one complete register;
- compare a sample of rows (booking reference ↔ number).

If they differ and the old numbers must be kept, the numbers need a one-time import from the manager's list. That is a data change for the owner to authorise; it is not part of this work.

## Snapshot, safety and audit

- Each print is a **fresh read** made of two steps:
  1. numbering, in its own short transaction;
  2. one REPEATABLE READ, READ ONLY transaction that reads the lines, tickets, handovers and totals as one consistent snapshot.

  If a booking is confirmed between the two steps, both run again, at most 3 times, and otherwise the print is refused with a reason.
- Printing writes **nothing but new numbers and one audit row**. The audit row is `collection_register.print`, with the line count, the excluded count, the numbers assigned and the filters.
- Sales, tickets, payments, handovers and logs are byte-for-byte unchanged (tested).
- Response: `Cache-Control: private, no-store`. All text is rendered by React (escaped). The report is built on the server from the whole database, never from the page on screen.
- Before migration 0016 is applied, the route answers **503 REGISTER_NOT_READY** with a clear message (tested). Nothing else changes.

## UI states

| State | What the admin sees |
|---|---|
| Preparing | The button reads "Preparing register…" and is disabled: a second click sends no second request (tested). |
| Ready | The browser print dialog opens (paper or Save as PDF); only the register prints. |
| No records | "No booking lines match these filters. Nothing was printed." |
| Failure | The reason (e.g. "temporarily unavailable"), and **Try again**. |

## Sample

A sample PDF generated from **synthetic** data is in
`docs/physical-ticket-handover/register-screenshots/sample-collection-register.pdf`. Screenshots are in the same folder.
