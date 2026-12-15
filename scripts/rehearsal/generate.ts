/**
 * QR rehearsal generator: builds an ISOLATED local rehearsal database with fictional customers A–J
 * and writes printable rehearsal QR codes for testing the handover desk and the door on real phones.
 *
 *   REHEARSAL_CONFIRM=isolated-local-rehearsal \
 *   REHEARSAL_DATABASE_URL=postgres://user:pass@127.0.0.1:5432/rehearsal_ganabhawan \
 *   npx tsx scripts/rehearsal/generate.ts --reset
 *
 * --reset drops and recreates ONLY the rehearsal_* database on the loopback server, applies the
 * migrations and writes the rehearsal marker; without it the database must already carry the
 * marker (see guard.ts). Nothing here can reach production: the guard refuses non-loopback hosts,
 * hosted providers, non-rehearsal database names and production/Cloudflare shells before any
 * connection, and DATABASE_URL / DIRECT_DATABASE_URL are set to the rehearsal database in-process.
 *
 * Purchases go through the app's real reserve → payment order → signature-verified capture code
 * with an in-process stand-in for Razorpay (no network, no real order, no money) and synthetic
 * LIVE-mode keys, so eligible fixtures are genuine "live-paid" tickets as far as the app is
 * concerned. Emails are never sent (the stand-in answers Resend; every address is @example.test).
 * QR images come from the app's own code: ticketPass() (ticket page) and the email QR route.
 *
 * Output (gitignored, regenerated on every run): docs/physical-ticket-handover/rehearsal/
 *   qr/customer-*.png, rehearsal-tickets.pdf, rehearsal-reference.md, .local/staff-credentials.txt
 */
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { REHEARSAL_MARKER_TABLE, assertConnectedTarget, rehearsalTarget } from './guard';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'docs', 'physical-ticket-handover', 'rehearsal');
const LABEL = 'REHEARSAL ONLY — NOT VALID FOR ACTUAL ENTRY OR COLLECTION';
const reset = process.argv.includes('--reset');

// ---- 1. Guard before anything connects --------------------------------------------------------
let target;
try {
  target = rehearsalTarget(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(2);
}
console.log(`[rehearsal] target: ${target.host}:${target.port}/${target.database} (loopback, rehearsal database)`);

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

if (reset) {
  await withClient(target.maintenanceUrl, async (c) => {
    const addr = (await c.query<{ a: string | null }>('SELECT inet_server_addr()::text a')).rows[0].a;
    assertConnectedTarget(target, { database: target.database, serverAddress: addr, marker: true });
    // The name was validated by the guard (rehearsal_[a-z0-9_]+): safe to interpolate.
    await c.query(`DROP DATABASE IF EXISTS ${target.database} WITH (FORCE)`);
    await c.query(`CREATE DATABASE ${target.database}`);
  });
  const migrate = spawnSync(process.execPath, [join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), join(ROOT, 'scripts', 'migrate.ts')], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: target.url, DIRECT_DATABASE_URL: target.url },
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
  if (migrate.status !== 0) {
    console.error('[rehearsal] migrations failed:\n' + (migrate.stderr || migrate.stdout).replace(/postgres(ql)?:\/\/\S+/g, '[url]'));
    process.exit(1);
  }
  await withClient(target.url, async (c) => {
    await c.query(`CREATE TABLE ${REHEARSAL_MARKER_TABLE}(created_at timestamptz NOT NULL DEFAULT now(), purpose text NOT NULL)`);
    await c.query(`INSERT INTO ${REHEARSAL_MARKER_TABLE}(purpose) VALUES('QR rehearsal fixtures; synthetic data only')`);
  });
  console.log('[rehearsal] database recreated and migrated');
}

await withClient(target.url, async (c) => {
  const row = (await c.query<{ db: string; addr: string | null; marker: boolean }>(
    'SELECT current_database() db, inet_server_addr()::text addr, to_regclass($1) IS NOT NULL marker', [REHEARSAL_MARKER_TABLE])).rows[0];
  assertConnectedTarget(target, { database: row.db, serverAddress: row.addr, marker: row.marker });
  if (!reset) {
    // Re-seed in place: only a marked rehearsal database reaches this line.
    const tables = (await c.query<{ t: string }>("SELECT string_agg(quote_ident(tablename), ',') t FROM pg_tables WHERE schemaname='public' AND tablename NOT IN ('schema_migrations', $1)", [REHEARSAL_MARKER_TABLE])).rows[0].t;
    if (tables) await c.query(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
  }
});

// ---- 2. App environment for THIS process only ------------------------------------------------
// The shell was checked above (not production). Inside this one process the app is configured as
// a LIVE deployment (synthetic rzp_live_ key, placeholder Clerk keys, a fake public URL) so that
// eligible fixtures carry genuine live-mode payment records; the app refuses live keys outside a
// production configuration. Every network call goes to the in-process stand-in (fake.install()),
// and the only database is the verified rehearsal database.
const APP_URL = (process.env.REHEARSAL_APP_URL ?? 'https://localhost:3443').replace(/\/$/, '');
const { useLiveStagingEnv: applyLiveStagingEnv } = await import('../../tests/helpers/fixtures');
applyLiveStagingEnv();
Object.assign(process.env, {
  DATABASE_URL: target.url,
  DIRECT_DATABASE_URL: target.url,
  DEPLOY_ENV: 'production',
  APP_URL: 'https://rehearsal.example.test',
  SESSION_SECRET: process.env.REHEARSAL_SESSION_SECRET ?? 'rehearsal-session-secret-0123456789abcdef',
  CREDENTIAL_KEY: process.env.REHEARSAL_CREDENTIAL_KEY ?? 'rehearsal-credential-key-0123456789abcdef',
  RAZORPAY_KEY_ID: 'rzp_live_rehearsalonly0',
  CLERK_DEVELOPMENT_INSTANCE_ALLOWED: 'true',
  TICKET_COPY_EMAIL: 'off',
  EMAIL_FROM: 'tickets@example.test',
  DB_POOL_MAX: '4',
});

const { FakeRazorpay } = await import('../../tests/helpers/fake-razorpay');
const fake = new FakeRazorpay();
fake.install(); // every fetch in this process now goes to the stand-in; anything else throws
const { query, transaction, pool } = await import('../../src/lib/db');
const commerce = await import('../../src/lib/commerce');
const payments = await import('../../src/lib/payments');
const security = await import('../../src/lib/security');
const staff = await import('../../src/lib/staff');
const tickets = await import('../../src/lib/tickets');
const ticketEmail = await import('../../src/lib/ticket-email');
const eligibility = await import('../../src/lib/ticket-eligibility');
const { paymentMode } = await import('../../src/lib/env');
const serverMode = paymentMode(); // 'live' here; the rehearsal server must also run with a live key
const { GET: emailQrRoute } = await import('../../app/api/ticket-qr/[code]/route');
type User = import('../../src/lib/types').User;

const { checkoutSignature: signature } = await import('../../tests/helpers/fixtures');

// ---- 3. Programmes (three zones each, display names Front Block / Second Block / First Floor) --
const ZONES = [['Premier', 50000, 1, 10], ['Superior', 30000, 11, 20], ['Balcony', 20000, 21, 30]] as const;
type Zone = (typeof ZONES)[number][0];
const doorMinutes = Number(process.env.REHEARSAL_DOOR_START_MINUTES ?? 45);

const festivalId = (await query<{ id: string }>(
  `INSERT INTO festivals(name,name_bn,venue,address,status,contact_email,terms,capacity_approved,policies_approved,season_closes_at,booking_opens_at)
   VALUES('Rehearsal Natyomela','রিহার্সাল নাট্যমেলা','Ganabhawan (rehearsal)','Uttarpara','PUBLISHED','tickets@example.test','Rehearsal terms',true,true,now() + interval '365 days', now() - interval '1 day') RETURNING id`))[0].id;

async function programme(title: string, titleBn: string, startsAt: Date) {
  return transaction(async (c) => {
    const s = (await c.query<{ id: string }>(
      `INSERT INTO shows(festival_id,title,title_bn,troupe,synopsis,synopsis_bn,starts_at,ends_at,runtime,genre,status,sales_closes_at)
       VALUES($1,$2,$3,'Rehearsal Troupe','Rehearsal programme (fictional).','রিহার্সাল (কাল্পনিক)।',$4,$5,120,'Drama','PUBLISHED',$5) RETURNING id`,
      [festivalId, title, titleBn, startsAt.toISOString(), new Date(startsAt.getTime() + 2 * 3600_000).toISOString()])).rows[0];
    const zones = {} as Record<Zone, { productId: string; seasonPoolId: string }>;
    for (const [zone, price, from, to] of ZONES) {
      const cap = (await c.query<{ id: string }>('INSERT INTO capacities(show_id,zone,ceiling) VALUES($1,$2,200) RETURNING id', [s.id, zone])).rows[0];
      const daily = (await c.query<{ id: string }>("INSERT INTO pools(capacity_id,kind,allocation,row_start,row_end) VALUES($1,'DAILY',60,$2,$3) RETURNING id", [cap.id, from, to])).rows[0];
      const season = (await c.query<{ id: string }>("INSERT INTO pools(capacity_id,kind,allocation,row_start,row_end) VALUES($1,'SEASON',30,$2,$3) RETURNING id", [cap.id, from, to])).rows[0];
      const product = (await c.query<{ id: string }>(
        "INSERT INTO products(festival_id,name,name_bn,category,kind,price,show_id) VALUES($1,$2,$3,$4,'DAILY',$5,$6) RETURNING id",
        [festivalId, `${title} – ${zone}`, `${titleBn} – ${zone}`, zone, price, s.id])).rows[0];
      await c.query('INSERT INTO product_coverage(product_id,show_id,pool_id) VALUES($1,$2,$3)', [product.id, s.id, daily.id]);
      zones[zone] = { productId: product.id, seasonPoolId: season.id };
    }
    return { id: s.id, title, startsAt, zones };
  });
}

const now = Date.now();
const p1 = await programme('Rehearsal Play One (door test)', 'রিহার্সাল নাটক এক', new Date(now + doorMinutes * 60_000));
const p2 = await programme('Rehearsal Play Two', 'রিহার্সাল নাটক দুই', new Date(now + 2 * 86400_000));
const p3 = await programme('Rehearsal Play Three', 'রিহার্সাল নাটক তিন', new Date(now + 3 * 86400_000));
const allTogether = (await query<{ id: string }>(
  "INSERT INTO products(festival_id,name,name_bn,category,kind,price) VALUES($1,'All Together','একত্রে','Premier','SEASON',120000) RETURNING id", [festivalId]))[0].id;
for (const p of [p1, p2, p3]) await query('INSERT INTO product_coverage(product_id,show_id,pool_id) VALUES($1,$2,$3)', [allTogether, p.id, p.zones.Premier.seasonPoolId]);

// ---- 4. Staff (random passwords, printed once and kept only in the gitignored .local/) --------
const password = () => randomBytes(12).toString('base64url');
const staffAccounts = [
  { contact: 'rehearsal.admin@example.test', name: 'Rehearsal Admin', role: 'owner' as const, password: password() },
  // Five scanner accounts, one per device, for testing several desks at the same time (doc 14, step 9).
  ...['One', 'Two', 'Three', 'Four', 'Five'].map((n, i) => ({ contact: `rehearsal.scanner${i + 1}@example.test`, name: `Rehearsal Scanner ${n}`, role: 'scanner' as const, password: password() })),
];
for (const s of staffAccounts) await staff.upsertStaff({ contact: s.contact, role: s.role, name: s.name, password: s.password });
const owner = (await query<User>("SELECT id,contact,name,role FROM users WHERE contact='rehearsal.admin@example.test'"))[0];

// ---- 5. Customers A–J -----------------------------------------------------------------------
let mobile = 0;
async function customer(name: string, email: string) {
  return (await query<User>(
    "INSERT INTO users(contact,name,role,verified_mobile,mobile_verified_at) VALUES($1,$2,'customer',$3,now()) RETURNING id,contact,name,role",
    [email, name, `+9199990${String(mobile++).padStart(5, '0')}`]))[0];
}
interface Bought { bookingId: string; reference: string; ticketIds: string[]; tokens: string[] }
async function tokensOf(bookingId: string) {
  const rows = await query<{ id: string; encrypted_token: string }>(
    "SELECT t.id, c.encrypted_token FROM tickets t JOIN credentials c ON c.ticket_id=t.id WHERE t.booking_id=$1 ORDER BY t.ordinal", [bookingId]);
  return { ticketIds: rows.map((r) => r.id), tokens: rows.map((r) => security.decrypt(r.encrypted_token)) };
}
async function buy(user: User, productId: string, quantity: number): Promise<Bought> {
  const h = (await commerce.reserve(user, { productId, quantity, version: 1 }, randomUUID())) as { id: string; reference: string };
  const order = await payments.createPaymentOrder(user, h.id);
  const paid = fake.pay(order.orderId);
  await payments.verifyRazorpayCallback({ razorpay_order_id: order.orderId, razorpay_payment_id: paid.id, razorpay_signature: signature(order.orderId, paid.id) }, user);
  return { bookingId: h.id, reference: h.reference, ...(await tokensOf(h.id)) };
}
/** A purchase paid through the app's DEVELOPMENT payment adapter (as on a local machine). */
async function buyWithDevelopmentPayment(user: User, productId: string): Promise<Bought> {
  const keep = { APP_MODE: process.env.APP_MODE, DEPLOY_ENV: process.env.DEPLOY_ENV, APP_URL: process.env.APP_URL, PAYMENT_PROVIDER: process.env.PAYMENT_PROVIDER, RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID, RAZORPAY_MODE: process.env.RAZORPAY_MODE };
  Object.assign(process.env, { APP_MODE: 'development', DEPLOY_ENV: 'development', APP_URL: 'http://localhost:3000', PAYMENT_PROVIDER: 'development', RAZORPAY_KEY_ID: 'rzp_test_rehearsaldev0', RAZORPAY_MODE: '' });
  try {
    const h = (await commerce.reserve(user, { productId, quantity: 1, version: 1 }, randomUUID())) as { id: string; reference: string };
    const order = await payments.createPaymentOrder(user, h.id);
    await payments.confirmDevelopmentPayment(user, h.id, order.orderId);
    return { bookingId: h.id, reference: h.reference, ...(await tokensOf(h.id)) };
  } finally {
    for (const [k, v] of Object.entries(keep)) process.env[k] = v ?? '';
  }
}

interface Fixture { key: string; file: string; name: string; email: string; scenario: string; expect: string; bookings: Bought[]; qrFrom: 'ticket-page' | 'email-link'; qrToken?: string; qrTicketId?: string }
const fixtures: Fixture[] = [];
const add = (f: Omit<Fixture, 'qrToken' | 'qrTicketId'>) => { fixtures.push(f); return f; };

const A = await customer('Aditi Rehearsal', 'customer-a@example.test');
add({ key: 'A', file: 'customer-a-single-daily.png', name: A.name, email: A.contact, scenario: 'One daily ticket (Play One, Front Block)', expect: 'Handover: collect 1. Door QR: refused (entry by physical ticket only).', qrFrom: 'ticket-page',
  bookings: [await buy(A, p1.zones.Premier.productId, 1)] });

const B = await customer('Bikram Rehearsal', 'customer-b@example.test');
add({ key: 'B', file: 'customer-b-five-daily.png', name: B.name, email: B.contact, scenario: 'Five daily tickets across three programmes (2 Front Block Play One, 2 Second Block Play Two, 1 First Floor Play Three)', expect: 'Handover: one scan shows all 5; collect all or some. Door QR: refused (entry by physical ticket only).', qrFrom: 'ticket-page',
  bookings: [await buy(B, p1.zones.Premier.productId, 2), await buy(B, p2.zones.Superior.productId, 2), await buy(B, p3.zones.Balcony.productId, 1)] });

const C = await customer('Chandana Rehearsal', 'customer-c@example.test');
add({ key: 'C', file: 'customer-c-three-same-programme.png', name: C.name, email: C.contact, scenario: 'Three tickets for the same programme (Play One, Second Block)', expect: 'Handover: 3 tickets in one booking. Door QR: refused (entry by physical ticket only).', qrFrom: 'ticket-page',
  bookings: [await buy(C, p1.zones.Superior.productId, 3)] });

const D = await customer('Debashis Rehearsal', 'customer-d@example.test');
add({ key: 'D', file: 'customer-d-all-together-pass.png', name: D.name, email: D.contact, scenario: 'One All Together pass (Front Block, all three programmes)', expect: 'Handover: the pass is one unit, collected once. Door QR: refused (entry by physical ticket only).', qrFrom: 'ticket-page',
  bookings: [await buy(D, allTogether, 1)] });

const E = await customer('Esha Rehearsal', 'customer-e@example.test');
add({ key: 'E', file: 'customer-e-daily-plus-pass.png', name: E.name, email: E.contact, scenario: 'Two daily tickets (Play Two, First Floor) plus one All Together pass', expect: 'Handover: one scan shows the 2 tickets and the pass (3 to collect). Door QR: refused (entry by physical ticket only).', qrFrom: 'ticket-page',
  bookings: [await buy(E, p2.zones.Balcony.productId, 2), await buy(E, allTogether, 1)] });

const F = await customer('Farhan Rehearsal', 'customer-f@example.test');
const fBought = await buy(F, p1.zones.Balcony.productId, 1);
add({ key: 'F', file: 'customer-f-cancelled.png', name: F.name, email: F.contact, scenario: 'Booking cancelled after purchase (QR kept from the original ticket)', expect: 'Handover: refused (QR no longer valid: cancellation revoked it). Door QR: refused (entry by physical ticket only).', qrFrom: 'ticket-page', bookings: [fBought] });

const G = await customer('Gargi Rehearsal', 'customer-g@example.test');
const gBought = await buy(G, p1.zones.Superior.productId, 1);
add({ key: 'G', file: 'customer-g-refunded.png', name: G.name, email: G.contact, scenario: 'Booking refunded after purchase', expect: 'Handover: refused (refunded). Door QR: refused (entry by physical ticket only).', qrFrom: 'ticket-page', bookings: [gBought] });

const H = await customer('Hiran Rehearsal', 'customer-h@example.test');
add({ key: 'H', file: 'customer-h-development-payment.png', name: H.name, email: H.contact, scenario: 'Paid with the development (local) payment adapter — not a real payment', expect: 'Handover: refused (development payment). Door QR: refused (entry by physical ticket only).', qrFrom: 'ticket-page',
  bookings: [await buyWithDevelopmentPayment(H, p1.zones.Premier.productId)] });

const I = await customer('Indira Rehearsal', 'customer-i@example.test');
const iBought = await buy(I, p1.zones.Premier.productId, 1);
add({ key: 'I', file: 'customer-i-unverified-payment.png', name: I.name, email: I.contact, scenario: 'Payment recorded without a verified payment mode (like the 3 historical bookings)', expect: 'Handover: refused (payment mode unknown). Door QR: refused (entry by physical ticket only).', qrFrom: 'ticket-page', bookings: [iBought] });

const J = await customer('Joydeep Rehearsal', 'customer-j@example.test');
const jBought = await buy(J, p1.zones.Balcony.productId, 2);
add({ key: 'J', file: 'customer-j-historical-format.png', name: J.name, email: J.contact, scenario: 'Historical-format ticket: bought 60 days ago, QR taken from the confirmation-email image link (/api/ticket-qr/…)', expect: 'Handover: collect 2 (one scan shows both). Door QR: refused (entry by physical ticket only).', qrFrom: 'email-link', bookings: [jBought] });

// Post-purchase states, applied with the same statements the app uses (synthetic rows only).
await transaction(async (c) => {
  // F: what cancelling a confirmed booking does (commerce.ts cancelShowSales, per booking).
  await c.query("UPDATE entitlements SET status='CANCELLED' WHERE status='ACTIVE' AND ticket_id IN (SELECT id FROM tickets WHERE booking_id=$1)", [fBought.bookingId]);
  await c.query("UPDATE credentials SET status='REVOKED' WHERE status='ACTIVE' AND ticket_id IN (SELECT id FROM tickets WHERE booking_id=$1)", [fBought.bookingId]);
  await c.query("UPDATE tickets SET status='CANCELLED' WHERE booking_id=$1 AND status='ACTIVE'", [fBought.bookingId]);
  await c.query("UPDATE bookings SET status='CANCELLED' WHERE id=$1", [fBought.bookingId]);
  // G: a refund recorded against the captured payment (the app's refundCase), marked processed.
  const gPay = (await c.query<{ id: string; amount: number }>("SELECT id, amount FROM payments WHERE booking_id=$1 AND state='CAPTURED'", [gBought.bookingId])).rows[0];
  await commerce.refundCase(c, { id: gBought.bookingId }, gPay.id, Number(gPay.amount), 'Rehearsal fixture: refunded', false);
  await c.query("UPDATE refunds SET state='SUCCEEDED', provider_refund_id='rfnd_rehearsal_g' WHERE booking_id=$1", [gBought.bookingId]);
  await c.query("UPDATE jobs SET state='DONE' WHERE kind='REFUND'"); // nothing may ever try to call Razorpay
  // I: the payment attempt carries no provider mode (as recorded before modes were stored).
  await c.query("UPDATE payment_attempts SET provider_mode=NULL WHERE provider_order_id IN (SELECT provider_order_id FROM payments WHERE booking_id=$1)", [iBought.bookingId]);
  // J: bought 60 days ago.
  await c.query("UPDATE bookings SET created_at=created_at - interval '60 days' WHERE id=$1", [jBought.bookingId]);
  await c.query("UPDATE payments SET created_at=created_at - interval '60 days' WHERE booking_id=$1", [jBought.bookingId]);
});
// Pending notification jobs (confirmation emails) are never delivered in a rehearsal database.
await query("UPDATE jobs SET state='DONE' WHERE state<>'DONE'");

// ---- 6. QR images from the app's own code ---------------------------------------------------
for (const f of fixtures) {
  const first = f.bookings[0];
  f.qrTicketId = first.ticketIds[0];
  f.qrToken = first.tokens[0];
}
const pngs = new Map<string, Buffer>();
for (const f of fixtures) {
  if (f.qrFrom === 'email-link') {
    const code = ticketEmail.ticketQrCode(f.qrTicketId!);
    const res = await emailQrRoute(new Request(`${APP_URL}/api/ticket-qr/${code}`), { params: Promise.resolve({ code }) });
    if (res.status !== 200) throw new Error(`email QR route returned ${res.status} for ${f.key}`);
    pngs.set(f.key, Buffer.from(await res.arrayBuffer()));
  } else if (f.key === 'F') {
    // Its credential is revoked now, so ticketPass() refuses it: render the token the customer
    // still holds with the same library and options ticketPass() uses.
    const QRCode = (await import('qrcode')).default;
    pngs.set(f.key, await QRCode.toBuffer(f.qrToken!, { type: 'png', width: 480, margin: 1 }));
  } else {
    const pass = await tickets.ticketPass(owner, f.qrTicketId!);
    pngs.set(f.key, Buffer.from(pass.qr.replace(/^data:image\/png;base64,/, ''), 'base64'));
  }
}

// ---- 7. Expected outcome per the shared eligibility rule (no scan events are written) --------
const facts: Record<string, string> = {};
for (const f of fixtures) {
  const fact = await transaction((c) => eligibility.loadTicketFacts(c, f.qrTicketId!));
  facts[f.key] = fact ? eligibility.ticketInvalidity(fact, serverMode) ?? 'VALID' : 'NOT_FOUND';
}

// ---- 8. Write outputs: PNG cards + PDF (rendered by Chrome), reference sheet, credentials ----
rmSync(join(OUT, 'qr'), { recursive: true, force: true });
mkdirSync(join(OUT, 'qr'), { recursive: true });
mkdirSync(join(OUT, '.local'), { recursive: true });
const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
const card = (f: Fixture) => `<section class="card" id="card-${f.key}">
  <p class="label">${LABEL}</p>
  <h2>Customer ${f.key} · ${esc(f.name)}</h2>
  <p class="meta">${esc(f.scenario)}</p>
  <img alt="Rehearsal QR ${f.key}" src="data:image/png;base64,${pngs.get(f.key)!.toString('base64')}">
  <p class="meta">Booking ${f.bookings.map((b) => esc(b.reference)).join(', ')} · ${esc(f.email)}</p>
  <p class="meta">Expected: ${esc(f.expect)}</p>
  <p class="label">${LABEL}</p>
</section>`;
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  body{margin:0;font-family:Arial,Helvetica,sans-serif;background:#fff;color:#111}
  .card{width:620px;box-sizing:border-box;padding:22px 28px;margin:0 auto;page-break-after:always;break-after:page;border:6px dashed #b00020}
  .label{margin:0 0 10px;padding:8px;background:#b00020;color:#fff;font-weight:bold;text-align:center;font-size:15px;letter-spacing:.02em}
  .card .label:last-child{margin:14px 0 0}
  h2{margin:6px 0;font-size:20px} .meta{margin:4px 0;font-size:13px;color:#333}
  /* The QR keeps its own white quiet zone plus 24px clear white space around it: nothing overlaps it. */
  img{display:block;width:360px;height:360px;margin:16px auto;padding:24px;background:#fff;image-rendering:pixelated}
</style></head><body>${fixtures.map(card).join('\n')}</body></html>`;

const require = createRequire(join(ROOT, 'package.json'));
const { chromium } = require('@playwright/test') as typeof import('@playwright/test');
const browser = await chromium.launch({ channel: process.env.REHEARSAL_BROWSER_CHANNEL ?? 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 700, height: 900 }, deviceScaleFactor: 2 });
  await page.route('**/*', (r) => (r.request().url().startsWith('data:') ? r.continue() : r.abort())); // offline
  await page.setContent(html);
  for (const f of fixtures) await page.locator(`#card-${f.key}`).screenshot({ path: join(OUT, 'qr', f.file) });
  await page.pdf({ path: join(OUT, 'rehearsal-tickets.pdf'), format: 'A4', printBackground: true, margin: { top: '12mm', bottom: '12mm', left: '10mm', right: '10mm' } });
} finally {
  await browser.close();
}

// Every labelled PNG must still decode to the exact token the app issued.
const { PNG } = require('pngjs') as { PNG: { sync: { read(b: Buffer): { width: number; height: number; data: Buffer } } } };
const { decodeLuminance, luminanceOf } = await import('../../src/components/handover/qr-decode');
const decoded: Record<string, boolean> = {};
for (const f of fixtures) {
  const png = PNG.sync.read(readFileSync(join(OUT, 'qr', f.file)));
  const text = decodeLuminance(luminanceOf(new Uint8ClampedArray(png.data), png.width, png.height), png.width, png.height);
  decoded[f.key] = text === f.qrToken;
  if (!decoded[f.key]) throw new Error(`rehearsal card ${f.file} does not decode to its ticket token`);
}

const reference = [
  '# Rehearsal reference sheet (generated — do not commit)',
  '',
  `Generated ${new Date().toISOString()} for database \`${target.database}\` on ${target.host}. ${LABEL}.`,
  `Play One starts ${p1.startsAt.toISOString()}. Play Two ${p2.startsAt.toISOString().slice(0, 10)}, Play Three ${p3.startsAt.toISOString().slice(0, 10)}.`,
  'Entry policy: physical ticket only (ENTRY_POLICY unset). Customer QR codes are for the handover desk; the door scanner refuses them by design.',
  'Zones: Premier = Front Block, Superior = Second Block, Balcony = First Floor.',
  '',
  '| Customer | Name | Email | Booking reference(s) | Tickets | Scenario | Shared rule says | Expected | QR file | QR decodes |',
  '|---|---|---|---|---|---|---|---|---|---|',
  ...fixtures.map((f) => `| ${f.key} | ${f.name} | ${f.email} | ${f.bookings.map((b) => b.reference).join(', ')} | ${f.bookings.reduce((n, b) => n + b.ticketIds.length, 0)} | ${f.scenario} | ${facts[f.key]} | ${f.expect} | qr/${f.file} | ${decoded[f.key] ? 'yes' : 'NO'} |`),
  '',
  'Staff sign-in addresses (passwords: `.local/staff-credentials.txt`, printed once by the generator):',
  ...staffAccounts.map((s) => `- ${s.role}: ${s.contact}`),
  '',
  'Several desks at once (one scanner account per phone): Scanner One → A, Two → B, Three → C (by email), Four → D (pass), Five → E (hand over 2 of 3).',
  'Same customer at two desks: Scanner One and Two both scan B, select overlapping tickets and confirm together — one succeeds, the other sees a collection conflict.',
  '',
].join('\n');
writeFileSync(join(OUT, 'rehearsal-reference.md'), reference);
writeFileSync(join(OUT, '.local', 'staff-credentials.txt'),
  `Rehearsal database ${target.database} only. Regenerated (new passwords) on every run.\n` + staffAccounts.map((s) => `${s.role}\t${s.contact}\t${s.password}`).join('\n') + '\n');

const summary = Object.fromEntries(fixtures.map((f) => [f.key, facts[f.key]]));
console.log('[rehearsal] shared eligibility per customer:', JSON.stringify(summary));
console.log(`[rehearsal] wrote ${fixtures.length} QR cards, rehearsal-tickets.pdf and rehearsal-reference.md under docs/physical-ticket-handover/rehearsal/`);
console.log('[rehearsal] staff passwords: docs/physical-ticket-handover/rehearsal/.local/staff-credentials.txt (gitignored)');
fake.uninstall();
await pool.end();
