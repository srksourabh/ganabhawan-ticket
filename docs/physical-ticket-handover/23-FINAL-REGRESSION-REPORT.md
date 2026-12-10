# 23 · Final regression report (final handover workflow)

Branch `atul/gate-scanning-system`, code at `1e7e766` (this report and docs 19–22 are committed
afterwards, docs only). Local only: nothing pushed, merged, deployed or migrated; no production
database was opened. All databases were loopback PostgreSQL (127.0.0.1) with synthetic data.

## Commits in this round (after `39f7bf5`)

| Commit | What |
|---|---|
| `ecc7e5f` fix(dashboard) | Event outcome + collection status in the central log, new summary cards, CSV columns appended |
| `7a439f8` fix(handover) | Scan status separated from collection status; first / previously scanned; partial / complete / already handed over; selected ≠ handed over; conflict classification |
| `61e1caf` fix(gate) | Physical-ticket-only entry, enforced in `admit()` (423), door notice, handover footer |
| `cfd6180` fix(handover) | Per-customer advisory lock so concurrent desks on one customer report totals consistently |
| `8266f33` test(reporting) | Workflow scenarios A–F, central log, CSV, sales snapshot unchanged |
| `728a88b` test(handover) | Concurrency and load (5–100), same ticket, overlaps, retries, switch-off in flight |
| `7ea9850` test(rehearsal) | Rehearsal kit: five scanner accounts, door expectations updated |
| `1e7e766` fix(handover) | Conflict notice no longer says "nothing was recorded" twice (found in the multi-device run) |

`61e1caf` uses `tests/helpers/handover-fixtures.ts`, which arrives in `8266f33` (noted in the commit
message). The commits were made in this order and were not rewritten.

## Results

| Check | Result |
|---|---|
| `npm test` (unit + integration, fresh migrated DB) | **592 / 592 pass, 0 fail, 0 skipped** (baseline 568 + 24 new: workflow 7, entry policy 4, concurrency 13) |
| e2e (Playwright, Chrome, production build, `next start`) | **49 / 49 pass** (see note) |
| Typecheck `tsc --noEmit` | 0 errors |
| Lint `eslint . --ignore-pattern docs/**` | 0 errors, 5 warnings, all in files this work doesn't touch (`scripts/build-auditorium-svg.mjs`, `worker/index.ts`) |
| `next build` | pass |
| `npm run build:vinext` (Cloudflare Worker) | pass |
| `scripts/check-bundle-secrets.mjs dist/client` | 62 files, 0 findings |
| Branch diff secret scan (`39f7bf5..HEAD`) | 0 findings |
| Multi-device browser run (1 admin + 5 scanners, separate Chrome sessions, simulated camera) | 3 runs, same outcomes; same-customer race won by different desks across runs; door API 423 |
| Sales protection around the rehearsal run (before/after snapshot) | pools, sold, bookings, tickets, payments, revenue, refunds, admissions, users **unchanged**; only `physical_handovers` 0 → 4 |

**e2e note.** The first e2e attempt was run without the loopback database variables in the Playwright
shell, so 3 tests that seed data refused to run ("refusing DATABASE_URL host none") and 5 did not run.
A second attempt had 2 timeouts on public pages this work doesn't touch (`/` screenshot and the
catalogue language rail, both "waiting for element to be stable"; both passed in the previous attempt
on the same build). A full rerun on a reseeded database passed 49/49. No test was skipped, retried
individually or weakened.

## Preserved

Scanner Management switch and history; booking closure controls; All Together pass as one item;
historical QR compatibility; rehearsal isolation; existing admission engine and records (the door is
refused by policy, not removed); existing CSV columns. No migration was added or changed. The
12-ticket historical inventory gap and the 3 bookings with unverified payment modes were not touched
(they stay blocked). No customer QR was regenerated and no email was sent.

## Not verified here

- Real phones and real cameras (doc 14 is the checklist), real networks, Neon under real load.
- A genuine historical customer QR or email (only synthetic equivalents).
- Production throughput (doc 20 figures are local).
