/**
 * Synthetic data for the browser specs that need real records (gate, purchase, ticket).
 * Run by those specs through `npx tsx` (see seedLocal() in local.ts); prints one JSON line.
 *
 * LOCAL DATABASE ONLY: refuses unless E2E_LOCAL_DATABASE=yes and DATABASE_URL is a loopback host.
 * ADDITIVE: creates its own programmes, customer and scanner with a unique stamp; never truncates
 * or edits existing rows. The server under test must use the same database, CREDENTIAL_KEY and a
 * live Razorpay key id (rzp_live_…) so the ticket bought here is judged as live-paid at the door.
 * Payment goes through the real reserve → order → signature-verified capture code with the
 * in-process Razorpay stand-in (no network, no money).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { FakeRazorpay } from '../../helpers/fake-razorpay';
import { assertLoopbackDatabase, checkoutSignature, makeShow, useLiveStagingEnv as applyLiveStagingEnv } from '../../helpers/fixtures';
import type { User } from '../../../src/lib/types';

if (process.env.E2E_LOCAL_DATABASE !== 'yes') throw new Error('seed-e2e: set E2E_LOCAL_DATABASE=yes (local database only).');
assertLoopbackDatabase();
const keep = { CREDENTIAL_KEY: process.env.CREDENTIAL_KEY, SESSION_SECRET: process.env.SESSION_SECRET, RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID };
if (!keep.RAZORPAY_KEY_ID?.startsWith('rzp_live_')) throw new Error('seed-e2e: the server under test must run with a live Razorpay key id (synthetic is fine).');
applyLiveStagingEnv();
Object.assign(process.env, { DEPLOY_ENV: 'production', CLERK_DEVELOPMENT_INSTANCE_ALLOWED: 'true', TICKET_COPY_EMAIL: 'off', ...keep });
const fake = new FakeRazorpay();
fake.install();

const { query, pool } = await import('../../../src/lib/db');
const commerce = await import('../../../src/lib/commerce');
const payments = await import('../../../src/lib/payments');
const security = await import('../../../src/lib/security');
const staff = await import('../../../src/lib/staff');

const stamp = randomBytes(3).toString('hex');
const gateShow = await makeShow({ title: `E2E Door ${stamp}`, startsInMinutes: 30, allocation: 20 });
const saleShow = await makeShow({ title: `E2E Sale ${stamp}`, startsInMinutes: 5 * 24 * 60, allocation: 20 });
// Every real programme has a Bengali title (the public pages switch language); so do these.
await query("UPDATE shows SET title_bn=$2 WHERE id=$1", [gateShow.showId, `পরীক্ষা প্রবেশ ${stamp}`]);
await query("UPDATE shows SET title_bn=$2 WHERE id=$1", [saleShow.showId, `পরীক্ষা বিক্রি ${stamp}`]);
const customer = (await query<User>(
  "INSERT INTO users(contact,name,role,verified_mobile,mobile_verified_at) VALUES($1,'E2E Customer','customer',$2,now()) RETURNING id,contact,name,role",
  [`e2e-${stamp}@example.test`, `+91988${String(Date.now()).slice(-7)}`]))[0];
const hold = (await commerce.reserve(customer, { productId: gateShow.productId, quantity: 1, version: 1 }, randomUUID())) as { id: string; reference: string };
const order = await payments.createPaymentOrder(customer, hold.id);
const paid = fake.pay(order.orderId);
await payments.verifyRazorpayCallback({ razorpay_order_id: order.orderId, razorpay_payment_id: paid.id, razorpay_signature: checkoutSignature(order.orderId, paid.id) }, customer);
const ticket = (await query<{ id: string; encrypted_token: string }>(
  'SELECT t.id, c.encrypted_token FROM tickets t JOIN credentials c ON c.ticket_id=t.id WHERE t.booking_id=$1', [hold.id]))[0];

// Scanner created after the programmes so it is scoped to them; random password, never printed elsewhere.
const scanner = { email: `e2e-scanner-${stamp}@example.test`, password: randomBytes(12).toString('base64url') };
await staff.upsertStaff({ contact: scanner.email, role: 'scanner', name: `E2E Scanner ${stamp}`, password: scanner.password });

process.stdout.write(JSON.stringify({
  stamp,
  scanner,
  gateShow: { id: gateShow.showId, title: `E2E Door ${stamp}` },
  saleProduct: { id: saleShow.productId, showTitle: `E2E Sale ${stamp}`, price: saleShow.price },
  ticket: { id: ticket.id, bookingId: hold.id, token: security.decrypt(ticket.encrypted_token) },
}) + '\n');
fake.uninstall();
await pool.end();
