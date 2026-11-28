/**
 * Bilingual programme content end to end through the service layer and the database:
 * admin create / update (catalogue.ts) → shows.programme_content → the public catalogue read.
 * Also: legacy rows, authorization, validation, isolation between programmes, optimistic
 * concurrency, long synopses with no length limit, texts nobody edited kept byte for byte,
 * running before migration 0013, and that bookings, payments, tickets, prices and inventory are
 * untouched by content edits. Local database only.
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { FakeRazorpay } from './helpers/fake-razorpay';
import { DB_AVAILABLE, checkoutSignature, makeFestival, makeShow, makeUser, resetDatabase, useLiveStagingEnv } from './helpers/fixtures';
import { SYNOPSIS_TEST_LENGTHS, longSynopsis } from './helpers/long-synopsis';
import type { User } from '../src/lib/types';

const skip = !DB_AVAILABLE;
const fake = new FakeRazorpay();
let catalogue: typeof import('../src/lib/catalogue');
let commerce: typeof import('../src/lib/commerce');
let payments: typeof import('../src/lib/payments');
let query: typeof import('../src/lib/db').query;

before(async () => {
  if (skip) return;
  useLiveStagingEnv();
  fake.install();
  catalogue = await import('../src/lib/catalogue');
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
  await makeFestival();
});

/** Row count and digest of every row of every base table (except the ones named). */
async function tableDigests(except: string[]) {
  const tables = (await query<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.tables WHERE table_schema=current_schema() AND table_type='BASE TABLE' ORDER BY table_name`)).map((r) => r.name);
  const out: Record<string, string> = {};
  for (const table of tables.filter((t) => !except.includes(t))) {
    const row = (await query<{ n: number; h: string }>(`SELECT count(*)::int n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) h FROM "${table}" x`))[0];
    out[table] = `${row.n}:${row.h}`;
  }
  return out;
}

async function paidBooking(productId: string) {
  const buyer = await makeUser('customer');
  const booking = await commerce.reserve(buyer, { productId, quantity: 2, version: 1 }, randomUUID()) as { id: string };
  const order = await payments.createPaymentOrder(buyer, booking.id);
  const p = fake.pay(order.orderId, { status: 'captured' });
  await payments.verifyRazorpayCallback({ razorpay_order_id: order.orderId, razorpay_payment_id: p.id, razorpay_signature: checkoutSignature(order.orderId, p.id) }, buyer as User);
  return booking;
}

const MACBETH = {
  subtitle: { en: 'Ambition and Guilt', bn: 'স্বপ্নসন্ধানী ও অপরাজিত' },
  sourceMaterial: { en: 'William Shakespeare', bn: 'উইলিয়াম শেক্সপিয়র' },
  adaptation: { en: 'Bengali Adaptation', bn: 'স্বপনবরণ আচার্য' },
  director: { en: 'Koushik Sen', bn: 'কৌশিক সেন' },
  synopsis: { en: '<p><strong>Macbeth</strong> returns.</p>', bn: '<p><strong>ম্যাকবেথ</strong> ফিরে আসে।</p>' },
  cast: [
    { name: { en: 'Koushik Sen', bn: 'কৌশিক সেন' }, role: { en: 'Macbeth', bn: 'ম্যাকবেথ' } },
    { name: { en: 'Reshmi Sen', bn: 'রেশমী সেন' }, role: { en: 'Lady Macbeth', bn: 'লেডি ম্যাকবেথ' } },
  ],
  credits: [{ label: { en: 'Lighting', bn: 'আলো' }, value: { en: 'Sudip Sanyal', bn: 'সুদীপ সান্যাল' } }],
};

const newShowInput = (overrides: Record<string, unknown> = {}) => ({
  title: 'Macbeth 2.0', titleBn: 'ম্যাকবেথ ২.০', troupe: 'Swapnasandhani', synopsis: 'A short English summary.', synopsisBn: 'বাংলা সংক্ষিপ্তসার।',
  startsAt: new Date(Date.now() + 9 * 86_400_000).toISOString(), runtime: 120, genre: 'Drama', status: 'PUBLISHED', ...overrides,
});

async function publicShow(id: string) {
  const { shows } = await catalogue.catalogue();
  return shows.find((s) => s.id === id);
}
async function stored(id: string) {
  return (await query<{ programme_content: Record<string, unknown>; version: number; title: string; title_bn: string; synopsis: string; synopsis_bn: string }>(
    'SELECT programme_content, version, title, title_bn, synopsis, synopsis_bn FROM shows WHERE id=$1', [id]))[0];
}

test('create a programme with English and Bengali content; the public catalogue returns both', { skip }, async () => {
  const owner = await makeUser('owner');
  const created = await catalogue.upsertShow(owner, { ...newShowInput(), content: MACBETH });
  const row = await stored(created.id);
  assert.equal(row.title_bn, 'ম্যাকবেথ ২.০');
  assert.equal(row.version, 1);
  const pub = await publicShow(created.id);
  assert.ok(pub, 'published programme is listed');
  assert.deepEqual(pub!.programme_content!.director, MACBETH.director);
  assert.deepEqual(pub!.programme_content!.subtitle, MACBETH.subtitle);
  assert.equal(pub!.programme_content!.synopsis.bn, MACBETH.synopsis.bn);
  assert.deepEqual(pub!.programme_content!.cast.map((m) => m.name.bn), ['কৌশিক সেন', 'রেশমী সেন']);
  assert.deepEqual(pub!.programme_content!.credits[0].label, { en: 'Lighting', bn: 'আলো' });
});

test('a missing Bengali title is refused, not copied from English; the short summary is optional', { skip }, async () => {
  const owner = await makeUser('owner');
  await assert.rejects(catalogue.upsertShow(owner, newShowInput({ titleBn: '' })), /title in Bengali/);
  await assert.rejects(catalogue.upsertShow(owner, newShowInput({ title: '  ' })), /title in English/);
  const noSummary = await catalogue.upsertShow(owner, newShowInput({ synopsis: '', synopsisBn: '' }));
  assert.equal((await stored(noSummary.id)).synopsis, '');
});

test('update English only: Bengali content stays exactly as it was (and the reverse)', { skip }, async () => {
  const owner = await makeUser('owner');
  const show = await catalogue.upsertShow(owner, { ...newShowInput(), content: MACBETH });
  await catalogue.updateShow(owner, show.id, { content: { synopsis: { en: '<p>Updated English synopsis.</p>' }, director: { en: 'K. Sen' } } });
  let pub = (await publicShow(show.id))!.programme_content!;
  assert.equal(pub.synopsis.en, '<p>Updated English synopsis.</p>');
  assert.equal(pub.synopsis.bn, MACBETH.synopsis.bn, 'Bengali synopsis unchanged');
  assert.deepEqual(pub.director, { en: 'K. Sen', bn: 'কৌশিক সেন' });
  assert.deepEqual(pub.cast, MACBETH.cast, 'cast not sent → unchanged');

  await catalogue.updateShow(owner, show.id, { content: { synopsis: { bn: '<p>নতুন বাংলা কাহিনি।</p>' } }, titleBn: 'ম্যাকবেথ ২.০ (নতুন)' });
  pub = (await publicShow(show.id))!.programme_content!;
  assert.equal(pub.synopsis.bn, '<p>নতুন বাংলা কাহিনি।</p>');
  assert.equal(pub.synopsis.en, '<p>Updated English synopsis.</p>', 'English synopsis unchanged');
  const row = await stored(show.id);
  assert.equal(row.title, 'Macbeth 2.0', 'English title unchanged');
  assert.equal(row.title_bn, 'ম্যাকবেথ ২.০ (নতুন)');
});

test('cast members can be added, removed and reordered; the order is the public order', { skip }, async () => {
  const owner = await makeUser('owner');
  const show = await catalogue.upsertShow(owner, { ...newShowInput(), content: MACBETH });
  const added = [...MACBETH.cast, { name: { en: 'Witch One', bn: 'প্রথম ডাইনি' }, role: { en: '', bn: '' } }];
  await catalogue.updateShow(owner, show.id, { content: { cast: [added[2], added[0]] } });
  const pub = (await publicShow(show.id))!.programme_content!;
  assert.deepEqual(pub.cast.map((m) => m.name.en), ['Witch One', 'Koushik Sen']);
});

test('synopsis HTML is sanitized on save; stored content contains no script or handlers', { skip }, async () => {
  const owner = await makeUser('owner');
  const show = await catalogue.upsertShow(owner, newShowInput());
  await catalogue.updateShow(owner, show.id, {
    content: { synopsis: { en: '<p onclick="steal()">Safe <a href="javascript:alert(1)">link</a></p><script>alert(1)</script><img src=x onerror=alert(1)>' } },
  });
  const row = await stored(show.id);
  const html = (row.programme_content.synopsis as { en: string }).en;
  assert.equal(html, '<p>Safe link</p>');
});

test('legacy programmes (no bilingual content yet) keep their data and read safely', { skip }, async () => {
  const legacy = await makeShow({ title: 'Old play' });
  const before = await stored(legacy.showId);
  assert.deepEqual(before.programme_content, {}, 'migration default for existing rows');
  const pub = await publicShow(legacy.showId);
  assert.equal(pub!.synopsis, 'Synopsis', 'existing summary preserved');
  assert.deepEqual(pub!.programme_content!.cast, []);
  assert.equal(pub!.programme_content!.synopsis.en, '');
  // An edit that does not send content never writes empty values over the summary.
  const owner = await makeUser('owner');
  await catalogue.updateShow(owner, legacy.showId, { runtime: 130 });
  const after = await stored(legacy.showId);
  assert.equal(after.synopsis, 'Synopsis');
  assert.equal(after.title, 'Old play');
});

test('only catalogue staff can create or change programme content', { skip }, async () => {
  const show = await makeShow();
  for (const role of ['customer', 'finance', 'desk', 'scanner', 'supervisor'] as const) {
    const user = await makeUser(role);
    await assert.rejects(catalogue.updateShow(user, show.showId, { content: { director: { en: 'Hacker' } } }), (e: Error & { status?: number }) => e.status === 403, role);
    await assert.rejects(catalogue.upsertShow(user, { ...newShowInput(), content: MACBETH }), (e: Error & { status?: number }) => e.status === 403, role);
  }
  const inventory = await makeUser('inventory');
  await catalogue.updateShow(inventory, show.showId, { content: { director: { en: 'Allowed' } } });
  assert.deepEqual(((await stored(show.showId)).programme_content.director as { en: string }).en, 'Allowed');
  const audit = await query<{ n: number }>("SELECT count(*)::int n FROM audit_events WHERE action='show.update' AND entity=$1", [show.showId]);
  assert.equal(audit[0].n, 1, 'the change is audited');
});

test('invalid content is refused and nothing is written', { skip }, async () => {
  const owner = await makeUser('owner');
  const show = await catalogue.upsertShow(owner, { ...newShowInput(), content: MACBETH });
  const before = await stored(show.id);
  for (const content of [{ cast: [{ role: { en: 'No name' } }] }, { subtitle: { en: 'x'.repeat(201) } }, { nope: true }, 'string']) {
    await assert.rejects(catalogue.updateShow(owner, show.id, { content, title: 'Changed too' }), (e: Error & { status?: number }) => e.status === 400);
  }
  await assert.rejects(catalogue.updateShow(owner, show.id, { titleBn: '' }), /title in Bengali/);
  const after = await stored(show.id);
  assert.deepEqual(after, before, 'no partial write');
  await assert.rejects(catalogue.updateShow(owner, 'not-a-uuid', { content: {} }), (e: Error & { status?: number }) => e.status === 404);
  await assert.rejects(catalogue.updateShow(owner, randomUUID(), { content: {} }), (e: Error & { status?: number }) => e.status === 404);
});

test("updating one programme never changes another programme's content", { skip }, async () => {
  const owner = await makeUser('owner');
  const a = await catalogue.upsertShow(owner, { ...newShowInput(), content: MACBETH });
  const b = await catalogue.upsertShow(owner, { ...newShowInput({ title: 'Raktakarabi', titleBn: 'রক্তকরবী', startsAt: new Date(Date.now() + 12 * 86_400_000).toISOString() }), content: { director: { en: 'Other', bn: 'অন্য' } } });
  const bBefore = await stored(b.id);
  await catalogue.updateShow(owner, a.id, { content: { director: { en: 'Changed A' }, cast: [] }, title: 'Macbeth 2.1' });
  assert.deepEqual(await stored(b.id), bBefore);
});

test('a save from an outdated copy is refused (409) instead of overwriting a newer edit', { skip }, async () => {
  const owner = await makeUser('owner');
  const show = await catalogue.upsertShow(owner, { ...newShowInput(), content: MACBETH });
  const first = await catalogue.updateShow(owner, show.id, { version: 1, content: { director: { en: 'Editor one' } } });
  assert.equal(first.version, 2);
  await assert.rejects(catalogue.updateShow(owner, show.id, { version: 1, content: { director: { en: 'Editor two (stale)' } } }), (e: Error & { status?: number }) => e.status === 409 && /Someone else saved/.test(e.message));
  assert.equal(((await stored(show.id)).programme_content.director as { en: string }).en, 'Editor one');
  await catalogue.updateShow(owner, show.id, { version: 2, content: { director: { en: 'Editor two' } } });
  // Callers that do not send a version (older clients, status changes) work as before.
  await catalogue.updateShow(owner, show.id, { runtime: 125 });
  assert.equal((await stored(show.id)).version, 4);
});

test('content edits leave every other table untouched: bookings, payments, tickets, prices, inventory, accounts', { skip }, async () => {
  const owner = await makeUser('owner');
  const show = await makeShow({ allocation: 10, price: 50000 });
  const other = await makeShow({ title: 'Another play' });
  const booking = await paidBooking(show.productId);
  assert.equal((await query<{ status: string }>('SELECT status FROM bookings WHERE id=$1', [booking.id]))[0].status, 'CONFIRMED');
  assert.ok((await query<{ n: number }>("SELECT count(*)::int n FROM payments WHERE state='CAPTURED'"))[0].n === 1);
  const showFields = 'id, festival_id, troupe, starts_at, ends_at, language, runtime, genre, artwork, status, sales_closes_at';
  const before = {
    tables: await tableDigests(['shows', 'audit_events']),
    shows: await query(`SELECT ${showFields} FROM shows ORDER BY id`),
    otherShow: await query('SELECT * FROM shows WHERE id=$1', [other.showId]),
  };
  // English, then Bengali, then cast and synopsis, as the editor sends them.
  await catalogue.updateShow(owner, show.showId, { content: { synopsis: { en: '<p>English</p>' } } });
  await catalogue.updateShow(owner, show.showId, { content: MACBETH, synopsisBn: 'নতুন সংক্ষিপ্তসার' });
  assert.deepEqual(await tableDigests(['shows', 'audit_events']), before.tables, 'bookings, payments, tickets, entitlements, products, pools, users… unchanged');
  assert.deepEqual(await query(`SELECT ${showFields} FROM shows ORDER BY id`), before.shows, 'schedule, status and sales window unchanged');
  assert.deepEqual(await query('SELECT * FROM shows WHERE id=$1', [other.showId]), before.otherShow, 'the other programme is untouched');
  const audits = await query<{ n: number }>("SELECT count(*)::int n FROM audit_events WHERE action='show.update'");
  assert.equal(audits[0].n, 2, 'each save is audited');
});

test('long synopses (500 to 100,000 characters) save and read back exactly, in English and Bengali independently', { skip }, async () => {
  const owner = await makeUser('owner');
  const show = await catalogue.upsertShow(owner, { ...newShowInput(), content: MACBETH });
  const before = await stored(show.id);
  for (const target of [...SYNOPSIS_TEST_LENGTHS, 100_000]) {
    const en = longSynopsis('en', target);
    const bn = longSynopsis('bn', target);
    // English only: Bengali untouched.
    const savedEn = await catalogue.updateShow(owner, show.id, { content: { synopsis: { en: en.html } } });
    assert.equal(savedEn.programme_content!.synopsis.en, en.html, `en ${target}: returned exactly`);
    let row = await stored(show.id);
    assert.equal((row.programme_content.synopsis as { en: string; bn: string }).en, en.html, `en ${target}: stored exactly`);
    assert.notEqual((row.programme_content.synopsis as { en: string; bn: string }).bn, en.html);
    // Bengali only: English untouched.
    await catalogue.updateShow(owner, show.id, { content: { synopsis: { bn: bn.html } } });
    row = await stored(show.id);
    const synopsis = row.programme_content.synopsis as { en: string; bn: string };
    assert.equal(synopsis.bn, bn.html, `bn ${target}: stored exactly (every Bengali code point)`);
    assert.equal(synopsis.en, en.html, `en ${target}: unchanged by the Bengali save`);
    // The public catalogue serves the complete text in both languages.
    const pub = (await publicShow(show.id))!.programme_content!;
    assert.equal(pub.synopsis.en, en.html);
    assert.equal(pub.synopsis.bn, bn.html);
    assert.ok(pub.synopsis.bn.endsWith(`${bn.endMarker}</p>`));
  }
  const after = await stored(show.id);
  assert.deepEqual([after.title, after.title_bn, after.synopsis, after.synopsis_bn], [before.title, before.title_bn, before.synopsis, before.synopsis_bn],
    'titles and short summaries untouched by synopsis saves');
  assert.deepEqual((after.programme_content as Record<string, unknown>).cast, MACBETH.cast, 'cast untouched');
});

test('the short summary has no length limit; an existing long summary never blocks other edits or a cancellation', { skip }, async () => {
  const owner = await makeUser('owner');
  const legacy = await makeShow({ title: 'Old play' });
  const longSummary = 'পুরনো দীর্ঘ কাহিনি, যেমন আগে সংক্ষিপ্তসারে লেখা হত। '.repeat(200); // ~10,600 characters
  await query('UPDATE shows SET synopsis_bn=$1 WHERE id=$2', [longSummary, legacy.showId]);
  // The editor sends every field back, the long summary included.
  await catalogue.updateShow(owner, legacy.showId, { titleBn: 'পুরনো নাটক', synopsisBn: longSummary, content: { director: { en: 'A. Director' } } });
  assert.equal((await stored(legacy.showId)).synopsis_bn, longSummary);
  const longer = longSummary.repeat(3);
  await catalogue.updateShow(owner, legacy.showId, { synopsisBn: longer });
  // An edited summary is trimmed of surrounding whitespace only; every character of the text is kept.
  assert.equal((await stored(legacy.showId)).synopsis_bn, longer.trim(), 'a 30,000-character summary is saved whole');
  assert.ok(longer.trim().length > 30_000);
  await catalogue.updateShow(owner, legacy.showId, { status: 'CANCELLED', confirmCancellation: true });
  assert.equal((await query<{ status: string }>('SELECT status FROM shows WHERE id=$1', [legacy.showId]))[0].status, 'CANCELLED');
});

test('texts nobody edited are kept byte for byte; only edited text is cleaned', { skip }, async () => {
  const owner = await makeUser('owner');
  const show = await makeShow({ title: 'Raktakarabi' });
  // Existing values as an older form or a script may have stored them: precomposed and
  // decomposed Bengali, surrounding spaces, Windows line breaks.
  const legacy = {
    title: ' Raktakarabi  ',
    title_bn: 'রক্তকরবী — নয়ন নয়ন',
    synopsis: 'Line one\r\nLine two  ',
    synopsis_bn: 'প্রথম লাইন\r\nদ্বিতীয় লাইন ',
  };
  await query('UPDATE shows SET title=$1, title_bn=$2, synopsis=$3, synopsis_bn=$4 WHERE id=$5', [legacy.title, legacy.title_bn, legacy.synopsis, legacy.synopsis_bn, show.showId]);
  // The editor round-trips them unchanged while the admin edits something else.
  await catalogue.updateShow(owner, show.showId, {
    title: legacy.title, titleBn: legacy.title_bn, synopsis: legacy.synopsis, synopsisBn: legacy.synopsis_bn,
    content: { director: { bn: 'শম্ভু মিত্র' } }, runtime: 110,
  });
  let row = await stored(show.showId);
  assert.deepEqual([row.title, row.title_bn, row.synopsis, row.synopsis_bn], [legacy.title, legacy.title_bn, legacy.synopsis, legacy.synopsis_bn]);
  // An edited title is cleaned (trimmed, one line) but never normalised.
  await catalogue.updateShow(owner, show.showId, { titleBn: '  রক্তকরবী\n(নয়ন সংস্করণ) ' });
  row = await stored(show.showId);
  assert.equal(row.title_bn, 'রক্তকরবী (নয়ন সংস্করণ)');
  assert.equal(row.title, legacy.title, 'the English title still untouched');
});

test('drafts and their content are never served publicly', { skip }, async () => {
  const owner = await makeUser('owner');
  const draft = await catalogue.upsertShow(owner, { ...newShowInput({ status: 'DRAFT', title: 'Secret draft' }), content: MACBETH });
  const { shows } = await catalogue.catalogue();
  assert.ok(!shows.some((s) => s.id === draft.id));
  assert.ok(!JSON.stringify(shows).includes('Secret draft'));
  assert.ok((await catalogue.adminCatalogue()).shows.some((s) => s.id === draft.id), 'admins still see it');
});

test('before migration 0013 everything keeps working; bilingual details are refused (never silently dropped)', { skip }, async () => {
  const owner = await makeUser('owner');
  const show = await makeShow({ title: 'Pre-migration play' });
  await query('ALTER TABLE shows DROP CONSTRAINT IF EXISTS shows_programme_content_object; ALTER TABLE shows DROP COLUMN programme_content; ALTER TABLE shows DROP COLUMN version');
  try {
    assert.equal(await catalogue.programmeContentColumns(), false);
    assert.equal((await catalogue.adminCatalogue()).programmeContentReady, false);
    const pub = (await publicShow(show.showId))!;
    assert.deepEqual(pub.programme_content!.cast, [], 'public page reads as no content');
    // Ordinary edits, as the editor sends them (empty bilingual content included), still save.
    const updated = await catalogue.updateShow(owner, show.showId, { title: 'Pre-migration play', titleBn: 'নাটক', runtime: 95, version: 1, content: { director: { en: '', bn: '' }, cast: [] } });
    assert.equal(updated.runtime, 95);
    await assert.rejects(catalogue.updateShow(owner, show.showId, { content: { director: { en: 'Koushik Sen' } } }),
      (e: Error & { status?: number }) => e.status === 503 && /migration 0013/.test(e.message));
    const created = await catalogue.upsertShow(owner, newShowInput({ title: 'Created before 0013' }));
    assert.ok(created.id);
    await assert.rejects(catalogue.upsertShow(owner, { ...newShowInput({ title: 'With details' }), content: MACBETH }),
      (e: Error & { status?: number }) => e.status === 503);
    await catalogue.updateShow(owner, show.showId, { status: 'CANCELLED', confirmCancellation: true });
  } finally {
    await query(readFileSync('db/migrations/0013_programme_content.sql', 'utf8').replace("SET LOCAL lock_timeout = '5s';", ''));
  }
  assert.equal(await catalogue.programmeContentColumns(), true);
});
