/**
 * Migration 0013 (db/migrations/0013_programme_content.sql, the exact file) against existing data:
 * every row of every other table is identical afterwards, every existing programme keeps every
 * value it had (titles, Bengali text byte for byte, long summaries, ids), and only two defaulted
 * columns appear; re-running it changes nothing; a same-named column of another type is refused.
 * The rollback (db/rollback/0013_down.sql) refuses to run unless confirmed, copies the content
 * to a backup table before dropping it, and the restore its header documents brings it back.
 *
 * Each scenario runs in ONE transaction that is always rolled back (DDL is transactional in
 * PostgreSQL), on a local database only.
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { FakeRazorpay } from './helpers/fake-razorpay';
import { DB_AVAILABLE, assertLoopbackDatabase, checkoutSignature, makeFestival, makeSeason, makeShow, makeUser, resetDatabase, useLiveStagingEnv } from './helpers/fixtures';
import type { User } from '../src/lib/types';

const skip = !DB_AVAILABLE;
const fake = new FakeRazorpay();
const MIGRATION = readFileSync('db/migrations/0013_programme_content.sql', 'utf8');
const ROLLBACK = readFileSync('db/rollback/0013_down.sql', 'utf8');
/**
 * The rollback manages its own transaction; inside the test's transaction those two lines are
 * removed (CRLF-safe: a Windows checkout must not let the file's COMMIT end the test transaction).
 */
const ROLLBACK_BODY = ROLLBACK.replace(/^BEGIN;\r?$/m, '').replace(/^COMMIT;\r?$/m, '');
if (/^\s*(BEGIN|COMMIT)\s*;/im.test(ROLLBACK_BODY)) throw new Error('rollback body still controls the transaction');
/** The restore statement exactly as documented in the rollback file's header. */
const RESTORE = (() => {
  const lines = ROLLBACK.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith('-- To restore later'));
  const end = lines.findIndex((l, i) => i > start && l.startsWith('-- (only programmes'));
  return lines.slice(start + 1, end).map((l) => l.replace(/^--\s?/, '')).join('\n');
})();

let commerce: typeof import('../src/lib/commerce');
let payments: typeof import('../src/lib/payments');
let query: typeof import('../src/lib/db').query;

before(async () => {
  if (skip) return;
  useLiveStagingEnv();
  fake.install();
  commerce = await import('../src/lib/commerce');
  payments = await import('../src/lib/payments');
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

const PRECOMPOSED_TITLE = 'নয়নতারা বড়দিন'; // precomposed য় and ড়, as most keyboards type them
const LONG_SUMMARY = 'আগের দীর্ঘ কাহিনি। '.repeat(500); // ~9,500 characters kept in the old summary column

/** Realistic existing data: programmes (Bengali, a long summary), products, a season, a paid booking, staff. */
async function existingData() {
  await makeFestival();
  await makeUser('owner');
  await makeUser('inventory');
  const a = await makeShow({ title: 'Macbeth Two' });
  const b = await makeShow({ title: 'Raktakarabi' });
  await query('UPDATE shows SET title_bn=$1, synopsis_bn=$2, synopsis=$3 WHERE id=$4', [PRECOMPOSED_TITLE, LONG_SUMMARY, 'Ends   with spaces  ', a.showId]);
  await makeSeason([a, b]);
  const buyer = await makeUser('customer');
  const booking = await commerce.reserve(buyer, { productId: a.productId, quantity: 2, version: 1 }, randomUUID()) as { id: string };
  await pay(buyer, booking.id);
  const paid = await query<{ n: number }>("SELECT count(*)::int n FROM payments WHERE state='CAPTURED'");
  assert.equal(paid[0].n, 1, 'fixture: one captured payment');
  return { a, b };
}

async function pay(user: User, bookingId: string) {
  const order = await payments.createPaymentOrder(user, bookingId);
  const p = fake.pay(order.orderId, { status: 'captured' });
  await payments.verifyRazorpayCallback({ razorpay_order_id: order.orderId, razorpay_payment_id: p.id, razorpay_signature: checkoutSignature(order.orderId, p.id) }, user);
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

/** Every base table except shows: row count and a digest of every row's full text. */
async function otherTables(c: pg.Client, except: string[] = []) {
  const tables = (await c.query<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.tables
     WHERE table_schema=current_schema() AND table_type='BASE TABLE' ORDER BY table_name`)).rows.map((r) => r.name);
  const out: Record<string, string> = {};
  for (const table of tables) {
    if (table === 'shows' || except.includes(table)) continue;
    const row = (await c.query<{ n: number; h: string }>(
      `SELECT count(*)::int n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) h FROM "${table}" x`)).rows[0];
    out[table] = `${row.n}:${row.h}`;
  }
  return out;
}
const showRows = async (c: pg.Client) =>
  (await c.query<{ j: Record<string, unknown> }>('SELECT to_jsonb(s) j FROM shows s ORDER BY id')).rows.map((r) => r.j);
const without = (row: Record<string, unknown>, ...keys: string[]) => Object.fromEntries(Object.entries(row).filter(([k]) => !keys.includes(k)));
const columnsOf = async (c: pg.Client) =>
  (await c.query<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>(
    `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
     WHERE table_schema=current_schema() AND table_name='shows' AND column_name IN ('programme_content','version') ORDER BY column_name`)).rows;
const dropNewColumns = (c: pg.Client) => c.query(
  'ALTER TABLE shows DROP CONSTRAINT IF EXISTS shows_programme_content_object; ALTER TABLE shows DROP COLUMN IF EXISTS programme_content; ALTER TABLE shows DROP COLUMN IF EXISTS version;');

test('0013 on existing data: every other table identical, every programme keeps every value, two defaulted columns added', { skip }, async () => {
  const { a } = await existingData();
  await inTransaction(async (c) => {
    await dropNewColumns(c); // the database as it is before 0013
    const tablesBefore = await otherTables(c);
    const showsBefore = await showRows(c);
    assert.equal(showsBefore.length, 2);
    assert.ok(!('programme_content' in showsBefore[0]));

    await c.query(MIGRATION);

    assert.deepEqual(await otherTables(c), tablesBefore, 'bookings, payments, tickets, products, prices, inventory, users… unchanged');
    const showsAfter = await showRows(c);
    assert.deepEqual(showsAfter.map((s) => s.id), showsBefore.map((s) => s.id), 'same programmes, same ids');
    showsAfter.forEach((row, i) => {
      assert.deepEqual(without(row, 'programme_content', 'version'), showsBefore[i], 'every existing column value preserved exactly');
      assert.deepEqual(row.programme_content, {});
      assert.equal(row.version, 1);
    });
    const macbeth = showsAfter.find((s) => s.id === a.showId)!;
    assert.equal(macbeth.title_bn, PRECOMPOSED_TITLE, 'Bengali title byte for byte (no normalisation)');
    assert.equal(macbeth.synopsis_bn, LONG_SUMMARY, 'long existing summary untouched');
    assert.equal(macbeth.synopsis, 'Ends   with spaces  ', 'whitespace preserved');
    assert.deepEqual(await columnsOf(c), [
      { column_name: 'programme_content', data_type: 'jsonb', is_nullable: 'NO', column_default: "'{}'::jsonb" },
      { column_name: 'version', data_type: 'integer', is_nullable: 'NO', column_default: '1' },
    ]);

    // Idempotent: running it again changes nothing.
    const tablesAfter = await otherTables(c);
    await c.query(MIGRATION);
    assert.deepEqual(await otherTables(c), tablesAfter);
    assert.deepEqual(await showRows(c), showsAfter);
    // New rows get the defaults; a non-object value is refused by the constraint.
    await assert.rejects(c.query("UPDATE shows SET programme_content='[]'::jsonb WHERE id=$1", [a.showId]), /shows_programme_content_object/);
  });
});

test('0013 refuses (changing nothing) when a same-named column of another type already exists', { skip }, async () => {
  await existingData();
  await inTransaction(async (c) => {
    await dropNewColumns(c);
    await c.query('ALTER TABLE shows ADD COLUMN version text');
    await c.query('SAVEPOINT before_migration');
    await assert.rejects(c.query(MIGRATION), /0013: shows.programme_content must be jsonb and shows.version integer/);
    await c.query('ROLLBACK TO SAVEPOINT before_migration');
    assert.deepEqual((await columnsOf(c)).map((col) => `${col.column_name}:${col.data_type}`), ['version:text'], 'nothing was added');
  });
});

test('rollback refuses without confirmation; when confirmed it backs content up first; the documented restore brings it back', { skip }, async () => {
  const { a, b } = await existingData();
  const written = { director: { en: 'Koushik Sen', bn: 'কৌশিক সেন' }, synopsis: { en: '<p>Story</p>', bn: '<p>কাহিনি</p>' } };
  await query('UPDATE shows SET programme_content=$1, version=3 WHERE id=$2', [JSON.stringify(written), a.showId]);
  assert.ok(RESTORE.includes('programme_content_rollback_backup'), 'the restore SQL is documented in the rollback file');

  await inTransaction(async (c) => {
    const tablesBefore = await otherTables(c, ['schema_migrations']);
    const showsBefore = await showRows(c);

    // Not confirmed: refused, nothing dropped.
    await c.query('SAVEPOINT unconfirmed');
    await assert.rejects(c.query(ROLLBACK_BODY), /Refusing to roll back 0013/);
    await c.query('ROLLBACK TO SAVEPOINT unconfirmed');
    assert.equal((await columnsOf(c)).length, 2, 'columns still there');

    // Confirmed: content copied to the backup table, then the columns are dropped.
    await c.query("SET LOCAL festival.confirm_rollback_0013 = 'yes'");
    await c.query(ROLLBACK_BODY);
    assert.equal((await columnsOf(c)).length, 0);
    const backup = (await c.query<{ show_id: string; programme_content: unknown; version: number }>(
      'SELECT show_id, programme_content, version FROM programme_content_rollback_backup ORDER BY show_id')).rows;
    assert.equal(backup.length, 2, 'every programme backed up');
    assert.deepEqual(backup.find((r) => r.show_id === a.showId), { show_id: a.showId, programme_content: written, version: 3 });
    assert.deepEqual(await otherTables(c, ['schema_migrations', 'programme_content_rollback_backup']), tablesBefore, 'no other data touched');
    (await showRows(c)).forEach((row, i) => assert.deepEqual(row, without(showsBefore[i], 'programme_content', 'version'), 'titles and summaries untouched'));

    // Re-apply 0013, then the documented restore: content is back, the version moves on.
    await c.query(MIGRATION);
    await c.query(RESTORE);
    const restored = (await showRows(c)).find((s) => s.id === a.showId)!;
    assert.deepEqual(restored.programme_content, written);
    assert.equal(restored.version, 2, 'version bumped past the re-applied default, so open editors reload');
    const untouched = (await showRows(c)).find((s) => s.id === b.showId)!;
    assert.deepEqual(untouched.programme_content, {}, 'a programme without content stays empty');
  });
  // Everything above was rolled back: the content is still in place.
  const after = await query<{ programme_content: unknown }>('SELECT programme_content FROM shows WHERE id=$1', [a.showId]);
  assert.deepEqual(after[0].programme_content, written);
});
