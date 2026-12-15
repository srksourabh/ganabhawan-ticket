import { authenticated } from '@/lib/auth';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { ADMIN_POLICY } from '@/lib/admin-policy';
import { setHandoverEnabled } from '@/lib/operations-settings';
import { scannerDashboard } from '@/lib/handover-log';

/** Scanner Management: the physical-handover switch, its history and the collection counts. */
export async function GET(): Promise<Response> {
  try {
    await authenticated(ADMIN_POLICY.scanner);
    return jsonOk(await scannerDashboard());
  } catch (error) {
    return jsonError(error);
  }
}

/** { enabled: boolean, reason?: string }. Enforced by the server for every scanner request. */
export async function POST(request: Request): Promise<Response> {
  try {
    const user = await authenticated(ADMIN_POLICY.scanner);
    await setHandoverEnabled(user, await readJson<Record<string, unknown>>(request, { maxBytes: 4096, tooLargeMessage: 'Request too large.' }));
    return jsonOk(await scannerDashboard());
  } catch (error) {
    return jsonError(error);
  }
}
