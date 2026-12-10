# 10 — Production Readiness Report

> **Update 10 Dec 2026 (final remediation):** superseded by `13-FINAL-REMEDIATION-REPORT.md` and `18-RELEASE-READINESS-CHECKLIST.md`. Current verdict: **ready with conditions** (real-device test, owner/management confirmations, historical payment verification).

**Verdict: ready for independent review.** Not deployed. Production deployment should follow review, the owner decisions below and the rehearsal in `09-PRODUCTION-DEPLOYMENT-RUNBOOK.md`.

## Evidence

| Check | Result |
|---|---|
| Full test suite (`npm test`, fresh loopback DB, all migrations from empty) | **528 / 528 pass** |
| Typecheck (`npm run typecheck`) | pass |
| Lint (`eslint .` excluding the gitignored `docs/`) | 0 errors (5 pre-existing warnings) |
| Production build (`npm run build:vinext`) + `check-bundle-secrets.mjs dist/client` | pass; 62 client files, 0 findings |
| Browser walkthrough (real UI + API + local DB, fake camera with generated QR codes) | **43 / 43 checks pass**, 43 screenshots, no page errors |
| Playwright e2e (`tests/e2e`, local server) | see `07-TEST-RESULTS.md` |
| Concurrency | 25 parallel handovers of one ticket → 1 success; 100 parallel different tickets → all succeed; overlapping selections → no double, no partial; 30-way race against a sales close → no hold after the close |
| Migration | additive; existing rows identical (count + md5); guarded rollback; re-apply |
| Secrets | no secret in the diff (only the placeholders `rzp_live_integration` / `rzp_test_integration` in tests); no `.env`, build output, database or evidence file committed |

## Defects found and fixed during verification

1. **QR codes not read** — zxing 0.23 missed ~1 in 13 of the app's own ticket QR codes. Fixed (`ce9ddcb`).
2. **Email verification radios** rendered as large ovals overlapping the legend on phones. Fixed (`a40c21a`).
3. **Ticket rows overflowed their card** at 360–430 px when a "Handed over" badge was long. Fixed (`c0b367f`).
4. **Closure notice said "season"**, against the customer-copy rule (existing test caught it). Fixed (`32d0b9c`).

## Owner decisions required before go-live

1. Season pass = one physical collection unit (current) or one per programme.
2. Email lookup policy (identity check by booking reference or shown confirmation).
3. Unrecorded-mode Razorpay tickets (3 historical) stay ineligible until verified.
4. Whether to bind lookup ids to the staff member (08, finding 5).
5. Whether to apply the handover's payment classification to programme admission (08, finding 1).

## Known limitations

- No offline handover (by design).
- Programme-ended / unpublished eligibility is implemented but has no dedicated automated test.
- Screenshots come from the development server: the Next.js dev badge ("N" / "Issues", counting the deliberately blocked Clerk CDN script and an existing scroll-behaviour warning) is visible in them and does not exist in production builds.
- Pre-existing: local `pg` pool has no error listener (08, finding 2).

## Constraints respected

No push, merge or deploy. No production migration or production data access in this work. Existing staff workflow, accounts and passwords unchanged. Admission records not reused for handover; admission kept at `/gate/admission`. No booking, payment, allocation, refund or QR credential changed by the handover. No historical handover fabricated; historical 12-ticket gap untouched. `next-env.d.ts` (and the `next dev`-generated `AGENTS.md` heading change) left uncommitted.
