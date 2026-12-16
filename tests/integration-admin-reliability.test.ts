/**
 * Root cause of the intermittent Scanner Management / Scan & Handover Logs failures (503 after
 * 20–46 s): the festival-wide summary read every ticket and, for each one, sequentially scanned
 * `payments` (no index on booking_id): cost tickets × payments. These tests keep it fixed:
 * the plan uses the 0015 indexes, concurrent summary reads share one database read, the counts
 * still agree with a brute-force count, and authenticated JSON is never cacheable.
 * Synthetic bulk data on the local loopback database only.
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DB_AVAILABLE, resetDatabase, useLiveStagingEnv } from './helpers/fixtures';
import { bulkSeed } from './helpers/bulk-seed';

const skip = !DB_AVAILABLE;
let query: typeof import('../src/lib/db').query;
let handover: typeof import('../src/lib/handover');
let log: typeof import('../src/lib/handover-log');

before(async () => {
  if (skip) return;
  useLiveStagingEnv();
  ({ query } = await import('../src/lib/db'));
  handover = await import('../src/lib/handover');
  log = await import('../src/lib/handover-log');
});
after(async () => {
  if (!skip) await (await import('../src/lib/db')).pool.end();
});
beforeEach(async () => {
  if (skip) return;
  useLiveStagingEnv();
  await resetDatabase();
});

test('migration 0015 indexes exist and the all-tickets read uses them (no per-ticket scan of payments)', { skip }, async () => {
  const idx = (await query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE indexname IN ('payments_booking','refunds_booking') ORDER BY 1")).map((r) => r.indexname);
  assert.deepEqual(idx, ['payments_booking', 'refunds_booking']);
  await bulkSeed(400);
  const plan = (await query<{ 'QUERY PLAN': string }>(`EXPLAIN ${handover.UNITS_SQL} ORDER BY b.created_at, b.reference, t.ordinal`)).map((r) => r['QUERY PLAN']).join('\n');
  assert.doesNotMatch(plan, /Seq Scan on payments/, plan);
  assert.match(plan, /payments_booking/);
});

test('summary counts agree with a brute-force count on 600 synthetic booking lines', { skip }, async () => {
  const seeded = await bulkSeed(600);
  const s = await log.handoverSummary();
  assert.equal(s.ticketsHandedOver, seeded.handedOverTickets);
  assert.equal(s.eligibleTickets, seeded.tickets, 'every synthetic ticket is eligible');
  assert.equal(s.ticketsRemaining, seeded.tickets - seeded.handedOverTickets);
  assert.equal(s.dailyRemaining + s.seasonRemaining, s.ticketsRemaining);
});

test('concurrent summary reads share one all-tickets read; a later read queries again (no stale cache)', { skip }, async () => {
  await bulkSeed(100);
  const results = await Promise.all(Array.from({ length: 20 }, () => handover.allUnits()));
  assert.ok(results.every((r) => r === results[0]), 'all 20 concurrent callers received the one shared read');
  const later = await handover.allUnits();
  assert.notEqual(later, results[0], 'a read that starts after the first settled is a new read');
  // A change committed after a read is visible to the next one.
  await query("UPDATE tickets SET status='SUSPENDED' WHERE id = (SELECT id FROM tickets WHERE reference LIKE 'SYN-%' AND id NOT IN (SELECT ticket_id FROM physical_handover_items) ORDER BY reference LIMIT 1)");
  const fresh = await handover.allUnits();
  const ineligible = (rows: typeof later) => rows.filter((u) => u.unit.status === 'INELIGIBLE').length;
  assert.equal(ineligible(fresh), ineligible(later) + 1);
});

test('scanner dashboard and summary answer quickly at 2,000 booking lines under 25 concurrent reads', { skip }, async () => {
  await bulkSeed(2000);
  const started = performance.now();
  const results = await Promise.allSettled(Array.from({ length: 25 }, (_, i) => (i % 2 ? log.scannerDashboard() : log.handoverSummary())));
  const elapsed = performance.now() - started;
  assert.equal(results.filter((r) => r.status === 'rejected').length, 0);
  // Before the fix one read alone took ~1.4 s here and 25 took ~10 s; generous bound for CI machines.
  assert.ok(elapsed < 8000, `25 concurrent reads took ${Math.round(elapsed)} ms`);
});

test('successful authenticated JSON is private and never stored; error bodies keep the default', async () => {
  const { jsonOk, jsonError } = await import('../src/lib/http');
  const { AppError } = await import('../src/lib/errors');
  assert.equal(jsonOk({ a: 1 }).headers.get('Cache-Control'), 'private, no-store');
  assert.equal(jsonOk({ a: 1 }, 201).headers.get('Cache-Control'), 'private, no-store');
  // No customer data in an error body; no-store there would leave unread 401 bodies open in Chrome.
  assert.equal(jsonError(new AppError(401, 'Please sign in to continue.')).headers.get('Cache-Control'), null);
});
