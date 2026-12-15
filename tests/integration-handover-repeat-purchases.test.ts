/**
 * One QR finds everything a customer bought, and buying more after collecting never locks the
 * customer out. Collection is tracked per purchased ticket / pass (physical_handover_items), never
 * per customer, QR, booking, checkout or programme, so:
 *   - any valid QR of the customer (from any booking) lists every eligible purchase, grouped by
 *     programme, each with its own booking reference, zone and status;
 *   - tickets bought after an earlier (even complete) collection are collectable from old and new
 *     QR codes, while earlier ones keep their original handover, time, staff and reference;
 *   - historical log records are never rewritten by later purchases.
 * Real purchases (reserve → order → Razorpay stand-in → verification, and the cart checkout),
 * real lookups and handovers, local loopback database only.
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DB_AVAILABLE, checkoutSignature, makeSeason, makeShow, resetDatabase, useLiveStagingEnv } from './helpers/fixtures';
import { fake, helpers, loadModules, salesSnapshot, type Modules } from './helpers/handover-fixtures';
import type { CustomerOverview, HandoverUnit } from '../src/lib/handover';
import type { User } from '../src/lib/types';

const skip = !DB_AVAILABLE;
let m: Modules;
let h: ReturnType<typeof helpers>;
let checkout: typeof import('../src/lib/checkout');

before(async () => {
  if (skip) return;
  m = await loadModules();
  h = helpers(m);
  checkout = await import('../src/lib/checkout');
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

const DAY = 24 * 60;
const units = (o: CustomerOverview): HandoverUnit[] => [...o.daily, ...o.season].flatMap((g) => g.units);
const byTicket = (o: CustomerOverview) => new Map(units(o).map((u) => [u.ticketId, u]));
const totals = (o: CustomerOverview) => [o.totals.eligible, o.totals.handedOver, o.totals.remaining];

/** A second zone for an existing programme (the fixture show has Front Block / Premier only). */
async function zoneProduct(showId: string, zone: 'Superior' | 'Balcony', price = 40000) {
  const cap = (await m.query<{ id: string }>('INSERT INTO capacities(show_id,zone,ceiling) VALUES($1,$2,200) RETURNING id', [showId, zone]))[0];
  const pool = (await m.query<{ id: string }>("INSERT INTO pools(capacity_id,kind,allocation,row_start,row_end) VALUES($1,'DAILY',40,1,10) RETURNING id", [cap.id]))[0];
  const festival = (await m.query<{ id: string }>('SELECT id FROM festivals LIMIT 1'))[0];
  const product = (await m.query<{ id: string }>(
    `INSERT INTO products(festival_id,name,name_bn,category,kind,price,show_id) VALUES($1,$2,$2,$3,'DAILY',$4,$5) RETURNING id`,
    [festival.id, `${zone} daily`, zone, price, showId]))[0];
  await m.query('INSERT INTO product_coverage(product_id,show_id,pool_id) VALUES($1,$2,$3)', [product.id, showId, pool.id]);
  return product.id;
}

/** Five programmes on five different days. */
async function fiveProgrammes(prefix = 'Programme') {
  const shows = [];
  for (let i = 1; i <= 5; i += 1) shows.push(await makeShow({ title: `${prefix} ${i}`, allocation: 40, startsInMinutes: (i + 1) * DAY }));
  return shows;
}

/** A purchase left at "payment pending" (order created, not paid), and its completion later. */
async function pendingPurchase(customer: User, productId: string, quantity = 1) {
  const hold = (await m.commerce.reserve(customer, { productId, quantity, version: 1 }, randomUUID())) as { id: string; reference: string };
  const order = await m.payments.createPaymentOrder(customer, hold.id);
  return {
    bookingId: hold.id,
    pay: async () => {
      const p = fake.pay(order.orderId);
      await m.payments.verifyRazorpayCallback({ razorpay_order_id: order.orderId, razorpay_payment_id: p.id, razorpay_signature: checkoutSignature(order.orderId, p.id) }, customer);
      return (await m.query<{ id: string }>('SELECT id FROM tickets WHERE booking_id=$1 ORDER BY ordinal', [hold.id])).map((t) => t.id);
    },
  };
}

test('one QR retrieves five tickets bought in five separate bookings for five programmes; every QR of the customer shows the same set', { skip }, async () => {
  await h.enable();
  const desk = await h.staffUser('scanner', 'Desk One');
  const shows = await fiveProgrammes();
  const balcony = await zoneProduct(shows[2].showId, 'Balcony');
  const c = await h.customer('Five Bookings');
  const bookings = [];
  for (const [i, s] of shows.entries()) bookings.push(await h.buy(c, i === 2 ? balcony : s.productId, 1));
  // Five genuine bookings, each with its own reference, payment and QR.
  assert.equal(new Set(bookings.map((b) => b.reference)).size, 5);
  assert.equal(Number((await m.query<{ n: number }>('SELECT count(*)::int n FROM bookings WHERE user_id=$1', [c.id]))[0].n), 5);
  assert.equal(Number((await m.query<{ n: number }>("SELECT count(*)::int n FROM payments WHERE state='CAPTURED'"))[0].n), 5);

  const sets: string[][] = [];
  for (const b of bookings) {
    const l = h.found(await h.qr(desk, b.tokens[0]));
    const o = l.overview;
    assert.equal(o.customer.id, c.id);
    assert.deepEqual(totals(o), [5, 0, 5], `QR of ${b.reference}`);
    assert.equal(o.state, 'NONE_COLLECTED');
    assert.equal(o.daily.length, 5, 'grouped by programme');
    assert.deepEqual(o.daily.map((g) => g.title).sort(), shows.map((_, i) => `Programme ${i + 1}`).sort());
    for (const [i, bk] of bookings.entries()) {
      const u = byTicket(o).get(bk.ticketIds[0])!;
      assert.equal(u.bookingReference, bk.reference, 'each ticket shows its own booking reference');
      assert.equal(u.zone, i === 2 ? 'Balcony' : 'Premier', 'and its own zone');
      assert.equal(u.status, 'AVAILABLE');
      assert.equal(u.handover, null);
    }
    sets.push(units(o).map((u) => u.ticketId).sort());
  }
  assert.ok(sets.every((s) => JSON.stringify(s) === JSON.stringify(sets[0])), 'every QR of the customer gives the same set');
  // Email lookup gives the same set too.
  const e = h.found(await h.byEmail(desk, c.contact));
  assert.deepEqual(units(e.overview).map((u) => u.ticketId).sort(), sets[0]);

  // Staff can pick one, or Select All (all five eligible, uncollected).
  const last = h.found(await h.qr(desk, bookings[4].tokens[0]));
  const single = await h.confirm(desk, last.overview.lookupId, [bookings[1].ticketIds[0]]);
  assert.ok(single.ok && single.overview.state === 'PARTIAL');
  const rest = h.available(single.ok ? single.overview : last.overview);
  assert.equal(rest.length, 4);
  const all = await h.confirm(desk, last.overview.lookupId, rest);
  assert.ok(all.ok && all.overview.state === 'ALL_COLLECTED');
});

test('separate checkouts on different dates, a multi-item cart, different zones and quantities: one QR finds all of them', { skip }, async () => {
  await h.enable();
  const desk = await h.staffUser('scanner', 'Desk Cart');
  const [p1, p2, p3] = await fiveProgrammes('Cart Play');
  const second = await zoneProduct(p2.showId, 'Superior');
  const c = await h.customer('Many Checkouts');
  const early = await h.buy(c, p1.productId, 2);
  await m.query("UPDATE bookings SET created_at = created_at - interval '20 days' WHERE id=$1", [early.bookingId]); // bought weeks earlier
  // One cart checkout with three lines (two programmes, two zones), one payment.
  const co = await checkout.createCheckout(c, [{ productId: p2.productId, quantity: 1, version: 1 }, { productId: second, quantity: 2, version: 1 }, { productId: p3.productId, quantity: 3, version: 1 }], randomUUID());
  const order = await checkout.createCheckoutPaymentOrder(c, co.id);
  const p = fake.pay(order.orderId);
  await m.payments.verifyRazorpayCallback({ razorpay_order_id: order.orderId, razorpay_payment_id: p.id, razorpay_signature: checkoutSignature(order.orderId, p.id) }, c);
  const cartTickets = await m.query<{ id: string }>("SELECT t.id FROM tickets t JOIN bookings b ON b.id=t.booking_id WHERE b.user_id=$1 AND b.id<>$2", [c.id, early.bookingId]);
  assert.equal(cartTickets.length, 6);

  // The QR from the early, separate booking finds the cart purchase, and a cart QR finds the early one.
  const fromEarly = h.found(await h.qr(desk, early.tokens[0]));
  assert.deepEqual(totals(fromEarly.overview), [8, 0, 8]);
  assert.deepEqual(new Set(units(fromEarly.overview).map((u) => u.zone)), new Set(['Premier', 'Superior']));
  const cartToken = (await m.query<{ encrypted_token: string }>(
    "SELECT c.encrypted_token FROM credentials c WHERE c.ticket_id=$1 AND c.status='ACTIVE'", [cartTickets[0].id]))[0].encrypted_token;
  const fromCart = h.found(await h.qr(desk, m.security.decrypt(cartToken)));
  assert.deepEqual(units(fromCart.overview).map((u) => u.ticketId).sort(), units(fromEarly.overview).map((u) => u.ticketId).sort());
});

test('daily tickets (several for one programme, several programmes) and two All Together passes: all retrieved, passes listed separately, one item each', { skip }, async () => {
  await h.enable();
  const desk = await h.staffUser('scanner', 'Desk Mixed');
  const [p1, p2, p3] = await fiveProgrammes('Mixed');
  const season = await makeSeason([p1, p2, p3]);
  const c = await h.customer('Mixed Buyer');
  const d1 = await h.buy(c, p1.productId, 3);
  const d2 = await h.buy(c, p2.productId, 1);
  const pass1 = await h.buy(c, season.productId, 1);
  const pass2 = await h.buy(c, season.productId, 1);
  const l = h.found(await h.qr(desk, pass2.tokens[0]));
  assert.deepEqual(totals(l.overview), [6, 0, 6]);
  assert.equal(l.overview.totals.daily, 4);
  assert.equal(l.overview.totals.season, 2);
  assert.equal(l.overview.season.length, 2, 'each pass its own item');
  assert.ok(l.overview.season.every((g) => g.units.length === 1 && g.programmes.length === 3), 'one pass = one item, its programmes listed');
  assert.equal(l.overview.daily.flatMap((g) => g.units).length, 4);
  assert.deepEqual(units(l.overview).map((u) => u.ticketId).sort(), [...d1.ticketIds, ...d2.ticketIds, ...pass1.ticketIds, ...pass2.ticketIds].sort());
});

test('5 bought → 5 collected → 3 more bought → original and new QR show 8 / 5 / 3 → collect the 3 → 2 more → collect: history untouched throughout', { skip }, async () => {
  await h.enable();
  const deskA = await h.staffUser('scanner', 'Desk A');
  const deskB = await h.staffUser('scanner', 'Desk B');
  const shows = await fiveProgrammes('Return');
  const c = await h.customer('Returning Customer');
  const snap: Record<string, Awaited<ReturnType<typeof salesSnapshot>>> = { s1BeforePurchase: await salesSnapshot(m.query) };
  const first = [];
  for (const s of shows) first.push(await h.buy(c, s.productId, 1));
  snap.s2AfterPurchase = await salesSnapshot(m.query);
  const firstIds = first.flatMap((b) => b.ticketIds);

  // Initial: 5 / 0 / 5, then collect all five.
  const l1 = h.found(await h.qr(deskA, first[0].tokens[0]));
  assert.deepEqual(totals(l1.overview), [5, 0, 5]);
  const r1 = await h.confirm(deskA, l1.overview.lookupId, firstIds);
  assert.ok(r1.ok && r1.overview.state === 'ALL_COLLECTED' && JSON.stringify(totals(r1.overview)) === '[5,5,0]');
  snap.s3AfterFirstHandover = await salesSnapshot(m.query);
  // Scan the same QR again: previously scanned, already handed over, nothing more allowed.
  const again = h.found(await h.qr(deskA, first[0].tokens[0]));
  assert.equal(again.overview.state, 'ALL_COLLECTED');
  assert.ok(again.overview.scanned!.previousScans >= 1 && again.overview.scanned!.handedOver);
  assert.equal((await h.confirm(deskA, again.overview.lookupId, firstIds)).ok, false);
  // History as recorded now (the first handover, its items and every log event so far).
  const cutoff = (await m.query<{ s: string }>('SELECT max(seq) s FROM scan_handover_events'))[0].s;
  const history = async () => ({
    handover: await m.query('SELECT * FROM physical_handovers ORDER BY created_at LIMIT 1'),
    items: await m.query('SELECT * FROM physical_handover_items WHERE ticket_id = ANY($1::uuid[]) ORDER BY ticket_id', [firstIds]),
    events: await m.query('SELECT * FROM scan_handover_events WHERE seq <= $1 ORDER BY seq', [cutoff]),
  });
  const recorded = await history();
  const firstEvent = (recorded.events as { event_type: string; detail: Record<string, unknown> }[]).find((e) => e.event_type === 'HANDOVER_SUCCESS')!;
  assert.deepEqual([firstEvent.detail.collection, firstEvent.detail.eligible, firstEvent.detail.handedOver, firstEvent.detail.remaining], ['ALL_COLLECTED', 5, 5, 0]);
  const firstRef = (recorded.handover[0] as { reference: string }).reference;

  // Three more, bought later through the normal purchase flow (independent ticket ids).
  const more = [await h.buy(c, shows[0].productId, 1), await h.buy(c, shows[3].productId, 2)];
  const moreIds = more.flatMap((b) => b.ticketIds);
  assert.equal(moreIds.length, 3);
  assert.ok(moreIds.every((id) => !firstIds.includes(id)));
  snap.s4AfterSecondPurchase = await salesSnapshot(m.query);

  for (const token of [first[0].tokens[0], first[4].tokens[0], more[1].tokens[0]]) {
    const l = h.found(await h.qr(deskB, token));
    const o = l.overview;
    assert.deepEqual(totals(o), [8, 5, 3], 'eligible 8, handed over 5, remaining 3');
    assert.equal(o.state, 'PARTIAL', 'Physical Tickets Partially Handed Over, not "already collected"');
    for (const id of firstIds) {
      const u = byTicket(o).get(id)!;
      assert.equal(u.status, 'HANDED_OVER');
      assert.equal(u.handover!.reference, firstRef, 'original reference kept');
      assert.equal(u.handover!.staffName, 'Desk A', 'original staff kept');
    }
    for (const id of moreIds) {
      const u = byTicket(o).get(id)!;
      assert.equal(u.status, 'AVAILABLE', 'new tickets are Not Yet Handed Over and selectable');
      assert.equal(u.handover, null, 'no inherited handover');
    }
    assert.deepEqual(h.available(o).sort(), [...moreIds].sort(), 'only the new tickets are selectable');
  }
  const l2 = h.found(await h.qr(deskB, first[0].tokens[0]));
  assert.equal(l2.overview.scanned!.previousScans >= 2, true, 'QR Previously Scanned');
  snap.s5AfterScanningNew = await salesSnapshot(m.query);

  // Collecting an earlier ticket again is refused; the three new ones are collected in a NEW handover.
  assert.equal((await h.confirm(deskB, l2.overview.lookupId, [firstIds[0]])).ok, false);
  const r2 = await h.confirm(deskB, l2.overview.lookupId, moreIds);
  assert.ok(r2.ok);
  if (r2.ok) {
    assert.notEqual(r2.handover.reference, firstRef);
    assert.equal(r2.overview.state, 'ALL_COLLECTED');
    assert.deepEqual(totals(r2.overview), [8, 8, 0]);
  }
  snap.s6AfterSecondHandover = await salesSnapshot(m.query);
  const handovers = await m.query<{ reference: string; staff_name: string; n: number }>(
    'SELECT h.reference, h.staff_name, count(i.*)::int n FROM physical_handovers h JOIN physical_handover_items i ON i.handover_id=h.id GROUP BY h.id ORDER BY h.created_at');
  assert.deepEqual(handovers.map((x) => [x.staff_name, Number(x.n)]), [['Desk A', 5], ['Desk B', 3]], 'two independent transactions, the second covers only the 3 new tickets');

  // Everything recorded before the later purchase is byte-for-byte unchanged.
  const now = await history();
  assert.deepEqual(now.handover, recorded.handover);
  assert.deepEqual(now.items, recorded.items);
  assert.deepEqual(now.events, recorded.events, 'earlier scan and handover events (incl. "5 of 5 collected") never rewritten');

  // The central log shows both handovers, each with the collection status of its own moment.
  const log = await m.log.listEvents(m.log.parseLogFilters(new URLSearchParams({ category: 'HANDOVER', status: 'SUCCESS', sort: 'time', dir: 'asc' })));
  assert.deepEqual(log.rows.map((r) => [r.staffName, r.items.length, r.collection?.eligible, r.collection?.handedOver, r.collection?.remaining]),
    [['Desk A', 5, 5, 5, 0], ['Desk B', 3, 8, 8, 0]]);
  const report = await m.log.printReport(m.log.parseLogFilters(new URLSearchParams({ category: 'HANDOVER' })), { id: deskA.id, name: 'Desk A' });
  snap.s7AfterPrint = await salesSnapshot(m.query);
  assert.equal(report.summary.handoverTransactions, 2);
  assert.equal(report.summary.ticketsHandedOver, 8);

  // And again: 2 more → 10 / 8 / 2 → collected.
  const third = await h.buy(c, shows[1].productId, 2);
  const l3 = h.found(await h.qr(deskA, more[0].tokens[0]));
  assert.deepEqual(totals(l3.overview), [10, 8, 2]);
  assert.deepEqual(h.available(l3.overview).sort(), [...third.ticketIds].sort());
  const r3 = await h.confirm(deskA, l3.overview.lookupId, third.ticketIds);
  assert.ok(r3.ok && JSON.stringify(totals(r3.overview)) === '[10,10,0]');
  assert.equal(Number((await m.query<{ n: number }>('SELECT count(*)::int n FROM physical_handovers'))[0].n), 3);

  // Sales and inventory change only with the purchases; scanning, handing over and printing change nothing.
  assert.deepEqual(snap.s3AfterFirstHandover, snap.s2AfterPurchase, 'first handover');
  assert.deepEqual(snap.s5AfterScanningNew, snap.s4AfterSecondPurchase, 'scanning');
  assert.deepEqual(snap.s6AfterSecondHandover, snap.s4AfterSecondPurchase, 'second handover');
  assert.deepEqual(snap.s7AfterPrint, snap.s4AfterSecondPurchase, 'printing');
  const sold = (s: Awaited<ReturnType<typeof salesSnapshot>>) => Number((s.pools as { sold: number }).sold);
  assert.equal(sold(snap.s2AfterPurchase) - sold(snap.s1BeforePurchase), 5, 'the first purchase sold 5');
  assert.equal(sold(snap.s4AfterSecondPurchase) - sold(snap.s3AfterFirstHandover), 3, 'the later purchase sold 3, the handover none');
});

test('more tickets for a programme already collected: five separate tickets, the two collected stay collected, only the three new are selectable', { skip }, async () => {
  await h.enable();
  const desk = await h.staffUser('scanner', 'Desk Same');
  const [a] = await fiveProgrammes('Same Play');
  const c = await h.customer('Same Programme');
  const two = await h.buy(c, a.productId, 2);
  const l1 = h.found(await h.qr(desk, two.tokens[1]));
  assert.ok((await h.confirm(desk, l1.overview.lookupId, two.ticketIds)).ok);
  const three = await h.buy(c, a.productId, 3);
  const l2 = h.found(await h.qr(desk, two.tokens[0]));
  const all = units(l2.overview);
  assert.equal(new Set(all.map((u) => u.ticketId)).size, 5, 'five independently identifiable tickets');
  assert.ok(all.every((u) => u.programmes[0]?.showId === a.showId), 'all for the same programme');
  assert.deepEqual(totals(l2.overview), [5, 2, 3]);
  assert.deepEqual(h.available(l2.overview).sort(), [...three.ticketIds].sort());
  const refused = await h.confirm(desk, l2.overview.lookupId, [two.ticketIds[0], three.ticketIds[0]]);
  assert.equal(refused.ok, false, 'a collected ticket in the selection refuses the whole request (nothing partial)');
  assert.equal(Number((await m.query<{ n: number }>('SELECT count(*)::int n FROM physical_handover_items'))[0].n), 2);
  assert.ok((await h.confirm(desk, l2.overview.lookupId, three.ticketIds)).ok);
});

test('All Together after daily tickets were collected, and daily tickets (and a second pass) after a pass was collected: each new purchase collectable', { skip }, async () => {
  await h.enable();
  const desk = await h.staffUser('scanner', 'Desk Pass');
  const [p1, p2] = await fiveProgrammes('Pass Play');
  const season = await makeSeason([p1, p2]);

  const x = await h.customer('Daily Then Pass');
  const daily = await h.buy(x, p1.productId, 2);
  assert.ok((await h.confirm(desk, h.found(await h.qr(desk, daily.tokens[0])).overview.lookupId, daily.ticketIds)).ok);
  const pass = await h.buy(x, season.productId, 1);
  const lx = h.found(await h.qr(desk, daily.tokens[0]));
  assert.deepEqual(totals(lx.overview), [3, 2, 1]);
  assert.deepEqual(h.available(lx.overview), pass.ticketIds, 'the new pass is collectable from the old daily QR');
  assert.ok((await h.confirm(desk, lx.overview.lookupId, pass.ticketIds)).ok);

  const y = await h.customer('Pass Then Daily');
  const firstPass = await h.buy(y, season.productId, 1);
  const ly1 = h.found(await h.qr(desk, firstPass.tokens[0]));
  const r = await h.confirm(desk, ly1.overview.lookupId, firstPass.ticketIds);
  assert.ok(r.ok);
  const passRef = r.ok ? r.handover.reference : '';
  const laterDaily = await h.buy(y, p2.productId, 1);
  const secondPass = await h.buy(y, season.productId, 1);
  const ly2 = h.found(await h.qr(desk, firstPass.tokens[0]));
  assert.deepEqual(totals(ly2.overview), [3, 1, 2]);
  assert.deepEqual(h.available(ly2.overview).sort(), [...laterDaily.ticketIds, ...secondPass.ticketIds].sort());
  assert.equal(byTicket(ly2.overview).get(firstPass.ticketIds[0])!.handover!.reference, passRef, 'the first pass keeps its own collection record');
  assert.equal(ly2.overview.season.length, 2);
  assert.ok((await h.confirm(desk, ly2.overview.lookupId, [...laterDaily.ticketIds, ...secondPass.ticketIds])).ok);
});

test('a later purchase with payment still pending is not collectable; once the payment is confirmed it is', { skip }, async () => {
  await h.enable();
  const desk = await h.staffUser('scanner', 'Desk Pending');
  const [p1, p2] = await fiveProgrammes('Pending Play');
  const c = await h.customer('Pending Buyer');
  const paid = await h.buy(c, p1.productId, 1);
  assert.ok((await h.confirm(desk, h.found(await h.qr(desk, paid.tokens[0])).overview.lookupId, paid.ticketIds)).ok);

  const pending = await pendingPurchase(c, p2.productId, 2);
  const l1 = h.found(await h.qr(desk, paid.tokens[0]));
  assert.equal(l1.overview.totals.remaining, 0, 'nothing pending is collectable');
  assert.equal(l1.overview.state, 'ALL_COLLECTED');
  const pendingTickets = (await m.query<{ id: string }>('SELECT id FROM tickets WHERE booking_id=$1', [pending.bookingId])).map((t) => t.id);
  if (pendingTickets.length) assert.equal((await h.confirm(desk, l1.overview.lookupId, pendingTickets)).ok, false, 'and the server refuses it');

  const newIds = await pending.pay();
  assert.equal(newIds.length, 2);
  const l2 = h.found(await h.qr(desk, paid.tokens[0]));
  assert.deepEqual(totals(l2.overview), [3, 1, 2]);
  assert.deepEqual(h.available(l2.overview).sort(), [...newIds].sort());
  assert.ok((await h.confirm(desk, l2.overview.lookupId, newIds)).ok);
});

test('a lookup left open while the customer buys more hands over only what was selected; refresh and new scans show the new tickets', { skip }, async () => {
  await h.enable();
  const desk = await h.staffUser('scanner', 'Desk Stale');
  const [p1, p2] = await fiveProgrammes('Stale Play');
  const c = await h.customer('Buys During Collection');
  const first = await h.buy(c, p1.productId, 2);
  const open = h.found(await h.qr(desk, first.tokens[0]));        // screen open at the desk
  const meanwhile = await h.buy(c, p2.productId, 2);              // the customer buys on the phone
  assert.equal(units(open.overview).length, 2, 'the open screen predates the purchase');

  const r = await h.confirm(desk, open.overview.lookupId, first.ticketIds); // only what was selected
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.handover.total, 2, 'exactly the selected tickets');
    assert.deepEqual(totals(r.overview), [4, 2, 2], 'the answer reflects the current state, including the new purchase');
    assert.equal(r.overview.state, 'PARTIAL');
  }
  const items = await m.query<{ ticket_id: string }>('SELECT ticket_id FROM physical_handover_items');
  assert.deepEqual(items.map((i) => i.ticket_id).sort(), [...first.ticketIds].sort(), 'new tickets were not silently added');
  const refreshed = await m.handover.refreshOverview(desk, open.overview.lookupId);
  assert.deepEqual(h.available(refreshed).sort(), [...meanwhile.ticketIds].sort(), 'Refresh shows the new purchase');
});

test('two desks race for the same new ticket (one wins), two desks take different new tickets (both win), another customer is untouched', { skip }, async () => {
  await h.enable();
  const deskA = await h.staffUser('scanner', 'Desk A');
  const deskB = await h.staffUser('scanner', 'Desk B');
  const [p1, p2] = await fiveProgrammes('Race Play');
  const c = await h.customer('Racer');
  const other = await h.customer('Other Customer');
  const old = await h.buy(c, p1.productId, 1);
  const otherBooking = await h.buy(other, p1.productId, 2);
  assert.ok((await h.confirm(deskA, h.found(await h.qr(deskA, old.tokens[0])).overview.lookupId, old.ticketIds)).ok);
  const fresh = await h.buy(c, p2.productId, 3);

  const [la, lb] = [h.found(await h.qr(deskA, old.tokens[0])), h.found(await h.qr(deskB, fresh.tokens[2]))];
  const [x, y] = await Promise.all([h.confirm(deskA, la.overview.lookupId, [fresh.ticketIds[0]]), h.confirm(deskB, lb.overview.lookupId, [fresh.ticketIds[0]])]);
  assert.equal([x, y].filter((r) => r.ok).length, 1, 'same new ticket: exactly one handover');
  const loser = [x, y].find((r) => !r.ok)!;
  assert.ok(!loser.ok && loser.conflict === 'CONCURRENT');

  const [u, v] = await Promise.all([h.confirm(deskA, la.overview.lookupId, [fresh.ticketIds[1]]), h.confirm(deskB, lb.overview.lookupId, [fresh.ticketIds[2]])]);
  assert.ok(u.ok && v.ok, 'different new tickets of the same customer: both succeed');
  assert.equal(Number((await m.query<{ n: number }>('SELECT count(DISTINCT ticket_id)::int n FROM physical_handover_items'))[0].n), 4);

  // The other customer: never shown in this customer's lookup, cannot be collected through it.
  assert.ok(units(la.overview).every((t) => !otherBooking.ticketIds.includes(t.ticketId)));
  const cross = await h.confirm(deskA, la.overview.lookupId, otherBooking.ticketIds);
  assert.equal(cross.ok, false);
  const lo = h.found(await h.qr(deskB, otherBooking.tokens[0]));
  assert.deepEqual(totals(lo.overview), [2, 0, 2], 'the other customer still has both tickets to collect');
  assert.ok(units(lo.overview).every((t) => !fresh.ticketIds.includes(t.ticketId) && !old.ticketIds.includes(t.ticketId)));
});

test('one customer buys while another is being served at the desk: both complete, nothing mixed up', { skip }, async () => {
  await h.enable();
  const desk = await h.staffUser('scanner', 'Desk Busy');
  const [p1, p2] = await fiveProgrammes('Busy Play');
  const served = await h.customer('Being Served');
  const buyer = await h.customer('Buying Now');
  const s = await h.buy(served, p1.productId, 2);
  const open = h.found(await h.qr(desk, s.tokens[0]));
  const [handover, purchase] = await Promise.all([h.confirm(desk, open.overview.lookupId, s.ticketIds), h.buy(buyer, p2.productId, 3)]);
  assert.ok(handover.ok && handover.overview.state === 'ALL_COLLECTED');
  const lb = h.found(await h.qr(desk, purchase.tokens[0]));
  assert.deepEqual(totals(lb.overview), [3, 0, 3]);
});
