# 31 — Final verification: admin reliability fix and Collection Register

Branch `atul/gate-scanning-system`, on top of `9dc96a1`. Local commits only: **nothing pushed, merged, deployed or migrated in production**. All runs used loopback PostgreSQL 18.4 and synthetic data. The production `.env.local` database URLs were always overridden.

## Results

| Check | Result |
|---|---|
| Unit + integration, Node **24.14.1** | **631 / 631 pass** (baseline 611 + 20 new) |
| Unit + integration, Node **22.24.0** | **631 / 631 pass** |
| End-to-end (Chrome, `next start` production build) | **62 / 62 pass** (baseline 53 + 9 new) |
| Typecheck (`tsc --noEmit`) | 0 errors |
| Lint (tracked sources) | 0 errors, 5 warnings — identical to baseline |
| `next build` | passes; `/api/admin/handover-logs/register` listed |
| `vinext build` (Cloudflare Worker) | passes, 0 warnings |
| Client bundle secret scan (`scripts/check-bundle-secrets.mjs`) | 63 files, **0 findings** |
| Diff secret scan (all changed/added files) | no keys, tokens or connection strings. The only real addresses matched are the organisation's own, already committed in `.env.example` at HEAD. |
| Sustained browser run | 32 min, Service Worker **on** and **bypassed**, details below |
| Data preservation | migrations 0015 + 0016 on a 5,000-line copy: 42 / 43 tables byte-identical, only `schema_migrations` changed; printing writes nothing but numbers + audit (test) |
| GitHub Actions | **Not run** for these commits (nothing pushed) |
| Physical printer / Android / iPhone | **Not verified** (no devices used). The print layout was checked via Chrome print emulation and a generated PDF only. |

## Regression tests (fail without the fix)

- `tests/integration-admin-reliability.test.ts`:
  - The 0015 indexes exist, and the units query plan contains no `Seq Scan on payments`. Confirmed to **fail** when the indexes are dropped.
  - Summary counts stay correct on 600 lines.
  - Concurrent `allUnits()` calls share one read, but the next call sees new data (a suspended ticket).
  - 25 concurrent summaries at 2,000 lines finish in under 8 s.
  - `jsonOk` sends `private, no-store`, and a 401 error does not.
- `tests/service-worker.test.ts` runs `public/sw.js` in a sandbox and checks:
  - `/api/` requests are not intercepted and never cached;
  - a navigation still gets the offline page;
  - static assets are still cached.
- `tests/e2e/collection-register.spec.ts`, reliability cases:
  - Scanner Management fails closed. A refresh failure shows "Not current" and locks the switch; it unlocks after recovery.
  - A switch state that was never loaded is never shown.
  - With the summary stalled, at most **one** request per endpoint is in flight.
  - A catalogue failure stays on the catalogue tabs, with Retry.
  - The Service Worker does not answer admin API requests.

## Collection Register test matrix

- Integration, `tests/integration-collection-register.test.ts` (12 tests):
  - Buy 5 → collect 5 → buy 3 gives 8 / 5 / 3, with line #1 unchanged and a new line #2.
  - Numbers go oldest first and are permanent: UPDATE and DELETE are rejected.
  - A first backfill matches the Booking Sheet rows.
  - 10 concurrent prints produce unique, gap-free numbers.
  - A–Z sorting handles case, accents and Bengali, and is stable.
  - Every filter works, is described on the printout, and is validated (400).
  - Excluded lines are counted. A booking cancelled before numbering gets no number.
  - Printing changes no sales data.
  - An oversize register is refused (413), never truncated.
  - Before migration 0016 the route answers 503 `REGISTER_NOT_READY`.
  - Access is limited to admin roles.
- End to end:
  - 401 when signed out; 403 for gate staff.
  - A full print returns `no-store`; rows = lines; the order is A–Z; marks are right; no emoji; only the register prints; Print Logs is still present.
  - Filters and the empty state.
  - Failure, plus a double click that sends **one** request, then Try again.

## Benchmarks (local machine, synthetic data — not production timings)

- Before: the exact HEAD `9dc96a1` code on a database migrated to 0014.
- After: this change, with migrations 0015 and 0016.
- Values are median ms, with concurrent-request failures in brackets.

| Lines | Read | c = 1 | c = 10 | c = 50 |
|---|---|---|---|---|
| 500 | summary before / after | 126 / 58 | 412 / 159 | 1,542 / 87 |
| 1,000 | summary | 369 / 118 | 1,090 / 121 | 3,943 / 129 |
| 2,000 | summary | 1,799 / 240 | 3,648 / 251 | 10,253 **(12 × 503)** / 280 |
| 2,000 | scanner | 1,595 / 228 | 4,126 / 219 | 10,140 **(13 × 503)** / 306 |
| 2,000 | collection report | 1,248 / 237 | 3,906 / 299 | 13,115 **(12 × 503)** / 671 |
| 5,000 | summary | 7,254 / 567 | **20,011** / 651 | not run before / 856 |
| 5,000 | scanner | 6,904 / 620 | 19,269 / 686 | not run before / 775 |
| 5,000 | collection report | 6,943 / 654 | 20,156 / 1,132 | not run before / 3,170 |

Register print (new, after only), median ms:

| Lines | c = 1 | c = 10 | c = 50 |
|---|---|---|---|
| 500 | 65 | 257 | 1,023 |
| 2,000 | 257 | 1,080 | 4,571 |
| 5,000 | 725 | 2,965 | 10,814 (p95 15.8 s, **10 of 50 failed**) |

- At 5,000 lines with **50 simultaneous register prints**, 10 requests failed: the local pool of 20 connections timed out while connecting.
- A register print is a deliberate, single-admin action. It is not polled, and the button blocks repeat clicks. 50 at once is far outside expected use, but this is the limit observed.
- c = 5 and c = 25 are in the CSVs (`evidence/bench-*.csv`, local only, not committed).

## Sustained browser run (32 minutes)

- Setup:
  - Two Chrome contexts: Service Worker **allowed**, where the page was confirmed SW-controlled, and Service Worker **blocked**.
  - Each context kept Scanner Management and the Activity log open on their normal 30-second refresh.
  - A Collection Register print every 4 minutes.
  - At minute 10, an **injected outage**: scanner and summary answered 503 for 90 s.
- Results:
  - Every endpoint had **at most 1 request in flight** at any moment, in every context.
  - Requests: scanner 68 per context; summary 68; events 65; **0 event-list failures**.
  - The only failures were the injected outage's 503s: 5–6 per endpoint, each followed by the single bounded retry.
  - During the outage the panels showed **"Not current"** with the last confirmed time. The switch was locked.
  - Both contexts returned to current on their own after the outage ended.
  - 9 / 9 register prints returned 200, with 25 lines each time.
- With the SW allowed, 33–35 requests per context were handled by the worker. All of them were static assets or navigations, never `/api/`.
- Console errors, all expected:
  - the injected 503s;
  - the deliberately blocked third-party Clerk script, plus its aborted requests. Clerk is not configured locally.

## npm audit (documented only — no upgrades made)

- 29 advisories: 3 critical, 9 high, 17 moderate. `package.json` and the lock file are **unchanged** by this work.
- The count moved from 28 → 29 during the work (critical: `vite` added, high: `vite` removed) because the advisory database changed, not the dependencies.
- Packages:
  - critical: cross-spawn, react-server-dom-webpack, vite
  - high: @cloudflare/vite-plugin, brace-expansion, miniflare, sharp, source-map-js, undici, wrangler, ws, zod
  - moderate: @esbuild-kit/core-utils, @esbuild-kit/esm-loader, @typescript-eslint/* (×5), typescript-eslint, @vercel/og, drizzle-kit, esbuild, fast-uri, minimatch, satori, semver, terser, vinext

## Not verified here (needs the live environment or a person)

1. Neon billing and usage for project `neon-apricot-marble`: no access (doc 29 §2).
2. Cloudflare Worker logs for the incident window: no access, because the Wrangler login is a different account.
3. Production data volume and response times after deployment.
4. Migrations 0015 and 0016 in production: not applied. 0015 is the core fix.
5. The manager's numbered list against the register numbers (doc 30, release condition).
6. A real printer, and Android or iPhone browsers.
7. GitHub Actions on these commits.

## Verdict

**FIXED WITH CONDITIONS — ADDITIONAL ENVIRONMENT VERIFICATION REQUIRED**

- The cause is reproduced, explained and fixed locally, with measurements and regression tests. The register is complete and tested.
- Production benefit depends on two things:
  - applying migration 0015 to the production database (owner action, with authorisation);
  - deploying, then confirming with production metrics.
- The Neon allowance question remains unverified for lack of access.
