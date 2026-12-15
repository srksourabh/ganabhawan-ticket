# 08 — Security Audit Report

> **Update 10 Dec 2026 (final remediation):** the review findings closed in this round — desk/door eligibility mismatch (P1), lookup ids usable by other staff (P2), crash/false-success on database loss (P2) — are fixed and tested; see doc 13 §3–5. The rehearsal kit's fail-closed guard is described in doc 16.

Scope: the changes on `atul/gate-scanning-system` since `229a481` (handover, scanner/sales management, admission hardening, staff login, storefront closure). Method: code review of every changed file, real-database integration tests, browser walkthrough against a local server with synthetic data, secrets scan of the diff and the built client bundle.

## Required fixes

| # | Issue | Fix | Evidence |
|---|---|---|---|
| 18.1 | Staff login could put the email and password in the URL (GET form submit before hydration) | Form is `method="post" action="/api/auth/password"`; submit stays disabled ("Loading…") until the page is interactive | `StaffLoginForm.tsx`; walkthrough checks `login-*-form-method-post` at 5 viewports |
| 18.2 | Scan request ids could be replayed for a different request | Admission: `scan_requests` replay only when actor, token digest, show, gate and device all match, else 409 `IDEMPOTENCY_KEY_REUSED`, serialised by an advisory lock per id. Handover: `request_id` UNIQUE + `request_digest`; same staff + same digest → original receipt, otherwise 409 | `tests/integration-admission-hardening.test.ts`, `tests/integration-physical-handover.test.ts` |
| 18.3 | Cancelled or refunded bookings could be admitted / handed over | Admission: new code `BOOKING_INACTIVE` (booking not CONFIRMED or refunded). Handover: ineligible with reason | same tests |
| 18.4 | Cookie banner covered the staff login button on phones | Compact banner on `/gate` and `/admin`; banner height published as `--cookie-space` and reserved by staff pages | walkthrough `login-*-button-not-covered-by-cookie-banner` at 360–1280 px |
| 18.5 | Tests used mocks for security paths | Integration tests against real PostgreSQL (loopback only; the test fixture refuses any non-loopback URL) | `tests/integration-*.test.ts` |

## Handover controls

- **Authorisation**: handover writes require scanner/supervisor (owner); logs require the log roles; settings require owner/inventory. Checked server-side on every route; `/api/handover/*` is fail-closed in the config gate.
- **Global switch enforced by the server**: every lookup and confirm checks `handover_enabled` (423 when off); the confirm holds a share lock on the settings row, so disabling cannot race a handover.
- **No double handover**: row locks on the units plus `UNIQUE (ticket_id, unit_key)`; concurrent devices tested (one success, the rest `HANDOVER_DUPLICATE_BLOCKED`).
- **Eligibility re-checked at confirm time** (not trusted from the overview or the client). Client-sent ticket ids must belong to the looked-up customer (else nothing is recorded), and the lookup must be a successful QR/email lookup less than 4 h old. The lookup id is a random UUID returned only to authorised staff; it is not bound to the staff member who made it (see open finding 5).
- **Payment integrity**: development-provider, test-mode (on a live server), unrecorded-mode, pending, failed, cancelled, refunded and revoked tickets are refused.
- **No side effects on commerce**: handover never writes bookings, tickets, credentials, payments, refunds, pools or admissions (asserted by snapshot tests).
- **Email lookup**: exact, normalised match; rate-limited (40 / 10 min / staff; QR 240 / 10 min); ambiguous emails need a booking reference; identity check (booking reference or confirmation shown) required before confirm. Lookup responses contain only the customer's name, email and ticket data — no phone, payment id or QR token.
- **Secrets in logs**: QR tokens are hashed for matching and never stored in `scan_handover_events`, never returned and never logged. No password, payment id or card data is stored.
- **CSV export**: formula-injection protection (`'` prefix for `= + - @ \t \r`), IST timestamps, row cap, export audited.
- **No offline mode**: handover needs the server, by design.

## Online booking closure

- Enforced in the server under the commerce advisory lock (holds, payment orders). Concurrency test: 29 holds racing a close — every hold after the close is refused, no booking is created without a hold.
- Not blocked: callbacks, webhooks, reconciliation, refunds — paid customers always receive tickets.
- Public `/api/sales-status` exposes only the three booleans.

## Scans performed

- Secrets: `git diff 229a481..HEAD` searched for keys, tokens, connection strings, `rzp_live_` and private keys — none (see `07-TEST-RESULTS.md`).
- Client bundle: `node scripts/check-bundle-secrets.mjs dist/client` after `npm run build:vinext`.
- `.env.local` (contains production URLs) was never read into tests: every command overrode `DATABASE_URL` and `DIRECT_DATABASE_URL` with loopback values.

## Open findings (not fixed: outside this change or need an owner decision)

1. **Programme admission still admits development-provider and unrecorded-mode tickets** (it refuses only Razorpay test-mode tickets on a live server). Pre-existing; documented in the gate-scanning audit. The handover refuses them. Recommendation: apply the same payment classification at admission before the festival.
2. **Local `pg` pool has no `error` listener** (`src/lib/db.ts`, pre-existing): an idle connection dropped by the database raises an uncaught exception in a Node server. Seen only when the local test database was recreated under the dev server. The production Workers path uses the Neon driver per request. Recommendation: add `pool.on('error', …)`.
3. **Email lookup is weaker than QR** by nature; mitigated by the identity check, rate limits and the audit trail. Owner to confirm the policy.
4. **Season pass = one collection unit** is an assumption (see 01).
5. **Lookup ids are not bound to the staff member** who performed the lookup. Any signed-in scanner who knows a lookup id (122-bit random, never shown on screen) could confirm a handover for that customer; it is still recorded under their own name and all eligibility checks apply. Option: bind `lookupId` to `staff_id` if desks never share a customer between staff.
