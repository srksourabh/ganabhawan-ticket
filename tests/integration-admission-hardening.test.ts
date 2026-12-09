/**
 * Programme admission (the door scan, /gate/admission) hardening, against a local database:
 *  - a scan request id replays ONLY the same scan (staff, ticket, show, gate, device); reuse → 409
 *  - concurrent requests with the same id give one result, never a 500
 *  - malformed ids are a 400, never a database error
 *  - a cancelled or refunded booking never admits, even if its QR credential is still ACTIVE
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { FakeRazorpay } from './helpers/fake-razorpay';
import { DB_AVAILABLE, assertLoopbackDatabase, checkoutSignature, makeShow, makeUser, resetDatabase, useLiveStagingEnv } from './helpers/fixtures';
import type { User } from '../src/lib/types';

const skip = !DB_AVAILABLE;
const fake = new FakeRazorpay();
let admission: typeof import('../src/lib/admission');
let commerce: typeof import('../src/lib/commerce');
let payments: typeof import('../src/lib/payments');
let security: typeof import('../src/lib/security');
let staff: typeof import('../src/lib/staff');
let query: typeof import('../src/lib/db').query;

before(async () => {
  if (skip) return;
  useLiveStagingEnv();
  process.env.DB_POOL_MAX = '40';
  assertLoopbackDatabase();
  fake.install();
  admission = await import('../src/lib/admission');
  commerce = await import('../src/lib/commerce');
  payments = await import('../src/lib/payments');
  security = await import('../src/lib/security');
  staff = await import('../src/lib/staff');
  ({ query } = await import('../src/lib/db'));
});
after(async () => {
  fake.uninstall();
  if (!skip) await (await import('../src/lib/db')).pool.end();
});
beforeEach(async () => {
  if (skip) return;
  useLiveStagingEnv();
  fake.reset();
  await resetDatabase();
});

async function scanner() {
  const contact = `scanner-${randomUUID().slice(0, 6)}@staff.test`;
  await staff.upsertStaff({ contact, role: 'scanner', password: 'correct horse battery staple' });
  return (await query<User>('SELECT id,contact,name,role FROM users WHERE contact=$1', [contact]))[0];
}

async function doorOpenShow() {
  const show = await makeShow({ allocation: 20 });
  await query("UPDATE shows SET starts_at=now() + interval '30 minutes', ends_at=now() + interval '150 minutes' WHERE id=$1", [show.showId]);
  return show;
}

async function buy(productId: string, quantity = 2) {
  const user = await makeUser();
  const h = (await commerce.reserve(user, { productId, quantity, version: 1 }, randomUUID())) as { id: string };
  const order = await payments.createPaymentOrder(user, h.id);
  const p = fake.pay(order.orderId);
  await payments.verifyRazorpayCallback({ razorpay_order_id: order.orderId, razorpay_payment_id: p.id, razorpay_signature: checkoutSignature(order.orderId, p.id) }, user);
  const tokens = (await query<{ encrypted_token: string }>(
    "SELECT c.encrypted_token FROM credentials c JOIN tickets t ON t.id=c.ticket_id WHERE t.booking_id=$1 AND c.status='ACTIVE' ORDER BY t.ordinal", [h.id]))
    .map((r) => security.decrypt(r.encrypted_token));
  return { bookingId: h.id, tokens };
}

const scan = (who: User, showId: string, ticketToken: string, requestId: string = randomUUID(), gate = 'gate-one') =>
  admission.admit(who, { requestId, ticketToken, showId, gateId: gate, deviceId: gate });

test('a request id replays only the identical scan; reusing it for another ticket is refused, never a false ADMITTED', { skip }, async () => {
  const show = await doorOpenShow();
  const { tokens } = await buy(show.productId);
  const s = await scanner();
  const id = randomUUID();
  const first = await scan(s, show.showId, tokens[0], id);
  assert.equal(first.result, 'ADMITTED');
  assert.deepEqual(await scan(s, show.showId, tokens[0], id), first, 'a retry of the same scan replays it');
  await assert.rejects(scan(s, show.showId, tokens[1], id), (e: { status?: number; code?: string }) => e.status === 409 && e.code === 'IDEMPOTENCY_KEY_REUSED');
  await assert.rejects(scan(s, show.showId, tokens[0], id, 'gate-two'), (e: { code?: string }) => e.code === 'IDEMPOTENCY_KEY_REUSED');
  await assert.rejects(scan(await scanner(), show.showId, tokens[0], id), (e: { code?: string }) => e.code === 'IDEMPOTENCY_KEY_REUSED');
  assert.equal((await query('SELECT count(*)::int n FROM admissions'))[0].n, 1, 'the second ticket was NOT admitted');
  assert.equal((await scan(s, show.showId, tokens[1])).result, 'ADMITTED', 'it is admitted with its own request id');
});

test('the same request id sent 5 times at once: one admission, identical answers, no server error', { skip }, async () => {
  const show = await doorOpenShow();
  const { tokens } = await buy(show.productId);
  const s = await scanner();
  const id = randomUUID();
  const results = await Promise.all(Array.from({ length: 5 }, () => scan(s, show.showId, tokens[0], id)));
  assert.ok(results.every((r) => JSON.stringify(r) === JSON.stringify(results[0])));
  assert.equal(results[0].result, 'ADMITTED');
  assert.equal((await query('SELECT count(*)::int n FROM admissions'))[0].n, 1);
});

test('malformed request, show or token values are a 400, not a 500', { skip }, async () => {
  const show = await doorOpenShow();
  const { tokens } = await buy(show.productId);
  const s = await scanner();
  await assert.rejects(scan(s, show.showId, tokens[0], 'not-a-uuid'), (e: { status?: number }) => e.status === 400);
  await assert.rejects(scan(s, 'nope', tokens[0]), (e: { status?: number }) => e.status === 400);
  await assert.rejects(scan(s, show.showId, ''), (e: { status?: number }) => e.status === 400);
  await assert.rejects(scan(s, show.showId, 'x'.repeat(600)), (e: { status?: number }) => e.status === 400);
});

test('a cancelled or refunded booking is denied at the door even if its QR credential was left ACTIVE', { skip }, async () => {
  const show = await doorOpenShow();
  const cancelled = await buy(show.productId, 1);
  const refunded = await buy(show.productId, 1);
  const fine = await buy(show.productId, 1);
  // Simulate a cancel/refund path that did not revoke the credential (defence in depth).
  await query("UPDATE bookings SET status='CANCELLED' WHERE id=$1", [cancelled.bookingId]);
  await query("INSERT INTO refunds(booking_id,payment_id,amount,reason,state) SELECT booking_id,id,amount,'test','SUCCEEDED' FROM payments WHERE booking_id=$1", [refunded.bookingId]);
  const s = await scanner();
  for (const token of [cancelled.tokens[0], refunded.tokens[0]]) {
    const r = await scan(s, show.showId, token);
    assert.equal(r.result, 'DENIED');
    assert.match(String((r as { reason?: string }).reason), /cancelled or refunded/);
  }
  assert.equal((await query("SELECT count(*)::int n FROM scan_requests WHERE code='BOOKING_INACTIVE'"))[0].n, 2);
  assert.equal((await scan(s, show.showId, fine.tokens[0])).result, 'ADMITTED');
  assert.equal((await query('SELECT count(*)::int n FROM admissions'))[0].n, 1);
});
