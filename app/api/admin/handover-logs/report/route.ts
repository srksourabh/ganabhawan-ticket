import { authenticated } from '@/lib/auth';
import { jsonError, jsonOk } from '@/lib/http';
import { ADMIN_POLICY } from '@/lib/admin-policy';
import { handoverReport } from '@/lib/handover-log';

/** Collection by programme, zone, ticket type and staff, plus customers with tickets still to collect (?search=). */
export async function GET(request: Request): Promise<Response> {
  try {
    await authenticated(ADMIN_POLICY.handoverLogs);
    const url = new URL(request.url);
    return jsonOk(await handoverReport({ outstandingSearch: url.searchParams.get('search') ?? '', outstandingLimit: Number(url.searchParams.get('limit') ?? 200) }));
  } catch (error) {
    return jsonError(error);
  }
}
