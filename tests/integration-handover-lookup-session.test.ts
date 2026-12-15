/**
 * Handover lookups are short sessions owned by the staff member who made them
 * (src/lib/handover.ts loadLookup): another account cannot use a copied lookup id, an old lookup
 * must be repeated, removed staff cannot finish one, signing out ends access, and several staff
 * can still look up the same customer independently. Local database only (loopback; truncated).
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { FakeRazorpay } from './helpers/fake-razorpay';
import { DB_AVAILABLE, assertLoopbackDatabase, checkoutSignature, makeShow, makeUser, resetDatabase, useLiveStagingEnv } from './helpers/fixtures';
import type { User } from '../src/lib/types';

const skip = !DB_AVAILABLE;
const fake = new FakeRazorpay();
const PASSWORD = 'correct horse battery staple';
let handover: typeof import('../src/lib/handover');
let settings: typeof import('../src/lib/operations-settings');
let commerce: typeof import('../src/lib/commerce');
let payments: typeof import('../src/lib/payments');
let security: typeof import('../src/lib/security');
let staff: typeof import('../src/lib/staff');
let auth: typeof import('../src/lib/auth');
let query: typeof import('../src/lib/db').query;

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
  auth = await import('../src/lib/auth');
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

async function staffUser(role: User['role'], name: string) {
  const contact = `${name.toLowerCase().replace(/\W+/g, '.')}-${randomUUID().slice(0, 6)}@staff.test`;
  await staff.upsertStaff({ contact, role, name, password: PASSWORD });
  return (await query<User>('SELECT id,contact,name,role FROM users WHERE contact=$1', [contact]))[0];
}
async function buy(c: User, productId: string, quantity: number) {
  const h = (await commerce.reserve(c, { productId, quantity, version: 1 }, randomUUID())) as { id: string };
  const order = await payments.createPaymentOrder(c, h.id);
  const p = fake.pay(order.orderId);
  await payments.verifyRazorpayCallback({ razorpay_order_id: order.orderId, razorpay_payment_id: p.id, razorpay_signature: checkoutSignature(order.orderId, p.id) }, c);
  const t = await query<{ id: string; encrypted_token: string }>(
    "SELECT t.id, c.encrypted_token FROM tickets t JOIN credentials c ON c.ticket_id=t.id AND c.status='ACTIVE' WHERE t.booking_id=$1 ORDER BY t.ordinal", [h.id]);
  return { ticketIds: t.map((x) => x.id), tokens: t.map((x) => security.decrypt(x.encrypted_token)) };
}
async function setup() {
  const owner = await staffUser('owner', 'Owner');
  await settings.setHandoverEnabled(owner, { enabled: true, reason: 'test' });
  const show = await makeShow({ title: 'Lookup Sessions', allocation: 20 });
  const c = await makeUser();
  await query("UPDATE users SET name='Session Customer' WHERE id=$1", [c.id]);
  const bought = await buy(c, show.productId, 4);
  const priya = await staffUser('scanner', 'Priya Scanner');
  const arjun = await staffUser('scanner', 'Arjun Scanner');
  return { owner, c, bought, priya, arjun };
}
async function lookup(who: User, token: string) {
  const r = await handover.lookupByQr(who, { token, requestId: randomUUID() });
  assert.equal(r.found, true, JSON.stringify(r));
  return (r as Extract<typeof r, { found: true }>).overview.lookupId;
}
const items = async () => (await query<{ n: number }>('SELECT count(*)::int n FROM physical_handover_items'))[0].n;

test('a lookup id copied to another staff account is useless: refresh and handover answer "scan again", nothing is recorded', { skip }, async () => {
  const { bought, priya, arjun } = await setup();
  const priyaLookup = await lookup(priya, bought.tokens[0]);
  await assert.rejects(handover.refreshOverview(arjun, priyaLookup), (e: { status?: number; message?: string }) => e.status === 404 && /Scan the customer again/.test(e.message ?? ''));
  await assert.rejects(handover.performHandover(arjun, { requestId: randomUUID(), lookupId: priyaLookup, ticketIds: [bought.ticketIds[0]] }),
    (e: { status?: number }) => e.status === 404);
  assert.equal(await items(), 0);
  // The owner of the lookup can still use it.
  const ok = await handover.performHandover(priya, { requestId: randomUUID(), lookupId: priyaLookup, ticketIds: [bought.ticketIds[0]] });
  assert.equal(ok.ok, true, JSON.stringify(ok));
});

test('an expired lookup is refused (LOOKUP_EXPIRED); a retry of a handover already recorded still returns its receipt', { skip }, async () => {
  const { bought, priya } = await setup();
  const id = await lookup(priya, bought.tokens[0]);
  const requestId = randomUUID();
  const first = await handover.performHandover(priya, { requestId, lookupId: id, ticketIds: [bought.ticketIds[0]] });
  assert.equal(first.ok, true);
  await query(`UPDATE scan_handover_events SET created_at = now() - interval '${handover.LOOKUP_TTL_MINUTES + 1} minutes' WHERE id=$1`, [id]);
  await assert.rejects(handover.performHandover(priya, { requestId: randomUUID(), lookupId: id, ticketIds: [bought.ticketIds[1]] }),
    (e: { code?: string }) => e.code === 'LOOKUP_EXPIRED');
  await assert.rejects(handover.refreshOverview(priya, id), (e: { code?: string }) => e.code === 'LOOKUP_EXPIRED');
  const replay = await handover.performHandover(priya, { requestId, lookupId: id, ticketIds: [bought.ticketIds[0]] });
  assert.equal(replay.ok, true, 'idempotent retry is answered before the lookup is checked');
  assert.equal(replay.ok && replay.replayed, true);
  assert.equal(replay.ok && replay.handover.reference, first.ok && first.handover.reference);
  assert.equal(await items(), 1);
  assert.equal(handover.LOOKUP_TTL_MINUTES, 30);
});

test('invalid, unknown and non-lookup ids are refused without detail', { skip }, async () => {
  const { bought, priya, owner } = await setup();
  await assert.rejects(handover.refreshOverview(priya, 'not-a-uuid'), (e: { status?: number }) => e.status === 400);
  await assert.rejects(handover.refreshOverview(priya, randomUUID()), (e: { status?: number }) => e.status === 404);
  // An event id that is not a successful lookup (the scanner switch event) is not a lookup.
  const switchEvent = (await query<{ id: string }>("SELECT id FROM scan_handover_events WHERE event_type='SCANNER_ENABLED' LIMIT 1"))[0].id;
  await assert.rejects(handover.refreshOverview(owner, switchEvent), (e: { status?: number }) => e.status === 404);
  void bought;
});

test('signing out ends the session; a removed staff member cannot finish a lookup they started', { skip }, async () => {
  const { bought, priya, arjun } = await setup();
  // Sign-out: the session no longer authenticates anyone (every handover route checks it).
  const session = await auth.loginStaff(arjun.contact, PASSWORD, 'gate');
  const token = (session as { sessionToken: string }).sessionToken;
  assert.equal((await auth.sessionUser(token))?.id, arjun.id);
  await auth.revokeSession(token);
  assert.equal(await auth.sessionUser(token), null);
  // Removal: sessions revoked, role removed — and the lookup made before removal cannot be used.
  const priyaSession = (await auth.loginStaff(priya.contact, PASSWORD, 'gate') as { sessionToken: string }).sessionToken;
  const id = await lookup(priya, bought.tokens[0]);
  await staff.revokeStaff(priya.contact, 'left the festival team');
  assert.equal(await auth.sessionUser(priyaSession), null, 'removal revokes every session');
  await assert.rejects(handover.performHandover(priya, { requestId: randomUUID(), lookupId: id, ticketIds: [bought.ticketIds[0]] }),
    (e: { status?: number }) => e.status === 404);
  assert.equal(await items(), 0);
});

test('two staff members look up the same customer independently and hand over different tickets at the same time', { skip }, async () => {
  const { bought, priya, arjun } = await setup();
  const [a, b] = await Promise.all([lookup(priya, bought.tokens[0]), lookup(arjun, bought.tokens[1])]);
  assert.notEqual(a, b);
  const [ra, rb] = await Promise.all([
    handover.performHandover(priya, { requestId: randomUUID(), lookupId: a, ticketIds: bought.ticketIds.slice(0, 2) }),
    handover.performHandover(arjun, { requestId: randomUUID(), lookupId: b, ticketIds: bought.ticketIds.slice(2) }),
  ]);
  assert.equal(ra.ok && rb.ok, true, JSON.stringify([ra, rb]));
  assert.equal(await items(), 4);
  // Both handovers are in the one central log, visible to both.
  const staffNames = (await query<{ staff_name: string }>("SELECT staff_name FROM scan_handover_events WHERE event_type='HANDOVER_SUCCESS' ORDER BY staff_name")).map((r) => r.staff_name);
  assert.deepEqual(staffNames, ['Arjun Scanner', 'Priya Scanner']);
});
