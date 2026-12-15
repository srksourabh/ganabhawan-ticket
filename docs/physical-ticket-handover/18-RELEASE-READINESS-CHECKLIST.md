# 18 · Release readiness checklist

Status as of 2026-12-10, branch `atul/gate-scanning-system` (local only: not pushed, merged,
deployed or migrated). ✅ done and verified here · ⏳ needs a person/owner · ❌ not done.

## A. Code and tests (done on this branch)

| | Item | Evidence |
|---|---|---|
| ✅ | One shared eligibility rule for desk and door (dev/test/unknown-mode payments, cancelled/refunded/pending/expired bookings, revoked tickets, fabricated QR refused) | `src/lib/ticket-eligibility.ts`; `tests/integration-shared-eligibility.test.ts` |
| ✅ | Handover lookups bound to the signed-in staff member, 30-minute expiry, logout/deactivation stop use | `tests/integration-handover-lookup-session.test.ts` |
| ✅ | Database connection loss: no crash, 503, atomic, outcome-unknown never reported as success, safe retry | `tests/integration-db-resilience.test.ts`, `tests/db-timeout.test.ts` |
| ✅ | 12 outdated e2e specs rewritten against the real app; 7 skipped specs now run | doc 17: 49/49 e2e |
| ✅ | Closure notice: approved wording, per-switch scoping, scanner switch has no effect | `tests/closure-notice.test.ts`, `tests/integration-sales-controls.test.ts` |
| ✅ | Historical QR compatibility (synthetic fixtures) and decode reliability | doc 15; `tests/integration-historical-qr.test.ts`, `tests/qr-reliability.test.ts` |
| ✅ | Isolated rehearsal kit (A–J), fail-closed guard, LAN-only HTTPS server | `rehearsal/README.md`, `tests/rehearsal-guard.test.ts` |
| ✅ | Typecheck, lint (0 errors in tracked files), production build | doc 17 |
| ✅ | No new migration needed; 0014 defaults: booking open, daily open, All Together open, scanner OFF | doc 13 §14 |
| ✅ | Final collection workflow: scanning never hands over; first / previously scanned / not yet / partial / complete / already handed over statuses; selected ≠ handed over | doc 19; `tests/integration-handover-workflow.test.ts` |
| ✅ | Physical-ticket-only entry, enforced by the server (423), no admin/staff switch, not tied to the scanner switch | doc 21; `tests/integration-entry-policy.test.ts`, `tests/e2e/gate.spec.ts` |
| ✅ | Multiple scanners at once: per-customer lock only, same ticket → one success + conflict, no partial writes, 5–100 operation load | doc 20; `tests/integration-handover-concurrency.test.ts` |
| ✅ | One central dashboard/admin log with outcome + collection status, accurate totals and CSV | doc 22 |
| ✅ | Multi-device browser rehearsal (6 separate Chrome sessions, simulated camera) | doc 19 screenshots |
| ✅ | **Print Logs** on the staff Handover Dashboard and admin Scan & Handover Logs: all filtered records, 2,000-record safe limit, read-only, A4 landscape, header repeated | doc 24; `tests/integration-handover-print.test.ts`, `tests/e2e/handover-print.spec.ts` |
| ✅ | One QR retrieves every purchase of the customer (5 bookings / 5 programmes, cart, passes) | doc 25; `tests/integration-handover-repeat-purchases.test.ts` |
| ✅ | Later purchases after a complete collection are collectable; history never rewritten | docs 26–27 |

## B. Before production (owner / people)

| | Item | Who |
|---|---|---|
| ⏳ | **Real-device rehearsal** on at least one Android (Chrome) and one iPhone (Safari), steps 1–12 of doc 14 including the several-desks-at-once checks, results recorded | Organiser + 2–5 testers |
| ⏳ | **Business rule confirmation:** entry is by physical ticket only; `ENTRY_POLICY` stays **unset** in production (doc 21) | Management / ops |
| ⏳ | **Confirm the public contact address** shown in the closure notice and footer: `samatatsanskritiuttarpara2000@gmail.com` (existing `ORGANISATION_EMAIL`, also the default ticket-copy recipient and support address). Approve it, or provide the approved address | Owner |
| ⏳ | **Business rule confirmation:** an All Together pass is handed over as **one** physical unit (one pass, not one per programme) | Management |
| ⏳ | **Business rule confirmation:** handover is refused once every programme a ticket covers has ended; a cancelled or draft programme’s tickets are refused at the desk (doc 13 §7) | Management |
| ⏳ | **The 3 historical bookings with unverified payment modes** stay blocked at desk and door until someone verifies each payment in the Razorpay dashboard and records the mode. Not changed by this work | Finance / admin |
| ⏳ | **The historical 12-ticket inventory gap** is still open (deliberately untouched) | Owner |
| ⏳ | **Print Logs** on a real printer / Save as PDF on Android Chrome and iPhone Safari (only Chrome's print engine was tested here) | Organiser |
| ⏳ | Read-only production snapshot before and after the real-device rehearsal (doc 16 §4 query) to confirm nothing changed | Owner / ops |
| ⏳ | Independent code review of commits `8aef99a…HEAD` | Reviewer |
| ⏳ | Apply migration 0014 to production per `03-DATABASE-MIGRATION-GUIDE.md` (additive; nothing else needed) — **only when approved** | Ops |
| ⏳ | After deploy: scanner stays OFF until the event; admin turns it on at the collection desk | Admin |

## C. Explicitly not done here

- Nothing was pushed, merged, deployed, or migrated. No production database connection was opened.
- No real customer email was tested (only synthetic equivalents).
- No real phone camera was tested (only simulated frames and API calls from this computer).
- No production handover, reset feature, or scanner bypass exists or was added.
