import { authenticated } from '@/lib/auth';
import { jsonError, jsonOk } from '@/lib/http';
import { GATE_ROLES } from '@/lib/admin-policy';
import { loadOperationsSettings, staffName } from '@/lib/operations-settings';
import { entryPolicy } from '@/lib/env';

/** The scanner's opening call: who is signed in, whether physical ticket collection is open, and the entry policy. */
export async function GET(): Promise<Response> {
  try {
    const user = await authenticated(GATE_ROLES);
    const settings = await loadOperationsSettings();
    return jsonOk({ enabled: settings.handoverEnabled, ready: settings.ready, entryPolicy: entryPolicy(), staff: { id: user.id, name: staffName(user), role: user.role } });
  } catch (error) {
    return jsonError(error);
  }
}
