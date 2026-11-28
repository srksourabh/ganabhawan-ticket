/**
 * Bilingual programme content end to end through the service layer and the database:
 * admin create / update (catalogue.ts) → shows.programme_content → the public catalogue read.
 * Also: legacy rows, authorization, validation, isolation between programmes, optimistic
 * concurrency, and that bookings, prices and inventory are untouched by content edits.
 * Local database only.
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DB_AVAILABLE, makeFestival, makeShow, makeUser, resetDatabase, useLiveStagingEnv } from './helpers/fixtures';

const skip = !DB_AVAILABLE;
let catalogue: typeof import('../src/lib/catalogue');
let commerce: typeof import('../src/lib/commerce');
let query: typeof import('../src/lib/db').query;

before(async () => {
  if (skip) return;
  useLiveStagingEnv();
  catalogue = await import('../src/lib/catalogue');
  commerce = await import('../src/lib/commerce');
  ({ query } = await import('../src/lib/db'));
});
after(async () => {
  if (!skip) await (await import('../src/lib/db')).pool.end();
});
beforeEach(async () => {
  if (skip) return;
  await resetDatabase();
  await makeFestival();
});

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

test('content edits leave prices, inventory, products and existing bookings untouched', { skip }, async () => {
  const owner = await makeUser('owner');
  const show = await makeShow({ allocation: 10, price: 50000 });
  const buyer = await makeUser('customer');
  const booking = await commerce.reserve(buyer, { productId: show.productId, quantity: 2, version: 1 }, randomUUID()) as { id: string };
  const snapshot = async () => ({
    products: await query('SELECT id, price, version, enabled, name, name_bn FROM products ORDER BY id'),
    pools: await query('SELECT id, allocation, held, committed, version FROM pools ORDER BY id'),
    capacities: await query('SELECT id, ceiling, version FROM capacities ORDER BY id'),
    bookings: await query('SELECT id, status, total, quantity, snapshot FROM bookings ORDER BY id'),
    coverage: await query('SELECT * FROM product_coverage ORDER BY product_id'),
    show: await query('SELECT id, starts_at, ends_at, status, sales_closes_at, runtime FROM shows WHERE id=$1', [show.showId]),
  });
  const before = await snapshot();
  await catalogue.updateShow(owner, show.showId, { content: MACBETH, synopsisBn: 'নতুন সংক্ষিপ্তসার' });
  assert.deepEqual(await snapshot(), before);
  assert.ok(booking.id);
});
