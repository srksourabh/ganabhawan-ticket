import { query } from './db';
import { requireValue } from './errors';
import { allUnits, activeScannerStaff } from './handover';
import { loadOperationsSettings } from './operations-settings';
import { productDisplayName, zoneLabel } from './i18n';

/**
 * The ONE read side of the central scan & handover log (scan_handover_events, physical_handovers,
 * physical_handover_items). The scanner's Handover Dashboard, the admin "Scan & Handover Logs"
 * and the CSV export all call these functions with the same filters, so they always show the
 * same records and the same numbers. Filtering, sorting and paging happen in the database.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const EVENT_TYPES = [
  'QR_SCAN_SUCCESS', 'QR_SCAN_INVALID', 'QR_SCAN_DUPLICATE', 'EMAIL_LOOKUP_SUCCESS', 'EMAIL_LOOKUP_NO_RESULT', 'EMAIL_LOOKUP_AMBIGUOUS',
  'HANDOVER_SUCCESS', 'HANDOVER_DUPLICATE_BLOCKED', 'HANDOVER_FAILED', 'HANDOVER_INELIGIBLE',
  'SCANNER_ENABLED', 'SCANNER_DISABLED', 'SALES_OPENED', 'SALES_CLOSED',
] as const;
const CATEGORIES: Record<string, string[]> = {
  SCAN: ['QR_SCAN_SUCCESS', 'QR_SCAN_INVALID', 'QR_SCAN_DUPLICATE'],
  LOOKUP: ['QR_SCAN_SUCCESS', 'QR_SCAN_INVALID', 'QR_SCAN_DUPLICATE', 'EMAIL_LOOKUP_SUCCESS', 'EMAIL_LOOKUP_NO_RESULT', 'EMAIL_LOOKUP_AMBIGUOUS'],
  EMAIL: ['EMAIL_LOOKUP_SUCCESS', 'EMAIL_LOOKUP_NO_RESULT', 'EMAIL_LOOKUP_AMBIGUOUS'],
  HANDOVER: ['HANDOVER_SUCCESS', 'HANDOVER_DUPLICATE_BLOCKED', 'HANDOVER_FAILED', 'HANDOVER_INELIGIBLE'],
  DUPLICATE: ['QR_SCAN_DUPLICATE', 'HANDOVER_DUPLICATE_BLOCKED'],
  FAILED: ['QR_SCAN_INVALID', 'EMAIL_LOOKUP_NO_RESULT', 'EMAIL_LOOKUP_AMBIGUOUS', 'HANDOVER_FAILED', 'HANDOVER_INELIGIBLE', 'HANDOVER_DUPLICATE_BLOCKED'],
  SETTINGS: ['SCANNER_ENABLED', 'SCANNER_DISABLED', 'SALES_OPENED', 'SALES_CLOSED'],
  OPERATIONS: ['QR_SCAN_SUCCESS', 'QR_SCAN_INVALID', 'QR_SCAN_DUPLICATE', 'EMAIL_LOOKUP_SUCCESS', 'EMAIL_LOOKUP_NO_RESULT', 'EMAIL_LOOKUP_AMBIGUOUS',
    'HANDOVER_SUCCESS', 'HANDOVER_DUPLICATE_BLOCKED', 'HANDOVER_FAILED', 'HANDOVER_INELIGIBLE'],
};
const SORTS: Record<string, string> = {
  time: 'e.created_at', customer: "lower(coalesce(e.customer_name,''))", email: "lower(coalesce(e.customer_email,''))", staff: "lower(coalesce(e.staff_name,''))",
  quantity: 'e.quantity', type: 'e.event_type', status: 'e.status', reference: "coalesce(e.handover_reference,'')",
};
export const MAX_PAGE_SIZE = 100;
export const MAX_EXPORT_ROWS = 50000;
/** Largest printable report (records). Beyond this the printout is refused with a clear message, never cut short. */
export const MAX_PRINT_ROWS = 2000;

export interface LogFilters {
  q?: string; customer?: string; email?: string; booking?: string; ticket?: string; handover?: string;
  programme?: string; season?: string; ticketType?: string; zone?: string; quantityMin?: number; quantityMax?: number;
  staff?: string; staffId?: string; method?: string; eventType?: string[]; category?: string; status?: string;
  scanFrom?: string; scanTo?: string; handoverFrom?: string; handoverTo?: string; reason?: string; mine?: boolean;
  sort?: string; dir?: 'asc' | 'desc'; page?: number; pageSize?: number;
}

const text = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v: unknown) => {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
};

/** Filters from a URL query (both dashboards and the export use this). Unknown values are ignored. */
export function parseLogFilters(params: URLSearchParams): LogFilters {
  const get = (k: string) => params.get(k) ?? '';
  const types = get('eventType').split(',').map((t) => t.trim()).filter((t) => (EVENT_TYPES as readonly string[]).includes(t));
  const dir = get('dir') === 'asc' ? 'asc' : 'desc';
  return {
    q: text(get('q')), customer: text(get('customer')), email: text(get('email')), booking: text(get('booking'), 40), ticket: text(get('ticket'), 40),
    handover: text(get('handover'), 40), programme: text(get('programme')), season: text(get('season')),
    ticketType: ['DAILY', 'SEASON'].includes(get('ticketType')) ? get('ticketType') : '',
    zone: ['Premier', 'Superior', 'Balcony'].includes(get('zone')) ? get('zone') : '',
    quantityMin: int(get('quantityMin')), quantityMax: int(get('quantityMax')),
    staff: text(get('staff')), staffId: UUID.test(get('staffId')) ? get('staffId') : '',
    method: ['QR', 'EMAIL', 'ADMIN'].includes(get('method')) ? get('method') : '',
    eventType: types, category: get('category') in CATEGORIES ? get('category') : '',
    status: ['SUCCESS', 'FAILED', 'BLOCKED', 'INFO'].includes(get('status')) ? get('status') : '',
    scanFrom: istDay(get('scanFrom'), 'start'), scanTo: istDay(get('scanTo'), 'end'),
    handoverFrom: istDay(get('handoverFrom'), 'start'), handoverTo: istDay(get('handoverTo'), 'end'),
    reason: text(get('reason')), mine: get('mine') === '1' || get('mine') === 'true',
    sort: get('sort') in SORTS ? get('sort') : 'time', dir,
    page: Math.max(1, int(get('page')) ?? 1), pageSize: Math.min(MAX_PAGE_SIZE, Math.max(1, int(get('pageSize')) ?? 25)),
  };
}

/** A date (YYYY-MM-DD, India time) to the start or end of that IST day; an ISO instant is used as is. */
export function istDay(value: string, edge: 'start' | 'end'): string {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const d = new Date(`${value}T${edge === 'start' ? '00:00:00.000' : '23:59:59.999'}+05:30`);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

const like = (v: string) => `%${v.replace(/[\\%_]/g, (m) => '\\' + m)}%`;

/** WHERE clause + values for the filters (always parameterised). */
export function whereFor(f: LogFilters, viewerId?: string) {
  const parts: string[] = [];
  const values: unknown[] = [];
  const add = (sql: (n: string) => string, value: unknown) => { values.push(value); parts.push(sql('$' + values.length)); };
  const arrayLike = (column: string) => (n: string) => `EXISTS (SELECT 1 FROM unnest(e.${column}) x WHERE x ILIKE ${n})`;
  if (f.q) add((n) => `(coalesce(e.customer_name,'') ILIKE ${n} OR coalesce(e.customer_email,'') ILIKE ${n} OR coalesce(e.handover_reference,'') ILIKE ${n}
    OR coalesce(e.staff_name,'') ILIKE ${n} OR coalesce(e.reason,'') ILIKE ${n} OR coalesce(e.target_label,'') ILIKE ${n}
    OR ${arrayLike('booking_references')(n)} OR ${arrayLike('ticket_references')(n)} OR ${arrayLike('programme_names')(n)} OR ${arrayLike('season_names')(n)})`, like(f.q));
  if (f.customer) add((n) => `e.customer_name ILIKE ${n}`, like(f.customer));
  if (f.email) add((n) => `e.customer_email ILIKE ${n}`, like(f.email));
  if (f.booking) add(arrayLike('booking_references'), like(f.booking));
  if (f.ticket) add(arrayLike('ticket_references'), like(f.ticket));
  if (f.handover) add((n) => `e.handover_reference ILIKE ${n}`, like(f.handover));
  if (f.programme) add(arrayLike('programme_names'), like(f.programme));
  if (f.season) add(arrayLike('season_names'), like(f.season));
  if (f.ticketType) add((n) => `${n} = ANY(e.ticket_types)`, f.ticketType);
  if (f.zone) add((n) => `${n} = ANY(e.zones)`, f.zone);
  if (f.quantityMin !== undefined) add((n) => `e.quantity >= ${n}`, f.quantityMin);
  if (f.quantityMax !== undefined) add((n) => `e.quantity <= ${n}`, f.quantityMax);
  if (f.staff) add((n) => `e.staff_name ILIKE ${n}`, like(f.staff));
  if (f.staffId) add((n) => `e.staff_id = ${n}`, f.staffId);
  if (f.mine && viewerId) add((n) => `e.staff_id = ${n}`, viewerId);
  if (f.method) add((n) => `e.method = ${n}`, f.method);
  if (f.eventType && f.eventType.length > 0) add((n) => `e.event_type = ANY(${n}::text[])`, f.eventType);
  if (f.category) add((n) => `e.event_type = ANY(${n}::text[])`, CATEGORIES[f.category]);
  if (f.status) add((n) => `e.status = ${n}`, f.status);
  // Scan time: the lookup itself, or for a handover the lookup that preceded it. Handover time: successful handovers only.
  const scanTime = "(CASE WHEN e.event_type LIKE 'QR_%' OR e.event_type LIKE 'EMAIL_%' THEN e.created_at ELSE e.scanned_at END)";
  const handoverTime = "(CASE WHEN e.event_type='HANDOVER_SUCCESS' THEN e.created_at END)";
  if (f.scanFrom) add((n) => `${scanTime} >= ${n}`, f.scanFrom);
  if (f.scanTo) add((n) => `${scanTime} <= ${n}`, f.scanTo);
  if (f.handoverFrom) add((n) => `${handoverTime} >= ${n}`, f.handoverFrom);
  if (f.handoverTo) add((n) => `${handoverTime} <= ${n}`, f.handoverTo);
  if (f.reason) add((n) => `e.reason ILIKE ${n}`, like(f.reason));
  return { sql: parts.length ? 'WHERE ' + parts.join(' AND ') : '', values, scanTime, handoverTime };
}

export interface LogItem { ticketReference: string; bookingReference: string; kind: string; zone: string; programme: string; startsAt: string | null }
export interface LogRow {
  id: string; seq: number; eventType: string; status: string; method: string | null;
  customerId: string | null; customerName: string | null; customerEmail: string | null;
  bookingReferences: string[]; ticketReferences: string[]; ticketTypes: string[]; programmes: string[]; seasons: string[]; zones: string[];
  quantity: number; dailyQuantity: number; seasonQuantity: number;
  scanTime: string | null; handoverTime: string | null; createdAt: string;
  staffId: string | null; staffName: string | null; staffRole: string | null;
  handoverId: string | null; handoverReference: string | null; reason: string | null; requestId: string | null;
  setting: string | null; targetLabel: string | null; previousValue: boolean | null; newValue: boolean | null;
  /** What happened, in words, derived on the server from the event and its stored detail. */
  outcome: string;
  /** The customer's collection status recorded with the event (null for events without a customer). */
  collection: { state: string; eligible: number; handedOver: number; remaining: number } | null;
  items: LogItem[];
}

type EventRow = {
  id: string; seq: string; event_type: string; status: string; method: string | null; customer_id: string | null; customer_name: string | null; customer_email: string | null;
  booking_references: string[]; ticket_references: string[]; ticket_types: string[]; programme_names: string[]; season_names: string[]; zones: string[];
  quantity: number; daily_quantity: number; season_quantity: number; scan_time: Date | null; handover_time: Date | null; created_at: Date;
  staff_id: string | null; staff_name: string | null; staff_role: string | null; handover_id: string | null; handover_reference: string | null;
  reason: string | null; request_id: string | null; setting: string | null; target_label: string | null; previous_value: boolean | null; new_value: boolean | null;
  detail: Record<string, unknown> | null;
};

const COLLECTION_LABEL: Record<string, string> = {
  NONE_COLLECTED: 'Not yet handed over', PARTIAL: 'Partially handed over', ALL_COLLECTED: 'All handed over', NOTHING_ELIGIBLE: 'Nothing eligible',
};

/** The customer's collection status stored with an event, if it has one. */
export function eventCollection(detail: Record<string, unknown> | null): LogRow['collection'] {
  const d = detail ?? {};
  if (typeof d.collection !== 'string') return null;
  return { state: d.collection, eligible: Number(d.eligible ?? 0), handedOver: Number(d.handedOver ?? 0), remaining: Number(d.remaining ?? 0) };
}

/**
 * One label per event for staff and administrators. Repeat scans, partial and complete handovers,
 * already-collected attempts and concurrent conflicts are told apart from the stored detail.
 * Events recorded before these details existed fall back to the plain label.
 */
export function eventOutcome(type: string, detail: Record<string, unknown> | null): string {
  const d = detail ?? {};
  switch (type) {
    case 'QR_SCAN_SUCCESS': return d.qrScan === 'REPEAT' ? 'QR scanned again (previously scanned)' : d.qrScan === 'FIRST' ? 'QR scanned (first time)' : 'QR scanned';
    case 'QR_SCAN_DUPLICATE': return 'QR scanned: this ticket was already handed over';
    case 'QR_SCAN_INVALID': return 'Invalid or cancelled QR';
    case 'EMAIL_LOOKUP_SUCCESS': return 'Email lookup';
    case 'EMAIL_LOOKUP_NO_RESULT': return 'Email lookup: no tickets found';
    case 'EMAIL_LOOKUP_AMBIGUOUS': return 'Email lookup: several customers, reference needed';
    case 'HANDOVER_SUCCESS':
      if (d.collection === 'ALL_COLLECTED') return 'Handover: complete (all tickets collected)';
      if (d.collection === 'PARTIAL') return `Handover: partial (${Number(d.remaining ?? 0)} remaining)`;
      return 'Handed over';
    case 'HANDOVER_DUPLICATE_BLOCKED': return d.conflict === 'CONCURRENT' ? 'Concurrent handover conflict (blocked)' : 'Already handed over (attempt blocked)';
    case 'HANDOVER_INELIGIBLE': return 'Ineligible ticket attempt (blocked)';
    case 'HANDOVER_FAILED': return 'Handover interrupted or failed';
    case 'SCANNER_ENABLED': return 'Scanner enabled';
    case 'SCANNER_DISABLED': return 'Scanner disabled';
    case 'SALES_OPENED': return 'Sales opened';
    case 'SALES_CLOSED': return 'Sales closed';
    default: return type;
  }
}

export const collectionLabel = (c: LogRow['collection']) =>
  c ? `${COLLECTION_LABEL[c.state] ?? c.state}: ${c.handedOver} of ${c.eligible} handed over, ${c.remaining} remaining` : '';

const iso = (v: Date | string | null) => (v ? new Date(v).toISOString() : null);

async function itemsFor(handoverIds: string[]) {
  const byHandover = new Map<string, LogItem[]>();
  if (handoverIds.length === 0) return byHandover;
  const rows = await query<{ handover_id: string; ticket_reference: string; booking_reference: string; kind: string; zone: string; programme_title: string; product_name: string; starts_at: Date | null }>(
    `SELECT handover_id, ticket_reference, booking_reference, kind, zone, programme_title, product_name, starts_at FROM physical_handover_items
     WHERE handover_id = ANY($1::uuid[]) ORDER BY kind, starts_at NULLS LAST, ticket_reference`, [handoverIds]);
  for (const r of rows) {
    const list = byHandover.get(r.handover_id) ?? [];
    list.push({ ticketReference: r.ticket_reference, bookingReference: r.booking_reference, kind: r.kind, zone: r.zone,
      programme: r.kind === 'SEASON' ? productDisplayName(r.product_name, 'SEASON', r.zone, 'en') : r.programme_title, startsAt: iso(r.starts_at) });
    byHandover.set(r.handover_id, list);
  }
  return byHandover;
}

function toRow(r: EventRow, items: LogItem[]): LogRow {
  return {
    id: r.id, seq: Number(r.seq), eventType: r.event_type, status: r.status, method: r.method,
    customerId: r.customer_id, customerName: r.customer_name, customerEmail: r.customer_email,
    bookingReferences: r.booking_references ?? [], ticketReferences: r.ticket_references ?? [], ticketTypes: r.ticket_types ?? [],
    programmes: r.programme_names ?? [], seasons: r.season_names ?? [], zones: r.zones ?? [],
    quantity: Number(r.quantity), dailyQuantity: Number(r.daily_quantity), seasonQuantity: Number(r.season_quantity),
    scanTime: iso(r.scan_time), handoverTime: iso(r.handover_time), createdAt: iso(r.created_at)!,
    staffId: r.staff_id, staffName: r.staff_name, staffRole: r.staff_role, handoverId: r.handover_id, handoverReference: r.handover_reference,
    reason: r.reason, requestId: r.request_id, setting: r.setting, targetLabel: r.target_label, previousValue: r.previous_value, newValue: r.new_value,
    outcome: eventOutcome(r.event_type, r.detail), collection: eventCollection(r.detail),
    items,
  };
}

function selectSql(where: ReturnType<typeof whereFor>) {
  return `SELECT e.id, e.seq, e.event_type, e.status, e.method, e.customer_id, e.customer_name, e.customer_email, e.booking_references, e.ticket_references,
      e.ticket_types, e.programme_names, e.season_names, e.zones, e.quantity, e.daily_quantity, e.season_quantity,
      ${where.scanTime} scan_time, ${where.handoverTime} handover_time, e.created_at, e.staff_id, e.staff_name, e.staff_role,
      e.handover_id, e.handover_reference, e.reason, e.request_id, e.setting, e.target_label, e.previous_value, e.new_value, e.detail
    FROM scan_handover_events e ${where.sql}`;
}

/** One page of the log, newest first by default. A multi-ticket handover is ONE row with its tickets as `items`. */
export async function listEvents(filters: LogFilters, viewerId?: string) {
  const where = whereFor(filters, viewerId);
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, filters.pageSize ?? 25));
  const page = Math.max(1, filters.page ?? 1);
  const order = `${SORTS[filters.sort ?? 'time'] ?? SORTS.time} ${filters.dir === 'asc' ? 'ASC' : 'DESC'}, e.seq ${filters.dir === 'asc' ? 'ASC' : 'DESC'}`;
  const total = Number((await query<{ n: number }>(`SELECT count(*)::int n FROM scan_handover_events e ${where.sql}`, where.values))[0]?.n ?? 0);
  const rows = await query<EventRow>(`${selectSql(where)} ORDER BY ${order} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, where.values);
  const items = await itemsFor(rows.map((r) => r.handover_id).filter((id): id is string => Boolean(id)));
  return { rows: rows.map((r) => toRow(r, r.handover_id ? items.get(r.handover_id) ?? [] : [])), total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) };
}

/**
 * Summary cards. Scan counts are events (one person can be scanned twice); ticket counts are
 * distinct handed-over units; "remaining" is every eligible ticket not yet handed over (the same
 * rule as the scanner, handover-eligibility.ts). With `mine`, activity counts are the viewer's only.
 */
export async function handoverSummary(viewerId?: string, mine = false) {
  const staffFilter = mine && viewerId ? viewerId : null;
  // Independent reads: run together (each is one round trip).
  const [evRows, hoRows, allRows] = await Promise.all([query<Record<string, number>>(
    `SELECT
       count(*) FILTER (WHERE event_type LIKE 'QR_SCAN_%')::int qr_scans,
       count(*) FILTER (WHERE event_type IN ('QR_SCAN_SUCCESS','QR_SCAN_DUPLICATE','EMAIL_LOOKUP_SUCCESS'))::int successful_lookups,
       count(*) FILTER (WHERE event_type LIKE 'EMAIL_LOOKUP_%')::int email_lookups,
       count(*) FILTER (WHERE event_type='QR_SCAN_DUPLICATE')::int repeat_scans,
       count(*) FILTER (WHERE event_type='HANDOVER_DUPLICATE_BLOCKED')::int duplicates_blocked,
       count(*) FILTER (WHERE event_type='QR_SCAN_INVALID')::int failed_scans,
       count(*) FILTER (WHERE event_type IN ('EMAIL_LOOKUP_NO_RESULT','EMAIL_LOOKUP_AMBIGUOUS'))::int failed_lookups,
       count(*) FILTER (WHERE event_type IN ('HANDOVER_FAILED','HANDOVER_INELIGIBLE'))::int failed_handovers,
       count(*) FILTER (WHERE event_type='QR_SCAN_SUCCESS' AND detail->>'qrScan'='REPEAT')::int repeat_lookups,
       count(*) FILTER (WHERE event_type='HANDOVER_SUCCESS' AND detail->>'collection'='PARTIAL')::int partial_handovers,
       count(*) FILTER (WHERE event_type='HANDOVER_SUCCESS' AND detail->>'collection'='ALL_COLLECTED')::int complete_handovers,
       count(*) FILTER (WHERE event_type='HANDOVER_DUPLICATE_BLOCKED' AND detail->>'conflict'='CONCURRENT')::int concurrent_conflicts
     FROM scan_handover_events WHERE ($1::uuid IS NULL OR staff_id=$1)`, [staffFilter]),
  query<Record<string, number>>(
    `SELECT count(DISTINCT h.id)::int transactions,
       count(i.ticket_id) FILTER (WHERE i.kind='DAILY')::int daily, count(i.ticket_id) FILTER (WHERE i.kind='SEASON')::int season,
       count(i.ticket_id)::int tickets
     FROM physical_handovers h LEFT JOIN physical_handover_items i ON i.handover_id=h.id WHERE ($1::uuid IS NULL OR h.staff_id=$1)`, [staffFilter]),
  allUnits()]);
  const ev = evRows[0];
  const ho = hoRows[0];
  const units = allRows.map((u) => u.unit);
  return {
    qrScans: Number(ev.qr_scans), successfulLookups: Number(ev.successful_lookups), emailLookups: Number(ev.email_lookups),
    repeatScans: Number(ev.repeat_scans), duplicatesBlocked: Number(ev.duplicates_blocked), failedScans: Number(ev.failed_scans),
    failedLookups: Number(ev.failed_lookups), failedHandovers: Number(ev.failed_handovers),
    repeatLookups: Number(ev.repeat_lookups), partialHandovers: Number(ev.partial_handovers), completeHandovers: Number(ev.complete_handovers),
    concurrentConflicts: Number(ev.concurrent_conflicts),
    handoverTransactions: Number(ho.transactions), dailyHandedOver: Number(ho.daily), seasonHandedOver: Number(ho.season), ticketsHandedOver: Number(ho.tickets),
    // Festival-wide (not per staff): what is still to be collected.
    ticketsRemaining: units.filter((u) => u.status === 'AVAILABLE').length,
    dailyRemaining: units.filter((u) => u.status === 'AVAILABLE' && u.kind === 'DAILY').length,
    seasonRemaining: units.filter((u) => u.status === 'AVAILABLE' && u.kind === 'SEASON').length,
    eligibleTickets: units.filter((u) => u.status !== 'INELIGIBLE').length,
    ineligibleTickets: units.filter((u) => u.status === 'INELIGIBLE').length,
    mine: Boolean(staffFilter),
  };
}

/** Scanner Management dashboard: switch state, who changed it, the main counts and staff. */
export async function scannerDashboard() {
  const [settings, summary, staff, history] = await Promise.all([
    loadOperationsSettings(), handoverSummary(), activeScannerStaff(),
    settingHistory(['SCANNER_ENABLED', 'SCANNER_DISABLED'], 50),
  ]);
  return {
    settings,
    metrics: {
      awaitingCollection: summary.ticketsRemaining, ticketsHandedOver: summary.ticketsHandedOver, handoverTransactions: summary.handoverTransactions,
      qrLookupAttempts: summary.qrScans, emailLookups: summary.emailLookups, duplicateAttempts: summary.duplicatesBlocked, activeScannerStaff: staff,
    },
    history,
  };
}

/** Changes of a switch (SCANNER_* or SALES_*), newest first, from the central log. */
export async function settingHistory(types: string[], limit = 50) {
  const rows = await query<{ id: string; event_type: string; setting: string; target_label: string; previous_value: boolean | null; new_value: boolean | null; staff_id: string; staff_name: string; staff_role: string; reason: string | null; created_at: Date }>(
    `SELECT id, event_type, setting, target_label, previous_value, new_value, staff_id, staff_name, staff_role, reason, created_at
     FROM scan_handover_events WHERE event_type = ANY($1::text[]) ORDER BY created_at DESC, seq DESC LIMIT $2`, [types, limit]);
  return rows.map((r) => ({
    id: r.id, eventType: r.event_type, setting: r.setting, label: r.target_label, previous: r.previous_value, next: r.new_value,
    staffId: r.staff_id, staffName: r.staff_name, staffRole: r.staff_role, reason: r.reason, at: new Date(r.created_at).toISOString(),
  }));
}

/** Admin report: collection by programme, zone, ticket type and staff, plus outstanding customers. */
export async function handoverReport(options: { outstandingSearch?: string; outstandingLimit?: number } = {}) {
  const units = await allUnits();
  type Bucket = { key: string; label: string; startsAt?: string | null; eligible: number; handedOver: number; remaining: number };
  const bump = (map: Map<string, Bucket>, key: string, label: string, status: string, startsAt?: string | null) => {
    const b = map.get(key) ?? { key, label, startsAt, eligible: 0, handedOver: 0, remaining: 0 };
    if (status !== 'INELIGIBLE') b.eligible += 1;
    if (status === 'HANDED_OVER') b.handedOver += 1;
    if (status === 'AVAILABLE') b.remaining += 1;
    map.set(key, b);
  };
  const byProgramme = new Map<string, Bucket>();
  const byZone = new Map<string, Bucket>();
  const byKind = new Map<string, Bucket>();
  const customers = new Map<string, { customerId: string; remaining: number; daily: number; season: number; handedOver: number; bookings: Set<string> }>();
  for (const u of units) {
    const s = u.unit.status;
    if (u.unit.kind === 'DAILY') {
      const show = u.unit.programmes[0];
      bump(byProgramme, show?.showId ?? 'unknown', show?.title ?? u.product_name, s, show?.startsAt ? new Date(show.startsAt).toISOString() : null);
    }
    bump(byZone, u.zone, zoneLabel('en', u.zone), s);
    bump(byKind, u.unit.kind, u.unit.kind === 'SEASON' ? 'All Together season passes' : 'Daily programme tickets', s);
    if (s !== 'INELIGIBLE') {
      const c = customers.get(u.customer_id) ?? { customerId: u.customer_id, remaining: 0, daily: 0, season: 0, handedOver: 0, bookings: new Set<string>() };
      if (s === 'AVAILABLE') { c.remaining += 1; if (u.unit.kind === 'DAILY') c.daily += 1; else c.season += 1; c.bookings.add(u.booking_reference); }
      if (s === 'HANDED_OVER') c.handedOver += 1;
      customers.set(u.customer_id, c);
    }
  }
  const byStaff = await query<{ staff_id: string; staff_name: string; transactions: number; tickets: number; daily: number; season: number; last_at: Date }>(
    `SELECT h.staff_id, max(h.staff_name) staff_name, count(DISTINCT h.id)::int transactions, count(i.ticket_id)::int tickets,
       count(i.ticket_id) FILTER (WHERE i.kind='DAILY')::int daily, count(i.ticket_id) FILTER (WHERE i.kind='SEASON')::int season, max(h.created_at) last_at
     FROM physical_handovers h JOIN physical_handover_items i ON i.handover_id=h.id GROUP BY h.staff_id ORDER BY tickets DESC`);
  const outstandingIds = [...customers.values()].filter((c) => c.remaining > 0).map((c) => c.customerId);
  const people = outstandingIds.length
    ? await query<{ id: string; name: string; contact: string }>('SELECT id, name, contact FROM users WHERE id = ANY($1::uuid[])', [outstandingIds])
    : [];
  const search = (options.outstandingSearch ?? '').trim().toLowerCase();
  const outstanding = people
    .map((p) => {
      const c = customers.get(p.id)!;
      return { customerId: p.id, name: p.name, email: p.contact.includes('@') ? p.contact : '', remaining: c.remaining, daily: c.daily, season: c.season, handedOver: c.handedOver, bookings: [...c.bookings].sort() };
    })
    .filter((o) => !search || o.name.toLowerCase().includes(search) || o.email.includes(search) || o.bookings.some((b) => b.toLowerCase().includes(search)))
    .sort((a, b) => b.remaining - a.remaining || a.name.localeCompare(b.name));
  const limit = Math.min(500, Math.max(1, options.outstandingLimit ?? 200));
  return {
    byProgramme: [...byProgramme.values()].sort((a, b) => (a.startsAt ?? '').localeCompare(b.startsAt ?? '')),
    byZone: [...byZone.values()],
    byKind: [...byKind.values()],
    byStaff: byStaff.map((r) => ({ staffId: r.staff_id, staffName: r.staff_name, transactions: Number(r.transactions), tickets: Number(r.tickets), daily: Number(r.daily), season: Number(r.season), lastAt: new Date(r.last_at).toISOString() })),
    outstanding: outstanding.slice(0, limit),
    outstandingCustomers: outstanding.length,
  };
}

export interface PrintSummary {
  /** Every log record matching the filters (scans, lookups, handovers, blocked attempts…). */
  records: number;
  /** Confirmed physical handovers (transactions). Repeat scans are never counted here. */
  handoverTransactions: number;
  ticketsHandedOver: number; dailyHandedOver: number; seasonHandedOver: number;
  /** Handovers that left the customer with tickets still to collect / with nothing left, as recorded at that moment. */
  partialHandovers: number; completeHandovers: number;
  qrScans: number; repeatLookups: number; alreadyCollectedScans: number; emailLookups: number; concurrentConflicts: number; blocked: number; failed: number;
}
export interface PrintReport {
  generatedAt: string; generatedBy: string; filters: string; mine: boolean;
  summary: PrintSummary; rows: LogRow[];
}

/**
 * Printable report of the central log: EVERY record matching the dashboard's filters (not only the
 * page on screen), newest first, with the summary computed from the same records. Read-only: it
 * runs SELECTs only. More than MAX_PRINT_ROWS matching records is refused (413) with a request to
 * narrow the filters, so a printout is never silently incomplete.
 */
export async function printReport(filters: LogFilters, viewer: { id: string; name: string }): Promise<PrintReport> {
  const where = whereFor({ ...filters, page: 1 }, viewer.id);
  const order = `${SORTS[filters.sort ?? 'time'] ?? SORTS.time} ${filters.dir === 'asc' ? 'ASC' : 'DESC'}, e.seq ${filters.dir === 'asc' ? 'ASC' : 'DESC'}`;
  const rows = await query<EventRow>(`${selectSql(where)} ORDER BY ${order} LIMIT ${MAX_PRINT_ROWS + 1}`, where.values);
  requireValue(rows.length <= MAX_PRINT_ROWS,
    `More than ${MAX_PRINT_ROWS.toLocaleString('en-IN')} records match these filters, too many to print in one report. Narrow the filters (for example a date range) and print again, or use the CSV export.`, 413);
  const items = await itemsFor(rows.map((r) => r.handover_id).filter((id): id is string => Boolean(id)));
  const list = rows.map((r) => toRow(r, r.handover_id ? items.get(r.handover_id) ?? [] : []));
  const handovers = list.filter((r) => r.eventType === 'HANDOVER_SUCCESS');
  const handedItems = handovers.flatMap((r) => r.items);
  const summary: PrintSummary = {
    records: list.length,
    handoverTransactions: handovers.length,
    ticketsHandedOver: handedItems.length,
    dailyHandedOver: handedItems.filter((i) => i.kind === 'DAILY').length,
    seasonHandedOver: handedItems.filter((i) => i.kind === 'SEASON').length,
    partialHandovers: handovers.filter((r) => r.collection?.state === 'PARTIAL').length,
    completeHandovers: handovers.filter((r) => r.collection?.state === 'ALL_COLLECTED').length,
    qrScans: list.filter((r) => r.eventType.startsWith('QR_SCAN_')).length,
    // The same rules as the dashboard cards (handoverSummary), from the stored event detail.
    repeatLookups: rows.filter((r) => r.event_type === 'QR_SCAN_SUCCESS' && r.detail?.qrScan === 'REPEAT').length,
    alreadyCollectedScans: rows.filter((r) => r.event_type === 'QR_SCAN_DUPLICATE').length,
    emailLookups: list.filter((r) => r.eventType.startsWith('EMAIL_LOOKUP_')).length,
    concurrentConflicts: rows.filter((r) => r.event_type === 'HANDOVER_DUPLICATE_BLOCKED' && r.detail?.conflict === 'CONCURRENT').length,
    blocked: list.filter((r) => r.status === 'BLOCKED').length,
    failed: list.filter((r) => r.status === 'FAILED').length,
  };
  return { generatedAt: new Date().toISOString(), generatedBy: viewer.name, filters: describeFilters(filters), mine: Boolean(filters.mine), summary, rows: list };
}

/** A CSV cell that a spreadsheet can never run as a formula (CSV injection), quoted when needed. */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const istText = (v: string | null) =>
  v ? new Date(v).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '';

const EVENT_COLUMNS = ['Event ID', 'Event type', 'Status', 'Customer name', 'Email', 'Booking reference', 'Ticket references', 'Ticket type', 'Programme / Season',
  'Zone', 'Quantity', 'Daily', 'Season', 'Scan method', 'Scan time (IST)', 'Handover time (IST)', 'Event time (IST)', 'Status detail',
  'Scanner name', 'Scanner ID', 'Handover reference', 'Remarks', 'Request ID',
  'Outcome', 'Collection status', 'Eligible tickets', 'Handed over', 'Remaining'];
const ITEM_COLUMNS = ['Handover reference', 'Handover time (IST)', 'Customer name', 'Email', 'Booking reference', 'Ticket reference', 'Ticket type',
  'Programme / Season', 'Programme start (IST)', 'Zone', 'Scan method', 'Scanner name', 'Scanner ID', 'Event ID'];

/**
 * The filtered log as CSV (the same filters as the dashboards, all pages, up to MAX_EXPORT_ROWS).
 * level 'events' = one row per log event (a handover is one row); 'items' = one row per ticket
 * handed over (successful handovers only), for reconciliation.
 */
export async function exportCsv(filters: LogFilters, level: 'events' | 'items', viewer: { id: string; name: string }) {
  const where = whereFor({ ...filters, page: 1 }, viewer.id);
  const rows = await query<EventRow>(`${selectSql(where)} ORDER BY e.created_at DESC, e.seq DESC LIMIT ${MAX_EXPORT_ROWS + 1}`, where.values);
  requireValue(rows.length <= MAX_EXPORT_ROWS, `More than ${MAX_EXPORT_ROWS} rows match. Narrow the filters (for example a date range) and export again.`, 413);
  const generated = `Report generated (IST),${csvCell(istText(new Date().toISOString()))}\nGenerated by,${csvCell(viewer.name)}\nFilters,${csvCell(describeFilters(filters))}\n\n`;
  const zones = (list: string[]) => list.map((z) => zoneLabel('en', z)).join('; ');
  if (level === 'items') {
    const handovers = rows.filter((r) => r.event_type === 'HANDOVER_SUCCESS' && r.handover_id);
    const items = await itemsFor(handovers.map((r) => r.handover_id!));
    const lines = [ITEM_COLUMNS.map(csvCell).join(',')];
    for (const r of handovers) {
      for (const i of items.get(r.handover_id!) ?? []) {
        lines.push([r.handover_reference, istText(iso(r.created_at)), r.customer_name, r.customer_email, i.bookingReference, i.ticketReference,
          i.kind === 'SEASON' ? 'All Together' : 'Daily', i.programme, istText(i.startsAt), zoneLabel('en', i.zone), r.method, r.staff_name, r.staff_id, r.id].map(csvCell).join(','));
      }
    }
    return generated + lines.join('\n') + '\n';
  }
  const lines = [EVENT_COLUMNS.map(csvCell).join(',')];
  for (const r of rows) {
    const product = [...(r.programme_names ?? []), ...(r.season_names ?? []), ...(r.target_label ? [r.target_label] : [])].join('; ');
    lines.push([r.id, r.event_type, r.status, r.customer_name, r.customer_email, (r.booking_references ?? []).join('; '), (r.ticket_references ?? []).join('; '),
      (r.ticket_types ?? []).map((t) => (t === 'SEASON' ? 'All Together' : 'Daily')).join('; '), product, zones(r.zones ?? []), r.quantity, r.daily_quantity, r.season_quantity,
      r.method, istText(iso(r.scan_time)), istText(iso(r.handover_time)), istText(iso(r.created_at)), r.status, r.staff_name, r.staff_id, r.handover_reference, r.reason, r.request_id,
      eventOutcome(r.event_type, r.detail), ...csvCollection(eventCollection(r.detail)),
    ].map(csvCell).join(','));
  }
  return generated + lines.join('\n') + '\n';
}

function csvCollection(c: LogRow['collection']) {
  return c ? [COLLECTION_LABEL[c.state] ?? c.state, c.eligible, c.handedOver, c.remaining] : ['', '', '', ''];
}

export function describeFilters(f: LogFilters) {
  const parts = Object.entries(f)
    .filter(([k, v]) => !['page', 'pageSize', 'sort', 'dir'].includes(k) && v !== undefined && v !== '' && v !== false && !(Array.isArray(v) && v.length === 0))
    .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('|') : v}`);
  return parts.length ? parts.join('; ') : 'none (all records)';
}
