# 29 — Admin reliability: root cause and permanent fix

**Symptoms reported (production Worker `ganabhawan-festival.srksourabh.workers.dev`):**
- Admin → Scanner Management and Admin → Scan & Handover Logs fail intermittently.
- `summary` returns 503, or is cancelled at about 20.01 s.
- `scanner` stays pending, then returns 503 (25–46 s).
- At the same moment, `events`, `me` and `cart` return 200.
- The UI shows "Could not load admin catalogue." and "Could not load scanner settings."
- DevTools shows `sw.js:75` as the requests' initiator.

**Verdict on cause:** an application query whose cost grows with the **square** of sales
(tickets × payments), run festival-wide on every 30-second refresh by both panels. It is **not** an
exhausted Neon allowance: that would fail every query, including `me`, `events` and `cart`, which
succeeded in the same window. Reproduced, measured and fixed locally. Production was not touched.

## 1. What was and was not accessible

| Item | Status |
|---|---|
| Neon console / billing / monitoring | **Not available** to this work: no Neon CLI or API credentials. CU-hour usage, plan and quota were **not verified**. |
| Cloudflare dashboard / Worker logs | **Not available**: the Wrangler login on this machine belongs to a different account (the Worker's account id `284e…d03e` is not among its accounts), so `wrangler tail` was not possible. Error-1102 (CPU limit) versus application 503 could therefore not be told apart from logs. |
| Database endpoint behind the app | Read from `.env.local` (host only, no credentials printed): Neon endpoint **`ep-morning-bird-azhfkjmb`** (pooled URL), ap-southeast-1, database `samatat`. Which console branch (`main`, `gate scanning system`, …) owns this endpoint can only be confirmed in the Neon console. **No connection was made to it.** |
| Production data volume | Unknown (no read-only query was authorised). |

## 2. Neon allowance: what the numbers can and cannot mean

The figures reported for project `neon-apricot-marble` are: `main` 91.23 h, `gate scanning system` 0.03 h, `uds-voice-agent` 100.86 h.

- **Compute runtime hours ≠ CU-hours.**
  - Runtime hours count the time a compute was awake.
  - CU-hours are runtime × compute size. At 0.25 CU, 91.23 h of runtime is about 22.8 CU-hours; at 1 CU it is 91.23 CU-hours.
  - The console page the numbers came from decides which unit they are in. That page was not visible to this work.
- **If** the plan has a per-project allowance of 100 CU-hours and these numbers are CU-hours in that one project, the project total (192.12) is over it. **If** they are runtime hours at 0.25 CU, the total is about 48 CU-hours.
  - Only the Neon billing page can settle this. The plan's current allowance must be read there too, not assumed.
- `wrangler.jsonc` documents an earlier quota exhaustion. Its signature was **HTTP 402 on every query**.
  - The incident pattern does not fit that: `me`, `events` and `cart` all read the database and returned 200 while `summary` and `scanner` failed.
  - So the allowance was not exhausted at that moment.
  - It could still become a separate risk. The voice-agent branch's compute in the same project counts against the same allowance.
- **Operational recommendation (owner action, nothing was changed):**
  - Check Billing → Usage for the project.
  - Consider moving the voice agent to its own project so the two cannot exhaust each other.
  - Do not change autosuspend or compute size without measuring first.

## 3. Root cause (reproduced)

`/api/handover/summary` (the log's summary cards) and `/api/admin/scanner` (Scanner Management) both call `handoverSummary()`. That function loads **every ticket of the festival** through `allUnits()` (`UNITS_SQL`) to count what remains to collect.

For each ticket, `UNITS_SQL` finds the confirming payment through `CONFIRMING_PAYMENT_LATERAL`, which filters `payments` on `booking_id`. `payments(booking_id)` had **no index**, and neither did `refunds(booking_id)`. The plan therefore scanned the whole `payments` table once per ticket:

```
Seq Scan on payments p (actual rows=1 loops=6000)   Rows Removed by Filter: 1999
Execution Time: 1214.926 ms          ← 2,000 booking lines / 6,000 tickets, local
```

With `payments_booking` the same query uses `Bitmap Index Scan on payments_booking` and takes **170 ms**.

The amplifiers:

- **Both panels poll every 30 s, and so does every open admin tab.** Before the fix, nothing stopped a new request while the previous one was still running, and each poll started the full scan again.
- **The browser gave up at 20 s** (`api()` default `timeoutMs`), but the server kept working.
  - The server-side limit is 25 s (`DB_QUERY_TIMEOUT_MS`), so a query can run up to 25 s after the browser gave up.
  - The next poll then starts another full scan on top. This explains "cancelled at 20.01 s" and the 25–46 s pending times: the 25 s DB timeout plus queueing behind the other scans.
- **When a query times out, the app answers 503** (`DatabaseUnavailableError`). That is the observed `summary`/`scanner` 503.
- **A small shared compute** (Neon scale-to-zero class) saturates under several such scans. That slows the light catalogue queries too, hence "Could not load admin catalogue." That banner was also shown on every tab, so a catalogue failure looked like a Scanner/Logs failure.
- The **Service Worker** only passed `/api/` requests through (`fetch(request)` at `sw.js:75`). It never cached them. It is why DevTools named `sw.js:75` as the initiator, but it was **not** a cause.

### Measured: before vs after (same machine, same synthetic data, same benchmark)

`tests/bench/admin-reads.bench.ts`.
- "Before" is the exact HEAD `9dc96a1` code on a database at migration 0014.
- "After" is this change.
- Machine: a Windows laptop with embedded PostgreSQL 18.4 on loopback and a pool of 20. This is **not** Neon or Workers; production on a small Neon compute will be slower in absolute terms.
- Values are median ms; failures are of the concurrent batch.

| Booking lines (tickets) | Read | Concurrent | Before | After |
|---|---|---|---|---|
| 500 (1,500) | summary | 1 | 126 | 58 |
| 1,000 (3,000) | summary | 1 | 369 | 118 |
| 2,000 (6,000) | summary | 1 | 1,799 | 240 |
| 2,000 | summary | 25 | 7,677 | 260 |
| 2,000 | summary | 50 | 10,253 (**12/50 failed, 503**) | 280 (0 failed) |
| 2,000 | Scanner Management | 50 | 10,140 (**13/50 failed**) | 306 (0 failed) |
| 5,000 (15,000) | summary | 1 | 7,254 | 567 |
| 5,000 | summary | 10 | **20,011** (= the browser's 20 s abort) | 651 |
| 5,000 | Scanner Management | 10 | **19,269** | 686 |
| 5,000 | Scanner Management | 50 | not run (would exceed every timeout) | 775 (0 failed) |
| 5,000 | Collection report | 10 | 20,156 | 1,132 |

Before the fix, cost rose roughly with the square of the data: 4× the data took about 14× the time. After, it is linear. Concurrent summary reads no longer add up because they share one read (see 4.2). Full CSVs: `docs/physical-ticket-handover/evidence/bench-*.csv` (local, not committed).

## 4. Permanent fixes (each tied to the evidence above)

1. **`fix(db)`: migration `0015_admin_read_indexes.sql`** adds `payments_booking` and `refunds_booking`.
   - It is additive: indexes only, no data written.
   - Tested on a copy with 5,000 lines: 42 of 43 tables are byte-identical afterwards (row count and md5 of every row). The only change is `schema_migrations`.
   - **Not applied to production.**
2. **`fix(handover)`: concurrent reads of the festival-wide units share one in-flight query.**
   - This is in `allUnits()` and applies within one server instance.
   - Nothing is cached after it settles: the next call reads again (tested, including a change made in between).
   - The summary's three independent queries now run in parallel.
3. **`fix(admin)`: request lifecycle** (`src/components/handover/use-live-data.ts`, used by Scanner Management, the Activity log's records and summary, and the Collection report):
   - **one request at a time**: a tick while one is running is skipped, and a newer load aborts the older one, whose answer is discarded;
   - **visibility-aware**: no refresh while the tab is hidden, and a refresh as soon as it becomes visible if one is due;
   - **one bounded retry** for reads only, after 2 s, on network/502/503/504 errors; never for writes;
   - **stale, never fake**: a failed refresh keeps the last good data, marks it "Not current" with the time it was loaded, and greys the cards. Zeros are never shown.
   - **Scanner Management fails closed:**
     - The switch state is shown only from a load the server confirmed.
     - On a failed refresh the switch is **locked** until the state is confirmed again.
     - If it never loaded, no state is shown at all.
     - A failed POST re-reads the real state.
   - **Independent loading:** the log records, the summary cards and the report load separately. One failing never blanks the others.
   - **Catalogue isolation:**
     - The festival, programme and product loads are independent and time out after 20 s.
     - Failures are named, with a **Retry** button.
     - The banner appears only on the catalogue tabs (Festival & theatre, Dramas, Ticket prices, Auditorium zones, Metrics).
   - The 20 s client timeout was **not** raised.
4. **`fix(pwa)`: Service Worker.**
   - Non-navigation requests under `/api/`, `/admin`, `/cart`, … are no longer handled by the worker at all. The browser sends them directly, so the page's own abort and timeout apply, and DevTools shows the real request.
   - Page navigations keep the offline page.
   - Static assets are still cached; the worker is **not** disabled. Nothing under those paths was or is cached.
5. **Responses.** Successful authenticated JSON (`jsonOk`) now carries `Cache-Control: private, no-store`, so it is never stored by a browser, service worker or shared cache.
   - Error bodies hold no customer data and keep the default.
   - Reason, found during testing: with `no-store`, Chrome downloads a response body only as the page reads it. Some public-page callers ignore the body of a 401, so those requests never "finished". That broke the existing `networkidle` e2e tests until the header was limited to successful responses.

## 5. Verification

See `31-FINAL-VERIFICATION-REPORT.md` for:
- the regression tests that fail without the fix;
- e2e and the sustained 32-minute browser run;
- builds, scans and data preservation.

## 6. What still needs the live environment (release conditions)

1. **Apply migration 0015 to the production database.** It is the core fix. Before applying:
   - confirm in the Neon console which branch owns endpoint `ep-morning-bird-azhfkjmb`;
   - use `npm run db:migrate -- --confirm-host=…` per `03-DATABASE-MIGRATION-GUIDE.md`.

   Migration 0016 is needed only for the Collection Register.
2. **After deploying, confirm with production metrics** (Cloudflare Worker logs, Neon monitoring) that summary and scanner response times dropped and 503s stopped. Production volume and compute size were not measured here.
3. **Check Neon Billing → Usage** for the project (section 2). This is separate from the fix.
