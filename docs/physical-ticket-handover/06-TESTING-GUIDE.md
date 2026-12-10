# 06 — Testing Guide

All tests run against **isolated loopback PostgreSQL** only. `.env.local` contains production URLs, so every command below overrides `DATABASE_URL` and `DIRECT_DATABASE_URL` in the shell (process environment wins over `.env.local`). The integration fixtures refuse any non-loopback database.

## Environment

```bash
export DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54341/handover_test
export DIRECT_DATABASE_URL=$DATABASE_URL
export NODE_ENV=test APP_MODE=development APP_URL=http://localhost:3000
export SESSION_SECRET=<32+ chars, local only> CREDENTIAL_KEY=<32+ chars, local only>
export CRON_SECRET=local PAYMENT_PROVIDER=development OTP_PROVIDER=development ALLOW_PUBLIC_SALES=true
npm run db:migrate
```

## Suites

| Command | What |
|---|---|
| `npm test` | All unit + integration tests (`tests/*.test.ts`, sequential) |
| `npx tsx --test tests/integration-physical-handover.test.ts` | Handover: lookup (QR/email/ambiguous/no result), eligibility matrix, atomic handover, idempotent retry, key reuse, duplicate across devices, disable races, no commerce side effects, logs, CSV |
| `npx tsx --test tests/integration-sales-controls.test.ts` | Master/daily/season and per-programme closure, holds and payment orders refused, paid bookings still fulfilled (callback, webhook, reconciliation), 29-way race against a close, four booking/scanner combinations |
| `npx tsx --test tests/integration-admission-hardening.test.ts` | Request id binding, cancelled/refunded refused, malformed ids |
| `npx tsx --test tests/integration-migration-0014.test.ts` | Migration on existing data, rollback guard and re-apply |
| `npx tsx --test tests/qr-decode.test.ts` | QR decoder on 300 ticket-format codes |
| `npm run typecheck`, `npm run lint` | Static checks |
| `npm run build:vinext && node scripts/check-bundle-secrets.mjs dist/client` | Production build + no secrets in the client bundle (as CI) |

## Final remediation additions (10 Dec 2026)

- **e2e against the real app:** build once (`npx next build`), then `npx next start --hostname localhost --port 3312`
  with a loopback `DATABASE_URL`, and run Playwright with `E2E_LOCAL_DATABASE=yes` plus a synthetic admin
  (`E2E_ADMIN_EMAIL`/`E2E_ADMIN_PASSWORD`). `tests/e2e/support/seed-e2e.ts` adds the synthetic gate and sale
  programmes. Use the production build: under OneDrive, `next dev` Fast Refresh rebuilt on every request and
  reloaded pages in a loop. A fresh page load starts the guest cart empty by design, so cart specs build the
  cart through the catalogue.
- **QR rehearsal kit:** `npm run rehearsal:reset` / `npm run rehearsal:generate` (see `rehearsal/README.md`),
  real devices per `14-REAL-DEVICE-REHEARSAL-GUIDE.md`.
- New suites: `integration-shared-eligibility`, `integration-handover-lookup-session`, `integration-db-resilience`,
  `integration-historical-qr`, `qr-reliability`, `closure-notice`, `rehearsal-guard`. Results: `17-FINAL-TEST-RESULTS.md`.

## Browser checks (local server, synthetic data)

Not committed (evidence folder). To reproduce:

1. Start a dev server on port 3312 with the local database and local-only secrets (never `.env.local` values).
2. `npx tsx docs/physical-ticket-handover/evidence/seed-ui.ts` — synthetic festival, staff and customers (`*.test` / `example.test` addresses).
3. `node docs/physical-ticket-handover/evidence/capture-ui.mjs` — drives Chrome with a fake camera that shows generated QR codes; performs the full flow and writes `screenshots/` + `evidence/ui-results.json`.
4. E2E: `npx playwright test -c docs/physical-ticket-handover/evidence/playwright.local.config.ts` (no `webServer`; it must not start a server that reads `.env.local`).

## Test matrix

| Group | Scenarios | Where |
|---|---|---|
| A Scanner switch | default off; off → 423 on lookup/confirm; staff can sign in and view logs; on/off audited; disable vs in-flight handover | handover tests, walkthrough 02–05 |
| B Lookup | QR valid/invalid/revoked; email exact/normalised/no result/ambiguous + reference; rate limit; already scanned | handover tests, walkthrough 14, 18–20 |
| C Eligibility | dev, test-mode, unknown mode, mode mismatch, cancelled, refunded, failed, pending, revoked | handover tests, walkthrough 17. *Programme ended / unpublished is implemented (`classifyUnit`) but has no dedicated test.* |
| D Handover | selection, select all/clear, confirm dialog, success, partial collection, all collected, verification required for email | handover tests, walkthrough 08–13, 16, 21 |
| E Integrity | idempotent retry, key reuse → 409, duplicate across devices, unique constraint, no commerce/admission side effects | handover tests, walkthrough 15 |
| F Logs | 14 event types, one row per handover, filters, My Handovers, pagination/sorting, CSV injection protection | handover tests, walkthrough 22–25 |
| G Sales closure | master overrides, daily/season, per programme (per season pass: existing "on sale" switch, logging not separately tested), holds/payment orders refused, paid always fulfilled, race, customer messages EN/BN | sales tests, walkthrough 26–29 |
| H Security | 18.1–18.5 | admission hardening, walkthrough 01 |
| I Migration | additive, data preserved, defaults, rollback | migration test |
