/**
 * Print Logs (staff Handover Dashboard and admin Scan & Handover Logs): the printable report is
 * built from EVERY record matching the dashboard's filters (not one page), its totals agree with
 * those records and with the dashboard, an over-large report is refused instead of cut short, and
 * printing writes nothing: logs, handovers, sales and inventory are byte-for-byte unchanged.
 * Real purchases, lookups and handovers on the local loopback database.
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DB_AVAILABLE, makeSeason, makeShow, resetDatabase, useLiveStagingEnv } from './helpers/fixtures';
import { fake, helpers, loadModules, salesSnapshot, type Modules } from './helpers/handover-fixtures';

const skip = !DB_AVAILABLE;
let m: Modules;
let h: ReturnType<typeof helpers>;

before(async () => {
  if (skip) return;
  m = await loadModules();
  h = helpers(m);
});
after(async () => {
  fake.uninstall();
  if (!skip) await (await import('../src/lib/db')).pool.end();
});
beforeEach(async () => {
  if (skip) return;
  useLiveStagingEnv();
  process.env.DB_POOL_MAX = '60';
  fake.reset();
  await resetDatabase();
});

const params = (q: Record<string, string> = {}) => m.log.parseLogFilters(new URLSearchParams(q));
const viewer = (u: { id: string; name: string }) => ({ id: u.id, name: u.name });

/** Everything the handover log owns, in full, to prove printing changes nothing. */
async function logState() {
  return {
    events: await m.query('SELECT * FROM scan_handover_events ORDER BY seq'),
    handovers: await m.query('SELECT * FROM physical_handovers ORDER BY created_at, id'),
    items: await m.query('SELECT * FROM physical_handover_items ORDER BY ticket_id, unit_key'),
    settings: await m.query('SELECT * FROM operations_settings'),
  };
}

/**
 * Two desks, three customers: a partial then complete handover, a repeat scan, a scan of an
 * already-collected ticket, a concurrent conflict, an All Together pass and an invalid QR.
 */
async function busyDay() {
  await h.enable();
  const deskA = await h.staffUser('scanner', 'Desk Alpha');
  const deskB = await h.staffUser('scanner', 'Desk Beta');
  const one = await makeShow({ title: 'Print Play One', allocation: 40 });
  const two = await makeShow({ title: 'Print Play Two', allocation: 40, startsInMinutes: 3 * 24 * 60 });
  const season = await makeSeason([one, two]);
  const ana = await h.customer('Ananya Print');
  const a1 = await h.buy(ana, one.productId, 2);
  const a2 = await h.buy(ana, two.productId, 1);
  const bo = await h.customer('Bodhi Print');
  const b1 = await h.buy(bo, season.productId, 1);
  const b2 = await h.buy(bo, one.productId, 1);

  const l1 = h.found(await h.qr(deskA, a1.tokens[0]));                       // first scan
  assert.equal((await h.confirm(deskA, l1.overview.lookupId, a1.ticketIds)).ok, true); // partial (2 of 3)
  h.found(await h.qr(deskB, a1.tokens[0]));                                    // scan of a collected ticket
  const l2 = h.found(await h.qr(deskB, a2.tokens[0]));                        // first scan of that QR
  assert.equal((await h.confirm(deskB, l2.overview.lookupId, a2.ticketIds)).ok, true); // complete
  const lb1 = h.found(await h.qr(deskA, b1.tokens[0]));
  const lb2 = h.found(await h.qr(deskB, b2.tokens[0]));
  h.found(await h.qr(deskA, b1.tokens[0]));                                    // QR scanned again, nothing collected
  const [x, y] = await Promise.all([
    h.confirm(deskA, lb1.overview.lookupId, [...b1.ticketIds, ...b2.ticketIds]),
    h.confirm(deskB, lb2.overview.lookupId, [...b1.ticketIds, ...b2.ticketIds]),
  ]);
  assert.equal([x, y].filter((r) => r.ok).length, 1, 'one desk wins');
  await m.handover.lookupByQr(deskA, { token: 'not-a-festival-ticket', requestId: crypto.randomUUID() }); // invalid
  return { deskA, deskB, ana, bo };
}

test('the printable report holds every matching record (all pages), newest first, with totals that match the dashboard', { skip }, async () => {
  const { deskA } = await busyDay();
  const owner = (await m.query<{ id: string; name: string }>("SELECT id, name FROM users WHERE role='owner' LIMIT 1"))[0];
  const all = await m.log.printReport(params(), viewer(owner));
  const page1 = await m.log.listEvents(params({ pageSize: '3' }));
  assert.ok(page1.pages > 1, 'more than one page on screen');
  assert.equal(all.rows.length, page1.total, 'all pages are printed, not only the page on screen');
  assert.deepEqual(all.rows.slice(0, 3).map((r) => r.id), page1.rows.map((r) => r.id), 'same order as the dashboard');

  const s = all.summary;
  const dash = await m.log.handoverSummary();
  assert.equal(s.records, all.rows.length);
  assert.equal(s.handoverTransactions, dash.handoverTransactions);
  assert.equal(s.ticketsHandedOver, dash.ticketsHandedOver);
  assert.equal(s.dailyHandedOver, dash.dailyHandedOver);
  assert.equal(s.seasonHandedOver, dash.seasonHandedOver);
  assert.equal(s.partialHandovers, dash.partialHandovers);
  assert.equal(s.completeHandovers, dash.completeHandovers);
  assert.equal(s.repeatLookups, dash.repeatLookups);
  assert.equal(s.alreadyCollectedScans, dash.repeatScans);
  assert.equal(s.concurrentConflicts, dash.concurrentConflicts);
  assert.equal(s.qrScans, dash.qrScans);
  // Repeat scans are never handovers: transactions = HANDOVER_SUCCESS rows = physical_handovers rows.
  const physical = Number((await m.query<{ n: number }>('SELECT count(*)::int n FROM physical_handovers'))[0].n);
  assert.equal(s.handoverTransactions, physical);
  assert.ok(s.repeatLookups >= 1 && s.alreadyCollectedScans >= 1, 'repeat scans are present but not counted as handovers');

  // A handover row carries its tickets (programme, zone, type) and the collection recorded at that moment.
  const complete = all.rows.find((r) => r.outcome.startsWith('Handover: complete'))!;
  assert.ok(complete.items.length > 0 && complete.handoverReference && complete.staffName && complete.collection);
  assert.equal(all.generatedBy, owner.name);
  assert.match(all.filters, /none \(all records\)/);
  assert.ok(deskA);
});

test('the report respects the applied filters: staff, customer, programme, outcome category, My Handovers and dates', { skip }, async () => {
  const { deskA, deskB, ana } = await busyDay();
  const byStaff = await m.log.printReport(params({ staff: 'Desk Beta' }), viewer(deskA));
  assert.ok(byStaff.rows.length > 0 && byStaff.rows.every((r) => r.staffName === 'Desk Beta'));
  const mine = await m.log.printReport(params({ mine: '1' }), viewer(deskA));
  assert.ok(mine.mine && mine.rows.length > 0 && mine.rows.every((r) => r.staffId === deskA.id), 'My Handovers = the viewer only');
  const customer = await m.log.printReport(params({ customer: ana.name }), viewer(deskB));
  assert.ok(customer.rows.every((r) => r.customerName === ana.name));
  const handovers = await m.log.printReport(params({ category: 'HANDOVER' }), viewer(deskB));
  assert.ok(handovers.rows.every((r) => r.eventType.startsWith('HANDOVER_')));
  assert.equal(handovers.summary.records, (await m.log.listEvents(params({ category: 'HANDOVER' }))).total);
  const programme = await m.log.printReport(params({ programme: 'Print Play Two' }), viewer(deskB));
  assert.ok(programme.rows.length > 0 && programme.rows.every((r) => r.programmes.includes('Print Play Two')));
  const success = await m.log.printReport(params({ category: 'HANDOVER', status: 'SUCCESS' }), viewer(deskB));
  assert.equal(success.summary.handoverTransactions, success.rows.length);
  assert.equal(success.summary.ticketsHandedOver, success.rows.reduce((n, r) => n + r.items.length, 0));
  // Every filtered report's totals equal the same filter on the dashboard list.
  const filters: Record<string, string>[] = [{ staff: 'Desk Alpha' }, { method: 'QR' }, { status: 'BLOCKED' }, { q: 'Bodhi' }];
  for (const q of filters) {
    const report = await m.log.printReport(params(q), viewer(deskB));
    assert.equal(report.rows.length, (await m.log.listEvents(params(q))).total, JSON.stringify(q));
    assert.match(report.filters, new RegExp(Object.keys(q)[0]));
  }
  const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const none = await m.log.printReport(params({ scanFrom: tomorrow }), viewer(deskB));
  assert.equal(none.rows.length, 0, 'a date range with no activity gives an empty report');
});

test('an empty log prints an empty report with zero totals', { skip }, async () => {
  await h.enable();
  const desk = await h.staffUser('scanner', 'Quiet Desk');
  const report = await m.log.printReport(params({ category: 'HANDOVER' }), viewer(desk));
  assert.equal(report.rows.length, 0);
  assert.deepEqual(Object.values(report.summary).filter((v) => v !== 0), []);
});

test('a report larger than the print limit is refused with a clear request to narrow it (never silently cut short)', { skip }, async () => {
  const owner = await h.enable();
  const desk = await h.staffUser('scanner', 'Busy Desk');
  // Synthetic invalid-scan records on the local test database (the fastest way to reach the limit).
  const synthetic = (n: number) => m.query(`INSERT INTO scan_handover_events(event_type, status, method, staff_id, staff_name, reason)
    SELECT 'QR_SCAN_INVALID', 'FAILED', 'QR', $1, 'Busy Desk', 'synthetic' FROM generate_series(1, $2::int)`, [desk.id, n]);
  await synthetic(m.log.MAX_PRINT_ROWS);
  // Exactly at the limit: every record is printed (a long, multipage report).
  const exact = await m.log.printReport(params({ status: 'FAILED' }), viewer(owner));
  assert.equal(exact.rows.length, m.log.MAX_PRINT_ROWS);
  assert.equal(exact.summary.failed, m.log.MAX_PRINT_ROWS);
  // One more: refused with a clear request to narrow the filters, nothing printed.
  await synthetic(1);
  await assert.rejects(m.log.printReport(params({ status: 'FAILED' }), viewer(owner)), (e: { status?: number; message?: string }) =>
    e.status === 413 && /Narrow the filters/.test(e.message ?? ''));
  // A narrower filter (today's records of another type) still prints.
  assert.equal((await m.log.printReport(params({ status: 'SUCCESS' }), viewer(owner))).rows.length, 0);
});

test('printing is read-only: logs, handovers, settings, sales and inventory are identical before and after', { skip }, async () => {
  const { deskA } = await busyDay();
  const beforeLog = await logState();
  const beforeSales = await salesSnapshot(m.query);
  const filters: Record<string, string>[] = [{}, { mine: '1' }, { category: 'HANDOVER' }, { staff: 'Desk Beta' }];
  for (const q of filters) await m.log.printReport(params(q), viewer(deskA));
  assert.deepEqual(await logState(), beforeLog, 'no log, handover or setting record created or changed');
  assert.deepEqual(await salesSnapshot(m.query), beforeSales, 'sales, inventory, payments untouched');
});

test('printing while other desks hand over: no interference, every handover commits once, the next report includes them', { skip }, async () => {
  await h.enable();
  const show = await makeShow({ title: 'Busy Night', allocation: 60 });
  const desks = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => h.staffUser('scanner', `Desk ${n}`)));
  const people: Awaited<ReturnType<typeof h.buy>>[] = [];
  for (let i = 0; i < 6; i += 1) {
    const c = await h.customer(`Guest ${i}`);
    people.push(await h.buy(c, show.productId, 2));
  }
  const lookups = await Promise.all(people.map((p, i) => h.qr(desks[i], p.tokens[0]).then(h.found)));
  const results = await Promise.all([
    ...lookups.map((l, i) => h.confirm(desks[i], l.overview.lookupId, people[i].ticketIds)),
    ...[0, 1, 2, 3].map(() => m.log.printReport(params(), viewer(desks[0]))),
  ]);
  const confirms = results.slice(0, 6) as Awaited<ReturnType<typeof h.confirm>>[];
  assert.ok(confirms.every((r) => r.ok), 'every handover committed');
  const report = await m.log.printReport(params({ category: 'HANDOVER' }), viewer(desks[0]));
  assert.equal(report.summary.handoverTransactions, 6);
  assert.equal(report.summary.ticketsHandedOver, 12);
  assert.equal(Number((await m.query<{ n: number }>('SELECT count(*)::int n FROM physical_handover_items'))[0].n), 12, 'no duplicates');
});
