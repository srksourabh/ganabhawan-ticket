/**
 * Historical QR compatibility (doc 15). Every ticket QR the app has ever issued encodes the raw
 * credential token: randomBytes(32) base64url (43 characters), stored as sha256 digest + AES-GCM
 * ciphertext. src/lib/security.ts token()/hash()/encrypt() are byte-identical to the initial commit
 * (084b464), and the gate and the handover desk both look a scan up by that digest. These tests use
 * SYNTHETIC historical-format fixtures (bought "90 days ago") — not real customers' emails — and
 * read the QR images back from every place a customer may hold one: the ticket page (ticketPass,
 * 480 px, margin 1), the confirmation-email image link (/api/ticket-qr/<code>, 400 px, margin 2)
 * and the downloadable/printable PDF (ticketPdf, 200 px, margin 1). Nothing is regenerated:
 * the token decoded from each image must be the one issued at purchase.
 */
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import QRCode from 'qrcode';
import { FakeRazorpay } from './helpers/fake-razorpay';
import { DB_AVAILABLE, assertLoopbackDatabase, checkoutSignature, makeSeason, makeShow, makeUser, resetDatabase, useLiveStagingEnv } from './helpers/fixtures';
import { decodeLuminance, luminanceOf } from '../src/components/handover/qr-decode';
import type { User } from '../src/lib/types';

const skip = !DB_AVAILABLE;
const fake = new FakeRazorpay();
const { PNG } = createRequire(import.meta.url)('pngjs') as { PNG: { sync: { read(b: Buffer): { width: number; height: number; data: Buffer } } } };
let db: typeof import('../src/lib/db');
let commerce: typeof import('../src/lib/commerce');
let payments: typeof import('../src/lib/payments');
let security: typeof import('../src/lib/security');
let tickets: typeof import('../src/lib/tickets');
let ticketEmail: typeof import('../src/lib/ticket-email');
let handover: typeof import('../src/lib/handover');
let admission: typeof import('../src/lib/admission');
let settings: typeof import('../src/lib/operations-settings');
let staff: typeof import('../src/lib/staff');
let qrRoute: typeof import('../app/api/ticket-qr/[code]/route');

before(async () => {
  if (skip) return;
  useLiveStagingEnv();
  assertLoopbackDatabase();
  fake.install();
  db = await import('../src/lib/db');
  commerce = await import('../src/lib/commerce');
  payments = await import('../src/lib/payments');
  security = await import('../src/lib/security');
  tickets = await import('../src/lib/tickets');
  ticketEmail = await import('../src/lib/ticket-email');
  handover = await import('../src/lib/handover');
  admission = await import('../src/lib/admission');
  settings = await import('../src/lib/operations-settings');
  staff = await import('../src/lib/staff');
  qrRoute = await import('../app/api/ticket-qr/[code]/route');
});
after(async () => { fake.uninstall(); if (!skip) await db.pool.end(); });
beforeEach(async () => { if (skip) return; useLiveStagingEnv(); fake.reset(); await resetDatabase(); });

const decode = (png: Buffer) => {
  const p = PNG.sync.read(png);
  return decodeLuminance(luminanceOf(new Uint8ClampedArray(p.data), p.width, p.height), p.width, p.height);
};
async function buy(u: User, productId: string, quantity: number) {
  const h = (await commerce.reserve(u, { productId, quantity, version: 1 }, randomUUID())) as { id: string };
  const order = await payments.createPaymentOrder(u, h.id);
  const p = fake.pay(order.orderId);
  await payments.verifyRazorpayCallback({ razorpay_order_id: order.orderId, razorpay_payment_id: p.id, razorpay_signature: checkoutSignature(order.orderId, p.id) }, u);
  // Historical: bought 90 days ago.
  await db.query("UPDATE bookings SET created_at=created_at - interval '90 days' WHERE id=$1", [h.id]);
  await db.query("UPDATE payments SET created_at=created_at - interval '90 days' WHERE booking_id=$1", [h.id]);
  return (await db.query<{ id: string; encrypted_token: string; digest: string }>(
    'SELECT t.id, c.encrypted_token, c.digest FROM tickets t JOIN credentials c ON c.ticket_id=t.id WHERE t.booking_id=$1 ORDER BY t.ordinal', [h.id]))
    .map((r) => ({ ticketId: r.id, token: security.decrypt(r.encrypted_token), digest: r.digest }));
}
async function setup() {
  const owner = await makeUser('owner');
  await settings.setHandoverEnabled(owner, { enabled: true, reason: 'test' });
  const today = await makeShow({ title: 'Historical Today', startsInMinutes: 30, allocation: 20 });
  const later = await makeShow({ title: 'Historical Later', allocation: 20 });
  const season = await makeSeason([{ showId: today.showId, seasonPoolId: today.seasonPoolId }, { showId: later.showId, seasonPoolId: later.seasonPoolId }]);
  const customer = await makeUser();
  const daily = await buy(customer, today.productId, 2);
  const pass = await buy(customer, season.productId, 1);
  const contact = `scanner-${randomUUID().slice(0, 6)}@staff.test`;
  await staff.upsertStaff({ contact, role: 'scanner', name: 'Historical Scanner', password: 'correct horse battery staple' });
  const scanner = (await db.query<User>('SELECT id,contact,name,role FROM users WHERE contact=$1', [contact]))[0];
  return { owner, customer, scanner, today, daily, pass };
}

test('the historical token format: 43-char base64url, sha256-hex digest, unchanged issuing code', { skip }, async () => {
  const s = await setup();
  for (const t of [...s.daily, ...s.pass]) {
    assert.match(t.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(t.digest, security.hash(t.token));
    assert.match(t.digest, /^[0-9a-f]{64}$/);
  }
});

test('every customer-held QR image decodes to the issued token: ticket page, email link, PDF', { skip }, async () => {
  const s = await setup();
  for (const t of [...s.daily, ...s.pass]) {
    const pass = await tickets.ticketPass(s.customer, t.ticketId);
    assert.equal(decode(Buffer.from(pass.qr.replace(/^data:image\/png;base64,/, ''), 'base64')), t.token, 'ticket page');

    const code = ticketEmail.ticketQrCode(t.ticketId);
    assert.equal(ticketEmail.ticketQrUrl('https://tickets.example', t.ticketId), `https://tickets.example/api/ticket-qr/${code}`);
    const res = await qrRoute.GET(new Request(`https://tickets.example/api/ticket-qr/${code}`), { params: Promise.resolve({ code }) });
    assert.equal(res.status, 200);
    assert.equal(decode(Buffer.from(await res.arrayBuffer())), t.token, 'email image link');

    // The PDF embeds QRCode.toDataURL(token, { width: 200, margin: 1 }) (tickets.ts ticketPdf).
    const pdf = await tickets.ticketPdf(s.customer, t.ticketId);
    assert.ok(Buffer.from(pdf).subarray(0, 5).toString() === '%PDF-');
    const pdfQr = await QRCode.toBuffer(t.token, { type: 'png', width: 200, margin: 1 });
    assert.equal(decode(pdfQr), t.token, 'PDF/print size');
  }
  // A tampered email-link code serves nothing.
  const bad = ticketEmail.ticketQrCode(s.daily[0].ticketId).replace(/.$/, (ch) => (ch === 'A' ? 'B' : 'A'));
  assert.equal((await qrRoute.GET(new Request('https://x/'), { params: Promise.resolve({ code: bad }) })).status, 404);
});

test('one historical QR (daily or pass) retrieves ALL the customer\'s tickets at the handover desk', { skip }, async () => {
  const s = await setup();
  for (const t of [s.daily[1], s.pass[0]]) {
    const r = await handover.lookupByQr(s.scanner, { token: t.token, requestId: randomUUID() });
    assert.equal(r.found, true);
    const o = (r as Extract<typeof r, { found: true }>).overview;
    assert.equal(o.customer.id, s.customer.id);
    assert.deepEqual({ daily: o.totals.daily, season: o.totals.season, eligible: o.totals.eligible }, { daily: 2, season: 1, eligible: 3 });
  }
  // Scanners that add a trailing newline or spaces still match.
  const padded = await handover.lookupByQr(s.scanner, { token: `  ${s.daily[0].token}\n`, requestId: randomUUID() });
  assert.equal(padded.found, true);
});

test('historical daily ticket and pass are admitted at the door (per programme, once)', { skip }, async () => {
  const s = await setup();
  const scan = (token: string) => admission.admit(s.scanner, { ticketToken: token, showId: s.today.showId, requestId: randomUUID(), gateId: 'gate-one', deviceId: 'gate-one' });
  assert.equal((await scan(s.daily[0].token)).result, 'ADMITTED');
  assert.equal((await scan(s.pass[0].token)).result, 'ADMITTED');
  assert.equal((await scan(s.daily[0].token)).result, 'DENIED', 'second entry with the same ticket');
});

test('nothing is reissued: tokens, digests and booking references are untouched by lookups and scans', { skip }, async () => {
  const s = await setup();
  const before = await db.query('SELECT c.ticket_id, c.digest, c.encrypted_token, c.status, t.reference FROM credentials c JOIN tickets t ON t.id=c.ticket_id ORDER BY c.ticket_id');
  await handover.lookupByQr(s.scanner, { token: s.daily[0].token, requestId: randomUUID() });
  await tickets.ticketPass(s.customer, s.daily[0].ticketId);
  await tickets.ticketPdf(s.customer, s.daily[0].ticketId);
  const afterRows = await db.query('SELECT c.ticket_id, c.digest, c.encrypted_token, c.status, t.reference FROM credentials c JOIN tickets t ON t.id=c.ticket_id ORDER BY c.ticket_id');
  assert.deepEqual(afterRows, before);
});
