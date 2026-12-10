# 17 · Final test results

10 Dec 2026, branch `atul/gate-scanning-system` at `4f6040f`, isolated loopback PostgreSQL
(127.0.0.1), synthetic data only. No production database, payment, email or SMS service used.

| Check | Result |
|---|---|
| `npm test` (fresh database, every migration from empty) | **568 tests: 568 pass, 0 fail, 0 skipped** (266 s) |
| Playwright e2e, all specs, against `next build` + `next start` | **49 pass, 0 fail, 0 skipped** (2.1 min) |
| `tsc --noEmit` | pass |
| ESLint (tracked code; gitignored local `docs/` scripts excluded) | 0 errors, 5 warnings (pre-existing) |
| `next build` | pass |
| `npm run build:vinext` (Cloudflare Workers build) | pass |
| Bundle secret scan `dist/client` (deployed) | 62 files, 0 findings |
| Bundle secret scan `.next/static` | 1 name-only hit: Clerk's library reads `process.env.CLERK_SECRET_KEY` (no value; not deployed) |
| Branch diff secret scan (`git diff 335b668..HEAD`) | placeholders only (`rzp_live_rehearsalonly0`, `sk_live_rehearsal_placeholder`, `rzp_*_integration`, refused fake Neon URLs in guard tests) |
| Generated rehearsal files, evidence, screenshots, certificates tracked by Git | none |
| Rehearsal isolation snapshot (doc 16) | other databases identical before/after |

**History of this round's runs, reported honestly:** the first full run at `93b5f61` was
566/568 — two `db-timeout` tests failed because a Neon timeout became `DB_UNAVAILABLE` instead
of keeping its timeout identity. That was a real semantic issue (a timed-out statement may have
run), fixed in `4f6040f` (`OUTCOME_UNKNOWN`), not by loosening the test. The first full e2e run
had 1 failure caused by the new e2e seed giving its programmes English-only Bengali titles; the
seed was corrected and the rerun was 49/49.

## New or changed suites in this round

| Suite | Tests |
|---|---|
| `integration-shared-eligibility` | desk/door parity for every refusal reason |
| `integration-handover-lookup-session` | staff binding, expiry, logout, deactivation |
| `integration-db-resilience` | 5 (connection killed before, during and at COMMIT; idle loss) |
| `db-timeout` | 2 (no retry after timeout → `OUTCOME_UNKNOWN`; fetch failure retried 3× → `DB_UNAVAILABLE`) |
| `integration-historical-qr` | 5 |
| `qr-reliability` | 6 |
| `closure-notice` | 7 |
| `integration-sales-controls` | 8 |
| `rehearsal-guard` | 6 |
| e2e `cart` / `gate` / `purchase` / `ticket` | 5 / 5 / 2 / 3 |

## Not tested here

Real Android/iPhone cameras (doc 14), genuine historical emails (doc 15), production data (by
design).
