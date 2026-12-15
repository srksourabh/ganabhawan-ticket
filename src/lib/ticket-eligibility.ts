/**
 * THE rule for whether a purchased ticket is a genuine, valid ticket at all — shared by physical
 * handover (handover-eligibility.ts) and programme admission (admission.ts), so a ticket that one
 * desk refuses is never accepted by the other.
 *
 * Valid only when ALL hold:
 *  - the booking is CONFIRMED (not held, pending, expired, cancelled, refund-required or refunded);
 *  - the ticket is ACTIVE and still has an ACTIVE QR credential (not revoked);
 *  - the booking's confirming payment (its earliest CAPTURED payment, single booking or cart
 *    checkout) exists and is NOT a development-provider payment;
 *  - that payment's Razorpay mode was RECORDED and is the server's own mode (live in production):
 *    a Razorpay test-mode ticket is refused on a live server, and an unrecorded mode is never
 *    assumed to be live — an administrator must verify the payment first;
 *  - no refund (other than a failed one) was made against that confirming payment for this booking
 *    (a refund of a LATER duplicate payment does not void the booking).
 *
 * Each desk then adds its own rules (handover: once per ticket, a programme still to come;
 * admission: the right programme, its time window, once per programme). Nothing here writes data.
 */
import type { PaymentMode } from './env';

export type InvalidCode =
  | 'BOOKING_CANCELLED' | 'BOOKING_REFUNDED' | 'PAYMENT_PENDING' | 'TICKET_REVOKED' | 'PAYMENT_NOT_CAPTURED'
  | 'DEVELOPMENT_PAYMENT' | 'TEST_PAYMENT' | 'UNKNOWN_PAYMENT_MODE' | 'PAYMENT_MODE_MISMATCH';

/** What the rule needs about one ticket (TICKET_FACTS_SQL / handover UNITS_SQL). */
export interface TicketFacts {
  booking_status: string;
  refunded: boolean;
  ticket_status: string;
  active_credential: boolean;
  payment_id: string | null;
  provider_payment_id: string | null;
  mode: string | null;
}

/** The booking's confirming payment: earliest CAPTURED payment of the booking or of its cart checkout. Alias `b` = bookings. */
export const CONFIRMING_PAYMENT_LATERAL = `LEFT JOIN LATERAL (
    SELECT p.id payment_id, p.provider_payment_id, (to_jsonb(pa)->>'provider_mode') mode
    FROM payments p LEFT JOIN payment_attempts pa ON pa.provider_order_id=p.provider_order_id
    WHERE p.state='CAPTURED' AND (p.booking_id=b.id OR (b.checkout_id IS NOT NULL AND p.checkout_id=b.checkout_id))
    ORDER BY p.created_at, p.id LIMIT 1) pay ON true`;

/** Refund made against the confirming payment (needs `b` and the `pay` lateral). */
export const REFUNDED_SQL = `EXISTS(SELECT 1 FROM refunds r WHERE r.booking_id=b.id AND r.payment_id=pay.payment_id AND r.state<>'FAILED')`;

const FACTS_SQL = `SELECT b.status booking_status, t.status ticket_status,
    EXISTS(SELECT 1 FROM credentials cr WHERE cr.ticket_id=t.id AND cr.status='ACTIVE') active_credential,
    pay.payment_id, pay.provider_payment_id, pay.mode, ${REFUNDED_SQL} refunded
  FROM tickets t JOIN bookings b ON b.id=t.booking_id
  ${CONFIRMING_PAYMENT_LATERAL}
  WHERE t.id=$1`;

type Db = { query: <R = Record<string, unknown>>(sql: string, values?: unknown[]) => Promise<{ rows: R[] }> };

export async function loadTicketFacts(db: Db, ticketId: string): Promise<TicketFacts | null> {
  return (await db.query<TicketFacts>(FACTS_SQL, [ticketId])).rows[0] ?? null;
}

export function isDevelopmentPayment(providerPaymentId: string | null) {
  return Boolean(providerPaymentId && providerPaymentId.startsWith('dev-pay-'));
}

/** null = a genuine, valid ticket. `serverMode` is env.ts paymentMode(); unknown means live. */
export function ticketInvalidity(f: TicketFacts, serverMode: PaymentMode | null): InvalidCode | null {
  if (f.booking_status === 'REFUNDED' || f.booking_status === 'REFUND_REQUIRED' || f.refunded) return 'BOOKING_REFUNDED';
  if (f.booking_status === 'HELD' || f.booking_status === 'PAYMENT_PENDING') return 'PAYMENT_PENDING';
  if (f.booking_status !== 'CONFIRMED') return 'BOOKING_CANCELLED';
  if (f.ticket_status !== 'ACTIVE' || !f.active_credential) return 'TICKET_REVOKED';
  if (!f.payment_id) return 'PAYMENT_NOT_CAPTURED';
  if (isDevelopmentPayment(f.provider_payment_id)) return 'DEVELOPMENT_PAYMENT';
  if (f.mode !== 'test' && f.mode !== 'live') return 'UNKNOWN_PAYMENT_MODE';
  if (f.mode !== (serverMode ?? 'live')) return f.mode === 'test' ? 'TEST_PAYMENT' : 'PAYMENT_MODE_MISMATCH';
  return null;
}
