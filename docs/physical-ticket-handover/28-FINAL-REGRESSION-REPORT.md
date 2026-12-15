# 28 · Final regression report (Print Logs, multiple and later purchases)

Branch `atul/gate-scanning-system`, starting at `7d97133`. Local only: nothing pushed, merged,
deployed or migrated; no production database opened. Loopback PostgreSQL (127.0.0.1:54341),
synthetic data only.

## Commits in this round

| Commit | What |
|---|---|
| `0256470` feat(handover) | `printReport()` + `GET /api/handover/print`: all filtered records, summary, 2,000-record safe limit, audited, read-only |
| `760583c` feat(handover) | **Print Logs** in the staff Handover Dashboard and admin Scan & Handover Logs; printable report; print CSS |
| `b1ea5f9` test(reporting) | Print accuracy, filters, empty, limit, read-only, printing during handovers (6 tests) |
| `b662da0` test(handover) | Independent bookings and repeated purchases (10 tests) — no code change needed |
| `ac6acff` fix(handover) | Repeat Print Logs reopens the dialog; printed report no longer `aria-hidden` |
| `1cf047a` test(reporting) | Print Logs e2e (4 tests); explicit types so the build type-checks |
| *(docs)* | Docs 24–28, guides 04/05/14/18, screenshots, sample PDF |

## Results

| Check | Result |
|---|---|
| Baseline `npm test` at `7d97133` (fresh DB) | 592 / 592 |
| `npm test` at HEAD (fresh migrated DB) | **608 / 608 pass, 0 fail, 0 skipped** (+16) |
| e2e (Playwright, Chrome, production build, `next start`, local DB) | **53 / 53 pass** (49 + 4 new) |
| `tsc --noEmit` | 0 errors |
| `eslint . --ignore-pattern docs/**` | 0 errors, 5 pre-existing warnings in untouched files |
| `next build` | pass |
| `npm run build:vinext` | pass |
| `check-bundle-secrets.mjs dist/client` | 63 files, 0 findings |
| Secret scan of `git diff 7d97133..HEAD` | 0 findings |
| Browser walkthrough (`evidence/capture-repeat.mjs`) | 8 / 8 checks |

## Requirement classification (§3)

| Requirement | Before this round | Now |
|---|---|---|
| R1 Print Logs (staff + admin) | **Missing** | Implemented and verified (doc 24) |
| R2 One QR → every purchase | Implemented, insufficiently tested | Fully implemented and verified (doc 25) |
| R3 Later purchases collectable, history kept | Implemented, insufficiently tested | Fully implemented and verified (docs 26, 27) |

## Unchanged

No migration (0014 untouched). `ENTRY_POLICY` / physical-ticket-only entry unchanged. The 12-ticket
inventory discrepancy and the 3 unverified-payment bookings untouched. No sales, inventory, payment
or eligibility code changed. CSV export unchanged.

## Open (people / devices)

Real printers and Save as PDF on Android Chrome / iPhone Safari; real-device rehearsal (doc 14,
including the optional later-purchase step); independent review. See doc 18 §B. The optional
rehearsal-kit extension (§13) was not built; doc 14 describes the later-purchase check manually.
