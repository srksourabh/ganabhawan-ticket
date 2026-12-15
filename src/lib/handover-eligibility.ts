/**
 * Whether one purchased ticket may be handed over physically. Used by the scanner lookups, the
 * handover transaction (re-checked under row locks), the dashboards and reports, so every screen
 * and every count agrees.
 *
 * Eligible only when the ticket is genuine and valid (ticket-eligibility.ts: the SAME rule
 * programme admission applies — confirmed, not refunded, active QR, a captured, non-development
 * payment whose recorded Razorpay mode is the server's own) AND at least one covered programme is
 * still published and has not ended. Physical handover happens once per purchased ticket or pass.
 *
 * Nothing here changes data. A ticket already handed over is reported as HANDED_OVER whatever else.
 */
import { ticketInvalidity, type InvalidCode } from './ticket-eligibility';

export type UnitStatus = 'AVAILABLE' | 'HANDED_OVER' | 'INELIGIBLE';
export type IneligibleCode = InvalidCode | 'PROGRAMME_UNAVAILABLE' | 'PROGRAMME_ENDED';

export const INELIGIBLE_MESSAGE: Record<IneligibleCode, string> = {
  BOOKING_CANCELLED: 'This booking was cancelled. Do not hand over a ticket.',
  BOOKING_REFUNDED: 'This booking was refunded. Do not hand over a ticket.',
  PAYMENT_PENDING: 'Payment for this booking is not complete. Do not hand over a ticket.',
  TICKET_REVOKED: 'This ticket has been cancelled (its QR code is no longer valid).',
  PAYMENT_NOT_CAPTURED: 'No completed payment was found for this booking. Ask the administrator to check it.',
  DEVELOPMENT_PAYMENT: 'Internal test booking (no real payment). Not valid for collection.',
  TEST_PAYMENT: 'Test booking (paid in Razorpay test mode). Not valid for collection.',
  UNKNOWN_PAYMENT_MODE: 'Payment needs administrator verification before this ticket can be collected.',
  PAYMENT_MODE_MISMATCH: 'This payment belongs to a different payment environment. Ask the administrator.',
  PROGRAMME_UNAVAILABLE: 'The programme for this ticket is cancelled or not available.',
  PROGRAMME_ENDED: 'The programme for this ticket has already ended.',
};

export interface UnitProgramme {
  showId: string;
  title: string;
  titleBn?: string;
  startsAt: string;
  endsAt: string;
  status: string;
}

/** One purchased ticket as read from the database (handover.ts unitsSql). */
export interface UnitRow {
  ticket_id: string;
  ticket_reference: string;
  ordinal: number;
  ticket_status: string;
  booking_id: string;
  booking_reference: string;
  booking_status: string;
  customer_id: string;
  kind: string;
  zone: string;
  product_name: string;
  active_credential: boolean;
  payment_id: string | null;
  provider_payment_id: string | null;
  mode: string | null;
  refunded: boolean;
  programmes: UnitProgramme[];
  handover_id: string | null;
  handover_reference: string | null;
  handed_over_at: string | Date | null;
  handed_over_by: string | null;
}

export interface Classification { status: UnitStatus; code: IneligibleCode | 'HANDED_OVER' | 'AVAILABLE'; message: string }

/** `serverMode` is the server's Razorpay environment (env.ts paymentMode); unknown means live. */
export function classifyUnit(u: Pick<UnitRow, 'handover_id' | 'booking_status' | 'refunded' | 'ticket_status' | 'active_credential' | 'payment_id' | 'provider_payment_id' | 'mode' | 'programmes'>, serverMode: 'test' | 'live' | null, nowMs = Date.now()): Classification {
  if (u.handover_id) return { status: 'HANDED_OVER', code: 'HANDED_OVER', message: 'Already handed over.' };
  const refuse = (code: IneligibleCode): Classification => ({ status: 'INELIGIBLE', code, message: INELIGIBLE_MESSAGE[code] });
  const invalid = ticketInvalidity(u, serverMode);
  if (invalid) return refuse(invalid);
  const published = (u.programmes ?? []).filter((p) => p.status === 'PUBLISHED');
  if (published.length === 0) return refuse('PROGRAMME_UNAVAILABLE');
  if (published.every((p) => new Date(p.endsAt).getTime() <= nowMs)) return refuse('PROGRAMME_ENDED');
  return { status: 'AVAILABLE', code: 'AVAILABLE', message: 'Available for collection.' };
}
