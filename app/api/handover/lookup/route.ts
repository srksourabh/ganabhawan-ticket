import { authenticated } from '@/lib/auth';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { GATE_ROLES } from '@/lib/admin-policy';
import { AppError } from '@/lib/errors';
import { lookupByEmail, lookupByQr } from '@/lib/handover';

/**
 * Identify a customer for physical ticket collection: { method: 'QR', token, requestId } or
 * { method: 'EMAIL', email, bookingReference?, requestId }. Refused while the scanner is disabled.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const user = await authenticated(GATE_ROLES);
    const body = await readJson<Record<string, unknown>>(request, { maxBytes: 4096, tooLargeMessage: 'Request too large.' });
    if (body.method === 'QR') return jsonOk(await lookupByQr(user, { token: body.token, requestId: body.requestId }));
    if (body.method === 'EMAIL') return jsonOk(await lookupByEmail(user, { email: body.email, bookingReference: body.bookingReference, requestId: body.requestId }));
    throw new AppError(400, 'Scan a QR code or search by email.');
  } catch (error) {
    return jsonError(error);
  }
}
