/**
 * Physical ticket handover (/gate): the real lookup, eligibility, handover, duplicate-prevention,
 * idempotency, logging and reporting code against a local database (loopback only; tables are
 * truncated). Payments go through the fake Razorpay. Nothing here touches production.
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
let log: typeof import('../src/lib/handover-log');
let settings: typeof import('../src/lib/operations-settings');
let commerce: typeof import('../src/lib/commerce');
let payments: typeof import('../src/lib/payments');
let security: typeof import('../src/lib/security');
let staff: typeof import('../src/lib/staff');
let auth: typeof import('../src/lib/auth');
let admission: typeof import('../src/lib/admission');
let policy: typeof import('../src/lib/admin-policy');
let query: typeof import('../src/lib/db').query;

before(async () => {
  if (skip) return;
  useLiveStagingEnv();
  process.env.DB_POOL_MAX = '60';
  assertLoopbackDatabase();
  fake.install();
  handover = await import('../src/lib/handover');
  log = await import('../src/lib/handover-log');
  settings = await import('../src/lib/operations-settings');
  commerce = await import('../src/lib/commerce');
  payments = await import('../src/lib/payments');
  security = await import('../src/lib/security');
  staff = await import('../src/lib/staff');
  auth = await import('../src/lib/auth');
  admission = await import('../src/lib/admission');
  policy = await import('../src/lib/admin-policy');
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
  delete process.env.RAZORPAY_MODE;
  fake.reset();
  await resetDatabase();
});

async function staffUser(role: User['role'], name = role + ' person') {
  const contact = `${role}-${randomUUID().slice(0, 6)}@staff.test`;
  await staff.upsertStaff({ contact, role, name, password: 'correct horse battery staple' });
  return (await query<User>('SELECT id,contact,name,role FROM users WHERE contact=$1', [contact]))[0];
}

/** A customer (with a name) buying through the real reserve → order → payment flow. Returns the QR tokens. */
async function buy(customer: User, productId: string, quantity = 1, version = 1) {
  const h = (await commerce.reserve(customer, { productId, quantity, version }, randomUUID())) as { id: string; reference: string };
  const order = await payments.createPaymentOrder(customer, h.id);
  const p = fake.pay(order.orderId);
  await payments.verifyRazorpayCallback({ razorpay_order_id: order.orderId, razorpay_payment_id: p.id, razorpay_signature: checkoutSignature(order.orderId, p.id) }, customer);
  const tickets = await query<{ id: string; reference: string; encrypted_token: string }>(
    "SELECT t.id, t.reference, c.encrypted_token FROM tickets t JOIN credentials c ON c.ticket_id=t.id AND c.status='ACTIVE' WHERE t.booking_id=$1 ORDER BY t.ordinal", [h.id]);
  return { bookingId: h.id, reference: h.reference, ticketIds: tickets.map((t) => t.id), tokens: tickets.map((t) => security.decrypt(t.encrypted_token)) };
}

async function customer(name = 'Ananya Sen') {
  const u = await makeUser();
  await query('UPDATE users SET name=$1 WHERE id=$2', [name, u.id]);
  return { ...u, name };
}

async function enable(on = true) {
  const owner = await staffUser('owner', 'Owner One');
  await settings.setHandoverEnabled(owner, { enabled: on, reason: 'test' });
  return owner;
}

const qr = (who: User, token: string, requestId = randomUUID()) => handover.lookupByQr(who, { token, requestId });
const byEmail = (who: User, email: string, bookingReference?: string) => handover.lookupByEmail(who, { email, bookingReference, requestId: randomUUID() });
const found = <T extends { found: boolean }>(r: T) => { assert.equal(r.found, true, JSON.stringify(r)); return r as Extract<T, { found: true }>; };
const confirm = (who: User, lookupId: string, ticketIds: string[], extra: Record<string, unknown> = {}) =>
  handover.performHandover(who, { requestId: randomUUID(), lookupId, ticketIds, ...extra });
const available = (o: import('../src/lib/handover').CustomerOverview) => [...o.daily, ...o.season].flatMap((g) => g.units).filter((u) => u.status === 'AVAILABLE').map((u) => u.ticketId);

/** A festival with two daily programmes and one All Together pass, and a customer who bought 2 + 3 + 1. */
async function mixedCustomer() {
  const macbeth = await makeShow({ title: 'Macbeth 2.0', allocation: 40 });
  const partha = await makeShow({ title: 'Pratham Partha', allocation: 40, startsInMinutes: 8 * 24 * 60 });
  const season = await makeSeason([macbeth, partha]);
  const c = await customer();
  const daily1 = await buy(c, macbeth.productId, 2);
  const daily2 = await buy(c, partha.productId, 3);
  const pass = await buy(c, season.productId, 1);
  return { macbeth, partha, season, c, daily1, daily2, pass };
}

// --- A. scanner controls ----------------------------------------------------------------------
test('scanner starts DISABLED: lookups and handovers are refused by the server, logs stay readable', { skip }, async () => {
  const s = await settings.loadOperationsSettings();
  assert.equal(s.handoverEnabled, false, 'migration default: disabled until an administrator enables it');
  const { daily1, c } = await mixedCustomer();
  const scanner = await staffUser('scanner');
  await assert.rejects(qr(scanner, daily1.tokens[0]), (e: { status?: number; code?: string }) => e.status === 423 && e.code === 'HANDOVER_DISABLED');
  await assert.rejects(byEmail(scanner, c.contact), (e: { code?: string }) => e.code === 'HANDOVER_DISABLED');
  await assert.rejects(handover.performHandover(scanner, { requestId: randomUUID(), lookupId: randomUUID(), ticketIds: daily1.ticketIds }), (e: { status?: number }) => e.status === 404 || e.status === 423);
  const page = await log.listEvents(log.parseLogFilters(new URLSearchParams()), scanner.id);
  assert.ok(Array.isArray(page.rows), 'the log is readable while disabled');
  assert.equal((await query('SELECT count(*)::int n FROM physical_handovers'))[0].n, 0);
});

test('scanner switch: audited with previous/new state, persisted, and only owner/inventory may change it', { skip }, async () => {
  const owner = await enable(true);
  const after = await settings.loadOperationsSettings();
  assert.equal(after.handoverEnabled, true);
  assert.equal(after.handoverChangedByName, 'Owner One');
  const history = await log.settingHistory(['SCANNER_ENABLED', 'SCANNER_DISABLED']);
  assert.equal(history[0].eventType, 'SCANNER_ENABLED');
  assert.equal(history[0].previous, false);
  assert.equal(history[0].next, true);
  assert.equal(history[0].staffId, owner.id);
  assert.equal(history[0].reason, 'test');
  assert.equal((await query("SELECT count(*)::int n FROM audit_events WHERE action='handover.enable'"))[0].n, 1);
  for (const role of ['scanner', 'supervisor', 'finance', 'desk', 'customer'] as const) {
    const who = role === 'customer' ? await makeUser() : await staffUser(role);
    assert.throws(() => auth.assertRole(who, policy.ADMIN_POLICY.scanner), (e: { status?: number }) => e.status === 403, role);
  }
  auth.assertRole(await staffUser('inventory'), policy.ADMIN_POLICY.scanner);
  await settings.setHandoverEnabled(owner, { enabled: false });
  assert.equal((await settings.loadOperationsSettings()).handoverEnabled, false);
  await assert.rejects(settings.setHandoverEnabled(owner, { enabled: 'yes' }), (e: { status?: number }) => e.status === 400);
});

// --- C. QR and email lookup -------------------------------------------------------------------
test('any one QR code of a customer lists ALL their purchases: 2 Macbeth + 3 Pratham Partha + 1 All Together = 6 units', { skip }, async () => {
  await enable();
  const { daily2, c } = await mixedCustomer();
  const scanner = await staffUser('scanner', 'Rahul Scanner');
  const r = found(await qr(scanner, daily2.tokens[1]));
  const o = r.overview;
  assert.equal(r.alreadyScanned, false);
  assert.equal(o.customer.id, c.id);
  assert.equal(o.customer.name, 'Ananya Sen');
  assert.equal(o.customer.email, c.contact);
  assert.deepEqual({ eligible: o.totals.eligible, handedOver: o.totals.handedOver, remaining: o.totals.remaining, daily: o.totals.daily, season: o.totals.season },
    { eligible: 6, handedOver: 0, remaining: 6, daily: 5, season: 1 });
  assert.equal(o.daily.length, 2);
  assert.deepEqual(o.daily.map((g) => [g.title, g.purchased, g.zone]), [['Macbeth 2.0', 2, 'Premier'], ['Pratham Partha', 3, 'Premier']]);
  assert.equal(o.season.length, 1);
  assert.equal(o.season[0].purchased, 1, 'one pass = one collection unit, NOT one per covered programme');
  assert.equal(o.season[0].programmes.length, 2, 'covered programmes are listed separately');
  assert.equal(o.state, 'NONE_COLLECTED');
  assert.equal(o.scanned?.ticketReference, daily2.reference + '-2');
  const ev = (await query("SELECT * FROM scan_handover_events WHERE event_type='QR_SCAN_SUCCESS'"))[0];
  assert.equal(ev.customer_id, c.id);
  assert.equal(ev.staff_name, 'Rahul Scanner');
  assert.deepEqual(ev.ticket_references, [daily2.reference + '-2']);
  const leak = await query("SELECT count(*)::int n FROM scan_handover_events WHERE detail::text LIKE '%' || $1 || '%' OR array_to_string(ticket_references,',') LIKE '%' || $1 || '%'", [daily2.tokens[1]]);
  assert.equal(leak[0].n, 0, 'QR secrets are never stored in the log');
  assert.equal(JSON.stringify(r).includes(daily2.tokens[1]), false, 'nor returned');
});

test('invalid and revoked QR codes identify nobody and are logged as QR_SCAN_INVALID', { skip }, async () => {
  await enable();
  const { daily1 } = await mixedCustomer();
  const scanner = await staffUser('scanner');
  for (const token of ['not-a-ticket', daily1.tokens[0].slice(0, -2) + 'xx', "' OR 1=1 --"]) {
    const r = await qr(scanner, token);
    assert.equal(r.found, false);
    assert.equal(!r.found && r.code, 'QR_INVALID');
    assert.equal(JSON.stringify(r).includes('Ananya'), false, 'no customer data for an invalid code');
  }
  await query("UPDATE credentials SET status='REVOKED' WHERE ticket_id=$1", [daily1.ticketIds[0]]);
  const revoked = await qr(scanner, daily1.tokens[0]);
  assert.equal(!revoked.found && revoked.code, 'QR_REVOKED');
  assert.equal(JSON.stringify(revoked).includes('Ananya'), false);
  assert.equal((await query("SELECT count(*)::int n FROM scan_handover_events WHERE event_type='QR_SCAN_INVALID'"))[0].n, 4);
  await assert.rejects(qr(scanner, ''), (e: { status?: number }) => e.status === 400);
  await assert.rejects(qr(scanner, 'x'.repeat(600)), (e: { status?: number }) => e.status === 400);
});

test('email lookup: exact match after normalising (case, spaces), unknown email, and ambiguous records need a booking reference', { skip }, async () => {
  await enable();
  const { c, daily1 } = await mixedCustomer();
  const scanner = await staffUser('scanner');
  const exact = found(await byEmail(scanner, '  ' + c.contact.toUpperCase() + ' '));
  assert.equal(exact.overview.customer.id, c.id);
  assert.equal(exact.overview.totals.eligible, 6);
  const none = await byEmail(scanner, 'nobody-' + c.contact);
  assert.equal(!none.found && none.code, 'EMAIL_NOT_FOUND');
  const partial = await byEmail(scanner, c.contact.slice(1));
  assert.equal(partial.found, false, 'no partial matching');
  await assert.rejects(byEmail(scanner, 'not an email'), (e: { status?: number }) => e.status === 400);
  // Two legacy customer records for the same address (different letter case): never merged.
  const shared = 'Shared.Person@Example.test';
  const a = (await query<User>("INSERT INTO users(contact,name) VALUES($1,'Shared A') RETURNING id,contact,name,role", [shared]))[0];
  await query("INSERT INTO users(contact,name) VALUES($1,'Shared B')", [shared.toLowerCase()]);
  await query('UPDATE bookings SET user_id=$1 WHERE id=$2', [a.id, daily1.bookingId]);
  const ambiguous = await byEmail(scanner, shared);
  assert.equal(!ambiguous.found && ambiguous.code, 'EMAIL_AMBIGUOUS');
  const resolved = found(await byEmail(scanner, shared, daily1.reference));
  assert.equal(resolved.overview.customer.id, a.id);
  assert.equal(resolved.overview.totals.eligible, 2, 'only the bookings of the record the reference belongs to');
  const types = (await query<{ event_type: string }>('SELECT event_type FROM scan_handover_events ORDER BY seq')).map((r) => r.event_type);
  assert.deepEqual(types, ['SCANNER_ENABLED', 'EMAIL_LOOKUP_SUCCESS', 'EMAIL_LOOKUP_NO_RESULT', 'EMAIL_LOOKUP_NO_RESULT', 'EMAIL_LOOKUP_AMBIGUOUS', 'EMAIL_LOOKUP_SUCCESS']);
});

test('email lookups are rate-limited per staff member', { skip }, async () => {
  await enable();
  const scanner = await staffUser('scanner');
  for (let i = 0; i < 40; i += 1) await byEmail(scanner, `nobody${i}@x.test`);
  await assert.rejects(byEmail(scanner, 'one-more@x.test'), (e: { status?: number }) => e.status === 429);
  const other = await staffUser('scanner');
  assert.equal((await byEmail(other, 'fine@x.test')).found, false, 'another staff member is not affected');
});

// --- D. physical handover ---------------------------------------------------------------------
test('partial collection, then the rest; previously handed-over tickets cannot be selected again', { skip }, async () => {
  await enable();
  const { daily1, daily2, pass, c } = await mixedCustomer();
  const s1 = await staffUser('scanner', 'Staff One');
  const first = found(await qr(s1, daily1.tokens[0]));
  const r1 = await confirm(s1, first.overview.lookupId, [daily1.ticketIds[0], daily2.ticketIds[0]]);
  assert.equal(r1.ok, true);
  if (!r1.ok) return;
  assert.match(r1.handover.reference, /^PH-[0-9A-F]{10}$/);
  assert.equal(r1.handover.daily, 2);
  assert.equal(r1.handover.season, 0);
  assert.equal(r1.handover.total, 2);
  assert.equal(r1.handover.staffName, 'Staff One');
  assert.equal(r1.handover.customer.id, c.id);
  assert.equal(r1.overview.totals.handedOver, 2);
  assert.equal(r1.overview.totals.remaining, 4);
  assert.equal(r1.overview.state, 'PARTIAL');

  // The customer comes back later with ANOTHER of their QR codes; another staff member serves them.
  const s2 = await staffUser('supervisor', 'Staff Two');
  const again = found(await qr(s2, pass.tokens[0]));
  assert.equal(again.alreadyScanned, false, 'this QR (the pass) was not handed over yet');
  assert.equal(again.overview.history.handovers.length, 1);
  assert.equal(again.overview.history.handovers[0].staffName, 'Staff One');
  assert.equal(again.overview.history.previousLookup?.staffName, 'Staff One');
  const rest = available(again.overview);
  assert.equal(rest.length, 4);
  const r2 = await confirm(s2, again.overview.lookupId, rest);
  assert.equal(r2.ok, true);
  if (!r2.ok) return;
  assert.equal(r2.handover.daily, 3);
  assert.equal(r2.handover.season, 1);
  assert.equal(r2.overview.state, 'ALL_COLLECTED');
  assert.equal(r2.overview.totals.remaining, 0);

  // Same QR again after everything was collected.
  const third = found(await qr(s1, daily1.tokens[0]));
  assert.equal(third.alreadyScanned, true);
  assert.equal(third.overview.state, 'ALL_COLLECTED');
  const scanned = third.overview.daily.flatMap((g) => g.units).find((u) => u.ticketId === daily1.ticketIds[0])!;
  assert.equal(scanned.status, 'HANDED_OVER');
  assert.equal(scanned.handover?.staffName, 'Staff One');
  assert.equal(scanned.handover?.reference, r1.handover.reference);
  assert.equal((await query("SELECT count(*)::int n FROM scan_handover_events WHERE event_type='QR_SCAN_DUPLICATE'"))[0].n, 1);
  // A second handover of an already handed-over ticket is blocked and logged; nothing is recorded.
  const dup = await confirm(s1, third.overview.lookupId, [daily1.ticketIds[0]]);
  assert.equal(dup.ok, false);
  assert.equal(!dup.ok && dup.code, 'ALREADY_HANDED_OVER');
  assert.equal((await query('SELECT count(*)::int n FROM physical_handover_items'))[0].n, 6);
  assert.equal((await query('SELECT count(*)::int n FROM physical_handovers'))[0].n, 2);
  assert.equal((await query("SELECT count(*)::int n FROM scan_handover_events WHERE event_type='HANDOVER_DUPLICATE_BLOCKED'"))[0].n, 1);
});

test('duplicate prevention works across lookup methods: QR → email and email → QR', { skip }, async () => {
  await enable();
  const { daily1, c } = await mixedCustomer();
  const s = await staffUser('scanner');
  const viaQr = found(await qr(s, daily1.tokens[0]));
  const ok = await confirm(s, viaQr.overview.lookupId, [daily1.ticketIds[0]]);
  assert.equal(ok.ok, true);
  const viaEmail = found(await byEmail(s, c.contact));
  const unit = viaEmail.overview.daily.flatMap((g) => g.units).find((u) => u.ticketId === daily1.ticketIds[0])!;
  assert.equal(unit.status, 'HANDED_OVER');
  const blocked = await confirm(s, viaEmail.overview.lookupId, [daily1.ticketIds[0]], { verification: { kind: 'CONFIRMATION_SHOWN' } });
  assert.equal(!blocked.ok && blocked.code, 'ALREADY_HANDED_OVER');
  // email first, then QR
  const viaEmail2 = found(await byEmail(s, c.contact));
  const ok2 = await confirm(s, viaEmail2.overview.lookupId, [daily1.ticketIds[1]], { verification: { kind: 'BOOKING_REFERENCE', reference: daily1.reference.toLowerCase() } });
  assert.equal(ok2.ok, true);
  const viaQr2 = found(await qr(s, daily1.tokens[1]));
  assert.equal(viaQr2.alreadyScanned, true);
  const blocked2 = await confirm(s, viaQr2.overview.lookupId, [daily1.ticketIds[1]]);
  assert.equal(!blocked2.ok && blocked2.code, 'ALREADY_HANDED_OVER');
});

test('email lookups need an ownership check before handover (booking reference or confirmation shown)', { skip }, async () => {
  await enable();
  const { daily1, c } = await mixedCustomer();
  const other = await mixedCustomer();
  const s = await staffUser('scanner');
  const viaEmail = found(await byEmail(s, c.contact));
  await assert.rejects(confirm(s, viaEmail.overview.lookupId, [daily1.ticketIds[0]]), (e: { status?: number }) => e.status === 400);
  await assert.rejects(confirm(s, viaEmail.overview.lookupId, [daily1.ticketIds[0]], { verification: { kind: 'BOOKING_REFERENCE', reference: other.daily1.reference } }),
    (e: { status?: number; message?: string }) => e.status === 409 && /does not belong/.test(e.message ?? ''));
  const ok = await confirm(s, viaEmail.overview.lookupId, [daily1.ticketIds[0]], { verification: { kind: 'BOOKING_REFERENCE', reference: daily1.reference } });
  assert.equal(ok.ok, true);
  const row = (await query('SELECT method, verification, verification_reference FROM physical_handovers'))[0];
  assert.deepEqual(row, { method: 'EMAIL', verification: 'BOOKING_REFERENCE', verification_reference: daily1.reference });
});

test('a lookup of one customer can never hand over another customer\'s ticket', { skip }, async () => {
  await enable();
  const a = await mixedCustomer();
  const b = await mixedCustomer();
  const s = await staffUser('scanner');
  const lookA = found(await qr(s, a.daily1.tokens[0]));
  const r = await confirm(s, lookA.overview.lookupId, [a.daily1.ticketIds[0], b.daily1.ticketIds[0]]);
  assert.equal(!r.ok && r.code, 'NOT_THIS_CUSTOMER');
  assert.equal((await query('SELECT count(*)::int n FROM physical_handover_items'))[0].n, 0);
  await assert.rejects(confirm(s, lookA.overview.lookupId, [a.daily1.ticketIds[0], a.daily1.ticketIds[0]]), (e: { status?: number }) => e.status === 400);
  await assert.rejects(confirm(s, lookA.overview.lookupId, []), (e: { status?: number }) => e.status === 400);
  await assert.rejects(confirm(s, lookA.overview.lookupId, ['nope']), (e: { status?: number }) => e.status === 400);
});

test('an old lookup must be repeated; refresh re-reads the same customer without a new log event', { skip }, async () => {
  await enable();
  const { daily1 } = await mixedCustomer();
  const s = await staffUser('scanner');
  const look = found(await qr(s, daily1.tokens[0]));
  const before = (await query('SELECT count(*)::int n FROM scan_handover_events'))[0].n;
  const refreshed = await handover.refreshOverview(s, look.overview.lookupId);
  assert.equal(refreshed.totals.eligible, 6);
  assert.equal((await query('SELECT count(*)::int n FROM scan_handover_events'))[0].n, before);
  await assert.rejects(handover.refreshOverview(s, randomUUID()), (e: { status?: number }) => e.status === 404);
  await query("UPDATE scan_handover_events SET created_at=now() - interval '5 hours' WHERE id=$1", [look.overview.lookupId]);
  await assert.rejects(confirm(s, look.overview.lookupId, [daily1.ticketIds[0]]), (e: { code?: string }) => e.code === 'LOOKUP_EXPIRED');
});

// --- E. duplicates, concurrency and idempotency -----------------------------------------------
test('25 simultaneous handovers of the same ticket from different staff: exactly one succeeds', { skip }, async () => {
  await enable();
  const { daily1 } = await mixedCustomer();
  const team = await Promise.all(Array.from({ length: 5 }, (_, i) => staffUser('scanner', 'Concurrent ' + i)));
  const lookups = await Promise.all(team.map((s) => qr(s, daily1.tokens[0]).then(found)));
  const results = await Promise.all(Array.from({ length: 25 }, (_, i) =>
    confirm(team[i % 5], lookups[i % 5].overview.lookupId, [daily1.ticketIds[0]]).catch((e) => ({ ok: false, code: 'ERROR', message: String(e) }))));
  assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results.filter((r) => !r.ok && (r as { code: string }).code !== 'ALREADY_HANDED_OVER')));
  assert.equal(results.filter((r) => !r.ok && (r as { code: string }).code === 'ALREADY_HANDED_OVER').length, 24);
  assert.equal((await query('SELECT count(*)::int n FROM physical_handover_items WHERE ticket_id=$1', [daily1.ticketIds[0]]))[0].n, 1);
  assert.equal((await query('SELECT count(*)::int n FROM physical_handovers'))[0].n, 1);
});

test('two staff confirm overlapping selections at the same time: no ticket is handed over twice, no partial success', { skip }, async () => {
  await enable();
  const { daily2, pass } = await mixedCustomer();
  const [s1, s2] = [await staffUser('scanner'), await staffUser('supervisor')];
  const [l1, l2] = await Promise.all([qr(s1, daily2.tokens[0]).then(found), qr(s2, pass.tokens[0]).then(found)]);
  const [r1, r2] = await Promise.all([
    confirm(s1, l1.overview.lookupId, [daily2.ticketIds[0], daily2.ticketIds[1]]),
    confirm(s2, l2.overview.lookupId, [daily2.ticketIds[1], daily2.ticketIds[2], pass.ticketIds[0]]),
  ]);
  assert.equal([r1, r2].filter((r) => r.ok).length, 1, 'one wins whole, the other records nothing');
  const loser = [r1, r2].find((r) => !r.ok)!;
  assert.equal(!loser.ok && loser.code, 'ALREADY_HANDED_OVER');
  const items = (await query<{ ticket_id: string }>('SELECT ticket_id FROM physical_handover_items')).map((r) => r.ticket_id);
  assert.equal(new Set(items).size, items.length);
  assert.equal(items.length, r1.ok ? 2 : 3);
});

test('100 concurrent handovers of different eligible tickets all succeed (daily and season mixed)', { skip }, async () => {
  await enable();
  const shows = await Promise.all([0, 1, 2, 3].map((i) => makeShow({ title: 'Load ' + i, allocation: 60, startsInMinutes: (7 + i) * 24 * 60 })));
  const season = await makeSeason(shows);
  const s = await Promise.all(Array.from({ length: 4 }, () => staffUser('scanner')));
  const jobs: { staff: User; token: string; ticketId: string }[] = [];
  for (let i = 0; i < 20; i += 1) {
    const c = await customer('Load customer ' + i);
    const d = await buy(c, shows[i % 4].productId, 4);
    const p = await buy(c, season.productId, 1);
    [...d.ticketIds, ...p.ticketIds].forEach((id, k) => jobs.push({ staff: s[(i + k) % 4], token: k < 4 ? d.tokens[k] : p.tokens[0], ticketId: id }));
  }
  assert.equal(jobs.length, 100);
  const results = await Promise.all(jobs.map(async (j) => {
    const look = found(await qr(j.staff, j.token));
    return confirm(j.staff, look.overview.lookupId, [j.ticketId]);
  }));
  assert.equal(results.filter((r) => r.ok).length, 100);
  assert.equal((await query('SELECT count(*)::int n FROM physical_handover_items'))[0].n, 100);
  assert.equal((await query("SELECT count(*)::int n FROM physical_handover_items WHERE kind='SEASON'"))[0].n, 20);
});

test('idempotency: a retry with the same request id returns the original result; a reused id with another payload is refused', { skip }, async () => {
  await enable();
  const { daily1 } = await mixedCustomer();
  const s = await staffUser('scanner');
  const look = found(await qr(s, daily1.tokens[0]));
  const requestId = randomUUID();
  const first = await handover.performHandover(s, { requestId, lookupId: look.overview.lookupId, ticketIds: [daily1.ticketIds[0]] });
  assert.equal(first.ok, true);
  // The response was "lost"; the phone retries with the same id (also after the lookup expired).
  await query("UPDATE scan_handover_events SET created_at=now() - interval '5 hours' WHERE id=$1", [look.overview.lookupId]);
  const retry = await handover.performHandover(s, { requestId, lookupId: look.overview.lookupId, ticketIds: [daily1.ticketIds[0]] });
  assert.equal(retry.ok && retry.replayed, true);
  assert.equal(retry.ok && retry.handover.reference, first.ok && first.handover.reference);
  await assert.rejects(handover.performHandover(s, { requestId, lookupId: look.overview.lookupId, ticketIds: [daily1.ticketIds[1]] }),
    (e: { status?: number; code?: string }) => e.status === 409 && e.code === 'IDEMPOTENCY_KEY_REUSED');
  const other = await staffUser('scanner');
  await assert.rejects(handover.performHandover(other, { requestId, lookupId: look.overview.lookupId, ticketIds: [daily1.ticketIds[0]] }),
    (e: { code?: string }) => e.code === 'IDEMPOTENCY_KEY_REUSED');
  assert.equal((await query('SELECT count(*)::int n FROM physical_handovers'))[0].n, 1);
  assert.equal((await query("SELECT count(*)::int n FROM scan_handover_events WHERE event_type='HANDOVER_SUCCESS'"))[0].n, 1);
});

test('repeated confirmation clicks (same request id sent 3 times at once) record one handover and answer all three', { skip }, async () => {
  await enable();
  const { daily1 } = await mixedCustomer();
  const s = await staffUser('scanner');
  const look = found(await qr(s, daily1.tokens[0]));
  const requestId = randomUUID();
  const results = await Promise.all([1, 2, 3].map(() => handover.performHandover(s, { requestId, lookupId: look.overview.lookupId, ticketIds: daily1.ticketIds })));
  assert.ok(results.every((r) => r.ok));
  assert.equal(new Set(results.map((r) => r.ok && r.handover.reference)).size, 1);
  assert.equal(results.filter((r) => r.ok && !r.replayed).length, 1);
  assert.equal((await query('SELECT count(*)::int n FROM physical_handover_items'))[0].n, 2);
});

test('disabling the scanner during an active handover: the next confirmation is refused and records nothing', { skip }, async () => {
  const owner = await enable();
  const { daily1 } = await mixedCustomer();
  const s = await staffUser('scanner');
  const look = found(await qr(s, daily1.tokens[0]));
  await settings.setHandoverEnabled(owner, { enabled: false, reason: 'closing for the night' });
  await assert.rejects(confirm(s, look.overview.lookupId, [daily1.ticketIds[0]]), (e: { code?: string }) => e.code === 'HANDOVER_DISABLED');
  await assert.rejects(handover.refreshOverview(s, look.overview.lookupId), (e: { code?: string }) => e.code === 'HANDOVER_DISABLED');
  assert.equal((await query('SELECT count(*)::int n FROM physical_handovers'))[0].n, 0);
  await handover.recordHandoverFailure(s, { lookupId: look.overview.lookupId }, 'Physical ticket collection is currently closed.');
  const failed = (await query("SELECT * FROM scan_handover_events WHERE event_type='HANDOVER_FAILED'"))[0];
  assert.equal(failed.staff_id, s.id);
  assert.equal(failed.customer_name, 'Ananya Sen');
});

// --- F. payment and booking eligibility -------------------------------------------------------
test('eligibility: development, test-mode, unknown-mode, cancelled, refunded and revoked tickets are never collectable', { skip }, async () => {
  await enable();
  const show = await makeShow({ title: 'Eligibility', allocation: 60 });
  const s = await staffUser('scanner');
  const c = await customer('Mixed Eligibility');
  const genuine = await buy(c, show.productId, 1);
  const dev = await buy(c, show.productId, 1);
  const unknown = await buy(c, show.productId, 1);
  const cancelled = await buy(c, show.productId, 1);
  const refunded = await buy(c, show.productId, 1);
  const revoked = await buy(c, show.productId, 1);
  await query("UPDATE payments SET provider_payment_id='dev-pay-' || booking_id WHERE booking_id=$1", [dev.bookingId]);
  await query('UPDATE payment_attempts SET provider_mode=NULL WHERE booking_id=$1', [unknown.bookingId]);
  await query("UPDATE bookings SET status='CANCELLED' WHERE id=$1", [cancelled.bookingId]);
  await query("INSERT INTO refunds(booking_id,payment_id,amount,reason,state) SELECT booking_id,id,amount,'test','SUCCEEDED' FROM payments WHERE booking_id=$1", [refunded.bookingId]);
  await query("UPDATE credentials SET status='REVOKED' WHERE ticket_id=$1", [revoked.ticketIds[0]]);
  const look = found(await qr(s, genuine.tokens[0]));
  const codes = Object.fromEntries(look.overview.daily.flatMap((g) => g.units).map((u) => [u.bookingReference, u.code]));
  assert.deepEqual(codes, {
    [genuine.reference]: 'AVAILABLE', [dev.reference]: 'DEVELOPMENT_PAYMENT', [unknown.reference]: 'UNKNOWN_PAYMENT_MODE',
    [cancelled.reference]: 'BOOKING_CANCELLED', [refunded.reference]: 'BOOKING_REFUNDED', [revoked.reference]: 'TICKET_REVOKED',
  });
  assert.equal(look.overview.totals.eligible, 1);
  assert.equal(look.overview.totals.ineligible, 5);
  const r = await confirm(s, look.overview.lookupId, [genuine.ticketIds[0], dev.ticketIds[0]]);
  assert.equal(!r.ok && r.code, 'INELIGIBLE');
  assert.equal((await query('SELECT count(*)::int n FROM physical_handover_items'))[0].n, 0, 'all or nothing');
  assert.equal((await query("SELECT count(*)::int n FROM scan_handover_events WHERE event_type='HANDOVER_INELIGIBLE'"))[0].n, 1);
  // A dev ticket's own QR still identifies the customer, but the ticket stays ineligible.
  const devLook = found(await qr(s, dev.tokens[0]));
  assert.equal(devLook.overview.totals.remaining, 1);
});

test('eligibility: a Razorpay TEST-mode booking is refused once the server runs live keys; a refund of a later duplicate payment does not void a booking', { skip }, async () => {
  await enable();
  const show = await makeShow({ title: 'Mode', allocation: 20 });
  const c = await customer('Mode Customer');
  const testPaid = await buy(c, show.productId, 1); // recorded mode 'test' (staging keys)
  const s = await staffUser('scanner');
  const look = found(await qr(s, testPaid.tokens[0]));
  assert.equal(look.overview.totals.remaining, 1, 'on a test-mode server, test payments are the genuine ones');
  process.env.RAZORPAY_KEY_ID = 'rzp_live_integration';
  const live = found(await qr(s, testPaid.tokens[0]));
  assert.equal(live.overview.daily[0].units[0].code, 'TEST_PAYMENT');
  process.env.RAZORPAY_KEY_ID = 'rzp_test_integration';
  // An excess (second) captured payment refunded later does not make the booking ineligible.
  const pay = (await query<{ id: string; provider_order_id: string; amount: number }>('SELECT id, provider_order_id, amount FROM payments WHERE booking_id=$1', [testPaid.bookingId]))[0];
  const extra = (await query<{ id: string }>("INSERT INTO payments(booking_id,provider_payment_id,provider_order_id,amount,currency,state,created_at) VALUES($1,'pay_extra',$2,$3,'INR','CAPTURED',now()+interval '1 minute') RETURNING id", [testPaid.bookingId, pay.provider_order_id, pay.amount]))[0];
  await query("INSERT INTO refunds(booking_id,payment_id,amount,reason,state) VALUES($1,$2,$3,'Excess captured payment','SUCCEEDED')", [testPaid.bookingId, extra.id, pay.amount]);
  const again = found(await qr(s, testPaid.tokens[0]));
  assert.equal(again.overview.daily[0].units[0].code, 'AVAILABLE');
});

test('pending and failed payments never produce collectable tickets', { skip }, async () => {
  await enable();
  const show = await makeShow({ title: 'Pending', allocation: 20 });
  const c = await customer('Pending Customer');
  const h = (await commerce.reserve(c, { productId: show.productId, quantity: 2, version: 1 }, randomUUID())) as { id: string };
  const order = await payments.createPaymentOrder(c, h.id);
  fake.pay(order.orderId, { status: 'failed' });
  const s = await staffUser('scanner');
  const r = await byEmail(s, c.contact);
  assert.equal(!r.found && r.code, 'NO_TICKETS');
});

// --- separation from inventory, payments and admission ----------------------------------------
test('a handover changes no inventory, booking, payment, refund, ticket, credential or admission', { skip }, async () => {
  await enable();
  const { daily1, daily2, pass, macbeth } = await mixedCustomer();
  const snapshot = async () => ({
    pools: await query('SELECT id, allocation, held, committed, version FROM pools ORDER BY id'),
    bookings: await query('SELECT id, status, total, quantity FROM bookings ORDER BY id'),
    payments: await query('SELECT id, state, amount FROM payments ORDER BY id'),
    refunds: await query('SELECT count(*)::int n FROM refunds'),
    movements: await query('SELECT count(*)::int n FROM movements'),
    tickets: await query('SELECT id, status FROM tickets ORDER BY id'),
    credentials: await query('SELECT id, status, digest FROM credentials ORDER BY id'),
    entitlements: await query('SELECT ticket_id, show_id, status FROM entitlements ORDER BY ticket_id, show_id'),
    admissions: await query('SELECT count(*)::int n FROM admissions'),
  });
  const before = await snapshot();
  const s = await staffUser('scanner');
  const look = found(await qr(s, daily1.tokens[0]));
  const r = await confirm(s, look.overview.lookupId, [...daily1.ticketIds, ...daily2.ticketIds, ...pass.ticketIds]);
  assert.equal(r.ok, true);
  assert.deepEqual(await snapshot(), before);
  // Handover is not admission: the same ticket is still admitted at its programme's door.
  await query("UPDATE shows SET starts_at=now() + interval '30 minutes', ends_at=now() + interval '150 minutes' WHERE id=$1", [macbeth.showId]);
  const gate = await staffUser('scanner');
  const admitted = await admission.admit(gate, { requestId: randomUUID(), ticketToken: daily1.tokens[0], showId: macbeth.showId, gateId: 'gate-one', deviceId: 'gate-one' });
  assert.equal(admitted.result, 'ADMITTED');
});

// --- G. central log, reports and export -------------------------------------------------------
test('central log: activity from several staff, filters, sorting, paging, summary, report and safe CSV export', { skip }, async () => {
  const owner = await enable();
  const { daily1, daily2, pass, c } = await mixedCustomer();
  await query("UPDATE users SET name='=HYPERLINK(\"http://x\")' WHERE id=$1", [c.id]);
  const s1 = await staffUser('scanner', 'Asha');
  const s2 = await staffUser('supervisor', 'Bimal');
  const l1 = found(await qr(s1, daily1.tokens[0]));
  await confirm(s1, l1.overview.lookupId, daily1.ticketIds);
  const l2 = found(await byEmail(s2, c.contact));
  const r2 = await confirm(s2, l2.overview.lookupId, [...daily2.ticketIds, ...pass.ticketIds], { verification: { kind: 'CONFIRMATION_SHOWN' } });
  assert.equal(r2.ok, true);
  await qr(s2, 'garbage');

  const all = await log.listEvents(log.parseLogFilters(new URLSearchParams()), owner.id);
  assert.equal(all.total, 6, 'enable, QR scan, handover, email lookup, handover, invalid scan');
  const handovers = await log.listEvents(log.parseLogFilters(new URLSearchParams('eventType=HANDOVER_SUCCESS')), owner.id);
  assert.equal(handovers.total, 2, 'one row per handover transaction, never one per ticket');
  const big = handovers.rows.find((r) => r.staffName === 'Bimal')!;
  assert.equal(big.quantity, 4);
  assert.equal(big.items.length, 4);
  assert.equal(big.method, 'EMAIL');
  assert.ok(big.scanTime && big.handoverTime && big.scanTime <= big.handoverTime);
  const f = (qs: string, viewer = owner.id) => log.listEvents(log.parseLogFilters(new URLSearchParams(qs)), viewer);
  assert.equal((await f('staff=asha')).total, 2);
  assert.equal((await f('mine=1', s2.id)).total, 3);
  assert.equal((await f(`booking=${daily2.reference.slice(3, 9).toLowerCase()}`)).total, 1);
  assert.equal((await f(`ticket=${daily1.reference}-2`)).total, 1);
  assert.equal((await f('programme=pratham')).total, 1);
  assert.equal((await f('season=all together')).total, 1);
  assert.equal((await f('ticketType=SEASON')).total, 1);
  assert.equal((await f('zone=Premier&eventType=HANDOVER_SUCCESS')).total, 2);
  assert.equal((await f('quantityMin=3')).total, 1);
  assert.equal((await f('method=EMAIL')).total, 2);
  assert.equal((await f('status=FAILED')).total, 1);
  assert.equal((await f('category=SETTINGS')).total, 1);
  assert.equal((await f(`email=${c.contact.slice(0, 8)}`)).total, 4);
  assert.equal((await f(`handover=${big.handoverReference}`)).total, 1);
  assert.equal((await f('reason=valid festival')).total, 1);
  assert.equal((await f(`staffId=${s1.id}&eventType=HANDOVER_SUCCESS,QR_SCAN_SUCCESS`)).total, 2);
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  assert.equal((await f(`handoverFrom=${today}&handoverTo=${today}`)).total, 2);
  assert.equal((await f('handoverTo=2020-01-01')).total, 0);
  assert.equal((await f('scanFrom=2999-01-01')).total, 0);
  const paged = await f('pageSize=2&page=3&sort=time&dir=asc');
  assert.equal(paged.rows.length, 2);
  assert.equal(paged.pages, 3);
  assert.equal(paged.rows[0].eventType, 'HANDOVER_SUCCESS');
  const byQty = await f('sort=quantity&dir=desc&pageSize=1');
  assert.equal(byQty.rows[0].quantity, 4);

  const summary = await log.handoverSummary(owner.id);
  assert.equal(summary.qrScans, 2);
  assert.equal(summary.successfulLookups, 2);
  assert.equal(summary.handoverTransactions, 2);
  assert.equal(summary.dailyHandedOver, 5);
  assert.equal(summary.seasonHandedOver, 1);
  assert.equal(summary.ticketsHandedOver, 6);
  assert.equal(summary.ticketsRemaining, 0);
  assert.equal(summary.failedScans, 1);
  const mine = await log.handoverSummary(s1.id, true);
  assert.equal(mine.ticketsHandedOver, 2);

  const report = await log.handoverReport();
  assert.deepEqual(report.byProgramme.map((p) => [p.label, p.handedOver, p.remaining]), [['Macbeth 2.0', 2, 0], ['Pratham Partha', 3, 0]]);
  assert.deepEqual(report.byStaff.map((p) => [p.staffName, p.tickets]).sort(), [['Asha', 2], ['Bimal', 4]]);
  assert.equal(report.byKind.find((k) => k.key === 'SEASON')?.handedOver, 1);
  assert.equal(report.outstandingCustomers, 0);

  const csv = await log.exportCsv(log.parseLogFilters(new URLSearchParams('eventType=HANDOVER_SUCCESS')), 'events', { id: owner.id, name: 'Owner One' });
  assert.match(csv, /^Report generated \(IST\),/);
  assert.ok(csv.includes(`"'=HYPERLINK(""http://x"")"`), 'a formula in a customer name is neutralised');
  assert.equal(csv.split('\n').filter((l) => /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(l)).length, 2, 'two data rows');
  const items = await log.exportCsv(log.parseLogFilters(new URLSearchParams()), 'items', { id: owner.id, name: 'Owner One' });
  assert.equal(items.split('\n').filter((l) => l.startsWith('PH-')).length, 6, 'one row per handed-over ticket');
});

test('settings history and the scanner dashboard come from the same central records', { skip }, async () => {
  const owner = await enable();
  await settings.setHandoverEnabled(owner, { enabled: false, reason: 'end of day' });
  const dash = await log.scannerDashboard();
  assert.equal(dash.settings.handoverEnabled, false);
  assert.deepEqual(dash.history.map((h) => [h.eventType, h.reason]), [['SCANNER_DISABLED', 'end of day'], ['SCANNER_ENABLED', 'test']]);
  assert.equal(dash.metrics.activeScannerStaff, 0);
  await staffUser('scanner');
  await staffUser('supervisor');
  assert.equal((await log.scannerDashboard()).metrics.activeScannerStaff, 2);
});
