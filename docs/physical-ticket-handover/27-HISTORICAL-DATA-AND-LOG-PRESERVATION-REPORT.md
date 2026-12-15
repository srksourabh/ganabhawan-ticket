# 27 · Historical data and log preservation

## Guarantees and how they were checked

| Guarantee | Evidence |
|---|---|
| Log records are append-only | No `UPDATE`/`DELETE` on `scan_handover_events`, `physical_handovers`, `physical_handover_items` in `src`, `app`, `scripts`, `db` (grep). |
| A later purchase never rewrites an earlier handover or its log | Repeat-purchase test: full rows of the first handover, its 5 items and every event recorded up to then are deep-equal after 3 more purchases, scans, a refused re-selection and a second handover. |
| An earlier event keeps the collection status of its moment ("5 of 5 collected") even when the customer later has 8 | Same test: first `HANDOVER_SUCCESS.detail` = `ALL_COLLECTED, 5, 5, 0`; the log lists 5·5·0 and 8·8·0. |
| Printing writes nothing to the log, handovers, settings, sales or inventory | Print test: all four tables + sales snapshot deep-equal before/after four reports. Only an `audit_events` line is added. |
| Sales and inventory change only with purchases | Sales snapshots at 7 stages (before purchase, after purchase, after first handover, after second purchase, after scanning, after second handover, after printing). |
| Existing sales reports and inventory calculations unchanged | No change to commerce, payments, inventory or report code in this round (`git diff 7d97133..HEAD --stat`). |

## Untouched by this work (as required)

- The historical **12-ticket inventory discrepancy** — not touched.
- The **3 historical bookings with unverified payment modes** — still blocked by the shared
  eligibility rule; no rule changed.
- `ENTRY_POLICY` behaviour; digital QR admission stays off (physical ticket only).
- Migration `0014` — not modified; **no new migration**.
- No production database connection; every test used loopback PostgreSQL (127.0.0.1:54341) with
  synthetic customers; no genuine booking, payment, QR or handover record was read or modified.
