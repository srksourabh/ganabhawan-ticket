import { authenticated } from '@/lib/auth';
import { jsonError, jsonOk } from '@/lib/http';
import { HANDOVER_LOG_ROLES } from '@/lib/admin-policy';
import { handoverSummary } from '@/lib/handover-log';

/** Summary cards of the central log (?mine=1 for the signed-in staff member's own activity). */
export async function GET(request: Request): Promise<Response> {
  try {
    const user = await authenticated(HANDOVER_LOG_ROLES);
    const mine = ['1', 'true'].includes(new URL(request.url).searchParams.get('mine') ?? '');
    return jsonOk(await handoverSummary(user.id, mine));
  } catch (error) {
    return jsonError(error);
  }
}
