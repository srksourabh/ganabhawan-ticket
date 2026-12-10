# Physical ticket handover, scanner management and online booking closure


> **Update 10 Dec 2026 (final remediation):** this round adds the shared desk/door eligibility rule, staff-bound lookups, database-failure handling, the QR rehearsal kit, the approved closure wording and the rewritten e2e specs; see docs 13–18.

## Summary

- `/gate` becomes the **Physical Ticket Handover** desk: scan a customer's QR (or search their email), see all their tickets grouped by programme (season passes separate), select with a green checkmark, **Handover Physically** → confirm → **Physical Tickets Handed Over Successfully**. A **Handover Dashboard** shows every handover from every device. Programme admission moves unchanged to `/gate/admission`.
- Admin gets **Scanner Management** (global switch, default off, server-enforced), **Booking Sales Management** (master / daily / season switches plus per-programme and per-pass closure, without unpublishing) and **Scan & Handover Logs** (log, report, CSV with formula protection).
- Customers see **Online Booking Closed** (English/Bengali) on every purchase page; the server refuses new holds and payment orders, while payments already made always complete.
- Security fixes: credentials never in the URL, request ids bound to their request (handover and admission), cancelled/refunded bookings refused at handover and admission, cookie banner no longer covers staff controls on phones.
- One additive migration (`0014`, four new tables) with a guarded rollback.

The handover never changes bookings, payments, allocations, tickets, QR credentials or admissions, and never admits anyone to a programme. Duplicate handover is prevented in the database (`UNIQUE (ticket_id, unit_key)`).

## Docs

`docs/physical-ticket-handover/01`–`12`: architecture, migration guide, admin and staff guides, testing guide, test results, security report, deployment runbook, readiness report, before/after.

## Test plan

- [x] `npm test` — 528/528 on a fresh local database
- [x] `npm run typecheck`, `npm run lint` (0 errors)
- [x] `npm run build:vinext` + `node scripts/check-bundle-secrets.mjs dist/client`
- [x] Browser walkthrough on a local server with synthetic data — 43/43 checks, 43 screenshots
- [x] Playwright e2e against the local server (see 07)
- [ ] Reviewer: confirm owner decisions in `10-PRODUCTION-READINESS-REPORT.md`
- [ ] Production: follow `09-PRODUCTION-DEPLOYMENT-RUNBOOK.md` (migrate, deploy, rehearsal with the scanner enabled)

🤖 Generated with [Claude Code](https://claude.com/claude-code)
