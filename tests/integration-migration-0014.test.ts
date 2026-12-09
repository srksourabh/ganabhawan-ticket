/**
 * Migration 0014 (db/migrations/0014_physical_handover.sql, the exact file) against existing data:
 * it only ADDS four tables; every row of every existing table (bookings, payments, tickets, QR
 * credentials, pools, admissions, users…) is identical afterwards; the defaults are "scanner
 * disabled, sales open"; re-running it changes nothing; no historical handover is invented.
 * The rollback (db/rollback/0014_down.sql) refuses unless confirmed and then removes only those
 * four tables.
 *
 * Each scenario runs in ONE transaction that is always rolled back, on a local database only.
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { FakeRazorpay } from './helpers/fake-razorpay';
import { DB_AVAILABLE, assertLoopbackDatabase, checkoutSignature, makeSeason, makeShow, makeUser, resetDatabase, useLiveStagingEnv } from './helpers/fixtures';

const skip = !DB_AVAILABLE;
const fake = new FakeRazorpay();
const MIGRATION = readFileSync('db/migrations/0014_physical_handover.sql', 'utf8');
const ROLLBACK = readFileSync('db/rollback/0014_down.sql', 'utf8');
const ROLLBACK_BODY = ROLLBACK.replace(/^BEGIN;\r?$/m, '').replace(/^COMMIT;\r?$/m, '');
if (/^\s*(BEGIN|COMMIT)\s*;/im.test(ROLLBACK_BODY)) throw new Error('rollback body still controls the transaction');
const NEW_TABLES = ['operations_settings', 'physical_handover_items', 'physical_handovers', 'scan_handover_events'];

let commerce: typeof import('../src/lib/commerce');
let payments: typeof import('../src/lib/payments');
let admission: typeof import('../src/lib/admission');
let staff: typeof import('../src/lib/staff');
let security: typeof import('../src/lib/security');
let query: typeof import('../src/lib/db').query;

before(async () => {
  if (skip) return;
  useLiveStagingEnv();
  fake.install();
  commerce = await import('../src/lib/commerce');
  payments = await import('../src/lib/payments');
  admission = await import('../src/lib/admission');
  staff = await import('../src/lib/staff');
  security = await import('../src/lib/security');
  ({ query } = await import('../src/lib/db'));
});
after(async () => {
  fake.uninstall();
  if (!skip) await (await import('../src/lib/db')).pool.end();
});
beforeEach(async () => {
  if (skip) return;
  fake.reset();
  await resetDatabase();
});

/** Existing data: programmes, a season, paid bookings (one already admitted at the door), staff. */
async function existingData() {
  const a = await makeShow({ title: 'Macbeth Two', allocation: 20 });
  const b = await makeShow({ title: 'Raktakarabi', allocation: 20 });
  const season = await makeSeason([a, b]);
  for (const productId of [a.productId, b.productId, season.productId]) {
    const buyer = await makeUser();
    const h = await commerce.reserve(buyer, { productId, quantity: 1, version: 1 }, randomUUID()) as { id: string };
    const order = await payments.createPaymentOrder(buyer, h.id);
    const p = fake.pay(order.orderId);
    await payments.verifyRazorpayCallback({ razorpay_order_id: order.orderId, razorpay_payment_id: p.id, razorpay_signature: checkoutSignature(order.orderId, p.id) }, buyer);
  }
  await staff.upsertStaff({ contact: 'door@staff.test', role: 'scanner', password: 'correct horse battery staple' });
  const door = (await query<{ id: string; contact: string; name: string; role: 'scanner' }>("SELECT id,contact,name,role FROM users WHERE contact='door@staff.test'"))[0];
  await query("UPDATE shows SET starts_at=now() + interval '30 minutes', ends_at=now() + interval '150 minutes' WHERE id=$1", [a.showId]);
  const token = security.decrypt((await query<{ encrypted_token: string }>(
    "SELECT c.encrypted_token FROM credentials c JOIN tickets t ON t.id=c.ticket_id JOIN bookings bk ON bk.id=t.booking_id WHERE bk.product_id=$1", [a.productId]))[0].encrypted_token);
  const admitted = await admission.admit(door, { requestId: randomUUID(), ticketToken: token, showId: a.showId, gateId: 'gate-one', deviceId: 'gate-one' });
  assert.equal(admitted.result, 'ADMITTED', JSON.stringify(admitted));
}

async function inTransaction(work: (c: pg.Client) => Promise<void>) {
  assertLoopbackDatabase();
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    await c.query('BEGIN');
    await work(c);
  } finally {
    await c.query('ROLLBACK').catch(() => undefined);
    await c.end();
  }
}

async function tables(c: pg.Client, except: string[] = []) {
  const names = (await c.query<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.tables WHERE table_schema=current_schema() AND table_type='BASE TABLE' ORDER BY table_name`)).rows.map((r) => r.name);
  const out: Record<string, string> = {};
  for (const t of names) {
    if (except.includes(t)) continue;
    const row = (await c.query<{ n: number; h: string }>(`SELECT count(*)::int n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) h FROM "${t}" x`)).rows[0];
    out[t] = `${row.n}:${row.h}`;
  }
  return out;
}
const columns = async (c: pg.Client) => (await c.query<{ t: string; s: string }>(
  `SELECT table_name t, string_agg(column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default,''), ',' ORDER BY column_name) s
   FROM information_schema.columns WHERE table_schema=current_schema() GROUP BY table_name ORDER BY table_name`)).rows;
const dropNewTables = (c: pg.Client) => c.query(`DROP TABLE ${['scan_handover_events', 'physical_handover_items', 'physical_handovers', 'operations_settings'].join(', ')}`);

test('0014 on existing data: only four tables added, every existing row and column identical, safe defaults, idempotent', { skip }, async () => {
  await existingData();
  await inTransaction(async (c) => {
    await dropNewTables(c); // the database as it is before 0014
    const before = await tables(c);
    const columnsBefore = await columns(c);
    assert.equal((await c.query('SELECT count(*)::int n FROM admissions')).rows[0].n, 1);

    await c.query(MIGRATION);

    const after = await tables(c);
    assert.deepEqual(Object.keys(after).filter((t) => !(t in before)).sort(), NEW_TABLES, 'exactly the four new tables');
    for (const t of Object.keys(before)) assert.equal(after[t], before[t], `${t} unchanged`);
    const columnsAfter = await columns(c);
    assert.deepEqual(columnsAfter.filter((r) => !NEW_TABLES.includes(r.t)), columnsBefore, 'no existing column added, removed or changed');

    const s = (await c.query('SELECT * FROM operations_settings')).rows;
    assert.equal(s.length, 1);
    assert.deepEqual([s[0].handover_enabled, s[0].online_booking_open, s[0].daily_booking_open, s[0].season_booking_open], [false, true, true, true],
      'scanner disabled, online booking open');
    for (const t of ['physical_handovers', 'physical_handover_items', 'scan_handover_events']) {
      assert.equal((await c.query(`SELECT count(*)::int n FROM ${t}`)).rows[0].n, 0, `${t}: no handover invented from historical admissions`);
    }

    // Re-running changes nothing (and keeps an administrator's setting).
    await c.query('UPDATE operations_settings SET handover_enabled=true');
    const once = await tables(c);
    await c.query(MIGRATION);
    assert.deepEqual(await tables(c), once);

    // The database itself refuses a second handover of the same ticket and a second settings row.
    await c.query('SAVEPOINT singleton');
    await assert.rejects(c.query('INSERT INTO operations_settings(id) VALUES(false)'), /check/i);
    await c.query('ROLLBACK TO SAVEPOINT singleton');
    const ticket = (await c.query<{ id: string; booking_id: string }>('SELECT id, booking_id FROM tickets LIMIT 1')).rows[0];
    const staffId = (await c.query<{ id: string }>("SELECT id FROM users WHERE contact='door@staff.test'")).rows[0].id;
    const customerId = (await c.query<{ user_id: string }>('SELECT user_id FROM bookings WHERE id=$1', [ticket.booking_id])).rows[0].user_id;
    const insertHandover = async (ref: string) => (await c.query<{ id: string }>(
      `INSERT INTO physical_handovers(reference,customer_id,customer_name,method,verification,staff_id,staff_name,staff_role,request_id,request_digest,daily_quantity,season_quantity,total_quantity)
       VALUES($1,$2,'C','QR','QR_CODE',$3,'S','scanner',gen_random_uuid(),'d',1,0,1) RETURNING id`, [ref, customerId, staffId])).rows[0].id;
    const item = (h: string) => c.query(
      `INSERT INTO physical_handover_items(handover_id,ticket_id,booking_id,booking_reference,ticket_reference,kind,product_name,zone,programme_title)
       VALUES($1,$2,$3,'GF-1','GF-1-1','DAILY','P','Premier','T')`, [h, ticket.id, ticket.booking_id]);
    await item(await insertHandover('PH-0000000001'));
    await c.query('SAVEPOINT dup');
    await assert.rejects(item(await insertHandover('PH-0000000002')), /physical_handover_items_once/);
    await c.query('ROLLBACK TO SAVEPOINT dup');
    await c.query('SAVEPOINT qty');
    await assert.rejects(c.query(
      `INSERT INTO physical_handovers(reference,customer_id,customer_name,method,verification,staff_id,staff_name,staff_role,request_id,request_digest,daily_quantity,season_quantity,total_quantity)
       VALUES('PH-0000000003',$1,'C','QR','QR_CODE',$2,'S','scanner',gen_random_uuid(),'d',1,0,5)`, [customerId, staffId]), /check/i);
    await c.query('ROLLBACK TO SAVEPOINT qty');
  });
});

test('0014 rollback refuses without confirmation; confirmed, it removes only the four tables', { skip }, async () => {
  await existingData();
  await inTransaction(async (c) => {
    const before = await tables(c, [...NEW_TABLES, 'schema_migrations']);
    await c.query('SAVEPOINT unconfirmed');
    await assert.rejects(c.query(ROLLBACK_BODY), /Refusing to drop the handover tables/);
    await c.query('ROLLBACK TO SAVEPOINT unconfirmed');
    assert.equal((await c.query("SELECT to_regclass('physical_handovers') IS NOT NULL ok")).rows[0].ok, true);

    await c.query("SET LOCAL handover.rollback_confirmed = 'yes'");
    await c.query(ROLLBACK_BODY);
    for (const t of NEW_TABLES) assert.equal((await c.query('SELECT to_regclass($1) IS NULL gone', [t])).rows[0].gone, true, t);
    assert.deepEqual(await tables(c, ['schema_migrations']), before, 'bookings, payments, tickets, credentials, admissions… untouched');
    // and 0014 can be applied again afterwards
    await c.query(MIGRATION);
    assert.equal((await c.query('SELECT handover_enabled FROM operations_settings')).rows[0].handover_enabled, false);
  });
});
