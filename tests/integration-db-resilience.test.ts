/**
 * Database connection failures (src/lib/db.ts) before, during and after a handover confirmation,
 * caused for real: a trigger terminates the server process of the very connection running the
 * statement (pg_terminate_backend(pg_backend_pid())), and idle pool connections are killed from
 * outside. Expected: no crash, a 503 (DB_UNAVAILABLE = nothing saved, OUTCOME_UNKNOWN = lost
 * during COMMIT), nothing half-saved, and a retry with the same request id records exactly once.
 * Local database only (loopback; tables truncated; the test triggers are dropped afterwards).
 */
import test, { after, afterEach, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { FakeRazorpay } from './helpers/fake-razorpay';
import { DB_AVAILABLE, assertLoopbackDatabase, checkoutSignature, makeShow, makeUser, resetDatabase, useLiveStagingEnv } from './helpers/fixtures';
import type { User } from '../src/lib/types';

const skip = !DB_AVAILABLE;
const fake = new FakeRazorpay();
let handover: typeof import('../src/lib/handover');
let settings: typeof import('../src/lib/operations-settings');
let commerce: typeof import('../src/lib/commerce');
let payments: typeof import('../src/lib/payments');
let security: typeof import('../src/lib/security');
let staff: typeof import('../src/lib/staff');
let db: typeof import('../src/lib/db');

/** A separate connection (not the app's pool) to install triggers and kill connections. */
async function admin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}
const KILL_FN = `CREATE OR REPLACE FUNCTION test_kill_own_connection() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN PERFORM pg_terminate_backend(pg_backend_pid()); RETURN NEW; END $$`;
async function dropTriggers() {
  await admin(async (c) => {
    await c.query('DROP TRIGGER IF EXISTS test_kill_lookup ON scan_handover_events');
    await c.query('DROP TRIGGER IF EXISTS test_kill_during ON physical_handover_items');
    await c.query('DROP TRIGGER IF EXISTS test_kill_commit ON physical_handovers');
    await c.query('DROP FUNCTION IF EXISTS test_kill_own_connection()');
  });
}

before(async () => {
  if (skip) return;
  useLiveStagingEnv();
  assertLoopbackDatabase();
  fake.install();
  handover = await import('../src/lib/handover');
  settings = await import('../src/lib/operations-settings');
  commerce = await import('../src/lib/commerce');
  payments = await import('../src/lib/payments');
  security = await import('../src/lib/security');
  staff = await import('../src/lib/staff');
  db = await import('../src/lib/db');
});
after(async () => {
  fake.uninstall();
  if (!skip) await db.pool.end();
});
beforeEach(async () => {
  if (skip) return;
  useLiveStagingEnv();
  fake.reset();
  await resetDatabase();
});
afterEach(async () => { if (!skip) await dropTriggers(); });

async function setup() {
  const owner = await (async () => {
    const contact = `owner-${randomUUID().slice(0, 6)}@staff.test`;
    await staff.upsertStaff({ contact, role: 'owner', name: 'Owner', password: 'correct horse battery staple' });
    return (await db.query<User>('SELECT id,contact,name,role FROM users WHERE contact=$1', [contact]))[0];
  })();
  await settings.setHandoverEnabled(owner, { enabled: true, reason: 'test' });
  const show = await makeShow({ title: 'Resilience', allocation: 20 });
  const c = await makeUser();
  await db.query("UPDATE users SET name='Resilient Customer' WHERE id=$1", [c.id]);
  const h = (await commerce.reserve(c, { productId: show.productId, quantity: 3, version: 1 }, randomUUID())) as { id: string };
  const order = await payments.createPaymentOrder(c, h.id);
  const p = fake.pay(order.orderId);
  await payments.verifyRazorpayCallback({ razorpay_order_id: order.orderId, razorpay_payment_id: p.id, razorpay_signature: checkoutSignature(order.orderId, p.id) }, c);
  const t = await db.query<{ id: string; encrypted_token: string }>(
    "SELECT t.id, c.encrypted_token FROM tickets t JOIN credentials c ON c.ticket_id=t.id AND c.status='ACTIVE' WHERE t.booking_id=$1 ORDER BY t.ordinal", [h.id]);
  const contact = `scanner-${randomUUID().slice(0, 6)}@staff.test`;
  await staff.upsertStaff({ contact, role: 'scanner', name: 'Resilient Scanner', password: 'correct horse battery staple' });
  const scanner = (await db.query<User>('SELECT id,contact,name,role FROM users WHERE contact=$1', [contact]))[0];
  return { scanner, ticketIds: t.map((x) => x.id), tokens: t.map((x) => security.decrypt(x.encrypted_token)) };
}
async function lookup(scanner: User, token: string) {
  const r = await handover.lookupByQr(scanner, { token, requestId: randomUUID() });
  assert.equal(r.found, true);
  return (r as Extract<typeof r, { found: true }>).overview.lookupId;
}
const counts = async () => (await db.query<{ h: number; i: number; e: number }>(
  "SELECT (SELECT count(*)::int FROM physical_handovers) h, (SELECT count(*)::int FROM physical_handover_items) i, (SELECT count(*)::int FROM scan_handover_events WHERE event_type='HANDOVER_SUCCESS') e"))[0];
const unavailable = (code: 'DB_UNAVAILABLE' | 'OUTCOME_UNKNOWN') => (e: unknown) => {
  assert.ok(e instanceof db.DatabaseUnavailableError, String(e));
  assert.equal((e as { status: number }).status, 503);
  assert.equal((e as { code: string }).code, code);
  assert.doesNotMatch((e as Error).message, /postgres:\/\/|password/i);
  return true;
};

test('idle pool connections killed by the server: no crash, the next query reconnects', { skip }, async () => {
  await Promise.all(Array.from({ length: 4 }, () => db.query('SELECT pg_sleep(0.05)')));
  const killed = await admin(async (c) => (await c.query(
    'SELECT count(*)::int n FROM (SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type=$1) x', ['client backend'])).rows[0].n);
  assert.ok(killed >= 1, 'pool connections were open');
  await new Promise((r) => setTimeout(r, 300)); // 'error' events on idle clients arrive here
  assert.equal((await db.query<{ ok: number }>('SELECT 1 ok'))[0].ok, 1);
});

test('before confirmation: the connection drops while recording the lookup → 503 DB_UNAVAILABLE, nothing saved', { skip }, async () => {
  const s = await setup();
  await admin(async (c) => {
    await c.query(KILL_FN);
    await c.query("CREATE TRIGGER test_kill_lookup BEFORE INSERT ON scan_handover_events FOR EACH ROW WHEN (NEW.event_type='QR_SCAN_SUCCESS') EXECUTE FUNCTION test_kill_own_connection()");
  });
  await assert.rejects(handover.lookupByQr(s.scanner, { token: s.tokens[0], requestId: randomUUID() }), unavailable('DB_UNAVAILABLE'));
  assert.equal((await db.query<{ n: number }>("SELECT count(*)::int n FROM scan_handover_events WHERE event_type='QR_SCAN_SUCCESS'"))[0].n, 0);
  await dropTriggers();
  assert.ok(await lookup(s.scanner, s.tokens[0]), 'works again once the database is back');
});

test('during confirmation: the connection drops mid-transaction → 503 DB_UNAVAILABLE, nothing half-saved; the retry records once', { skip }, async () => {
  const s = await setup();
  const id = await lookup(s.scanner, s.tokens[0]);
  await admin(async (c) => {
    await c.query(KILL_FN);
    await c.query('CREATE TRIGGER test_kill_during BEFORE INSERT ON physical_handover_items FOR EACH ROW EXECUTE FUNCTION test_kill_own_connection()');
  });
  const requestId = randomUUID();
  const input = { requestId, lookupId: id, ticketIds: s.ticketIds.slice(0, 2) };
  await assert.rejects(handover.performHandover(s.scanner, input), unavailable('DB_UNAVAILABLE'));
  assert.deepEqual(await counts(), { h: 0, i: 0, e: 0 }, 'all or nothing');
  await dropTriggers();
  const retry = await handover.performHandover(s.scanner, input);
  assert.equal(retry.ok, true, JSON.stringify(retry));
  assert.deepEqual(await counts(), { h: 1, i: 2, e: 1 });
});

test('at COMMIT: the connection drops while committing → 503 OUTCOME_UNKNOWN (never "success" or "not recorded"); retries record exactly once', { skip }, async () => {
  const s = await setup();
  const id = await lookup(s.scanner, s.tokens[0]);
  await admin(async (c) => {
    await c.query(KILL_FN);
    // A deferred constraint trigger runs inside COMMIT itself.
    await c.query('CREATE CONSTRAINT TRIGGER test_kill_commit AFTER INSERT ON physical_handovers DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION test_kill_own_connection()');
  });
  const input = { requestId: randomUUID(), lookupId: id, ticketIds: [s.ticketIds[2]] };
  await assert.rejects(handover.performHandover(s.scanner, input), unavailable('OUTCOME_UNKNOWN'));
  await dropTriggers();
  const first = await handover.performHandover(s.scanner, input);
  const second = await handover.performHandover(s.scanner, input);
  assert.equal(first.ok && second.ok, true);
  assert.equal(second.ok && second.replayed, true);
  assert.deepEqual(await counts(), { h: 1, i: 1, e: 1 });
  // The rest of the system still works on the same pool.
  assert.equal((await db.query<{ ok: number }>('SELECT 1 ok'))[0].ok, 1);
});

test('connection errors are recognised; query and data errors are not', { skip }, () => {
  const yes = [Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' }), Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }), new Error('Connection terminated unexpectedly'), Object.assign(new Error('wrapped'), { sourceError: Object.assign(new Error('x'), { name: 'TimeoutError' }) })];
  const no = [Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' }), Object.assign(new Error('syntax error'), { code: '42601' }), new db.DatabaseUnavailableError()];
  for (const e of yes) assert.equal(db.isConnectionError(e), true, e.message);
  for (const e of no) assert.equal(db.isConnectionError(e), false, (e as Error).message);
});
