/**
 * One ticket-validity rule for both desks (src/lib/ticket-eligibility.ts): programme admission
 * (/gate/admission) and physical handover (/gate) must accept and refuse exactly the same tickets,
 * while keeping their own business rules (admission: right programme, time window, once per
 * programme; handover: once per ticket, a programme still to come). Plus the programme edge cases
 * (ended, unpublished, cancelled, upcoming, historical purchases, season passes, sales closed).
 * Real code against a local database (loopback only; tables truncated). Payments: fake Razorpay.
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { FakeRazorpay } from './helpers/fake-razorpay';
import { DB_AVAILABLE, assertLoopbackDatabase, checkoutSignature, makeSeason, makeShow, makeUser, resetDatabase, useLiveStagingEnv } from './helpers/fixtures';
import type { User } from '../src/lib/types';

const skip = !DB_AVAILABLE;
const fake = new FakeRazorpay();
let handover: typeof import('../src/lib/handover');
let settings: typeof import('../src/lib/operations-settings');
let performanceSales: typeof import('../src/lib/performance-sales');
let commerce: typeof import('../src/lib/commerce');
let payments: typeof import('../src/lib/payments');
let security: typeof import('../src/lib/security');
let staff: typeof import('../src/lib/staff');
let admission: typeof import('../src/lib/admission');
let query: typeof import('../src/lib/db').query;

before(async () => {
  if (skip) return;
  useLiveStagingEnv();
  assertLoopbackDatabase();
  fake.install();
  handover = await import('../src/lib/handover');
  settings = await import('../src/lib/operations-settings');
  performanceSales = await import('../src/lib/performance-sales');
  commerce = await import('../src/lib/commerce');
  payments = await import('../src/lib/payments');
  security = await import('../src/lib/security');
  staff = await import('../src/lib/staff');
  admission = await import('../src/lib/admission');
  ({ query } = await import('../src/lib/db'));
});
after(async () => {
  fake.uninstall();
  if (!skip) await (await import('../src/lib/db')).pool.end();
});
beforeEach(async () => {
  if (skip) return;
  useLiveStagingEnv();
  delete process.env.RAZORPAY_MODE;
  process.env.RAZORPAY_KEY_ID = 'rzp_test_integration';
  fake.reset();
  await resetDatabase();
});

async function staffUser(role: User['role']) {
  const contact = `${role}-${randomUUID().slice(0, 6)}@staff.test`;
  await staff.upsertStaff({ contact, role, name: `${role} person`, password: 'correct horse battery staple' });
  return (await query<User>('SELECT id,contact,name,role FROM users WHERE contact=$1', [contact]))[0];
}
async function customer(name: string) {
  const u = await makeUser();
  await query('UPDATE users SET name=$1 WHERE id=$2', [name, u.id]);
  return { ...u, name };
}
/** Real reserve → order → payment (fake Razorpay, recorded mode = the server's test keys). */
async function buy(c: User, productId: string, quantity = 1) {
  const h = (await commerce.reserve(c, { productId, quantity, version: 1 }, randomUUID())) as { id: string; reference: string };
  const order = await payments.createPaymentOrder(c, h.id);
  const p = fake.pay(order.orderId);
  await payments.verifyRazorpayCallback({ razorpay_order_id: order.orderId, razorpay_payment_id: p.id, razorpay_signature: checkoutSignature(order.orderId, p.id) }, c);
  const t = await query<{ id: string; encrypted_token: string }>(
    "SELECT t.id, c.encrypted_token FROM tickets t JOIN credentials c ON c.ticket_id=t.id AND c.status='ACTIVE' WHERE t.booking_id=$1 ORDER BY t.ordinal", [h.id]);
  return { bookingId: h.id, reference: h.reference, ticketIds: t.map((x) => x.id), tokens: t.map((x) => security.decrypt(x.encrypted_token)) };
}
const admit = (who: User, showId: string, token: string) =>
  admission.admit(who, { requestId: randomUUID(), ticketToken: token, showId, gateId: 'gate-one', deviceId: 'gate-one' });
const lastCode = async () => (await query<{ code: string }>('SELECT code FROM scan_requests ORDER BY created_at DESC LIMIT 1'))[0].code;
async function handoverCodes(scanner: User, token: string) {
  const r = await handover.lookupByQr(scanner, { token, requestId: randomUUID() });
  assert.equal(r.found, true, JSON.stringify(r));
  const o = (r as Extract<typeof r, { found: true }>).overview;
  return Object.fromEntries([...o.daily, ...o.season].flatMap((g) => g.units).map((u) => [u.ticketId, u.code]));
}
const counts = async () => (await query<{ adm: number; ho: number }>('SELECT (SELECT count(*)::int FROM admissions) adm, (SELECT count(*)::int FROM physical_handover_items) ho'))[0];

test('admission and handover refuse exactly the same invalid tickets; a genuine one is accepted by both', { skip }, async () => {
  const owner = await staffUser('owner');
  await settings.setHandoverEnabled(owner, { enabled: true, reason: 'test' });
  const show = await makeShow({ title: 'Door Tonight', startsInMinutes: 30, allocation: 80 });
  const scanner = await staffUser('scanner'); // after the programmes: scopes cover existing ones
  const c = await customer('Eligibility Matrix');
  // One purchase at a time: a customer's new hold supersedes an unpaid one.
  const t: Record<string, Awaited<ReturnType<typeof buy>>> = {};
  for (const k of ['genuine', 'dev', 'unknown', 'cancelled', 'expired', 'pending', 'refunded', 'failed', 'ticketCancelled']) t[k] = await buy(c, show.productId);
  await query("UPDATE payments SET provider_payment_id='dev-pay-' || booking_id WHERE booking_id=$1", [t.dev.bookingId]);
  await query('UPDATE payment_attempts SET provider_mode=NULL WHERE booking_id=$1', [t.unknown.bookingId]);
  await query("UPDATE bookings SET status='CANCELLED' WHERE id=$1", [t.cancelled.bookingId]);
  await query("UPDATE bookings SET status='EXPIRED' WHERE id=$1", [t.expired.bookingId]);
  await query("UPDATE bookings SET status='PAYMENT_PENDING' WHERE id=$1", [t.pending.bookingId]);
  await query("INSERT INTO refunds(booking_id,payment_id,amount,reason,state) SELECT booking_id,id,amount,'test','SUCCEEDED' FROM payments WHERE booking_id=$1", [t.refunded.bookingId]);
  await query("UPDATE payments SET state='FAILED' WHERE booking_id=$1", [t.failed.bookingId]);
  await query("UPDATE tickets SET status='CANCELLED' WHERE id=$1", [t.ticketCancelled.ticketIds[0]]);

  const ho = await handoverCodes(scanner, t.genuine.tokens[0]);
  const expected: Record<string, [string, string]> = { // [admission scan code, handover code]
    genuine: ['ADMITTED', 'AVAILABLE'],
    dev: ['PAYMENT_UNVERIFIED', 'DEVELOPMENT_PAYMENT'],
    unknown: ['PAYMENT_UNVERIFIED', 'UNKNOWN_PAYMENT_MODE'],
    cancelled: ['BOOKING_INACTIVE', 'BOOKING_CANCELLED'],
    expired: ['BOOKING_INACTIVE', 'BOOKING_CANCELLED'],
    pending: ['BOOKING_INACTIVE', 'PAYMENT_PENDING'],
    refunded: ['BOOKING_INACTIVE', 'BOOKING_REFUNDED'],
    failed: ['PAYMENT_UNVERIFIED', 'PAYMENT_NOT_CAPTURED'],
    ticketCancelled: ['TICKET_INACTIVE', 'TICKET_REVOKED'],
  };
  for (const [k, [doorCode, handoverCode]] of Object.entries(expected)) {
    const r = await admit(scanner, show.showId, t[k].tokens[0]);
    assert.equal(r.result, doorCode === 'ADMITTED' ? 'ADMITTED' : 'DENIED', `${k}: ${JSON.stringify(r)}`);
    assert.equal(await lastCode(), doorCode, k);
    assert.equal(ho[t[k].ticketIds[0]], handoverCode, `${k} at handover`);
  }
  // A fabricated QR identifies nobody at either desk.
  assert.equal((await admit(scanner, show.showId, 'fabricated-' + randomUUID())).result, 'UNKNOWN');
  assert.equal((await handover.lookupByQr(scanner, { token: 'fabricated-' + randomUUID(), requestId: randomUUID() })).found, false);
  // Exactly one admission (the genuine ticket) and no handover was created by any of this.
  assert.deepEqual(await counts(), { adm: 1, ho: 0 });
  // Refusals changed no booking or payment.
  assert.equal((await query<{ s: string }>('SELECT status s FROM bookings WHERE id=$1', [t.cancelled.bookingId]))[0].s, 'CANCELLED');
  assert.equal((await query<{ n: number }>("SELECT count(*)::int n FROM payments WHERE booking_id=$1 AND state='FAILED'", [t.failed.bookingId]))[0].n, 1);
});

test('a Razorpay test-mode ticket admits on a test-mode server but is refused at both desks once the server runs live keys', { skip }, async () => {
  const owner = await staffUser('owner');
  await settings.setHandoverEnabled(owner, { enabled: true, reason: 'test' });
  const show = await makeShow({ title: 'Mode Door', startsInMinutes: 30, allocation: 20 });
  const scanner = await staffUser('scanner'); // after the programmes: scopes cover existing ones
  const c = await customer('Mode Door');
  const a = await buy(c, show.productId);
  const b = await buy(c, show.productId);
  assert.equal((await admit(scanner, show.showId, a.tokens[0])).result, 'ADMITTED');
  process.env.RAZORPAY_KEY_ID = 'rzp_live_integration';
  const r = await admit(scanner, show.showId, b.tokens[0]);
  assert.equal(r.result, 'DENIED');
  assert.equal(await lastCode(), 'TEST_PAYMENT');
  assert.equal((await handoverCodes(scanner, b.tokens[0]))[b.ticketIds[0]], 'TEST_PAYMENT');
});

test('the two desks stay separate: admission never records a handover, a handover never admits', { skip }, async () => {
  const owner = await staffUser('owner');
  await settings.setHandoverEnabled(owner, { enabled: true, reason: 'test' });
  const show = await makeShow({ title: 'Separate', startsInMinutes: 30, allocation: 20 });
  const scanner = await staffUser('scanner'); // after the programmes: scopes cover existing ones
  const c = await customer('Separate Desks');
  const a = await buy(c, show.productId, 2);
  assert.equal((await admit(scanner, show.showId, a.tokens[0])).result, 'ADMITTED');
  assert.deepEqual(await counts(), { adm: 1, ho: 0 });
  // The admitted ticket is still to be collected physically; collecting both admits nobody new.
  const look = await handover.lookupByQr(scanner, { token: a.tokens[0], requestId: randomUUID() });
  const o = (look as Extract<typeof look, { found: true }>).overview;
  assert.equal(o.totals.remaining, 2);
  const done = await handover.performHandover(scanner, { requestId: randomUUID(), lookupId: o.lookupId, ticketIds: a.ticketIds });
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.deepEqual(await counts(), { adm: 1, ho: 2 });
  // The second ticket can still be admitted (admission is per programme, not per handover).
  assert.equal((await admit(scanner, show.showId, a.tokens[1])).result, 'ADMITTED');
});

// --- programme edge cases ---------------------------------------------------------------------

test('programmes: ended, unpublished and cancelled programmes are refused; upcoming ones and old purchases are valid', { skip }, async () => {
  const owner = await staffUser('owner');
  await settings.setHandoverEnabled(owner, { enabled: true, reason: 'test' });
  const c = await customer('Programme Cases');
  const ended = await makeShow({ title: 'Ended', startsInMinutes: 30, allocation: 10 });
  const draft = await makeShow({ title: 'Unpublished', startsInMinutes: 30, allocation: 10 });
  const cancelled = await makeShow({ title: 'Cancelled', startsInMinutes: 30, allocation: 10 });
  const upcoming = await makeShow({ title: 'Upcoming', startsInMinutes: 5 * 24 * 60, allocation: 10 });
  const tonight = await makeShow({ title: 'Tonight', startsInMinutes: 30, allocation: 10 });
  const scanner = await staffUser('scanner'); // after the programmes: scopes cover existing ones
  const b = {
    ended: await buy(c, ended.productId), draft: await buy(c, draft.productId), cancelled: await buy(c, cancelled.productId),
    upcoming: await buy(c, upcoming.productId), old: await buy(c, tonight.productId),
  };
  await query("UPDATE shows SET starts_at=now()-interval '2 days', ends_at=now()-interval '2 days'+interval '3 hours' WHERE id=$1", [ended.showId]);
  await query("UPDATE shows SET status='DRAFT' WHERE id=$1", [draft.showId]);
  await query("UPDATE shows SET status='CANCELLED' WHERE id=$1", [cancelled.showId]);
  // A purchase made months ago (historical) is as valid as a new one.
  await query("UPDATE bookings SET created_at=now()-interval '90 days' WHERE id=$1", [b.old.bookingId]);
  await query("UPDATE payments SET created_at=now()-interval '90 days' WHERE booking_id=$1", [b.old.bookingId]);

  const codes = await handoverCodes(scanner, b.upcoming.tokens[0]);
  assert.equal(codes[b.ended.ticketIds[0]], 'PROGRAMME_ENDED');
  assert.equal(codes[b.draft.ticketIds[0]], 'PROGRAMME_UNAVAILABLE');
  assert.equal(codes[b.cancelled.ticketIds[0]], 'PROGRAMME_UNAVAILABLE');
  assert.equal(codes[b.upcoming.ticketIds[0]], 'AVAILABLE');
  assert.equal(codes[b.old.ticketIds[0]], 'AVAILABLE');

  // Admission keeps its own programme rules (unchanged): not open, outside the window, admitted.
  assert.equal((await admit(scanner, draft.showId, b.draft.tokens[0])).result, 'DENIED');
  assert.equal(await lastCode(), 'SHOW_NOT_OPEN');
  assert.equal((await admit(scanner, cancelled.showId, b.cancelled.tokens[0])).result, 'DENIED');
  assert.equal(await lastCode(), 'SHOW_NOT_OPEN');
  assert.equal((await admit(scanner, ended.showId, b.ended.tokens[0])).result, 'DENIED');
  assert.equal(await lastCode(), 'OUTSIDE_WINDOW');
  assert.equal((await admit(scanner, upcoming.showId, b.upcoming.tokens[0])).result, 'DENIED');
  assert.equal(await lastCode(), 'OUTSIDE_WINDOW');
  assert.equal((await admit(scanner, tonight.showId, b.old.tokens[0])).result, 'ADMITTED');
});

test('season passes: valid while any covered programme is still to come; refused only when all have ended', { skip }, async () => {
  const owner = await staffUser('owner');
  await settings.setHandoverEnabled(owner, { enabled: true, reason: 'test' });
  const first = await makeShow({ title: 'First', startsInMinutes: 30, allocation: 10 });
  const second = await makeShow({ title: 'Second', startsInMinutes: 3 * 24 * 60, allocation: 10 });
  const season = await makeSeason([first, second]);
  const scanner = await staffUser('scanner'); // after the programmes: scopes cover existing ones
  const c = await customer('Season Holder');
  const pass = await buy(c, season.productId);
  await query("UPDATE shows SET starts_at=now()-interval '2 days', ends_at=now()-interval '2 days'+interval '3 hours' WHERE id=$1", [first.showId]);
  assert.equal((await handoverCodes(scanner, pass.tokens[0]))[pass.ticketIds[0]], 'AVAILABLE', 'one programme left');
  await query("UPDATE shows SET starts_at=now()-interval '1 day', ends_at=now()-interval '1 day'+interval '3 hours' WHERE id=$1", [second.showId]);
  assert.equal((await handoverCodes(scanner, pass.tokens[0]))[pass.ticketIds[0]], 'PROGRAMME_ENDED');
});

test('closing online sales (master switch and one programme) does not invalidate tickets already bought', { skip }, async () => {
  const owner = await staffUser('owner');
  await settings.setHandoverEnabled(owner, { enabled: true, reason: 'test' });
  const show = await makeShow({ title: 'Closed Sales', startsInMinutes: 30, allocation: 10 });
  const scanner = await staffUser('scanner'); // after the programmes: scopes cover existing ones
  const c = await customer('Bought Before Closure');
  const t = await buy(c, show.productId, 2);
  await settings.setSalesControl(owner, { control: 'ONLINE_BOOKING', open: false, reason: 'test' });
  await performanceSales.setPerformanceSales(owner, show.showId, { open: false });
  // New purchases are refused…
  const other = await makeUser();
  await assert.rejects(commerce.reserve(other, { productId: show.productId, quantity: 1, version: 1 }, randomUUID()));
  // …but bought tickets still admit and can still be collected.
  assert.equal((await admit(scanner, show.showId, t.tokens[0])).result, 'ADMITTED');
  assert.equal((await handoverCodes(scanner, t.tokens[1]))[t.ticketIds[1]], 'AVAILABLE');
});
