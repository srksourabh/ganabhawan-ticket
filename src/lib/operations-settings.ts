import { query, transaction, type Client } from './db';
import { AppError, requireValue } from './errors';
import { audit } from './audit';
import type { User } from './types';

/**
 * Operational switches an administrator changes from the admin panel, without a deploy or a
 * change of environment variables (migration 0014, table operations_settings, one row):
 *
 *  - Physical ticket handover (Scanner Management): starts DISABLED. While off, scanner staff can
 *    still sign in and read the log, but every lookup and handover is refused by the server.
 *  - Online booking (Booking Sales Management): a master switch plus independent switches for
 *    daily tickets and All Together season passes. They start OPEN. They only ever close more:
 *    the server settings ALLOW_PUBLIC_SALES and SEASON_TICKET_SALES_ENABLED, each programme's
 *    "On sale" switch and every sales window still apply exactly as before.
 *
 * Code may be deployed before the migration is applied (the database is migrated separately):
 * until the table exists every switch reads as its default (handover off, sales open) and a
 * change is refused with a clear message, so nothing fails and nothing changes behaviour.
 */
export interface OperationsSettings {
  handoverEnabled: boolean;
  handoverChangedAt: string | null;
  handoverChangedBy: string | null;
  handoverChangedByName: string | null;
  onlineBookingOpen: boolean;
  dailySalesOpen: boolean;
  seasonSalesOpen: boolean;
  salesChangedAt: string | null;
  salesChangedByName: string | null;
  version: number;
  /** False until migration 0014 is applied (every value above is then its default). */
  ready: boolean;
}

export const DEFAULT_SETTINGS: OperationsSettings = {
  handoverEnabled: false, handoverChangedAt: null, handoverChangedBy: null, handoverChangedByName: null,
  onlineBookingOpen: true, dailySalesOpen: true, seasonSalesOpen: true, salesChangedAt: null, salesChangedByName: null,
  version: 0, ready: false,
};

/** The approved closure wording (English); the notice on purchase pages uses the same sentence. */
export const ONLINE_BOOKING_CLOSED = 'Online booking has been closed. Please contact Ganabhawan Hall directly.';
export const HANDOVER_DISABLED = 'Physical ticket collection is currently closed. Please contact the administrator.';
export const SETTINGS_NOT_READY = 'This setting can be changed once the database update (migration 0014) is applied. Nothing was changed.';

type Db = { query: Client['query'] };

let tableCheck: Promise<boolean> | null = null;
/** Whether operations_settings exists (migration 0014). A positive answer is cached per process; a negative one is re-checked. */
export function operationsSettingsReady(db?: Db): Promise<boolean> {
  if (tableCheck) return tableCheck;
  const sql = "SELECT to_regclass('operations_settings') IS NOT NULL ok";
  const check = (db ? db.query<{ ok: boolean }>(sql).then((r) => r.rows) : query<{ ok: boolean }>(sql))
    .then((rows) => rows[0]?.ok === true);
  return check.then((ok) => {
    if (ok) tableCheck = Promise.resolve(true);
    return ok;
  });
}

type Row = {
  handover_enabled: boolean; handover_changed_at: Date | null; handover_changed_by: string | null; handover_changed_by_name: string | null;
  online_booking_open: boolean; daily_booking_open: boolean; season_booking_open: boolean;
  sales_changed_at: Date | null; sales_changed_by_name: string | null; version: number;
};

function fromRow(row: Row | undefined): OperationsSettings {
  if (!row) return { ...DEFAULT_SETTINGS, ready: true };
  return {
    handoverEnabled: row.handover_enabled,
    handoverChangedAt: row.handover_changed_at ? new Date(row.handover_changed_at).toISOString() : null,
    handoverChangedBy: row.handover_changed_by,
    handoverChangedByName: row.handover_changed_by_name,
    onlineBookingOpen: row.online_booking_open,
    dailySalesOpen: row.daily_booking_open,
    seasonSalesOpen: row.season_booking_open,
    salesChangedAt: row.sales_changed_at ? new Date(row.sales_changed_at).toISOString() : null,
    salesChangedByName: row.sales_changed_by_name,
    version: Number(row.version),
    ready: true,
  };
}

/**
 * The current switches. Inside a transaction pass `c`; `lock` = 'share' makes a concurrent change
 * wait for this transaction (a handover in progress finishes before "disable" commits, and any
 * handover after it sees the scanner closed); 'update' is for the change itself.
 */
export async function loadOperationsSettings(c?: Db, lock: 'none' | 'share' | 'update' = 'none'): Promise<OperationsSettings> {
  if (!(await operationsSettingsReady(c))) return { ...DEFAULT_SETTINGS };
  const suffix = lock === 'share' ? ' FOR SHARE' : lock === 'update' ? ' FOR UPDATE' : '';
  const sql = `SELECT * FROM operations_settings WHERE id${suffix}`;
  const rows = c ? (await c.query<Row>(sql)).rows : await query<Row>(sql);
  return fromRow(rows[0]);
}

export type SaleKind = 'DAILY' | 'SEASON';

/** Whether the admin's online-booking switches let a NEW sale of this kind start (the master switch overrides both kinds). */
export function onlineSalesAllowed(settings: Pick<OperationsSettings, 'onlineBookingOpen' | 'dailySalesOpen' | 'seasonSalesOpen'>, kind: string): boolean {
  if (!settings.onlineBookingOpen) return false;
  return kind === 'SEASON' ? settings.seasonSalesOpen : settings.dailySalesOpen;
}

/**
 * Purchase boundary (holds, new checkouts, new payment orders): refuses a NEW sale while the admin
 * has closed online booking for that kind. Called by loadProductForHold and assertHeldBookingsSellable
 * inside the commerce-locked transaction, and a change of these switches takes the same lock, so a
 * sale is either fully before a close or refused after it. Never called for a payment that was
 * already made (webhooks, reconciliation, fulfil): those are honoured exactly as before.
 */
export async function assertOnlineSalesOpen(c: Db, kinds: string[]) {
  const settings = await loadOperationsSettings(c);
  if (kinds.some((kind) => !onlineSalesAllowed(settings, kind))) {
    throw new AppError(409, ONLINE_BOOKING_CLOSED, 'ONLINE_BOOKING_CLOSED');
  }
}

/** The server-side check behind every scanner lookup and handover. */
export async function assertHandoverEnabled(c: Db, lock: 'none' | 'share' = 'none') {
  const settings = await loadOperationsSettings(c, lock);
  if (!settings.handoverEnabled) throw new AppError(423, HANDOVER_DISABLED, 'HANDOVER_DISABLED');
  return settings;
}

export function staffName(user: Pick<User, 'name' | 'contact'>) {
  return user.name?.trim() || user.contact;
}

async function lockRow(c: Client) {
  requireValue(await operationsSettingsReady(c), SETTINGS_NOT_READY, 503);
  await c.query('INSERT INTO operations_settings(id) VALUES (true) ON CONFLICT (id) DO NOTHING');
  return loadOperationsSettings(c, 'update');
}

function cleanReason(reason: unknown) {
  if (reason === undefined || reason === null) return null;
  requireValue(typeof reason === 'string', 'The reason must be text.', 400);
  const text = (reason as string).trim().slice(0, 500);
  return text || null;
}

/** Scanner Management: physical ticket handover on or off. Audited in the central log and audit_events. */
export async function setHandoverEnabled(user: User, input: { enabled?: unknown; reason?: unknown }) {
  requireValue(typeof input.enabled === 'boolean', 'Say whether physical ticket scanning is enabled.', 400);
  const enabled = input.enabled as boolean;
  const reason = cleanReason(input.reason);
  return transaction(async (c) => {
    const before = await lockRow(c);
    if (before.handoverEnabled !== enabled) {
      await c.query(
        `UPDATE operations_settings SET handover_enabled=$1, handover_changed_at=now(), handover_changed_by=$2,
         handover_changed_by_name=$3, version=version+1, updated_at=now() WHERE id`,
        [enabled, user.id, staffName(user)],
      );
    }
    await c.query(
      `INSERT INTO scan_handover_events(event_type,status,method,staff_id,staff_name,staff_role,setting,target_label,previous_value,new_value,reason)
       VALUES($1,'INFO','ADMIN',$2,$3,$4,'PHYSICAL_HANDOVER','Physical ticket scanning',$5,$6,$7)`,
      [enabled ? 'SCANNER_ENABLED' : 'SCANNER_DISABLED', user.id, staffName(user), user.role, before.handoverEnabled, enabled, reason],
    );
    await audit(c, user.id, enabled ? 'handover.enable' : 'handover.disable', 'operations_settings', { before: before.handoverEnabled, after: enabled, reason });
    return loadOperationsSettings(c);
  });
}

export type SalesControl = 'ONLINE_BOOKING' | 'DAILY' | 'SEASON';
const SALES_COLUMN: Record<SalesControl, { column: string; label: string; key: keyof OperationsSettings }> = {
  ONLINE_BOOKING: { column: 'online_booking_open', label: 'Online booking (all ticket types)', key: 'onlineBookingOpen' },
  DAILY: { column: 'daily_booking_open', label: 'Daily programme tickets', key: 'dailySalesOpen' },
  SEASON: { column: 'season_booking_open', label: 'All Together season passes', key: 'seasonSalesOpen' },
};

/**
 * Booking Sales Management: open or close the master switch, daily tickets or season passes.
 * Runs under the commerce lock (transaction(..., true)), the same lock every hold and payment
 * order takes, so no new sale can start between this change and its commit.
 */
export async function setSalesControl(user: User, input: { control?: unknown; open?: unknown; reason?: unknown }) {
  const control = input.control as SalesControl;
  requireValue(typeof input.control === 'string' && control in SALES_COLUMN, 'Choose online booking, daily tickets or season passes.', 400);
  requireValue(typeof input.open === 'boolean', 'Say whether to open or close sales.', 400);
  const open = input.open as boolean;
  const reason = cleanReason(input.reason);
  const { column, label, key } = SALES_COLUMN[control];
  return transaction(async (c) => {
    const before = await lockRow(c);
    const previous = before[key] as boolean;
    if (previous !== open) {
      await c.query(
        `UPDATE operations_settings SET ${column}=$1, sales_changed_at=now(), sales_changed_by=$2, sales_changed_by_name=$3,
         version=version+1, updated_at=now() WHERE id`,
        [open, user.id, staffName(user)],
      );
    }
    await recordSalesEvent(c, user, { setting: control, label, previous, open, reason });
    await audit(c, user.id, open ? 'sales.open' : 'sales.close', 'operations_settings', { control, before: previous, after: open, reason });
    return loadOperationsSettings(c);
  }, true);
}

/** SALES_OPENED / SALES_CLOSED in the central log (also used for programme and season-product switches). */
export async function recordSalesEvent(c: Db, user: User, e: { setting: string; label: string; previous: boolean | null; open: boolean; reason?: string | null; detail?: unknown }) {
  if (!(await operationsSettingsReady(c))) return;
  await c.query(
    `INSERT INTO scan_handover_events(event_type,status,method,staff_id,staff_name,staff_role,setting,target_label,previous_value,new_value,reason,detail)
     VALUES($1,'INFO','ADMIN',$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [e.open ? 'SALES_OPENED' : 'SALES_CLOSED', user.id, staffName(user), user.role, e.setting, e.label, e.previous, e.open, e.reason ?? null, JSON.stringify(e.detail ?? {})],
  );
}

/** What the storefront needs to explain a closure (no names or times of staff). */
export function publicSalesControls(settings: OperationsSettings) {
  return { onlineBookingOpen: settings.onlineBookingOpen, dailySalesOpen: settings.dailySalesOpen, seasonSalesOpen: settings.seasonSalesOpen };
}
