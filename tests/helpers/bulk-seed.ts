/**
 * Bulk SYNTHETIC festival data for load and register tests: N confirmed booking lines with
 * tickets, entitlements, active credentials, captured live payments and a share of physical
 * handovers, written with set-based SQL (seconds for 5,000 lines). Loopback databases only.
 * Every name, email and reference is invented (".test" domains, "SYN-" references).
 */
import { query } from '../../src/lib/db';
import { paymentMode } from '../../src/lib/env';
import { assertLoopbackDatabase, makeSeason, makeShow, makeUser } from './fixtures';

const NAMES = ['Ananya Sen', 'arjun Roy', 'Ábhik Dutta', 'অমিত দাস', 'Bina Pal', 'বিমল ঘোষ', 'Chaitali Bose', 'Deb Mitra', 'Esha Kar', 'zoya Khan', 'Farhan Ali', 'Gita Nag'];

export interface BulkResult { lines: number; customers: number; tickets: number; handedOverTickets: number; staffId: string }

/** `handedOverShare` of bookings get some (every other one: all) of their tickets handed over. */
export async function bulkSeed(lines: number, opts: { customers?: number; handedOverShare?: number } = {}): Promise<BulkResult> {
  assertLoopbackDatabase();
  const customers = opts.customers ?? Math.max(1, Math.ceil(lines / 2));
  const shows = [await makeShow({ allocation: 100000, title: 'Synthetic Play A' }), await makeShow({ allocation: 100000, title: 'Synthetic Play B', startsInMinutes: 8 * 24 * 60 }), await makeShow({ allocation: 100000, title: 'Synthetic Play C', startsInMinutes: 9 * 24 * 60 })];
  const season = await makeSeason(shows.map((s) => ({ showId: s.showId, seasonPoolId: s.seasonPoolId })));
  const staff = await makeUser('desk');
  await query(
    `INSERT INTO users(contact,name,role) SELECT 'syn-cust-' || g || '@bulk.test', ($2::text[])[1 + g % array_length($2::text[],1)] || ' ' || g, 'customer'
     FROM generate_series(1,$1) g`, [customers, NAMES]);
  const products = [...shows.map((s) => s.productId), season.productId];
  await query(
    `WITH c AS (SELECT id, row_number() OVER (ORDER BY contact) n FROM users WHERE contact LIKE 'syn-cust-%@bulk.test'),
     p AS (SELECT id, price, kind, ord FROM unnest($2::uuid[]) WITH ORDINALITY AS u(pid, ord) JOIN products ON products.id=u.pid)
     INSERT INTO bookings(reference,user_id,product_id,quantity,unit_price,total,product_version,snapshot,status,expires_at,created_at)
     SELECT 'SYN-' || lpad(g::text, 6, '0'), c.id, p.id, 1 + g % 5, p.price, (1 + g % 5) * p.price, 1,
       jsonb_build_object('coverage', CASE WHEN p.kind='SEASON' THEN '[{"title":"Synthetic Play A"},{"title":"Synthetic Play B"},{"title":"Synthetic Play C"}]'::jsonb
         ELSE jsonb_build_array(jsonb_build_object('title', 'Synthetic Play ' || chr(64 + p.ord::int))) END),
       'CONFIRMED', now(), timestamptz '2026-11-01T04:30:00Z' + (g || ' minutes')::interval
     FROM generate_series(1,$1) g JOIN c ON c.n = 1 + g % $3 JOIN p ON p.ord = 1 + g % 4`, [lines, products, customers]);
  await query(`INSERT INTO tickets(booking_id,ordinal,reference) SELECT b.id, o, b.reference || '-' || o FROM bookings b, generate_series(1,b.quantity) o WHERE b.reference LIKE 'SYN-%'`);
  await query(
    `INSERT INTO entitlements(ticket_id,show_id,pool_id)
     SELECT t.id, pc.show_id, pc.pool_id FROM tickets t JOIN bookings b ON b.id=t.booking_id JOIN product_coverage pc ON pc.product_id=b.product_id WHERE b.reference LIKE 'SYN-%'`);
  await query(`INSERT INTO credentials(ticket_id,digest,encrypted_token,kind,status) SELECT t.id, 'syn-' || t.id, 'synthetic', 'DIGITAL', 'ACTIVE' FROM tickets t WHERE t.reference LIKE 'SYN-%'`);
  // Recorded in the server's own Razorpay mode, so every synthetic ticket is a genuine sale to it.
  await query(`INSERT INTO payment_attempts(booking_id,provider_order_id,state,provider_mode) SELECT id, 'order_syn_' || reference, 'FAILED', $1 FROM bookings WHERE reference LIKE 'SYN-%'`, [paymentMode() ?? 'live']);
  await query(`INSERT INTO payments(booking_id,provider_payment_id,provider_order_id,amount,currency,state,created_at) SELECT id, 'pay_syn_' || reference, 'order_syn_' || reference, total, 'INR', 'CAPTURED', created_at FROM bookings WHERE reference LIKE 'SYN-%'`);
  const share = opts.handedOverShare ?? 0.4;
  await query(
    `WITH picked AS (SELECT b.id, b.user_id, b.reference, row_number() OVER (ORDER BY b.reference) n FROM bookings b WHERE b.reference LIKE 'SYN-%' AND random() < $1),
     h AS (INSERT INTO physical_handovers(reference,customer_id,method,staff_id,staff_name,staff_role,request_id,request_digest,daily_quantity,season_quantity,total_quantity)
       SELECT 'HO-SYN-' || p.reference, p.user_id, 'EMAIL', $2, 'Synthetic Desk', 'desk', gen_random_uuid(), 'syn', 1, 0, 1 FROM picked p RETURNING id, reference)
     INSERT INTO physical_handover_items(handover_id,ticket_id,booking_id,booking_reference,ticket_reference,kind)
     SELECT h.id, t.id, b.id, b.reference, t.reference, pr.kind FROM h JOIN bookings b ON 'HO-SYN-' || b.reference = h.reference
       JOIN picked p ON p.id=b.id JOIN tickets t ON t.booking_id=b.id JOIN products pr ON pr.id=b.product_id
     WHERE p.n % 2 = 0 OR t.ordinal = 1`, [share, staff.id]);
  const counts = (await query<{ tickets: number; handed: number }>(`SELECT (SELECT count(*)::int FROM tickets WHERE reference LIKE 'SYN-%') tickets, (SELECT count(*)::int FROM physical_handover_items) handed`))[0];
  await query('ANALYZE');
  return { lines, customers, tickets: counts.tickets, handedOverTickets: counts.handed, staffId: staff.id };
}
