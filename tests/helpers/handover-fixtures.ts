/**
 * Shared setup for the physical-handover workflow and concurrency suites: real staff accounts, real
 * purchases through reserve → order → (fake) Razorpay payment, and thin wrappers around the real
 * lookup and handover functions. Local loopback database only (see fixtures.ts).
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { FakeRazorpay } from './fake-razorpay';
import { assertLoopbackDatabase, checkoutSignature, makeUser, useLiveStagingEnv as applyLiveStagingEnv } from './fixtures';
import type { User } from '../../src/lib/types';
import type { CustomerOverview } from '../../src/lib/handover';

export const fake = new FakeRazorpay();

export type Modules = {
  handover: typeof import('../../src/lib/handover');
  log: typeof import('../../src/lib/handover-log');
  settings: typeof import('../../src/lib/operations-settings');
  commerce: typeof import('../../src/lib/commerce');
  payments: typeof import('../../src/lib/payments');
  security: typeof import('../../src/lib/security');
  staff: typeof import('../../src/lib/staff');
  query: typeof import('../../src/lib/db').query;
};

export async function loadModules(poolMax = 60): Promise<Modules> {
  applyLiveStagingEnv();
  process.env.DB_POOL_MAX = String(poolMax);
  assertLoopbackDatabase();
  fake.install();
  return {
    handover: await import('../../src/lib/handover'),
    log: await import('../../src/lib/handover-log'),
    settings: await import('../../src/lib/operations-settings'),
    commerce: await import('../../src/lib/commerce'),
    payments: await import('../../src/lib/payments'),
    security: await import('../../src/lib/security'),
    staff: await import('../../src/lib/staff'),
    query: (await import('../../src/lib/db')).query,
  };
}

export function helpers(m: Modules) {
  async function staffUser(role: User['role'], name = role + ' person') {
    const contact = `${role}-${randomUUID().slice(0, 8)}@staff.test`;
    await m.staff.upsertStaff({ contact, role, name, password: 'correct horse battery staple' });
    return (await m.query<User>('SELECT id,contact,name,role FROM users WHERE contact=$1', [contact]))[0];
  }

  /** A real purchase. Returns the booking and the QR tokens of its tickets. */
  async function buy(customer: User, productId: string, quantity = 1) {
    const h = (await m.commerce.reserve(customer, { productId, quantity, version: 1 }, randomUUID())) as { id: string; reference: string };
    const order = await m.payments.createPaymentOrder(customer, h.id);
    const p = fake.pay(order.orderId);
    await m.payments.verifyRazorpayCallback({ razorpay_order_id: order.orderId, razorpay_payment_id: p.id, razorpay_signature: checkoutSignature(order.orderId, p.id) }, customer);
    const tickets = await m.query<{ id: string; reference: string; encrypted_token: string }>(
      "SELECT t.id, t.reference, c.encrypted_token FROM tickets t JOIN credentials c ON c.ticket_id=t.id AND c.status='ACTIVE' WHERE t.booking_id=$1 ORDER BY t.ordinal", [h.id]);
    return { bookingId: h.id, reference: h.reference, ticketIds: tickets.map((t) => t.id), tokens: tickets.map((t) => m.security.decrypt(t.encrypted_token)) };
  }

  async function customer(name = 'Ananya Sen') {
    const u = await makeUser();
    await m.query('UPDATE users SET name=$1 WHERE id=$2', [name, u.id]);
    return { ...u, name };
  }

  async function enable(on = true) {
    const owner = await staffUser('owner', 'Owner One');
    await m.settings.setHandoverEnabled(owner, { enabled: on, reason: 'test' });
    return owner;
  }

  const qr = (who: User, token: string) => m.handover.lookupByQr(who, { token, requestId: randomUUID() });
  const byEmail = (who: User, email: string) => m.handover.lookupByEmail(who, { email, requestId: randomUUID() });
  const found = <T extends { found: boolean }>(r: T) => { assert.equal(r.found, true, JSON.stringify(r)); return r as Extract<T, { found: true }>; };
  const confirm = (who: User, lookupId: string, ticketIds: string[], extra: Record<string, unknown> = {}) =>
    m.handover.performHandover(who, { requestId: randomUUID(), lookupId, ticketIds, ...extra });
  const units = (o: CustomerOverview) => [...o.daily, ...o.season].flatMap((g) => g.units);
  const available = (o: CustomerOverview) => units(o).filter((u) => u.status === 'AVAILABLE').map((u) => u.ticketId);

  return { staffUser, buy, customer, enable, qr, byEmail, found, confirm, units, available };
}

/**
 * Everything sales, inventory, payments and admission own. Scanning and handover must leave all of
 * it unchanged (they may only add handover and log rows).
 */
export async function salesSnapshot(query: Modules['query']) {
  const one = async (sql: string) => (await query<Record<string, unknown>>(sql))[0];
  return {
    pools: await one('SELECT sum(allocation)::int allocation, sum(held)::int held, sum(committed)::int sold, sum(allocation-held-committed)::int available, sum(version)::int versions FROM pools'),
    movements: await one('SELECT count(*)::int n FROM movements'),
    bookings: await one("SELECT count(*)::int n, sum(quantity)::int quantity, sum(total)::bigint total, string_agg(status, ',' ORDER BY id) statuses FROM bookings"),
    tickets: await one("SELECT count(*)::int n, string_agg(status, ',' ORDER BY id) statuses FROM tickets"),
    credentials: await one("SELECT count(*)::int n, string_agg(status || digest, ',' ORDER BY id) states FROM credentials"),
    payments: await one("SELECT count(*)::int n, sum(amount)::bigint amount, string_agg(state, ',' ORDER BY id) states FROM payments"),
    paymentAttempts: await one('SELECT count(*)::int n FROM payment_attempts'),
    refunds: await one('SELECT count(*)::int n, coalesce(sum(amount),0)::bigint amount FROM refunds'),
    admissions: await one('SELECT count(*)::int n FROM admissions'),
    entitlements: await one("SELECT count(*)::int n, string_agg(status, ',' ORDER BY ticket_id, show_id) statuses FROM entitlements"),
  };
}
