/**
 * Several scanner staff working at the same time, on separate accounts, against the real lookup
 * and handover code and a real (local, loopback) PostgreSQL. Covers different customers served in
 * parallel, the same customer at two desks, the same ticket raced by 25 devices, overlapping
 * selections, retries, the scanner being switched off mid-flight, dashboards, and checkout running
 * alongside. Load levels (25 / 50 / 100 concurrent operations) print latency, throughput and lock
 * contention as `[metrics]` lines. Local numbers say nothing about production throughput.
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { DB_AVAILABLE, makeSeason, makeShow, resetDatabase, useLiveStagingEnv as applyLiveStagingEnv } from './helpers/fixtures';
import { fake, helpers, loadModules, salesSnapshot, type Modules } from './helpers/handover-fixtures';
import type { User } from '../src/lib/types';
import type { HandoverResult } from '../src/lib/handover';

const skip = !DB_AVAILABLE;
let m: Modules;
let h: ReturnType<typeof helpers>;

before(async () => {
  if (skip) return;
  m = await loadModules(60);
  h = helpers(m);
});
after(async () => {
  fake.uninstall();
  if (!skip) await (await import('../src/lib/db')).pool.end();
});
beforeEach(async () => {
  if (skip) return;
  applyLiveStagingEnv();
  process.env.DB_POOL_MAX = '60';
  fake.reset();
  await resetDatabase();
});

// ---------------------------------------------------------------- measurement helpers
type Timed<T> = { ms: number; value?: T; error?: unknown };
async function timed<T>(fn: () => Promise<T>): Promise<Timed<T>> {
  const t = performance.now();
  try {
    const value = await fn();
    return { ms: performance.now() - t, value };
  } catch (error) {
    return { ms: performance.now() - t, error };
  }
}
function stats(samples: number[]) {
  const s = [...samples].sort((a, b) => a - b);
  const pick = (q: number) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))] ?? 0;
  const round = (v: number) => Math.round(v * 10) / 10;
  return { n: s.length, avgMs: round(s.reduce((a, b) => a + b, 0) / Math.max(1, s.length)), p50Ms: round(pick(0.5)), p95Ms: round(pick(0.95)), maxMs: round(s[s.length - 1] ?? 0) };
}
/** Samples ungranted locks while `work` runs: how many requests were waiting on a lock at once, by kind. */
async function watchLocks<T>(work: () => Promise<T>) {
  let running = true;
  let maxWaiting = 0;
  let samples = 0;
  let samplesWithWaits = 0;
  const byType: Record<string, number> = {};
  const watcher = (async () => {
    while (running) {
      const rows = await m.query<{ locktype: string; n: number }>('SELECT locktype, count(*)::int n FROM pg_locks WHERE NOT granted GROUP BY locktype');
      const total = rows.reduce((a, r) => a + Number(r.n), 0);
      samples += 1;
      if (total > 0) samplesWithWaits += 1;
      maxWaiting = Math.max(maxWaiting, total);
      for (const r of rows) byType[r.locktype] = Math.max(byType[r.locktype] ?? 0, Number(r.n));
      await new Promise((r) => setTimeout(r, 5));
    }
  })();
  try { return { result: await work(), locks: { maxWaiting, samples, samplesWithWaits, maxWaitingByType: byType } }; } finally { running = false; await watcher; }
}

/** Integrity of everything recorded so far: duplicates, missing log rows, report totals. */
async function integrity() {
  const one = async (sql: string) => Number((await m.query<{ n: number }>(sql))[0].n);
  const duplicates = await one("SELECT count(*)::int n FROM (SELECT ticket_id FROM physical_handover_items GROUP BY ticket_id, unit_key HAVING count(*) > 1) d");
  const handovers = await one('SELECT count(*)::int n FROM physical_handovers');
  const items = await one('SELECT count(*)::int n FROM physical_handover_items');
  const missingEvents = await one(`SELECT count(*)::int n FROM physical_handovers h WHERE NOT EXISTS
      (SELECT 1 FROM scan_handover_events e WHERE e.handover_id=h.id AND e.event_type='HANDOVER_SUCCESS')`);
  const orphanEvents = await one(`SELECT count(*)::int n FROM scan_handover_events e WHERE e.event_type='HANDOVER_SUCCESS' AND NOT EXISTS
      (SELECT 1 FROM physical_handovers h WHERE h.id=e.handover_id)`);
  const missingAudit = await one(`SELECT count(*)::int n FROM physical_handovers h WHERE NOT EXISTS
      (SELECT 1 FROM audit_events a WHERE a.action='handover.complete' AND a.entity=h.id::text)`);
  const summary = await m.log.handoverSummary();
  return { duplicates, handovers, items, missingEvents, orphanEvents, missingAudit, reportedTickets: summary.ticketsHandedOver, reportedTransactions: summary.handoverTransactions };
}

/** Customers who each bought `perCustomer` daily tickets of one programme. */
async function customers(n: number, perCustomer = 2) {
  const show = await makeShow({ title: 'Load Programme', allocation: Math.max(50, n * perCustomer + 20) });
  const list = [];
  for (let i = 0; i < n; i += 1) {
    const c = await h.customer(`Load Customer ${i + 1}`);
    list.push({ c, ...(await h.buy(c, show.productId, perCustomer)) });
  }
  return { show, list };
}

async function staffTeam(n: number) {
  const team: User[] = [];
  for (let i = 0; i < n; i += 1) team.push(await h.staffUser('scanner', `Scanner ${String.fromCharCode(65 + (i % 26))}${i >= 26 ? i : ''}`));
  return team;
}

/** The whole desk workflow for one customer: scan their QR, then hand over everything listed. */
async function serve(staff: User, token: string) {
  const l = h.found(await h.qr(staff, token));
  const t = performance.now();
  const r = await h.confirm(staff, l.overview.lookupId, h.available(l.overview));
  return { result: r, confirmMs: performance.now() - t, lookupId: l.overview.lookupId };
}

// ---------------------------------------------------------------- the requirement's table
test('5 staff on 5 devices at once: QR, QR, email, All Together pass, partial handover — all succeed independently', { skip }, async () => {
  await h.enable();
  const [A, B, C, D, E] = await staffTeam(5);
  const show = await makeShow({ title: 'Evening Play', allocation: 60 });
  const p2 = await makeShow({ title: 'Second Play', allocation: 60, startsInMinutes: 3 * 24 * 60 });
  const season = await makeSeason([show, p2]);
  const ca = await h.customer('Customer A'); const a = await h.buy(ca, show.productId, 2);
  const cb = await h.customer('Customer B'); const b = await h.buy(cb, show.productId, 3);
  const cc = await h.customer('Customer C'); await h.buy(cc, show.productId, 1);
  const cd = await h.customer('Customer D'); const d = await h.buy(cd, season.productId, 1);
  const ce = await h.customer('Customer E'); const e = await h.buy(ce, show.productId, 4);

  const results = await Promise.all([
    serve(A, a.tokens[0]),
    serve(B, b.tokens[1]),
    (async () => { const l = h.found(await h.byEmail(C, cc.contact)); return { result: await h.confirm(C, l.overview.lookupId, h.available(l.overview), { verification: { kind: 'CONFIRMATION_SHOWN' } }) }; })(),
    serve(D, d.tokens[0]),
    (async () => { const l = h.found(await h.qr(E, e.tokens[0])); return { result: await h.confirm(E, l.overview.lookupId, e.ticketIds.slice(0, 2)) }; })(),
  ]);
  const ok = results.map((r) => r.result).filter((r): r is Extract<HandoverResult, { ok: true }> => r.ok);
  assert.equal(ok.length, 5, JSON.stringify(results.map((r) => !r.result.ok && r.result.message)));
  assert.deepEqual(ok.map((r) => r.handover.customer.name), ['Customer A', 'Customer B', 'Customer C', 'Customer D', 'Customer E'], 'nobody served the wrong customer');
  assert.deepEqual(ok.map((r) => r.handover.staffName), ['Scanner A', 'Scanner B', 'Scanner C', 'Scanner D', 'Scanner E'], 'each handover attributed to its own staff member');
  assert.deepEqual(ok.map((r) => r.handover.total), [2, 3, 1, 1, 2]);
  assert.equal(ok[3].handover.season, 1, 'the All Together pass is one item');
  assert.equal(ok[4].overview.state, 'PARTIAL');
  assert.deepEqual(ok.slice(0, 4).map((r) => r.overview.state), ['ALL_COLLECTED', 'ALL_COLLECTED', 'ALL_COLLECTED', 'ALL_COLLECTED']);

  // Sessions are independent: one staff member's lookup is useless to another.
  const mine = h.found(await h.qr(A, e.tokens[0]));
  await assert.rejects(h.confirm(B, mine.overview.lookupId, e.ticketIds.slice(2)), (err: { status?: number }) => err.status === 404);
  const it = await integrity();
  assert.equal(it.duplicates + it.missingEvents + it.orphanEvents + it.missingAudit, 0, JSON.stringify(it));
});

test('10 staff serve 10 different customers simultaneously: every handover succeeds', { skip }, async () => {
  await h.enable();
  const team = await staffTeam(10);
  const { list } = await customers(10, 2);
  const results = await Promise.all(list.map((x, i) => serve(team[i], x.tokens[0])));
  assert.equal(results.filter((r) => r.result.ok).length, 10);
  const it = await integrity();
  assert.deepEqual([it.handovers, it.items, it.duplicates, it.missingEvents, it.missingAudit, it.reportedTickets], [10, 20, 0, 0, 0, 20]);
});

for (const level of [25, 50, 100]) {
  test(`load: ${level} concurrent desk operations across ${level} different customers (10 staff accounts)`, { skip, timeout: 300_000 }, async () => {
    await h.enable();
    const team = await staffTeam(10);
    const { list } = await customers(level, 2);
    const snapshot = await salesSnapshot(m.query);
    const started = performance.now();
    const { result: runs, locks } = await watchLocks(() => Promise.all(list.map((x, i) => timed(() => serve(team[i % team.length], x.tokens[0])))));
    const wallMs = performance.now() - started;

    const okRuns = runs.filter((r) => r.value?.result.ok);
    const unexpected = runs.filter((r) => r.error || (r.value && !r.value.result.ok));
    const it = await integrity();
    const metrics = {
      level, staffAccounts: team.length, successful: okRuns.length, expectedConflicts: 0, unexpectedFailures: unexpected.length,
      operation: stats(runs.map((r) => r.ms)), confirmOnly: stats(okRuns.map((r) => r.value!.confirmMs)),
      wallMs: Math.round(wallMs), throughputOpsPerSec: Math.round((runs.length / (wallMs / 1000)) * 10) / 10,
      locks, duplicates: it.duplicates, missingAuditRecords: it.missingEvents + it.orphanEvents + it.missingAudit,
      reportingConsistent: it.reportedTickets === it.items && it.items === level * 2 && it.reportedTransactions === it.handovers,
    };
    console.log(`[metrics] ${JSON.stringify(metrics)}`);
    assert.equal(unexpected.length, 0, JSON.stringify(unexpected.slice(0, 3).map((r) => (r.error as Error)?.message ?? (r.value?.result as { message?: string }).message)));
    assert.equal(okRuns.length, level);
    assert.equal(it.duplicates, 0);
    assert.equal(metrics.missingAuditRecords, 0);
    assert.ok(metrics.reportingConsistent, JSON.stringify(it));
    assert.deepEqual(await salesSnapshot(m.query), snapshot, 'load never touched sales or inventory');
  });
}

// ---------------------------------------------------------------- same customer / same ticket
test('25 staff race for the SAME ticket: exactly one handover; 24 accurate conflicts with refreshed status; no false success', { skip, timeout: 120_000 }, async () => {
  await h.enable();
  const team = await staffTeam(25);
  const { list } = await customers(1, 1);
  const [{ tokens, ticketIds }] = list;
  const lookups = await Promise.all(team.map(async (s) => ({ s, l: h.found(await h.qr(s, tokens[0])) })));
  const { result: results, locks } = await watchLocks(() => Promise.all(lookups.map(({ s, l }) => timed(() => h.confirm(s, l.overview.lookupId, ticketIds)))));
  const ok = results.filter((r) => r.value?.ok);
  const conflicts = results.filter((r) => r.value && !r.value.ok && r.value.code === 'ALREADY_HANDED_OVER');
  console.log(`[metrics] ${JSON.stringify({ level: 'same-ticket-25', successful: ok.length, expectedConflicts: conflicts.length, unexpectedFailures: results.length - ok.length - conflicts.length, confirm: stats(results.map((r) => r.ms)), locks })}`);
  assert.equal(ok.length, 1);
  assert.equal(conflicts.length, 24);
  for (const r of conflicts) {
    const v = r.value as Extract<HandoverResult, { ok: false }>;
    assert.equal(v.conflict, 'CONCURRENT', 'reported as a collection conflict');
    assert.equal(v.overview.state, 'ALL_COLLECTED', 'the losing device gets the authoritative, refreshed status');
  }
  const it = await integrity();
  assert.deepEqual([it.handovers, it.items, it.duplicates, it.missingEvents], [1, 1, 0, 0]);
});

test('same customer, two desks, different tickets at the same moment: both succeed and the last one reports "complete"', { skip }, async () => {
  await h.enable();
  const [A, B] = await staffTeam(2);
  const { list } = await customers(1, 4);
  const [{ tokens, ticketIds }] = list;
  const [la, lb] = await Promise.all([h.qr(A, tokens[0]).then(h.found), h.qr(B, tokens[1]).then(h.found)]);
  const [ra, rb] = await Promise.all([h.confirm(A, la.overview.lookupId, ticketIds.slice(0, 2)), h.confirm(B, lb.overview.lookupId, ticketIds.slice(2))]);
  assert.ok(ra.ok && rb.ok);
  if (!ra.ok || !rb.ok) return;
  const states = [ra.overview.state, rb.overview.state].sort();
  assert.deepEqual(states, ['ALL_COLLECTED', 'PARTIAL'], 'one sees partial, the later one sees complete (never both partial)');
  const events = await m.query<{ collection: string; staff_name: string }>("SELECT detail->>'collection' collection, staff_name FROM scan_handover_events WHERE event_type='HANDOVER_SUCCESS' ORDER BY seq");
  assert.deepEqual(events.map((e) => e.collection), ['PARTIAL', 'ALL_COLLECTED']);
  assert.deepEqual(new Set(events.map((e) => e.staff_name)), new Set(['Scanner A', 'Scanner B']), 'each handover attributed correctly');
  const final = h.found(await h.qr(A, tokens[0]));
  assert.deepEqual([final.overview.totals.handedOver, final.overview.totals.remaining], [4, 0]);
});

test('concurrent partial handovers: 5 desks each hand over one ticket of the same customer — 5 successes, exactly one "complete"', { skip }, async () => {
  await h.enable();
  const team = await staffTeam(5);
  const { list } = await customers(1, 5);
  const [{ tokens, ticketIds }] = list;
  const lookups = await Promise.all(team.map((s, i) => h.qr(s, tokens[i]).then(h.found)));
  const results = await Promise.all(team.map((s, i) => h.confirm(s, lookups[i].overview.lookupId, [ticketIds[i]])));
  assert.equal(results.filter((r) => r.ok).length, 5);
  const states = results.map((r) => r.ok && r.overview.state);
  assert.equal(states.filter((s) => s === 'ALL_COLLECTED').length, 1);
  assert.equal(states.filter((s) => s === 'PARTIAL').length, 4);
  const remainingSeen = results.map((r) => (r.ok ? r.overview.totals.remaining : -1)).sort();
  assert.deepEqual(remainingSeen, [0, 1, 2, 3, 4], 'each desk saw an accurate count, including the others\' committed handovers');
});

test('overlapping selections (A: 1,2,3 — B: 3,4,5): one succeeds, the other records nothing and gets a clear conflict, then finishes the rest', { skip }, async () => {
  await h.enable();
  const [A, B] = await staffTeam(2);
  const { list } = await customers(1, 5);
  const [{ tokens, ticketIds: t }] = list;
  const [la, lb] = await Promise.all([h.qr(A, tokens[0]).then(h.found), h.qr(B, tokens[4]).then(h.found)]);
  const [ra, rb] = await Promise.all([h.confirm(A, la.overview.lookupId, [t[0], t[1], t[2]]), h.confirm(B, lb.overview.lookupId, [t[2], t[3], t[4]])]);
  assert.equal([ra, rb].filter((r) => r.ok).length, 1, 'exactly one of the overlapping selections is recorded');
  const loser = (ra.ok ? rb : ra) as Extract<HandoverResult, { ok: false }>;
  const loserStaff = ra.ok ? B : A;
  const winner = (ra.ok ? ra : rb) as Extract<HandoverResult, { ok: true }>;
  assert.equal(loser.code, 'ALREADY_HANDED_OVER');
  assert.equal(loser.conflict, 'CONCURRENT');
  assert.deepEqual(loser.tickets.length, 1, 'only the shared ticket is named');
  assert.equal(winner.handover.total, 3);
  assert.equal(loser.overview.totals.remaining, 2, 'refreshed: the two the loser still needs');
  assert.equal(Number((await m.query<{ n: number }>('SELECT count(*)::int n FROM physical_handover_items'))[0].n), 3, 'no partial write for the loser');
  const rest = await h.confirm(loserStaff, loser.overview.lookupId, h.available(loser.overview));
  assert.ok(rest.ok);
  const it = await integrity();
  assert.deepEqual([it.items, it.duplicates, it.missingEvents], [5, 0, 0]);
});

test('retries after an interrupted connection: the same request sent 10 times (in parallel and again later) records one handover', { skip }, async () => {
  await h.enable();
  const [A] = await staffTeam(1);
  const { list } = await customers(1, 3);
  const [{ tokens, ticketIds }] = list;
  const l = h.found(await h.qr(A, tokens[0]));
  const requestId = randomUUID();
  const send = () => m.handover.performHandover(A, { requestId, lookupId: l.overview.lookupId, ticketIds });
  const burst = await Promise.all(Array.from({ length: 10 }, send));
  const later = await send();
  const all = [...burst, later];
  assert.ok(all.every((r) => r.ok));
  const refs = new Set(all.map((r) => (r.ok ? r.handover.reference : '')));
  assert.equal(refs.size, 1, 'every retry returns the same receipt');
  assert.equal(all.filter((r) => r.ok && !r.replayed).length, 1, 'recorded once; the rest are replays');
  const it = await integrity();
  assert.deepEqual([it.handovers, it.items, it.duplicates], [1, 3, 0]);
});

test('scanner switched off while 20 handovers are in flight: each either committed fully or was refused; nothing in between', { skip, timeout: 120_000 }, async () => {
  const owner = await h.enable();
  const team = await staffTeam(10);
  const { list } = await customers(20, 2);
  const lookups = await Promise.all(list.map((x, i) => h.qr(team[i % 10], x.tokens[0]).then(h.found)));
  const runs = list.map((x, i) => timed(() => h.confirm(team[i % 10], lookups[i].overview.lookupId, x.ticketIds)));
  const off = m.settings.setHandoverEnabled(owner, { enabled: false, reason: 'closing mid-flight' });
  const results = await Promise.all(runs);
  await off;
  const committed = results.filter((r) => r.value?.ok).length;
  const refused = results.filter((r) => (r.error as { status?: number })?.status === 423).length;
  assert.equal(committed + refused, 20, JSON.stringify(results.filter((r) => !r.value?.ok && (r.error as { status?: number })?.status !== 423).map((r) => (r.error as Error)?.message)));
  const it = await integrity();
  assert.equal(it.handovers, committed);
  assert.equal(it.items, committed * 2, 'never a partial handover');
  // After the switch, the server refuses new work even on lookups made before it.
  await assert.rejects(h.confirm(team[0], lookups[0].overview.lookupId, list[0].ticketIds), (e: { status?: number }) => e.status === 423);
});

test('several dashboard sessions read the same central records and totals', { skip }, async () => {
  await h.enable();
  const team = await staffTeam(4);
  const { list } = await customers(8, 2);
  await Promise.all(list.map((x, i) => serve(team[i % 4], x.tokens[0])));
  const views = await Promise.all(team.map((s) => m.log.listEvents({ page: 1, pageSize: 100, category: 'OPERATIONS' }, s.id)));
  const ids = views.map((v) => v.rows.map((r) => r.id).join(','));
  assert.ok(ids.every((x) => x === ids[0]), 'every staff member sees the same log');
  assert.equal(views[0].total, 16, '8 scans + 8 handovers, from all four accounts (the scanner-enabled event is a setting, not an operation)');
  assert.equal(new Set(views[0].rows.map((r) => r.staffId)).size, 4);
  const sums = await Promise.all(team.map(() => m.log.handoverSummary()));
  assert.ok(sums.every((s) => s.ticketsHandedOver === 16 && s.handoverTransactions === 8));
  const mine = await Promise.all(team.map((s) => m.log.handoverSummary(s.id, true)));
  assert.equal(mine.reduce((a, s) => a + s.ticketsHandedOver, 0), 16, 'per-staff views add up to the total');
});

test('handovers and new customer purchases at the same time: inventory and payments change only by the purchases', { skip, timeout: 120_000 }, async () => {
  await h.enable();
  const team = await staffTeam(10);
  const { show, list } = await customers(20, 2);
  const before = await salesSnapshot(m.query);
  const buyers = await Promise.all(Array.from({ length: 10 }, (_, i) => h.customer(`Buyer ${i + 1}`)));
  const [served, bought] = await Promise.all([
    Promise.all(list.map((x, i) => serve(team[i % 10], x.tokens[0]))),
    Promise.all(buyers.map((b) => h.buy(b, show.productId, 1))),
  ]);
  assert.equal(served.filter((r) => r.result.ok).length, 20);
  assert.equal(bought.length, 10);
  const after = await salesSnapshot(m.query);
  assert.equal(Number(after.pools.sold) - Number(before.pools.sold), 10, 'sold rises by exactly the 10 new tickets');
  assert.equal(Number(after.pools.held), 0);
  assert.equal(Number(after.payments.n) - Number(before.payments.n), 10);
  assert.equal(Number(after.bookings.n) - Number(before.bookings.n), 10);
  const it = await integrity();
  assert.deepEqual([it.items, it.duplicates], [40, 0]);
});
