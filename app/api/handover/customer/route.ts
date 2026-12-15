import { authenticated } from '@/lib/auth';
import { jsonError, jsonOk } from '@/lib/http';
import { GATE_ROLES } from '@/lib/admin-policy';
import { refreshOverview } from '@/lib/handover';

/** Re-reads the customer of a recent lookup (?lookupId=…). Only customers a staff lookup identified can be read. */
export async function GET(request: Request): Promise<Response> {
  try {
    const user = await authenticated(GATE_ROLES);
    return jsonOk({ overview: await refreshOverview(user, new URL(request.url).searchParams.get('lookupId')) });
  } catch (error) {
    return jsonError(error);
  }
}
