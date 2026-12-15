import { authenticated } from '@/lib/auth';
import { jsonError, jsonOk } from '@/lib/http';
import { HANDOVER_LOG_ROLES } from '@/lib/admin-policy';
import { audit } from '@/lib/audit';
import { transaction } from '@/lib/db';
import { parseLogFilters, printReport } from '@/lib/handover-log';
import { staffName } from '@/lib/operations-settings';

/**
 * Printable report of the central scan & handover log, for the scanner's Handover Dashboard and the
 * admin Scan & Handover Logs (the same people who may read the log, with the same filters). Every
 * matching record is returned, not just one page; read-only (the log itself is never written).
 * Each print is recorded in the audit log, like CSV exports.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const user = await authenticated(HANDOVER_LOG_ROLES);
    const params = new URL(request.url).searchParams;
    const report = await printReport(parseLogFilters(params), { id: user.id, name: staffName(user) });
    await transaction((c) => audit(c, user.id, 'handover.print', 'scan_handover_events', { records: report.summary.records, filters: Object.fromEntries(params.entries()) }));
    return jsonOk(report);
  } catch (error) {
    return jsonError(error);
  }
}
