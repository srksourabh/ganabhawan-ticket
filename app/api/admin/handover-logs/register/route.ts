import { authenticated } from '@/lib/auth';
import { jsonError, jsonOk } from '@/lib/http';
import { ADMIN_POLICY } from '@/lib/admin-policy';
import { audit } from '@/lib/audit';
import { transaction } from '@/lib/db';
import { collectionRegister, parseRegisterFilters } from '@/lib/collection-register';
import { staffName } from '@/lib/operations-settings';

/**
 * The Physical Ticket Collection Register for printing (Admin → Scan & Handover Logs →
 * Collection Report → Print Collection Register). Admin staff only, enforced here. A fresh,
 * consistent snapshot every time; every matching line (never a page of them); each print is
 * recorded in the audit log. GET ?config=1 returns only the printable collection information.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const user = await authenticated(ADMIN_POLICY.collectionRegister);
    const params = new URL(request.url).searchParams;
    const collectionInfo = process.env.COLLECTION_INFO ?? '';
    if (params.get('config') === '1') return jsonOk({ collectionInfo });
    const filters = parseRegisterFilters(params);
    const register = await collectionRegister(filters, { actorId: user.id, collectionInfo });
    await transaction((c) => audit(c, user.id, 'collection_register.print', 'collection_register_numbers', {
      lines: register.totals.lines, excluded: register.excluded.lines, numbersAssigned: register.numbersAssigned, filters,
    }));
    return jsonOk({ ...register, generatedBy: staffName(user) });
  } catch (error) {
    return jsonError(error);
  }
}
