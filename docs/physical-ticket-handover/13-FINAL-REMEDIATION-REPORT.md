# 13 · Final remediation report

Branch `atul/gate-scanning-system`, 10 Dec 2026. Local commits only: nothing pushed, merged,
deployed or migrated; no production database connection opened. Earlier branch history is
unchanged (no amend, squash or rewrite).

## Commits in this round (oldest first)

| Commit | Change |
|---|---|
| `8aef99a` | fix(gate): one shared eligibility rule for door admission and desk handover |
| `f99be7d` | fix(handover): bind lookup sessions to the authenticated staff member |
| `71b7957` | fix(db): handle transient database connection failures safely |
| `c18bb33` | feat(rehearsal): isolated QR rehearsal generator and LAN HTTPS server |
| `e2c8d1b` | fix(storefront): approved online-booking closure wording |
| `8625689` | test(qr): historical QR compatibility and reliability coverage |
| `93b5f61` | test(e2e): rewrite outdated cart, gate, purchase and ticket specs |
| `4f6040f` | fix(db): report a timed-out statement as outcome unknown (found by the full regression run) |

## §3 Shared eligibility (P1)

`src/lib/ticket-eligibility.ts` `ticketInvalidity()` is used by both the door
(`src/lib/admission.ts`) and the desk (`src/lib/handover-eligibility.ts`). Refused, in this order:
refunded / refund required → payment pending → any non-confirmed booking → revoked ticket or no
active QR → no captured payment → development-adapter payment → unknown payment mode → payment
mode different from the server's (test payments on a live server). Fabricated codes match no
credential and are refused before any customer detail is shown. The three historical bookings with
unverified payment modes therefore stay refused at **both** places until verified.

## §4 Lookup sessions (P2)

A lookup belongs to the staff member who made it, expires after 30 minutes, and stops working on
logout or deactivation; another staff member's lookup id is refused.

## §5 Database resilience (P2)

Lost connections no longer crash the process (pool and client error listeners). Failures before
or during a transaction → 503 `DB_UNAVAILABLE` (nothing saved; rolled back); a failure at
COMMIT, or a statement timeout → 503 `OUTCOME_UNKNOWN`; the handover screen then shows
"interrupted — check customer status" instead of success, and the retry is idempotent. No new
retries, no extra pools; works with both the Neon pool (Workers) and `pg` (local).

## §6 End-to-end tests

The 12 failing specs (cart 5, gate 4, purchase 2, ticket 1 — all also failing on the pre-branch
baseline `39963bc`) tested an older app through mocks:
old API shapes, the old cart storage key, no staff sign-in. They were rewritten to drive the real
app and database, nothing mocked, no assertions weakened (details in the commit message). They
now number cart 5, gate 5, purchase 2, ticket 3 (one gate and one ticket check added: fabricated
code never admitted; another person's QR refused). Two
real-app findings, both intended behaviour rather than bugs:
- A fresh page load starts the guest cart empty (since `b3672fa`), so tests build the cart
  through the catalogue as customers do.
- Under OneDrive, `next dev` rebuilt on every request and looped page reloads; e2e therefore runs
  against `next build` + `next start` (doc 06).

**The 7 skipped specs** were the data-changing programme-content specs, skipped by design unless
`E2E_LOCAL_DATABASE=yes` and a synthetic admin are provided (they edit programmes). With a local
database they now run and pass. Result: **49 / 49 pass, 0 skipped** (doc 17).

## §7 Programme eligibility rules (and what needs confirmation)

At the desk a valid ticket is collectable only while at least one programme it covers is
**published** and **not yet ended**: otherwise `PROGRAMME_UNAVAILABLE` (cancelled/draft) or
`PROGRAMME_ENDED`. At the door a programme must be published and within its entry window
(by default 60 min before to 15 min after the start). Ambiguous points for management:
1. A daily ticket for a **cancelled programme** is refused at the desk (the customer should be
   refunded, not given a paper ticket). Confirm.
2. An All Together pass remains collectable while **any** of its programmes is still to come, even
   if some were cancelled or have ended. Confirm.
3. Tickets can be collected up to the programme's end time, not just its start. Confirm.

## §8 Rehearsal kit

`npm run rehearsal:reset` creates a separate local `rehearsal_*` database and customers A–J with
real, app-valid QR codes (PNG cards, a printable PDF, a reference sheet; all gitignored).
`scripts/rehearsal/serve.ts` serves it over HTTPS on the private LAN only (temporary CA) for
phone cameras. Guard and isolation: doc 16. Tester instructions: doc 14.

| Customer | Purpose | Desk result (verified through the real code) |
|---|---|---|
| A | 1 daily ticket | 1 collectable |
| B | 5 tickets, 3 programmes, one QR | 5 collectable; partial collection 2 → 3 remain |
| C | 3 tickets, same programme | 3 collectable |
| D | All Together pass | 1 unit |
| E | 2 daily + 1 pass | 3 collectable; denied at the wrong programme's door |
| F | cancelled booking | QR no longer valid |
| G | refunded | refused |
| H | development-adapter payment | refused |
| I | unknown payment mode | refused |
| J | 60-day-old purchase, email-image QR | 2 collectable |

## §9–10 Historical QR and reliability

One QR format since the first commit; email, ticket page and PDF all encode the same token. Tests
and limits: doc 15. Decoding was tested at all three render sizes, at about 2 pixels per module (far away / tiny
print), with low contrast, dim and over-exposed screens, a glare gradient with sensor noise, 90°
rotation, the rehearsal card layout, and inside a larger camera-like frame; a frame with no code
returns nothing rather than a guess, and fabricated codes never resolve to a customer.
Real cameras: doc 14 (outstanding).

## §11 Scan versus handover

| | Door scan (admission) | Desk handover |
|---|---|---|
| Purpose | let the holder into one programme | give the printed ticket(s) |
| Unit | one entry per ticket per programme | one per daily ticket; **an All Together pass is one unit** (pending management confirmation) |
| Switched by | always on for scoped gate staff | the admin scanner switch (default OFF) |
| Effect on the other | none: admission does not mark handover | none: handover does not admit |
| Shared | the same validity rule (§3) and the same QR | |

Verified in code: the handover module never reads or writes admissions, and admission never reads
handover tables.

## §12 Closure notice

English text: "Online booking has been closed. Please contact Ganabhawan Hall directly." (Bengali
equivalent kept). Shown only for the switch that is closed (all / daily / All Together); the
scanner switch never shows it. The contact email shown is the existing
`samatatsanskritiuttarpara2000@gmail.com` — no address was invented; **owner confirmation needed**.

## §13 Isolation

Other databases byte-identical before and after a rehearsal run: doc 16.

## §14 Migrations

**No new migration.** All changes are code-only. Migration 0014 (unchanged in this round) creates
`operations_settings` with `online_booking_open = true`, `daily_booking_open = true`,
`season_booking_open = true`, `handover_enabled = false`, and the handover tables; it is additive.
Production does not yet have 0014; apply per doc 03 only when approved.

## §15 Regression and compatibility

See doc 17. Workers: changed runtime code adds no Node-only API (the existing `node:crypto` import
predates this round and is covered by `nodejs_compat`); the Neon pool accepts the new error
listeners; `npm run build:vinext` passes; the deployed client bundle has no secrets.

## Still open

Real-device testing (doc 14), the contact email, the business rules in §7/§11, verification of
the three historical payments, the 12-ticket inventory gap, independent review. See doc 18.
