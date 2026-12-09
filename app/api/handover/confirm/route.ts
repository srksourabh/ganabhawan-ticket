import { authenticated } from '@/lib/auth';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { GATE_ROLES } from '@/lib/admin-policy';
import { AppError } from '@/lib/errors';
import { performHandover, recordHandoverFailure } from '@/lib/handover';
import type { User } from '@/lib/types';

/**
 * Confirms a physical handover: { requestId, lookupId, ticketIds, verification? }.
 * 200 { ok: true, handover, overview } when recorded (or replayed for the same request id);
 * 409 { ok: false, code, message, overview } when a ticket was already handed over or is not eligible
 * (nothing recorded). Retrying with the same requestId after a lost response is always safe.
 */
export async function POST(request: Request): Promise<Response> {
  let user: User | null = null;
  let body: Record<string, unknown> = {};
  try {
    user = await authenticated(GATE_ROLES);
    body = await readJson<Record<string, unknown>>(request, { maxBytes: 65536, tooLargeMessage: 'Too many tickets in one request.' });
    const result = await performHandover(user, body);
    return jsonOk(result, result.ok ? 200 : 409);
  } catch (error) {
    // Refusals that are not simple input mistakes are kept in the central log as HANDOVER_FAILED.
    if (user && (!(error instanceof AppError) || error.status >= 409)) {
      await recordHandoverFailure(user, body, error instanceof AppError ? error.message : 'Server error: the handover was not recorded.');
    }
    return jsonError(error);
  }
}
