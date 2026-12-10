# 20 · Multiple scanner staff: concurrency report

Evidence: `tests/integration-handover-concurrency.test.ts` (13 tests) on the local loopback
PostgreSQL (`pg` pool, max 20 connections), plus a six-browser run (doc 19). **Local figures, not a
production throughput claim**: production runs on Cloudflare Workers + Neon, with different
network latency and connection limits.

## Locking design (no global lock)

| Lock | Scope | Why |
|---|---|---|
| `pg_advisory_xact_lock` on the request id | one request | a retried request returns the original result |
| `operations_settings` row `FOR SHARE` | shared | scanner switch-off waits for in-flight confirmations, which never block each other |
| `pg_advisory_xact_lock('handover-customer:<id>')` | **one customer** | two desks on the same customer are ordered, so exactly one sees "complete" and totals are consistent |
| `FOR UPDATE` on the selected tickets | those tickets | eligibility/"already handed over" recheck |
| `UNIQUE(ticket_id, unit_key)` | per unit | last-resort duplicate guard (23505 → conflict) |
| `rate_limits` row | one staff member | per-staff rate limit |

Different customers never share a lock except the shared settings row (read-shared) and, for one
staff account doing many things at once, that account's rate-limit row.

## Scenarios (all pass)

| Scenario | Result |
|---|---|
| 5 staff on 5 devices: QR, QR, email, All Together pass, partial | all succeed; staff B cannot use staff A's lookup (404) |
| 10 staff × 10 different customers | 10/10 succeed |
| Load 25 / 50 / 100 operations, 10 staff accounts | all succeed (table below) |
| 25 staff, **same ticket** | 1 success, 24 `CONCURRENT` conflicts with refreshed status, no false success |
| Same customer at two desks, different tickets | both succeed; states `ALL_COLLECTED` and `PARTIAL` (exactly one complete) |
| 5 concurrent partial handovers of one customer | exactly one `ALL_COLLECTED`; remaining seen 0,1,2,3,4 |
| Overlapping selections | one succeeds, the other refused entirely (no partial write) |
| One request retried 10× at once | one handover, identical answers |
| Scanner switched off with 20 in flight | committed + refused = 20; nothing half-written |
| Handovers concurrent with purchases | sales/payments/bookings +10 each, handover items 40; no interference |
| 4 staff dashboards reading while others write | totals match the records |

## Load figures (local)

"Operation" = QR lookup + confirm; "confirm" = the handover transaction alone.

| Ops | OK | Unexpected failures | Operation avg / p95 / max ms | Confirm avg / p95 / max ms | Throughput | Lock waits seen |
|---|---|---|---|---|---|---|
| 5 | 5 | 0 | (functional test, 5 staff) | | | 0 |
| 10 | 10 | 0 | (functional test, 10 staff) | | | 0 |
| 25 | 25 | 0 | 319 / 549 / 578 | 31 / 52 / 59 | 41.9 ops/s | 0 |
| 50 | 50 | 0 | 497 / 919 / 965 | 45 / 83 / 119 | 51.3 ops/s | 0 |
| 100 | 100 | 0 | 641 / 832 / 915 | 238 / 309 / 379 | 108.6 ops/s | max 9 in 1 of 43 samples (per-staff `rate_limits` rows: 10 ops per account) |
| same ticket ×25 | 1 | 0 (24 expected conflicts) | — | 194 / 288 / 310 | — | up to 23 on the per-customer lock (intended) |

Second run (inside the final full regression, `npm test` at `1e7e766`, other suites in the same process):

| Ops | OK | Unexpected | Operation avg / p95 / max ms | Confirm avg / p95 / max ms | Throughput | Lock waits seen |
|---|---|---|---|---|---|---|
| 25 | 25 | 0 | 431 / 571 / 576 | 64 / 87 / 87 | 43.3 ops/s | max 4 (`extend`, table growth) in 2 of 65 samples |
| 50 | 50 | 0 | 770 / 1092 / 1117 | 105 / 194 / 239 | 44.2 ops/s | 0 |
| 100 | 100 | 0 | 817 / 986 / 995 | 268 / 379 / 574 | 98.4 ops/s | 0 |
| same ticket ×25 | 1 | 0 (24 conflicts) | — | 195 / 301 / 363 | — | up to 23 `advisory` (the per-customer lock) |

Latency differs between runs on the same machine by up to ~50%; treat the figures as an order of
magnitude only.

At every level: **0 duplicate handovers, 0 missing audit records, 0 orphan events, reported totals
equal to the database**. Lock contention appears only where it is designed to (same customer,
same staff account).

## Not verified here

- Real phones on real networks (doc 14 checklist), Neon connection limits under real load.
- The dashboard auto-refreshes every 30 s (no WebSocket, no extra polling infrastructure); a
  conflict is shown to the second desk immediately because the server checks at confirm time.
