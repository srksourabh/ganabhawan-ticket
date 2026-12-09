import { authenticated } from '@/lib/auth';
import { jsonError, jsonOk } from '@/lib/http';
import { HANDOVER_LOG_ROLES } from '@/lib/admin-policy';
import { listEvents, parseLogFilters } from '@/lib/handover-log';

/**
 * The central scan & handover log, filtered, sorted and paged on the server. The scanner's
 * Handover Dashboard and the admin Scan & Handover Logs both read this endpoint. Readable even
 * while the scanner is disabled.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const user = await authenticated(HANDOVER_LOG_ROLES);
    return jsonOk(await listEvents(parseLogFilters(new URL(request.url).searchParams), user.id));
  } catch (error) {
    return jsonError(error);
  }
}
