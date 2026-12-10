# 07 — Test Results

> **Superseded by `17-FINAL-TEST-RESULTS.md`** (10 Dec 2026, after the final remediation: the 12
> e2e failures and 7 skips below are resolved there). This page records the first round.

Run on 9 December 2026, branch `atul/gate-scanning-system` at `32d0b9c`, isolated loopback PostgreSQL, synthetic data only.

## Summary

| Check | Result |
|---|---|
| `npm test` (fresh DB, all migrations from empty) | **528 tests, 528 pass, 0 fail, 0 skipped** |
| `npm run typecheck` | pass |
| `eslint .` (excluding the gitignored `docs/`) | 0 errors, 5 warnings (pre-existing, e.g. `worker/index.ts` anonymous default export) |
| `npm run build:vinext` | pass |
| `node scripts/check-bundle-secrets.mjs dist/client` | 62 client files, 0 findings |
| Browser walkthrough (`capture-ui.mjs`) | **43 / 43 checks pass**, 43 screenshots, 0 page errors |
| Playwright e2e (`tests/e2e`, 47 tests) | 28 pass, 7 skipped (data-changing specs need `E2E_LOCAL_DATABASE=yes`), **12 fail — all pre-existing** (below) |
| Secrets scan of `git diff 229a481..HEAD` | none (only the test placeholders `rzp_live_integration`, `rzp_test_integration`) |

The first full-suite run found 1 failure (customer copy must not say "season": the new closure notice did). Fixed in `32d0b9c`; the rerun above is clean.

## Targeted suites

| Suite | Tests |
|---|---|
| `integration-physical-handover.test.ts` | 23 pass (incl. 25 parallel handovers of one ticket → 1 success; 100 parallel different tickets → all succeed; overlapping selections; 3 simultaneous identical retries → 1 handover) |
| `integration-sales-controls.test.ts` | 8 pass (incl. 29 holds racing a close; paid orders fulfilled after close by callback, webhook and reconciliation); 10 consecutive runs green |
| `integration-admission-hardening.test.ts` | 4 pass |
| `integration-migration-0014.test.ts` | 2 pass |
| `qr-decode.test.ts` | 3 pass |

## QR decoding measurement

Ticket-format tokens (32 random bytes, base64url) rendered with the same `qrcode` settings as ticket emails, decoded from a single still image:

| Decoder | Failures |
|---|--:|
| `@zxing/library` 0.23 `QRCodeReader` alone | 15–16 of 200 (~7.5%) |
| zxing-cpp 3.2 (reference) | 0 of 200 |
| zxing at 4 orientations | 1 of 2,000 (200 px), 5 of 2,000 (300 px), 5 of 2,000 (480 px) |
| + half-size retry (shipped) | ~14 of 9,000 (~0.15%) per frozen frame; live camera retries every 200 ms |

## Browser walkthrough checks (43)

Login form POST + button not covered by the cookie banner (5 viewports × 2); scanner disabled message, no scan button, API 423; admin enables scanner (DB updated); QR overview (customer, groups, zone labels); 6 available units; selection summary; Select All summary; confirm dialog text; success reference; 3 items recorded; **no change to pools, bookings, payments or admissions**; Already Scanned; interrupted connection message; retry records once (one success event); all collected; nothing eligible; invalid QR; ambiguous email resolved by reference; email requires verification; email handover recorded with verification; CSV export; sales closed in DB; catalogue closure notice (5 viewports, English and Bengali); no page errors.

## E2E failures — pre-existing, not caused by this branch

The same specs were run on the commit before this work (`39963bc`, detached worktree, same local environment):

| Spec | This branch | Baseline `39963bc` |
|---|---|---|
| `cart.spec.ts` (5) | fail | fail |
| `gate.spec.ts` (4) | fail | fail |
| `purchase.spec.ts` (2) | fail | fail |
| `ticket.spec.ts` (2) | 1 fail, 1 pass | 2 fail |

Causes: the specs drive a localStorage cart, a `#buyer-name` field and an unauthenticated admission form that the current app no longer has. They were not changed or disabled here. Recommendation: rewrite them against the account cart and the staff sign-in.

E2E command (never lets Playwright start a server that reads `.env.local`):

```
BASE_URL=http://localhost:3312 E2E_CLERK_PLACEHOLDER=1 \
  npx playwright test -c docs/physical-ticket-handover/evidence/playwright.local.config.ts
```

## Screenshots (43, `screenshots/`, not committed with code)

Viewports 360×800, 390×844, 430×932, tablet 768×1024, desktop 1280×800. Synthetic names (`*.example.test`), synthetic QR codes; no production data. Taken on the development server, so the Next.js dev badge is visible.
