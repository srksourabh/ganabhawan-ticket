# 02 — System Architecture

> **Update 10 Dec 2026 (final remediation):** desk and door now share `src/lib/ticket-eligibility.ts`; database failures map to 503 `DB_UNAVAILABLE`/`OUTCOME_UNKNOWN` in `src/lib/db.ts`; rehearsal tooling lives in `scripts/rehearsal/` and never runs against production (doc 16).

## Components

```
Browser (/gate, staff)                 Browser (/admin)                 Browser (storefront)
 HandoverApp                            ScannerPanel                      OnlineBookingClosed / ClosureNotice
  ├ ScanHandover ─ QrScanner            SalesPanel                        (useSalesControls → /api/sales-status)
  │               └ qr-decode.ts        HandoverLogsPanel
  └ HandoverLog
        │                                    │                                  │
        ▼                                    ▼                                  ▼
 /api/handover/{status,lookup,        /api/admin/scanner                 /api/holds, /api/checkout, cart,
   customer,confirm,events,summary}   /api/admin/sales-controls          payment order (existing routes)
                                      /api/admin/handover-logs/{report,export}
        │                                    │                                  │
        ▼                                    ▼                                  ▼
 src/lib/handover.ts                  src/lib/operations-settings.ts     src/lib/commerce.ts, checkout.ts
 src/lib/handover-eligibility.ts      src/lib/handover-log.ts            (assertOnlineSalesOpen under the
 src/lib/handover-log.ts                                                   commerce advisory lock)
        │                                    │                                  │
        └──────────────── PostgreSQL (raw SQL, transaction(fn, commerce?)) ─────┘
          operations_settings · physical_handovers · physical_handover_items · scan_handover_events
          (read only from: users, bookings, tickets, ticket credentials, payments, shows, products)
```

Programme admission (`/gate/admission`, `src/lib/admission.ts`, `admissions` table) is a separate system and is not used by the handover.

## Access control

| Surface | Roles |
|---|---|
| `/gate` handover, `/api/handover/lookup`, `/customer`, `/confirm` | scanner, supervisor (owner passes every check) |
| `/api/handover/events`, `/summary` (dashboard) | gate roles + inventory, finance, desk |
| Admin **Scanner Management**, **Booking Sales Management** | owner, inventory |
| Admin **Scan & Handover Logs** (+ export) | owner, inventory, finance, desk |

All `/api/handover/*` paths are in the config gate's staff API list (fail closed when configuration is invalid). Existing staff accounts and passwords are reused; no new account is needed.

## Lookup → overview → handover

1. **Lookup** (`POST /api/handover/lookup`): QR token (hashed, matched against active credentials; the token itself is never logged or returned) or exact email (normalised, rate-limited: 40 / 10 min / staff; QR 240 / 10 min). Several customers on one email → `EMAIL_LOOKUP_AMBIGUOUS`, staff must add a booking reference. Every lookup writes one event and returns a `lookupId` (valid 4 h).
2. **Overview**: all units of the customer, classified by `classifyUnit` (`handover-eligibility.ts`) as AVAILABLE, HANDED_OVER (with who/when/reference) or INELIGIBLE (with reason). Daily tickets grouped by programme; season passes separate, one unit per pass. Zones shown as Front Block / Second Block / First Floor.
3. **Confirm** (`POST /api/handover/confirm` with `requestId`, `lookupId`, `ticketIds`, `verification`): one transaction:
   - scanner must be enabled (`operations_settings` row read with a share lock, so a concurrent disable waits);
   - `requestId` replay: same staff + same request digest → the original receipt; anything else → 409 `IDEMPOTENCY_KEY_REUSED`;
   - units re-loaded `FOR UPDATE`, re-classified (eligibility is re-checked at confirm time, not trusted from the overview);
   - any unit already handed over → `HANDOVER_DUPLICATE_BLOCKED` with the current overview (nothing recorded);
   - insert `physical_handovers` + `physical_handover_items`; `UNIQUE (ticket_id, unit_key)` is the final database guarantee against double handover across devices;
   - one `HANDOVER_SUCCESS` event summarising the handover.
4. A network failure after the request leaves the browser shows "Connection interrupted…"; **Retry Handover** resends the same `requestId`, which returns the original receipt if the first attempt was recorded.

## Central log (`scan_handover_events`)

14 event types: QR_SCAN_SUCCESS, QR_SCAN_INVALID, QR_SCAN_DUPLICATE, EMAIL_LOOKUP_SUCCESS, EMAIL_LOOKUP_NO_RESULT, EMAIL_LOOKUP_AMBIGUOUS, HANDOVER_SUCCESS, HANDOVER_DUPLICATE_BLOCKED, HANDOVER_FAILED, HANDOVER_INELIGIBLE, SCANNER_ENABLED, SCANNER_DISABLED, SALES_OPENED, SALES_CLOSED. Names, emails and staff names are copied at event time; no QR token, password or payment id is stored. One handover = one summary row; ticket-level details come from `physical_handover_items`.

## Online booking closure

`operations_settings` holds `online_booking_open` (master), `daily_booking_open`, `season_booking_open`. `onlineSalesAllowed(settings, kind)` = master AND kind switch. Enforced:

- `placeHold` (commerce lock) → no new hold;
- payment-order creation in `checkout.ts` → no new or reused payment order for held bookings;
- catalogue / cart / account cart → state `CLOSED` with `closedReason: 'ONLINE_BOOKING_CLOSED'` (distinct from SOLD_OUT, cancelled, unavailable).

Not blocked: payment callbacks, Razorpay webhooks, reconciliation, refunds — a customer who has already paid always gets their tickets. Per-programme and per-season-pass closure use the existing sales controls (`performance-sales.ts`, product `enabled`), now also logged centrally. The existing server switches `ALLOW_PUBLIC_SALES` and `SEASON_TICKET_SALES_ENABLED` still apply on top.

## Concurrency

- Two devices handing over the same ticket: one succeeds, the other gets `HANDOVER_DUPLICATE_BLOCKED` (row locks + unique constraint; tested with parallel requests).
- Sales closure vs. in-flight holds: both under the commerce advisory lock; after the close commits, every new hold is refused (tested with 29 concurrent holds racing a close).
- Scanner disable vs. in-flight handover: the handover holds a share lock on the settings row; the disable waits for it, and handovers starting after the disable are refused.

## QR decoding

`QrScanner.tsx` uses the browser's `BarcodeDetector` when it supports QR, otherwise `qr-decode.ts`: zxing at 0°/90°/180°/270°, then the same at half size, 5 frames per second. Rear camera by default (`facingMode: environment`), camera choice remembered per device.
