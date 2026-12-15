import { authenticated } from '@/lib/auth';
import { jsonError } from '@/lib/http';
import { ADMIN_POLICY } from '@/lib/admin-policy';
import { audit } from '@/lib/audit';
import { transaction } from '@/lib/db';
import { exportCsv, parseLogFilters } from '@/lib/handover-log';
import { staffName } from '@/lib/operations-settings';

/**
 * CSV of the central log with the same filters as the dashboard (?level=items for one row per
 * handed-over ticket). Authorised administrators only; each export is audited. Cells are protected
 * against spreadsheet formula injection.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const user = await authenticated(ADMIN_POLICY.handoverLogs);
    const params = new URL(request.url).searchParams;
    const level = params.get('level') === 'items' ? 'items' : 'events';
    const filters = parseLogFilters(params);
    const body = await exportCsv(filters, level, { id: user.id, name: staffName(user) });
    await transaction((c) => audit(c, user.id, 'handover.export', 'scan_handover_events', { level, filters: Object.fromEntries(params.entries()) }));
    const stamp = new Date().toISOString().slice(0, 10);
    return new Response('\uFEFF' + body, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="handover-${level}-${stamp}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    return jsonError(error);
  }
}
