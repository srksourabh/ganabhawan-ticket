/**
 * Booking Sales Management: the online-booking master switch, the daily and season switches and
 * per-programme closure, enforced by the real hold, checkout, payment-order, catalogue and cart
 * code on a local database (loopback only). Payments already made are always honoured; webhooks
 * and reconciliation are never blocked. Independent of the physical handover scanner.
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { FakeRazorpay } from './helpers/fake-razorpay';
import { DB_AVAILABLE, assertLoopbackDatabase, checkoutSignature, makeSeason, makeShow, makeUser, resetDatabase, useLiveStagingEnv, webhook } from './helpers/fixtures';
import type { User } from '../src/lib/types';

const skip = !DB_AVAILABLE;
const fake = new FakeRazorpay();
let settings: typeof import('../src/lib/operations-settings');
let commerce: typeof import('../src/lib/commerce');
let checkout: typeof import('../src/lib/checkout');
let payments: typeof import('../src/lib/payments');
let catalogue: typeof import('../src/lib/catalogue');
let cart: typeof import('../src/lib/account-cart');
let perf: typeof import('../src/lib/performance-sales');
let handover: typeof import('../src/lib/handover');
let staff: typeof import('../src/lib/staff');
let auth: typeof import('../src/lib/auth');
let policy: typeof import('../src/lib/admin-policy');
let security: typeof import('../src/lib/security');
let query: typeof import('../src/lib/db').query;

before(async () => {
  if (skip) return;
  useLiveStagingEnv();
  process.env.DB_POOL_MAX = '60';
  assertLoopbackDatabase();
  fake.install();
  settings = await import('../src/lib/operations-settings');
  commerce = await import('../src/lib/commerce');
  checkout = await import('../src/lib/checkout');
  payments = await import('../src/lib/payments');
  catalogue = await import('../src/lib/catalogue');
  cart = await import('../src/lib/account-cart');
  perf = await import('../src/lib/performance-sales');
  handover = await import('../src/lib/handover');
  staff = await import('../src/lib/staff');
  auth = await import('../src/lib/auth');
  policy = await import('../src/lib/admin-policy');
  security = await import('../src/lib/security');
  ({ query } = await import('../src/lib/db'));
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

async function staffUser(role: User['role'], name = role + ' person') {
  const contact = `${role}-${randomUUID().slice(0, 6)}@staff.test`;
  await staff.upsertStaff({ contact, role, name, password: 'correct horse battery staple' });
  return (await query<User>('SELECT id,contact,name,role FROM users WHERE contact=$1', [contact]))[0];
}
const hold = (u: User, productId: string, quantity = 1) => commerce.reserve(u, { productId, quantity, version: 1 }, randomUUID()) as Promise<{ id: string; reference: string }>;
const closed = (e: { status?: number; code?: string; message?: string }) =>
  e.status === 409 && e.code === 'ONLINE_BOOKING_CLOSED' && e.message === 'Online ticket booking is now closed. Please contact Ganabhavan Hall directly for ticket availability and further assistance.';

async function festival() {
  const a = await makeShow({ title: 'Macbeth 2.0', allocation: 40 });
  const b = await makeShow({ title: 'Pratham Partha', allocation: 40, startsInMinutes: 8 * 24 * 60 });
  const season = await makeSeason([a, b]);
  return { a, b, season, owner: await staffUser('owner', 'Owner One') };
}
const products = async () => {
  const f = (await query<{ id: string }>('SELECT id FROM festivals LIMIT 1'))[0];
  return catalogue.publicProducts(f.id);
};

test('defaults: online booking, daily and season sales are open; the storefront is told so', { skip }, async () => {
  const { a } = await festival();
  const s = await settings.loadOperationsSettings();
  assert.deepEqual([s.onlineBookingOpen, s.dailySalesOpen, s.seasonSalesOpen, s.handoverEnabled], [true, true, true, false]);
  const cat = await catalogue.catalogue();
  assert.deepEqual(cat.salesControls, { onlineBookingOpen: true, dailySalesOpen: true, seasonSalesOpen: true });
  assert.ok((await products()).every((p) => p.state === 'SELLABLE' && !p.closedReason));
  assert.ok((await hold(await makeUser(), a.productId)).id);
});

test('master switch closed: no new holds, checkouts or payment orders for daily or season; catalogue and cart say "Online booking closed"', { skip }, async () => {
  const { a, season, owner } = await festival();
  const buyer = await makeUser();
  await cart.saveAccountCart(buyer.id, [{ productId: a.productId, quantity: 2 }]);
  const earlyHold = await hold(buyer, a.productId); // held before the closure, no payment order yet
  await settings.setSalesControl(owner, { control: 'ONLINE_BOOKING', open: false, reason: 'House full at the box office' });

  await assert.rejects(hold(await makeUser(), a.productId), closed);
  await assert.rejects(hold(await makeUser(), season.productId), closed);
  await assert.rejects(checkout.createCheckout(await makeUser(), [{ productId: a.productId, quantity: 1, version: 1 }], randomUUID()), closed);
  await assert.rejects(payments.createPaymentOrder(buyer, earlyHold.id), closed, 'no new payment order for a hold made before closure');

  const list = await products();
  assert.ok(list.length >= 3);
  assert.ok(list.every((p) => p.state === 'CLOSED' && p.available === 0 && p.closedReason === 'ONLINE_BOOKING_CLOSED'));
  const lines = await cart.readAccountCart(buyer.id);
  assert.equal(lines[0].state, 'CLOSED');
  assert.equal(lines[0].closedReason, 'ONLINE_BOOKING_CLOSED');
  assert.deepEqual((await catalogue.catalogue()).salesControls, { onlineBookingOpen: false, dailySalesOpen: true, seasonSalesOpen: true });

  // The programme is still published (closing sales never unpublishes).
  assert.equal((await query("SELECT count(*)::int n FROM shows WHERE status='PUBLISHED'"))[0].n, 2);

  await settings.setSalesControl(owner, { control: 'ONLINE_BOOKING', open: true });
  assert.ok((await hold(await makeUser(), a.productId)).id, 'reopening restores sales');
  assert.ok((await products()).every((p) => p.state === 'SELLABLE'));
});

test('a payment order created before closure still completes: callback, webhook and reconciliation confirm it', { skip }, async () => {
  const { a, b, owner } = await festival();
  const u1 = await makeUser();
  const h1 = await hold(u1, a.productId, 2);
  const o1 = await payments.createPaymentOrder(u1, h1.id);
  const u2 = await makeUser();
  const h2 = await hold(u2, b.productId, 1);
  const o2 = await payments.createPaymentOrder(u2, h2.id);
  const u3 = await makeUser();
  const co = await checkout.createCheckout(u3, [{ productId: a.productId, quantity: 1, version: 1 }, { productId: b.productId, quantity: 1, version: 1 }], randomUUID());
  const o3 = await checkout.createCheckoutPaymentOrder(u3, co.id);
  await settings.setSalesControl(owner, { control: 'ONLINE_BOOKING', open: false });

  const p1 = fake.pay(o1.orderId);
  await payments.verifyRazorpayCallback({ razorpay_order_id: o1.orderId, razorpay_payment_id: p1.id, razorpay_signature: checkoutSignature(o1.orderId, p1.id) }, u1);
  const p2 = fake.pay(o2.orderId);
  const hook = webhook('payment.captured', p2);
  await payments.ingestRazorpayWebhook(hook.body, hook.signature);
  fake.pay(o3.orderId);
  await query('UPDATE payment_attempts SET next_reconcile_at=now() WHERE checkout_id=$1', [co.id]);
  await payments.reconcileOpenRazorpayPayments();

  const statuses = await query<{ status: string }>('SELECT status FROM bookings WHERE id = ANY($1::uuid[]) OR checkout_id=$2 ORDER BY created_at', [[h1.id, h2.id], co.id]);
  assert.deepEqual(statuses.map((s) => s.status), ['CONFIRMED', 'CONFIRMED', 'CONFIRMED', 'CONFIRMED']);
  assert.equal((await query('SELECT count(*)::int n FROM refunds'))[0].n, 0, 'nothing refunded because sales closed');
});

test('daily and season switches are independent; the master switch overrides both', { skip }, async () => {
  const { a, season, owner } = await festival();
  await settings.setSalesControl(owner, { control: 'DAILY', open: false });
  await assert.rejects(hold(await makeUser(), a.productId), closed);
  assert.ok((await hold(await makeUser(), season.productId)).id, 'season still on sale');
  let list = await products();
  assert.ok(list.filter((p) => p.kind === 'DAILY').every((p) => p.state === 'CLOSED' && p.closedReason === 'ONLINE_BOOKING_CLOSED'));
  assert.ok(list.filter((p) => p.kind === 'SEASON').every((p) => p.state === 'SELLABLE'));
  // a mixed checkout is refused as a whole when any line is closed
  await assert.rejects(checkout.createCheckout(await makeUser(), [{ productId: season.productId, quantity: 1, version: 1 }, { productId: a.productId, quantity: 1, version: 1 }], randomUUID()), closed);

  await settings.setSalesControl(owner, { control: 'DAILY', open: true });
  await settings.setSalesControl(owner, { control: 'SEASON', open: false });
  assert.ok((await hold(await makeUser(), a.productId)).id);
  await assert.rejects(hold(await makeUser(), season.productId), closed);
  list = await products();
  assert.ok(list.filter((p) => p.kind === 'SEASON').every((p) => p.state === 'CLOSED'));

  // master closed while daily and season are individually "open": everything is closed
  await settings.setSalesControl(owner, { control: 'SEASON', open: true });
  await settings.setSalesControl(owner, { control: 'ONLINE_BOOKING', open: false });
  await assert.rejects(hold(await makeUser(), a.productId), closed);
  await assert.rejects(hold(await makeUser(), season.productId), closed);
});

test('per-programme closure keeps the programme published and other programmes on sale; it is in the central log', { skip }, async () => {
  const { a, b, owner } = await festival();
  await perf.setPerformanceSales(owner, a.showId, { open: false });
  await assert.rejects(hold(await makeUser(), a.productId));
  assert.ok((await hold(await makeUser(), b.productId)).id);
  const list = await products();
  const closedA = list.find((p) => p.id === a.productId)!;
  assert.equal(closedA.state, 'CLOSED');
  assert.equal(closedA.closedReason, 'ONLINE_BOOKING_CLOSED');
  assert.equal((await query('SELECT status FROM shows WHERE id=$1', [a.showId]))[0].status, 'PUBLISHED');
  const ev = (await query("SELECT * FROM scan_handover_events WHERE setting='PROGRAMME_SALES'"))[0];
  assert.equal(ev.event_type, 'SALES_CLOSED');
  assert.equal(ev.staff_id, owner.id);
  assert.equal(ev.previous_value, true);
  assert.equal(ev.new_value, false);
});

test('each change is audited with previous and new state and who made it; only owner and inventory may change sales', { skip }, async () => {
  const { owner } = await festival();
  await settings.setSalesControl(owner, { control: 'ONLINE_BOOKING', open: false, reason: 'Closing at 5 pm' });
  const s = await settings.loadOperationsSettings();
  assert.equal(s.salesChangedByName, 'Owner One');
  const ev = (await query("SELECT * FROM scan_handover_events WHERE event_type='SALES_CLOSED'"))[0];
  assert.deepEqual([ev.setting, ev.previous_value, ev.new_value, ev.reason, ev.staff_name], ['ONLINE_BOOKING', true, false, 'Closing at 5 pm', 'Owner One']);
  assert.equal((await query("SELECT count(*)::int n FROM audit_events WHERE action='sales.close'"))[0].n, 1);
  for (const role of ['scanner', 'supervisor', 'finance', 'desk'] as const) {
    assert.throws(() => auth.assertRole({ id: randomUUID(), contact: 'x', name: 'x', role } as User, policy.ADMIN_POLICY.sales), (e: { status?: number }) => e.status === 403, role);
  }
  auth.assertRole(await staffUser('inventory'), policy.ADMIN_POLICY.sales);
  await assert.rejects(settings.setSalesControl(owner, { control: 'EVERYTHING', open: false }), (e: { status?: number }) => e.status === 400);
  await assert.rejects(settings.setSalesControl(owner, { control: 'DAILY', open: 'no' }), (e: { status?: number }) => e.status === 400);
});

test('closing sales while 30 customers are reserving: no hold is created after the closure commits', { skip }, async () => {
  const { a, owner } = await festival();
  const buyers = await Promise.all(Array.from({ length: 30 }, () => makeUser()));
  const attempts = buyers.map((u, i) => (i === 15
    ? settings.setSalesControl(owner, { control: 'ONLINE_BOOKING', open: false }).then(() => 'CLOSED')
    : hold(u, a.productId).then(() => 'HELD', (e) => (closed(e) ? 'REFUSED' : 'ERROR:' + e.message))));
  const outcomes = await Promise.all(attempts);
  assert.equal(outcomes.filter((o) => o.startsWith('ERROR')).length, 0, outcomes.join(','));
  // Holds and the closure are serialised by the commerce lock: each request either committed whole
  // before the closure or was refused with nothing written. (Timestamps cannot show the order:
  // now() is a transaction's START time, and the closure may start first and wait for the lock.)
  const held = outcomes.filter((o) => o === 'HELD').length;
  assert.equal(held + outcomes.filter((o) => o === 'REFUSED').length, 29);
  assert.equal((await query<{ n: number }>('SELECT count(*)::int n FROM bookings'))[0].n, held, 'a refused request leaves no booking behind');
  assert.equal((await query<{ n: number }>('SELECT held::int n FROM pools WHERE id=$1', [a.poolId]))[0].n, held, 'and holds no seats');
  // Once the closure has committed, every new request is refused.
  const afterClose = await Promise.all(buyers.slice(0, 10).map((u) => hold(u, a.productId).then(() => 'HELD', (e) => (closed(e) ? 'REFUSED' : 'ERROR'))));
  assert.deepEqual([...new Set(afterClose)], ['REFUSED']);
  assert.equal((await query<{ n: number }>('SELECT count(*)::int n FROM bookings'))[0].n, held);
});

test('the four combinations of online booking and physical handover all work independently', { skip }, async () => {
  const { a, owner } = await festival();
  const customer = await makeUser();
  const h = await hold(customer, a.productId, 4);
  const o = await payments.createPaymentOrder(customer, h.id);
  const p = fake.pay(o.orderId);
  await payments.verifyRazorpayCallback({ razorpay_order_id: o.orderId, razorpay_payment_id: p.id, razorpay_signature: checkoutSignature(o.orderId, p.id) }, customer);
  const tickets = await query<{ id: string; encrypted_token: string }>(
    "SELECT t.id, c.encrypted_token FROM tickets t JOIN credentials c ON c.ticket_id=t.id AND c.status='ACTIVE' WHERE t.booking_id=$1 ORDER BY t.ordinal", [h.id]);
  const token = security.decrypt(tickets[0].encrypted_token);
  const scanner = await staffUser('scanner');
  let n = 0;
  for (const [salesOpen, scannerOn] of [[true, false], [true, true], [false, true], [false, false]] as const) {
    await settings.setSalesControl(owner, { control: 'ONLINE_BOOKING', open: salesOpen });
    await settings.setHandoverEnabled(owner, { enabled: scannerOn });
    const sell = hold(await makeUser(), a.productId).then(() => true, (e) => { assert.ok(closed(e)); return false; });
    assert.equal(await sell, salesOpen, `sales ${salesOpen}`);
    if (scannerOn) {
      const look = await handover.lookupByQr(scanner, { token, requestId: randomUUID() });
      assert.equal(look.found, true);
      const r = look.found ? await handover.performHandover(scanner, { requestId: randomUUID(), lookupId: look.overview.lookupId, ticketIds: [tickets[n].id] }) : null;
      assert.equal(r?.ok, true, 'handover works whether or not online sales are open');
      n += 1;
    } else {
      await assert.rejects(handover.lookupByQr(scanner, { token, requestId: randomUUID() }), (e: { code?: string }) => e.code === 'HANDOVER_DISABLED');
    }
  }
  assert.equal(n, 2);
});
