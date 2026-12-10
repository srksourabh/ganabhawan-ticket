/**
 * The final physical-ticket workflow: Customer QR → staff scans → staff verifies purchased tickets
 * → physical tickets handed over. Scenarios A–F of the requirement, the separate scan and
 * collection statuses, the central log's outcome labels and totals, and proof that scanning and
 * handover never change sales, inventory, payments or admissions. Real code, local database.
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

/** A customer with 5 daily tickets (2 + 3 across two programmes). */
async function fiveTicketCustomer() {
  const one = await makeShow({ title: 'Play One', allocation: 40 });
  const two = await makeShow({ title: 'Play Two', allocation: 40, startsInMinutes: 3 * 24 * 60 });
  const c = await h.customer('Customer Five');
  const a = await h.buy(c, one.productId, 2);
  const b = await h.buy(c, two.productId, 3);
  return { one, two, c, a, b, all: [...a.ticketIds, ...b.ticketIds] };
}

const handoverRows = async () => Number((await m.query<{ n: number }>('SELECT count(*)::int n FROM physical_handover_items'))[0].n);
const lastEvent = async (type: string) => (await m.query<{ detail: Record<string, unknown>; event_type: string }>(
  'SELECT event_type, detail FROM scan_handover_events WHERE event_type=$1 ORDER BY seq DESC LIMIT 1', [type]))[0];

test('A + B: first scan says "QR successfully scanned", a repeat says "previously scanned"; neither collects anything', { skip }, async () => {
  await h.enable();
  const staffA = await h.staffUser('scanner', 'Staff A');
  const staffB = await h.staffUser('scanner', 'Staff B');
  const { a, all } = await fiveTicketCustomer();

  const first = h.found(await h.qr(staffA, a.tokens[0]));
  assert.equal(first.overview.scanned?.previousScans, 0, 'scenario A: first scan of this QR');
  assert.equal(first.overview.scanned?.lastScan, null);
  assert.equal(first.overview.state, 'NONE_COLLECTED', 'Physical Tickets Not Yet Handed Over');
  assert.deepEqual(first.overview.totals.eligible, 5);
  assert.deepEqual(h.available(first.overview).sort(), [...all].sort(), 'every eligible ticket listed and selectable');
  assert.equal(first.overview.daily.length, 2, 'grouped by programme');
  assert.equal((await lastEvent('QR_SCAN_SUCCESS')).detail.qrScan, 'FIRST');
  assert.equal(await handoverRows(), 0, 'scanning never marks a ticket handed over');

  const again = h.found(await h.qr(staffB, a.tokens[0]));
  assert.equal(again.overview.scanned?.previousScans, 1, 'scenario B: this QR was scanned before');
  assert.equal(again.overview.scanned?.lastScan?.staffName, 'Staff A');
  assert.equal(again.alreadyScanned, false, 'nothing was handed over, so this is not "already handed over"');
  assert.equal(again.overview.state, 'NONE_COLLECTED');
  assert.equal(h.available(again.overview).length, 5, 'a previous scan never blocks collection');
  assert.equal((await lastEvent('QR_SCAN_SUCCESS')).detail.qrScan, 'REPEAT');
  assert.equal(await handoverRows(), 0);

  // A different QR of the same customer is a first scan of THAT code.
  const other = h.found(await h.qr(staffA, a.tokens[1]));
  assert.equal(other.overview.scanned?.previousScans, 0);
  // …and a repeat scan's lookup can be used to hand over.
  const done = await h.confirm(staffB, again.overview.lookupId, [all[0]]);
  assert.equal(done.ok, true);
});

test('C → D → E: partial handover, then complete, then scanning again shows "Already handed over" and records nothing new', { skip }, async () => {
  await h.enable();
  const staffA = await h.staffUser('scanner', 'Staff A');
  const staffB = await h.staffUser('scanner', 'Staff B');
  const { a, all } = await fiveTicketCustomer();

  // C. Hand over three of five.
  const l1 = h.found(await h.qr(staffA, a.tokens[0]));
  const partial = await h.confirm(staffA, l1.overview.lookupId, all.slice(0, 3));
  assert.equal(partial.ok, true);
  if (!partial.ok) return;
  assert.equal(partial.overview.state, 'PARTIAL');
  assert.deepEqual([partial.overview.totals.eligible, partial.overview.totals.handedOver, partial.overview.totals.remaining], [5, 3, 2]);
  assert.equal((await lastEvent('HANDOVER_SUCCESS')).detail.collection, 'PARTIAL');

  const l2 = h.found(await h.qr(staffB, a.tokens[1]));
  assert.equal(l2.overview.state, 'PARTIAL', 'Physical Tickets Partially Handed Over');
  assert.deepEqual([l2.overview.totals.eligible, l2.overview.totals.handedOver, l2.overview.totals.remaining], [5, 3, 2]);
  const done = h.units(l2.overview).filter((u) => u.status === 'HANDED_OVER');
  assert.equal(done.length, 3);
  for (const u of done) {
    assert.equal(u.handover?.staffName, 'Staff A', 'previous handover staff shown');
    assert.equal(u.handover?.reference, partial.handover.reference);
    assert.ok(u.handover?.at, 'previous handover time shown');
  }
  assert.deepEqual(h.available(l2.overview).sort(), all.slice(3).sort(), 'only the two remaining are selectable');
  // Selecting an already-collected ticket again is refused; nothing is recorded.
  const before = await handoverRows();
  const again = await h.confirm(staffB, l2.overview.lookupId, [all[0], all[3]]);
  assert.equal(again.ok, false);
  if (!again.ok) {
    assert.equal(again.code, 'ALREADY_HANDED_OVER');
    assert.equal(again.conflict, 'ALREADY_COLLECTED', 'collected before this lookup: a stale selection, not a race');
  }
  assert.equal(await handoverRows(), before, 'all-or-nothing: ticket 4 was NOT silently handed over');

  // D. Hand over the rest.
  const complete = await h.confirm(staffB, l2.overview.lookupId, all.slice(3));
  assert.equal(complete.ok, true);
  if (!complete.ok) return;
  assert.equal(complete.overview.state, 'ALL_COLLECTED');
  assert.deepEqual([complete.overview.totals.eligible, complete.overview.totals.handedOver, complete.overview.totals.remaining], [5, 5, 0]);
  assert.equal(complete.handover.staffName, 'Staff B');
  assert.match(complete.handover.reference, /^PH-[0-9A-F]{10}$/);
  assert.equal((await lastEvent('HANDOVER_SUCCESS')).detail.collection, 'ALL_COLLECTED');

  // E. Scan after everything was collected.
  const handovers = Number((await m.query<{ n: number }>('SELECT count(*)::int n FROM physical_handovers'))[0].n);
  const l3 = h.found(await h.qr(staffA, a.tokens[0]));
  assert.equal(l3.alreadyScanned, true);
  assert.equal(l3.overview.state, 'ALL_COLLECTED', 'Already Handed Over: all physical tickets have already been collected');
  assert.equal(h.available(l3.overview).length, 0, 'nothing selectable: the confirm button is disabled');
  assert.equal(l3.overview.history.handovers.length, 2, 'previous handovers listed');
  const blocked = await h.confirm(staffA, l3.overview.lookupId, all.slice(0, 1));
  assert.equal(blocked.ok, false);
  assert.equal(Number((await m.query<{ n: number }>('SELECT count(*)::int n FROM physical_handovers'))[0].n), handovers, 'no new handover record');
  assert.equal((await lastEvent('QR_SCAN_DUPLICATE')).event_type, 'QR_SCAN_DUPLICATE', 'the repeated scan is still logged');
});

test('F: tickets bought after an earlier collection are collectable from an old QR; earlier ones stay collected', { skip }, async () => {
  await h.enable();
  const desk = await h.staffUser('scanner', 'Desk');
  const { one, a, all, c } = await fiveTicketCustomer();
  const l1 = h.found(await h.qr(desk, a.tokens[0]));
  assert.equal((await h.confirm(desk, l1.overview.lookupId, all)).ok, true);

  const more = await h.buy(c, one.productId, 2);
  const l2 = h.found(await h.qr(desk, a.tokens[0]));
  assert.equal(l2.overview.state, 'PARTIAL', 'not locked because an earlier collection was completed');
  assert.deepEqual([l2.overview.totals.eligible, l2.overview.totals.handedOver, l2.overview.totals.remaining], [7, 5, 2]);
  assert.deepEqual(h.available(l2.overview).sort(), [...more.ticketIds].sort());
  const r = await h.confirm(desk, l2.overview.lookupId, more.ticketIds);
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.overview.state, 'ALL_COLLECTED');
});

test('All Together pass: one physical item, collected once, independent of daily tickets, shows its programmes', { skip }, async () => {
  await h.enable();
  const desk = await h.staffUser('scanner', 'Desk');
  const p1 = await makeShow({ title: 'Season One', allocation: 30 });
  const p2 = await makeShow({ title: 'Season Two', allocation: 30, startsInMinutes: 4 * 24 * 60 });
  const season = await makeSeason([p1, p2]);
  const c = await h.customer('Pass Holder');
  const pass = await h.buy(c, season.productId, 1);
  const daily = await h.buy(c, p1.productId, 1);

  const l = h.found(await h.qr(desk, pass.tokens[0]));
  assert.equal(l.overview.season.length, 1);
  assert.equal(l.overview.season[0].units.length, 1, 'one pass = one collection item');
  assert.equal(l.overview.season[0].programmes.length, 2, 'covered programmes listed');
  assert.equal(l.overview.daily[0].units.length, 1, 'daily ticket listed separately');
  assert.equal((await h.confirm(desk, l.overview.lookupId, pass.ticketIds)).ok, true);
  const second = await h.confirm(desk, l.overview.lookupId, pass.ticketIds);
  assert.equal(second.ok, false, 'a pass is handed over only once');
  const after = h.found(await h.qr(desk, daily.tokens[0]));
  assert.equal(after.overview.state, 'PARTIAL');
  assert.deepEqual(h.available(after.overview), daily.ticketIds, 'the daily ticket is unaffected by the pass handover');
});

test('scanner switched OFF while a lookup is open: confirm and refresh are refused by the server; logs stay readable', { skip }, async () => {
  const owner = await h.enable();
  const desk = await h.staffUser('scanner', 'Desk');
  const { a, all } = await fiveTicketCustomer();
  const l = h.found(await h.qr(desk, a.tokens[0]));
  await m.settings.setHandoverEnabled(owner, { enabled: false, reason: 'closing the desk' });
  await assert.rejects(h.confirm(desk, l.overview.lookupId, all.slice(0, 1)), (e: { status?: number; code?: string }) => e.status === 423 && e.code === 'HANDOVER_DISABLED');
  await assert.rejects(m.handover.refreshOverview(desk, l.overview.lookupId), (e: { status?: number }) => e.status === 423);
  await assert.rejects(h.qr(desk, a.tokens[0]), (e: { status?: number }) => e.status === 423);
  await assert.rejects(h.byEmail(desk, (await m.query<{ contact: string }>('SELECT contact FROM users WHERE id=(SELECT user_id FROM bookings LIMIT 1)'))[0].contact),
    (e: { status?: number }) => e.status === 423);
  assert.equal(await handoverRows(), 0);
  const page = await m.log.listEvents({ page: 1, pageSize: 50 });
  assert.ok(page.total >= 2, 'history readable while the scanner is off');
});

test('central log: every staff member\'s activity, told apart, with collection status; totals and CSV agree with the records', { skip }, async () => {
  await h.enable();
  const staffA = await h.staffUser('scanner', 'Staff A');
  const staffB = await h.staffUser('scanner', 'Staff B');
  const staffC = await h.staffUser('supervisor', 'Staff C');
  const { a, all, c } = await fiveTicketCustomer();

  const l1 = h.found(await h.qr(staffA, a.tokens[0]));                       // first scan
  const l2 = h.found(await h.qr(staffB, a.tokens[0]));                       // repeat scan
  await h.confirm(staffA, l1.overview.lookupId, all.slice(0, 2));            // partial
  await h.confirm(staffB, l2.overview.lookupId, all.slice(1, 3));            // concurrent conflict (ticket 2 taken after B's lookup)
  const l3 = h.found(await h.byEmail(staffC, c.contact));                    // email lookup
  await h.confirm(staffC, l3.overview.lookupId, all.slice(2), { verification: { kind: 'CONFIRMATION_SHOWN' } }); // complete
  await h.qr(staffA, a.tokens[0]);                                           // scan after completion
  await h.qr(staffA, 'not-a-real-ticket-code');                              // invalid

  const page = await m.log.listEvents({ page: 1, pageSize: 100 });
  const outcomes = page.rows.map((r) => r.outcome);
  for (const expected of ['QR scanned (first time)', 'QR scanned again (previously scanned)', 'Handover: partial (3 remaining)',
    'Concurrent handover conflict (blocked)', 'Email lookup', 'Handover: complete (all tickets collected)',
    'QR scanned: this ticket was already handed over', 'Invalid or cancelled QR']) {
    assert.ok(outcomes.includes(expected), `log shows "${expected}" (got ${JSON.stringify(outcomes)})`);
  }
  assert.deepEqual(new Set(page.rows.map((r) => r.staffName).filter((n) => n?.startsWith('Staff'))), new Set(['Staff A', 'Staff B', 'Staff C']),
    'the central log is not limited to the viewer');
  const completeRow = page.rows.find((r) => r.outcome.startsWith('Handover: complete'))!;
  assert.deepEqual(completeRow.collection, { state: 'ALL_COLLECTED', eligible: 5, handedOver: 5, remaining: 0 });
  assert.ok(page.rows.every((r) => !JSON.stringify(r).includes(a.tokens[0])), 'raw QR tokens never appear in the log');

  const summary = await m.log.handoverSummary();
  const items = Number((await m.query<{ n: number }>('SELECT count(*)::int n FROM physical_handover_items'))[0].n);
  assert.equal(summary.ticketsHandedOver, items, 'dashboard total = handover records');
  assert.equal(summary.ticketsHandedOver, 5, 'repeated scans never add handed-over tickets');
  assert.equal(summary.partialHandovers, 1);
  assert.equal(summary.completeHandovers, 1);
  assert.equal(summary.concurrentConflicts, 1);
  assert.equal(summary.repeatLookups, 1);
  // The scanner's dashboard ("mine" off) and the admin view read the same function; one staff member's own view is a subset.
  const mineA = await m.log.handoverSummary(staffA.id, true);
  assert.equal(mineA.ticketsHandedOver, 2);

  const csv = await m.log.exportCsv({}, 'events', { id: staffC.id, name: 'Staff C' });
  assert.match(csv, /Outcome,Collection status,Eligible tickets,Handed over,Remaining/);
  assert.match(csv, /Handover: complete \(all tickets collected\),All handed over,5,5,0/);
  const itemsCsv = await m.log.exportCsv({}, 'items', { id: staffC.id, name: 'Staff C' });
  assert.equal(itemsCsv.split('\n').filter((l) => /^PH-/.test(l)).length, 5, 'one CSV row per handed-over ticket');
});

test('scanning and handover change only handover and log records: sales, inventory, payments and admissions are untouched', { skip }, async () => {
  await h.enable();
  const desk = await h.staffUser('scanner', 'Desk');
  const { a, all, c } = await fiveTicketCustomer();
  const before = await m.query<{ n: number }>('SELECT count(*)::int n FROM scan_handover_events');
  const snapshot = await salesSnapshot(m.query);

  const l = h.found(await h.qr(desk, a.tokens[0]));
  await h.qr(desk, a.tokens[0]);
  await h.confirm(desk, l.overview.lookupId, all.slice(0, 2));
  await h.confirm(desk, l.overview.lookupId, all.slice(0, 2));               // blocked duplicate
  const e = h.found(await h.byEmail(desk, c.contact));
  await h.confirm(desk, e.overview.lookupId, all.slice(2), { verification: { kind: 'CONFIRMATION_SHOWN' } });
  await h.qr(desk, 'fabricated');

  assert.deepEqual(await salesSnapshot(m.query), snapshot, 'allocation, sold, held, bookings, amounts, payments, refunds, credentials, admissions unchanged');
  const added = Number((await m.query<{ n: number }>('SELECT count(*)::int n FROM scan_handover_events'))[0].n) - Number(before[0].n);
  assert.equal(added, 7, 'one log event per scan, lookup and handover attempt');
  assert.equal(await handoverRows(), 5);
});
