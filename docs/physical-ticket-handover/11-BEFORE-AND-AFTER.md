# 11 — Before and After

| Area | Before | After |
|---|---|---|
| `/gate` | Programme admission (door scanning) | **Physical Ticket Handover**: Scan & Handover + Handover Dashboard. Admission moved to `/gate/admission` (same behaviour, linked from `/gate`). |
| Physical ticket collection | Not supported; nothing recorded | QR or email lookup, per-ticket selection, confirmation, atomic record with `PH-…` reference, duplicate protection in the database |
| Scanner on/off | None | Global **Physical Ticket Scanning** switch (default off), server-enforced, audited |
| Online sales closure | Server environment switches only (`ALLOW_PUBLIC_SALES`, `SEASON_TICKET_SALES_ENABLED`), require a redeploy; per-programme sales controls | Admin switches: master / daily / season (instant, audited), per-programme and per-pass closure logged centrally; environment switches still apply |
| Customer message when closed | Generic "sales paused" or items simply unavailable | "Online Booking Closed" + contact text (English/Bengali) on every purchase page; distinct from sold out / cancelled / unavailable |
| Payment after closure | n/a | No new payment order; payments already made always complete |
| Scan activity log | Admission `scans`/`scan_requests` per show | Central `scan_handover_events` (14 types) for handover lookups, handovers, failures and switch changes; dashboard, admin logs, report, CSV |
| Staff login | Form could submit credentials as URL query before hydration | POST only; submit disabled until ready |
| Cookie banner on phones | Covered the staff login button | Compact on staff routes; page reserves its height |
| Admission request ids | Replay returned the stored result for any request with the same id | Bound to actor + token + show + gate + device; mismatch → 409 |
| Admission of cancelled/refunded bookings | Possible when the credential was still active | Refused (`BOOKING_INACTIVE`) |
| QR reading | zxing reader missed ~1 in 13 ticket QR codes | Native detector or zxing at four orientations and half size |
| Database | 13 migrations | + `0014` (4 new tables), guarded rollback; existing data untouched |

## Screenshots

`screenshots/` (synthetic data only, local server) — before/after pairs:

- Staff login with cookie banner: `01-staff-login-cookie-banner-*.png` (5 viewports)
- New `/gate`: `06` → `16`, `17`–`23`
- Admin tabs: `04`, `05`, `24`–`26`
- Storefront closure: `27-*` (5 viewports, English and Bengali), `28`, `29`
