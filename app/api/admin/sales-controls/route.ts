import { authenticated } from '@/lib/auth';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { ADMIN_POLICY } from '@/lib/admin-policy';
import { query } from '@/lib/db';
import { publicSalesOpen, seasonTicketSalesEnabled } from '@/lib/env';
import { loadOperationsSettings, setSalesControl } from '@/lib/operations-settings';
import { performanceSalesOverview } from '@/lib/performance-sales';
import { settingHistory } from '@/lib/handover-log';

async function view() {
  const [settings, performances, seasons, history] = await Promise.all([
    loadOperationsSettings(),
    performanceSalesOverview(),
    query<{ id: string; name: string; name_bn: string; category: string; enabled: boolean; version: number }>(
      "SELECT id, name, name_bn, category, enabled, version FROM products WHERE kind='SEASON' ORDER BY array_position(ARRAY['Premier','Superior','Balcony'], category), name"),
    settingHistory(['SALES_OPENED', 'SALES_CLOSED'], 50),
  ]);
  return {
    settings,
    // Server settings that also apply (changed in the Worker configuration, not here): they can only close more.
    serverSwitches: { publicSales: publicSalesOpen(), seasonTicketSales: seasonTicketSalesEnabled() },
    performances,
    seasons: seasons.map((s) => ({ id: s.id, name: s.name, nameBn: s.name_bn, zone: s.category, enabled: s.enabled, version: Number(s.version) })),
    history,
  };
}

/** Booking Sales Management: the online-booking switches, every programme's daily sales and each season pass. */
export async function GET(): Promise<Response> {
  try {
    await authenticated(ADMIN_POLICY.sales);
    return jsonOk(await view());
  } catch (error) {
    return jsonError(error);
  }
}

/** { control: 'ONLINE_BOOKING' | 'DAILY' | 'SEASON', open: boolean, reason?: string }. */
export async function POST(request: Request): Promise<Response> {
  try {
    const user = await authenticated(ADMIN_POLICY.sales);
    await setSalesControl(user, await readJson<Record<string, unknown>>(request, { maxBytes: 4096, tooLargeMessage: 'Request too large.' }));
    return jsonOk(await view());
  } catch (error) {
    return jsonError(error);
  }
}
