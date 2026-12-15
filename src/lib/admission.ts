import { transaction } from './db';
import { AppError, requireValue } from './errors';
import { hash } from './security';
import { audit } from './audit';
import type { User } from './types';
import type { Client } from './db';
import { entryPolicy, paymentMode } from './env';
import { loadTicketFacts, ticketInvalidity, type InvalidCode } from './ticket-eligibility';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reason codes stored with every scan for reporting (the customer-facing result is unchanged). */
export type ScanCode = 'ADMITTED' | 'DUPLICATE' | 'NOT_SCOPED' | 'DEVICE_REVOKED' | 'SHOW_NOT_OPEN' | 'OUTSIDE_WINDOW' | 'UNKNOWN_CREDENTIAL' | 'TICKET_INACTIVE' | 'WRONG_SHOW' | 'TEST_PAYMENT' | 'BOOKING_INACTIVE' | 'PAYMENT_UNVERIFIED';

/** Admission's answer for a ticket that is not genuine and valid (ticket-eligibility.ts, shared with physical handover). */
const INVALID_AT_DOOR: Record<InvalidCode, { code: ScanCode; reason: string }> = {
  BOOKING_CANCELLED: { code: 'BOOKING_INACTIVE', reason: 'This booking was cancelled or refunded: not valid for entry.' },
  BOOKING_REFUNDED: { code: 'BOOKING_INACTIVE', reason: 'This booking was cancelled or refunded: not valid for entry.' },
  PAYMENT_PENDING: { code: 'BOOKING_INACTIVE', reason: 'Payment for this booking is not complete: not valid for entry.' },
  TICKET_REVOKED: { code: 'TICKET_INACTIVE', reason: 'This ticket has been cancelled: not valid for entry.' },
  PAYMENT_NOT_CAPTURED: { code: 'PAYMENT_UNVERIFIED', reason: 'No completed payment for this booking: not valid for entry. Ask the administrator.' },
  DEVELOPMENT_PAYMENT: { code: 'PAYMENT_UNVERIFIED', reason: 'Internal test booking (no real payment): not valid for entry.' },
  TEST_PAYMENT: { code: 'TEST_PAYMENT', reason: 'Test ticket (paid in Razorpay test mode): not valid for entry.' },
  UNKNOWN_PAYMENT_MODE: { code: 'PAYMENT_UNVERIFIED', reason: 'Payment needs administrator verification: not valid for entry yet.' },
  PAYMENT_MODE_MISMATCH: { code: 'PAYMENT_UNVERIFIED', reason: 'This payment belongs to a different payment environment: not valid for entry. Ask the administrator.' },
};

/** One row per scan request: who, where, which ticket and show, and the outcome. */
async function logScan(c: Client, staff: User, input: AdmitInput, digest: string, result: AdmitResult, code: ScanCode, ticketId: string | null = null) {
  await c.query(
    'INSERT INTO scan_requests(id,actor_id,input_digest,result,show_id,gate,device_id,ticket_id,outcome,code) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [input.requestId, staff.id, digest, JSON.stringify(result), UUID.test(input.showId) ? input.showId.toLowerCase() : null,
      input.gateId || null, input.deviceId || null, ticketId, result.result, code],
  );
}

export interface AdmitInput {
  requestId: string;
  ticketToken: string;
  showId: string;
  gateId: string;
  deviceId: string;
}

export interface AdmitResult {
  result: 'ADMITTED' | 'DENIED' | 'UNKNOWN';
  receiptId?: string;
  reason?: string;
}

const SCANNER_ROLES = ['scanner', 'supervisor', 'owner'] as const;

export const DIGITAL_ADMISSION_DISABLED_TEXT =
  'Entry is by physical ticket only. The customer QR code is not accepted at the door: admit customers with their physical ticket, and send anyone without one to the ticket handover desk.';

export function entryAllowed(nowMs: number, startsAtIso: string, entryBefore: number, entryAfter: number) {
  const start = new Date(startsAtIso).getTime();
  if (Number.isNaN(start)) return false;
  const open = start - entryBefore * 60_000;
  const close = start + entryAfter * 60_000;
  return nowMs >= open && nowMs <= close;
}

export async function admit(staff: User, input: AdmitInput): Promise<AdmitResult> {
  requireValue(
    (SCANNER_ROLES as readonly string[]).includes(staff.role),
    'You do not have permission to scan tickets.',
    403,
  );
  // Physical-ticket-only operation (the default): the customer QR is for collecting physical
  // tickets at the handover desk, never a way in. Refused before anything is read or written, for
  // every caller including the owner; the admission code below is kept for a future digital entry.
  if (entryPolicy() !== 'DIGITAL_QR') {
    throw new AppError(423, DIGITAL_ADMISSION_DISABLED_TEXT, 'DIGITAL_ADMISSION_DISABLED');
  }
  // Malformed input is a 400, never a database error (500).
  requireValue(typeof input.requestId === 'string' && UUID.test(input.requestId), 'Invalid request id.', 400);
  requireValue(typeof input.showId === 'string' && UUID.test(input.showId), 'Choose a performance.', 400);
  requireValue(typeof input.ticketToken === 'string' && input.ticketToken.length > 0 && input.ticketToken.length <= 512, 'Scan a ticket QR code.', 400);

  return transaction(async (c) => {
    // Concurrent requests with the same id (double tap, retry): one at a time, so the second replays.
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['scan-request:' + input.requestId]);
    // Idempotency: a request id already processed returns its prior result, but ONLY for the same
    // staff member, ticket, show, gate and device. Reusing the id for anything else is refused
    // (it must never replay an unrelated "ADMITTED").
    const prior = await c.query<{ result: Record<string, unknown>; actor_id: string; input_digest: string; show_id: string | null; gate: string | null; device_id: string | null }>(
      'SELECT result, actor_id, input_digest, show_id, gate, device_id FROM scan_requests WHERE id=$1',
      [input.requestId],
    );
    if (prior.rows[0]) {
      const p = prior.rows[0];
      const same = p.actor_id === staff.id && p.input_digest === hash(input.ticketToken) && (p.show_id ?? '') === input.showId.toLowerCase()
        && (p.gate ?? '') === (input.gateId || '') && (p.device_id ?? '') === (input.deviceId || '');
      if (!same) throw new AppError(409, 'This scan request id was already used for a different scan. Scan again.', 'IDEMPOTENCY_KEY_REUSED');
      return p.result as unknown as AdmitResult;
    }

    // Validate staff scope for this show + gate + device (owner bypasses)
    if (staff.role !== 'owner') {
      const scope = await c.query(
        'SELECT 1 FROM staff_scopes WHERE user_id=$1 AND show_id=$2 AND gate=$3 AND device_id=$4',
        [staff.id, input.showId, input.gateId, input.deviceId],
      );
      if (scope.rows.length === 0) {
        const result: AdmitResult = {
          result: 'DENIED',
          reason: 'Staff not authorized for this show, gate, or device.',
        };
        await logScan(c, staff, input, hash(input.ticketToken), result, 'NOT_SCOPED');
        return result;
      }

      // Check device is not revoked
      const device = await c.query<{ revoked: boolean }>(
        'SELECT revoked FROM devices WHERE id=$1',
        [input.deviceId],
      );
      if (!device.rows[0] || device.rows[0].revoked) {
        const result: AdmitResult = { result: 'DENIED', reason: 'Device is revoked or unknown.' };
        await logScan(c, staff, input, hash(input.ticketToken), result, 'DEVICE_REVOKED');
        return result;
      }
    }

    const show = await c.query<{ status: string; starts_at: string; entry_before: number; entry_after: number }>(
      `SELECT s.status, s.starts_at, f.entry_before, f.entry_after
       FROM shows s JOIN festivals f ON f.id=s.festival_id WHERE s.id=$1`,
      [input.showId],
    );
    const performance = show.rows[0];
    if (!performance || performance.status !== 'PUBLISHED') {
      const result: AdmitResult = { result: 'DENIED', reason: 'This performance is not open for entry.' };
      await logScan(c, staff, input, hash(input.ticketToken), result, 'SHOW_NOT_OPEN');
      return result;
    }
    if (!entryAllowed(Date.now(), performance.starts_at, Number(performance.entry_before), Number(performance.entry_after))) {
      const result: AdmitResult = { result: 'DENIED', reason: 'Entry is outside the allowed time window.' };
      await logScan(c, staff, input, hash(input.ticketToken), result, 'OUTSIDE_WINDOW');
      return result;
    }

    // Hash the ticket token and find the credential
    const tokenDigest = hash(input.ticketToken);
    const credential = await c.query<{
      id: string;
      ticket_id: string;
      status: string;
    }>(
      "SELECT * FROM credentials WHERE digest=$1 AND status='ACTIVE' FOR UPDATE",
      [tokenDigest],
    );

    if (!credential.rows[0]) {
      const result: AdmitResult = { result: 'UNKNOWN', reason: 'Credential not found or inactive.' };
      await logScan(c, staff, input, tokenDigest, result, 'UNKNOWN_CREDENTIAL');
      return result;
    }

    const { ticket_id } = credential.rows[0];

    // Lock the ticket
    const ticket = await c.query<{ id: string; status: string; booking_id: string }>(
      'SELECT * FROM tickets WHERE id=$1 FOR UPDATE',
      [ticket_id],
    );

    if (!ticket.rows[0] || ticket.rows[0].status !== 'ACTIVE') {
      const result: AdmitResult = {
        result: 'DENIED',
        reason: `Ticket status: ${ticket.rows[0]?.status ?? 'not found'}.`,
      };
      await logScan(c, staff, input, tokenDigest, result, 'TICKET_INACTIVE', ticket_id);
      return result;
    }

    // Verify entitlement for show
    const entitlement = await c.query(
      "SELECT * FROM entitlements WHERE ticket_id=$1 AND show_id=$2 AND status='ACTIVE' FOR UPDATE",
      [ticket_id, input.showId],
    );

    if (!entitlement.rows[0]) {
      const result: AdmitResult = {
        result: 'DENIED',
        reason: 'No active entitlement for this show.',
      };
      await logScan(c, staff, input, tokenDigest, result, 'WRONG_SHOW', ticket_id);
      return result;
    }

    // Only a genuine, valid ticket admits: the SAME rule physical handover applies
    // (ticket-eligibility.ts). A cancelled, refunded, pending, development-payment, Razorpay
    // test-mode (on a live server) or unverified-payment booking never admits, even if its QR
    // credential was left active.
    const facts = await loadTicketFacts(c, ticket_id);
    const invalid = facts ? ticketInvalidity(facts, paymentMode()) : 'BOOKING_CANCELLED';
    if (invalid) {
      const { code, reason } = INVALID_AT_DOOR[invalid];
      const result: AdmitResult = { result: 'DENIED', reason };
      await logScan(c, staff, input, tokenDigest, result, code, ticket_id);
      return result;
    }

    // Insert admission — unique constraint (ticket_id, show_id) catches re-admission
    let admissionId: string;
    try {
      await c.query('SAVEPOINT admit_insert');
      const ins = await c.query<{ id: string }>(
        'INSERT INTO admissions(ticket_id,show_id,request_id,gate,device_id,actor_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',
        [ticket_id, input.showId, input.requestId, input.gateId, input.deviceId, staff.id],
      );
      await c.query('RELEASE SAVEPOINT admit_insert');
      admissionId = ins.rows[0].id;
    } catch (err: unknown) {
      try {
        await c.query('ROLLBACK TO SAVEPOINT admit_insert');
      } catch {
        // Savepoint may already be rolled back.
      }
      // Unique violation = already admitted
      const pgErr = err as { code?: string };
      if (pgErr.code === '23505') {
        const result: AdmitResult = {
          result: 'DENIED',
          reason: 'Ticket already admitted for this show.',
        };
        await logScan(c, staff, input, tokenDigest, result, 'DUPLICATE', ticket_id);
        return result;
      }
      throw err;
    }

    await audit(c, staff.id, 'admission.scan', ticket_id, {
      showId: input.showId,
      gateId: input.gateId,
      deviceId: input.deviceId,
      admissionId,
    });

    const result: AdmitResult = { result: 'ADMITTED', receiptId: admissionId };
    await logScan(c, staff, input, tokenDigest, result, 'ADMITTED', ticket_id);
    return result;
  });
}
