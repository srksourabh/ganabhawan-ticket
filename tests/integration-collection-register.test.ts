/**
 * Physical Ticket Collection Register: permanent line numbers (oldest first, never renumbered or
 * reused, append-only, safe under concurrent prints), collection marks only from committed
 * handovers (full / partial / none), the 5 → 5/5 → +3 subsequent purchase, A–Z grouping by
 * customer (case, accent and Bengali aware), filters, excluded lines counted not hidden, an
 * over-large register refused, and printing writing nothing but new numbers.
 * Real purchases and handovers on the local loopback database; every person is synthetic.
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DB_AVAILABLE, makeSeason, makeShow, resetDatabase, useLiveStagingEnv } from './helpers/fixtures';
import { fake, helpers, loadModules, salesSnapshot, type Modules } from './helpers/handover-fixtures';

const skip = !DB_AVAILABLE;
let m: Modules;
let h: ReturnType<typeof helpers>;
let reg: typeof import('../src/lib/collection-register');

before(async () => {
  if (skip) return;
  m = await loadModules();
  h = helpers(m);
  reg = await import('../src/lib/collection-register');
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

const print = (q: Record<string, string> = {}) => reg.collectionRegister(reg.parseRegisterFilters(new URLSearchParams(q)), { actorId: null });
const numbers = async () => new Map((await m.query<{ reference: string; seq: string }>(
  'SELECT b.reference, n.seq FROM collection_register_numbers n JOIN bookings b ON b.id=n.booking_id')).map((r) => [r.reference, Number(r.seq)]));

test('5 bought, 5 collected, then 3 more: 8 / 5 / 3, a new number, the old line unchanged', { skip }, async () => {
  const desk = await h.staffUser('scanner', 'Desk Register');
  await h.enable();
  const show = await makeShow({ title: 'Register Play', allocation: 40 });
  const ana = await h.customer('Ananya Register');
  const first = await h.buy(ana, show.productId, 5);

  let r = await print();
  assert.equal(r.lines.length, 1);
  assert.deepEqual([r.lines[0].quantity, r.lines[0].collected, r.lines[0].remaining, r.lines[0].collection], [5, 0, 5, 'NONE']);
  const firstSeq = r.lines[0].seq;

  // Partial: 3 of 5.
  const look = h.found(await h.qr(desk, first.tokens[0]));
  await h.confirm(desk, look.overview.lookupId, first.ticketIds.slice(0, 3));
  r = await print();
  assert.deepEqual([r.lines[0].collected, r.lines[0].remaining, r.lines[0].collection], [3, 2, 'PARTIAL']);
  assert.equal(r.totals.partial, 1);

  // All 5.
  const again = h.found(await h.qr(desk, first.tokens[0]));
  await h.confirm(desk, again.overview.lookupId, first.ticketIds.slice(3));
  r = await print();
  assert.deepEqual([r.lines[0].collected, r.lines[0].remaining, r.lines[0].collection], [5, 0, 'FULL']);

  // Three more later: a second line with the next number; the first line keeps its number and mark.
  const second = await h.buy(ana, show.productId, 3);
  r = await print();
  assert.equal(r.lines.length, 2);
  const [a, b] = r.lines;
  assert.equal(a.seq, firstSeq);
  assert.deepEqual([a.bookingReference, a.collection, a.collected, a.remaining], [first.reference, 'FULL', 5, 0]);
  assert.deepEqual([b.bookingReference, b.collection, b.collected, b.remaining], [second.reference, 'NONE', 0, 3]);
  assert.ok(b.seq > a.seq);
  assert.deepEqual(a.personSeqs, [a.seq, b.seq]);
  assert.deepEqual(b.personSeqs, [a.seq, b.seq]);
  assert.deepEqual([r.totals.quantity, r.totals.eligible, r.totals.collected, r.totals.remaining], [8, 8, 5, 3]);
  assert.deepEqual([r.totals.full, r.totals.partial, r.totals.none, r.totals.customers], [1, 0, 1, 1]);
  // Historical amounts: what was paid at the time.
  assert.equal(a.paid, 5 * show.price);
  assert.equal(a.unitPrice, show.price);
});

test('numbers: oldest booking first, permanent across prints, never reused, append-only', { skip }, async () => {
  const show = await makeShow({ title: 'Numbering Play', allocation: 40 });
  const people = [await h.customer('Zara Number'), await h.customer('Amit Number'), await h.customer('Moni Number')];
  const refs: string[] = [];
  for (const p of people) refs.push((await h.buy(p, show.productId, 1)).reference);
  await print();
  const before = await numbers();
  assert.deepEqual(refs.map((x) => before.get(x)), [...refs.map((x) => before.get(x))].sort((x, y) => x! - y!), 'oldest first');
  // A–Z on paper, numbers still in booking order.
  const r = await print();
  assert.deepEqual(r.lines.map((l) => l.name), ['Amit Number', 'Moni Number', 'Zara Number']);
  // Reprint and a new booking: earlier numbers do not move.
  const late = await h.buy(await h.customer('Bina Number'), show.productId, 1);
  await print();
  const after = await numbers();
  for (const [ref, seq] of before) assert.equal(after.get(ref), seq);
  assert.ok(after.get(late.reference)! > Math.max(...before.values()));
  // Append-only, enforced by the database.
  await assert.rejects(m.query('UPDATE collection_register_numbers SET seq=seq+100'), /append-only/);
  await assert.rejects(m.query('DELETE FROM collection_register_numbers'), /append-only/);
  assert.equal((await numbers()).size, 4);
});

test('a first backfill numbers lines exactly as the Booking Sheet rows (1, 2, 3 … in its order)', { skip }, async () => {
  const show = await makeShow({ title: 'Sheet Play', allocation: 40 });
  const season = await makeSeason([show]);
  for (const [name, product, qty] of [['Rupa Sheet', show.productId, 2], ['Abir Sheet', season.productId, 1], ['Mita Sheet', show.productId, 3], ['Abir Sheet 2', show.productId, 1]] as const) {
    await h.buy(await h.customer(name), product, qty);
  }
  await print();
  const { bookingSheet } = await import('../src/lib/booking-sheet');
  const sheet = (await bookingSheet()).rows.map((r) => r.reference);
  const map = await numbers();
  assert.deepEqual(sheet.map((ref) => map.get(ref)), sheet.map((_, i) => i + 1));
});

test('concurrent prints never duplicate, skip or reassign a number', { skip }, async () => {
  const show = await makeShow({ title: 'Concurrency Play', allocation: 40 });
  for (let i = 0; i < 12; i += 1) await h.buy(await h.customer(`Person ${i}`), show.productId, 1);
  const results = await Promise.all(Array.from({ length: 10 }, () => print()));
  const map = await numbers();
  assert.equal(map.size, 12);
  assert.equal(new Set(map.values()).size, 12, 'unique');
  for (const r of results) {
    assert.equal(r.lines.length, 12);
    for (const l of r.lines) assert.equal(l.seq, map.get(l.bookingReference));
  }
  assert.equal(results.reduce((n, r) => n + r.numbersAssigned, 0), 12, 'each booking numbered exactly once');
});

test('A–Z by customer: case, accents and Bengali; one block per customer account', { skip }, async () => {
  const show = await makeShow({ title: 'Sort Play', allocation: 40 });
  const names = ['zoya Khan', 'Ábhik Dutta', 'অমিত দাস', 'arjun Roy', 'Bina Pal', 'abhik Dutta'];
  const people = [];
  for (const n of names) people.push(await h.customer(n));
  for (const p of people) await h.buy(p, show.productId, 1);
  await h.buy(people[0], show.productId, 2); // zoya again, later
  const r = await print();
  const order = r.lines.map((l) => l.name);
  assert.deepEqual(order.slice(0, 2).map((x) => x.toLowerCase()).sort(), ['abhik dutta', 'ábhik dutta'], 'case/accent-insensitive equals sort together');
  assert.deepEqual(order.slice(2), ['arjun Roy', 'Bina Pal', 'zoya Khan', 'zoya Khan', 'অমিত দাস']);
  const zoya = r.lines.filter((l) => l.name === 'zoya Khan');
  assert.ok(zoya[0].seq < zoya[1].seq, 'within a customer: by number');
  assert.deepEqual(zoya[0].personSeqs, zoya.map((l) => l.seq));
  // Stable: same order every time.
  assert.deepEqual((await print()).lines.map((l) => l.seq), r.lines.map((l) => l.seq));
});

test('filters (customer, dates, programme, zone, type, status) and their printed description', { skip }, async () => {
  const desk = await h.staffUser('scanner', 'Desk Filter');
  await h.enable();
  const one = await makeShow({ title: 'Filter One', allocation: 40 });
  const two = await makeShow({ title: 'Filter Two', allocation: 40, startsInMinutes: 3 * 24 * 60 });
  const season = await makeSeason([one, two]);
  const ana = await h.customer('Ananya Filter');
  const bo = await h.customer('Bo Filter');
  const a1 = await h.buy(ana, one.productId, 2);
  await h.buy(bo, two.productId, 1);
  await h.buy(bo, season.productId, 1);
  const l = h.found(await h.qr(desk, a1.tokens[0]));
  await h.confirm(desk, l.overview.lookupId, [a1.ticketIds[0]]);

  assert.equal((await print()).lines.length, 3);
  assert.deepEqual((await print({ customer: 'ananya' })).lines.map((x) => x.bookingReference), [a1.reference]);
  assert.equal((await print({ programme: one.showId })).lines.length, 2, 'Filter One daily + All Together pass');
  assert.equal((await print({ type: 'SEASON' })).lines[0].type, 'All Together');
  assert.deepEqual((await print({ status: 'PARTIAL' })).lines.map((x) => x.bookingReference), [a1.reference]);
  assert.equal((await print({ status: 'NONE' })).lines.length, 2);
  assert.equal((await print({ zone: 'Premier' })).lines.length, 3);
  assert.equal((await print({ zone: 'Balcony' })).lines.length, 0);
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  assert.equal((await print({ from: today, to: today })).lines.length, 3);
  assert.equal((await print({ to: '2020-01-01' })).lines.length, 0);
  const described = await print({ customer: 'ananya', programme: one.showId, type: 'DAILY', status: 'PARTIAL' });
  assert.deepEqual(described.filters.map((f) => f.label), ['Customer', 'Programme', 'Type', 'Collection']);
  assert.equal(described.filters[1].value, 'Filter One');
  const bads: Record<string, string>[] = [{ from: '2026-13-40' }, { from: '2026-12-10', to: '2026-12-01' }, { zone: 'Gallery' }, { type: 'VIP' }, { status: 'ALL' }, { programme: 'x' }];
  for (const bad of bads) {
    assert.throws(() => reg.parseRegisterFilters(new URLSearchParams(bad)), /Invalid|after/);
  }
});

test('lines with nothing collectable are counted as excluded, never silently dropped; numbers are kept', { skip }, async () => {
  const show = await makeShow({ title: 'Excluded Play', allocation: 40 });
  const ok = await h.buy(await h.customer('Kept Person'), show.productId, 1);
  const later = await h.buy(await h.customer('Later Cancelled'), show.productId, 1);
  const never = await h.buy(await h.customer('Cancelled Before Numbering'), show.productId, 1);
  await m.query("UPDATE bookings SET status='CANCELLED' WHERE id=$1", [never.bookingId]);
  await print(); // numbers ok + later; never (not confirmed) gets none, like the Booking Sheet
  const assigned = await numbers();
  assert.deepEqual([assigned.has(ok.reference), assigned.has(later.reference), assigned.has(never.reference)], [true, true, false]);
  await m.query("UPDATE bookings SET status='CANCELLED' WHERE id=$1", [later.bookingId]);
  const r = await print();
  assert.deepEqual(r.lines.map((l) => l.bookingReference), [ok.reference]);
  assert.equal(r.excluded.lines, 1, 'the numbered, later-cancelled line is counted, not hidden');
  assert.equal(Object.values(r.excluded.byReason).reduce((x, y) => x + y, 0), 1);
  assert.equal((await numbers()).get(later.reference), assigned.get(later.reference), 'its number is kept, never reused');
});

test('printing writes nothing but new numbers: sales, tickets, payments and handovers unchanged', { skip }, async () => {
  const desk = await h.staffUser('scanner', 'Desk Snapshot');
  await h.enable();
  const show = await makeShow({ title: 'Snapshot Play', allocation: 40 });
  const b = await h.buy(await h.customer('Snapshot Person'), show.productId, 2);
  const l = h.found(await h.qr(desk, b.tokens[0]));
  await h.confirm(desk, l.overview.lookupId, [b.ticketIds[0]]);
  const sales = await salesSnapshot(m.query);
  const handovers = await m.query('SELECT * FROM physical_handover_items ORDER BY ticket_id');
  const events = await m.query('SELECT * FROM scan_handover_events ORDER BY seq');
  await print(); await print({ status: 'PARTIAL' });
  assert.deepEqual(await salesSnapshot(m.query), sales);
  assert.deepEqual(await m.query('SELECT * FROM physical_handover_items ORDER BY ticket_id'), handovers);
  assert.deepEqual(await m.query('SELECT * FROM scan_handover_events ORDER BY seq'), events);
});

test('an over-large register is refused with a reason, never cut short', { skip }, async () => {
  const show = await makeShow({ title: 'Large Play', allocation: 40 });
  for (let i = 0; i < 3; i += 1) await h.buy(await h.customer(`Large ${i}`), show.productId, 1);
  await assert.rejects(reg.collectionRegister({}, { actorId: null, maxLines: 2 }), (e: { status?: number; message?: string }) => e.status === 413 && /3 lines/.test(e.message ?? ''));
  assert.equal((await reg.collectionRegister({}, { actorId: null, maxLines: 3 })).lines.length, 3);
});

test('before migration 0016 is applied the register refuses clearly and nothing changes', { skip }, async () => {
  const show = await makeShow({ title: 'Not Ready Play', allocation: 40 });
  await h.buy(await h.customer('Not Ready'), show.productId, 1);
  await m.query('ALTER TABLE collection_register_numbers RENAME TO collection_register_numbers_hidden');
  try {
    await assert.rejects(print(), (e: { status?: number; code?: string }) => e.status === 503 && e.code === 'REGISTER_NOT_READY');
  } finally {
    await m.query('ALTER TABLE collection_register_numbers_hidden RENAME TO collection_register_numbers');
  }
  assert.equal((await numbers()).size, 0);
});

test('only admin staff may print the register (gate staff may not)', () => {
  return import('../src/lib/admin-policy').then(({ ADMIN_POLICY }) => {
    assert.deepEqual([...ADMIN_POLICY.collectionRegister].sort(), ['desk', 'finance', 'inventory', 'owner']);
    for (const gate of ['scanner', 'supervisor', 'customer']) assert.ok(!(ADMIN_POLICY.collectionRegister as readonly string[]).includes(gate));
  });
});

test('names sort case-insensitively with Latin before Bengali', () => {
  return import('../src/lib/collection-register').then(({ compareNames }) => {
    assert.deepEqual(['bina', 'অমিত', 'Amit', 'ábhik', 'zoya'].sort(compareNames), ['ábhik', 'Amit', 'bina', 'zoya', 'অমিত']);
  });
});
