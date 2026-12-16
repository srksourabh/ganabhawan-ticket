/**
 * Physical Ticket Collection Register: the printable desk register of every booking line that can
 * be collected, A–Z by customer, with permanent line numbers and collection marks that come only
 * from committed physical handovers.
 *
 * - Line numbers (collection_register_numbers, migration 0016) are assigned once, oldest booking
 *   first, under an advisory lock, and never change, are never reused and never deleted.
 * - Every register is read in ONE repeatable-read, read-only transaction, so the lines, the marks
 *   and the totals are one consistent snapshot of the database.
 * - Nothing about bookings, tickets, payments or handovers is written; only numbers are added.
 */
import { AppError } from './errors';
import { transaction, type Client } from './db';
import { UNITS_SQL, toUnit, type HandoverUnit } from './handover';
import type { UnitProgramme, UnitRow } from './handover-eligibility';
import { zoneLabel } from './i18n';

/** Refuse (never truncate) a register larger than this; the admin narrows the filters instead. */
export const REGISTER_MAX_LINES = 20000;

export type CollectionMark = 'FULL' | 'PARTIAL' | 'NONE';

export interface RegisterFilters {
  customer?: string;
  /** IST calendar dates (YYYY-MM-DD), inclusive, on the booking time. */
  from?: string;
  to?: string;
  /** A programme (show id) the line covers. */
  programme?: string;
  zone?: 'Premier' | 'Superior' | 'Balcony';
  type?: 'DAILY' | 'SEASON';
  status?: CollectionMark;
}

export interface RegisterLine {
  seq: number;
  bookingReference: string;
  bookedAt: string;
  customerId: string;
  name: string;
  email: string;
  mobile: string;
  zone: string;
  type: 'Daily' | 'All Together';
  programmes: string[];
  unitPrice: number;
  quantity: number;
  eligible: number;
  collected: number;
  remaining: number;
  /** Tickets on the line that cannot be collected (e.g. one ticket revoked). */
  notCollectable: number;
  paid: number;
  collection: CollectionMark;
  /** Every register number of this customer (all of their collectable lines, unfiltered). */
  personSeqs: number[];
}

export interface CollectionRegister {
  generatedAt: string;
  filters: { label: string; value: string }[];
  lines: RegisterLine[];
  totals: { lines: number; customers: number; quantity: number; eligible: number; paid: number; collected: number; remaining: number; full: number; partial: number; none: number };
  /** Lines with no collectable ticket at all (cancelled, refunded, test or unverified payment …): never listed, always counted. */
  excluded: { lines: number; byReason: Record<string, number> };
  numbersAssigned: number;
  collectionInfo: string;
}

const ZONES = ['Premier', 'Superior', 'Balcony'] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validates the query string; unknown or malformed values are refused, never ignored. */
export function parseRegisterFilters(params: URLSearchParams): RegisterFilters {
  const get = (k: string) => (params.get(k) ?? '').trim();
  const f: RegisterFilters = {};
  const customer = get('customer');
  if (customer) {
    if (customer.length > 200) throw new AppError(400, 'Customer search is too long.');
    f.customer = customer;
  }
  for (const key of ['from', 'to'] as const) {
    const v = get(key);
    if (!v) continue;
    if (!DATE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00+05:30`))) throw new AppError(400, `Invalid ${key} date.`);
    f[key] = v;
  }
  if (f.from && f.to && f.from > f.to) throw new AppError(400, 'The start date is after the end date.');
  const programme = get('programme');
  if (programme) {
    if (!UUID.test(programme)) throw new AppError(400, 'Invalid programme.');
    f.programme = programme;
  }
  const zone = get('zone');
  if (zone) {
    if (!(ZONES as readonly string[]).includes(zone)) throw new AppError(400, 'Invalid zone.');
    f.zone = zone as RegisterFilters['zone'];
  }
  const type = get('type').toUpperCase();
  if (type) {
    if (type !== 'DAILY' && type !== 'SEASON') throw new AppError(400, 'Invalid ticket type.');
    f.type = type;
  }
  const status = get('status').toUpperCase();
  if (status) {
    if (status !== 'FULL' && status !== 'PARTIAL' && status !== 'NONE') throw new AppError(400, 'Invalid collection status.');
    f.status = status;
  }
  return f;
}

/**
 * Gives every CONFIRMED booking (with tickets) that has no register number yet the next numbers,
 * oldest booking first (booking time, then reference): the same rows and order as the admin
 * Booking Sheet (booking-sheet.ts), whose row position is the only number staff saw before.
 * Serialised by an advisory lock, so concurrent prints never race; a number is never reused
 * (sequence) and never changes, also if the booking is later cancelled or refunded.
 */
export async function assignRegisterNumbers(): Promise<number> {
  return notReadyGuard(() => transaction(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext('collection-register-numbers'))");
    const { rows } = await c.query(
      `INSERT INTO collection_register_numbers(booking_id, seq)
       SELECT b.id, nextval('collection_register_seq') FROM bookings b
       WHERE b.status='CONFIRMED' AND EXISTS (SELECT 1 FROM tickets t WHERE t.booking_id=b.id)
         AND NOT EXISTS (SELECT 1 FROM collection_register_numbers n WHERE n.booking_id=b.id)
       ORDER BY b.created_at, b.reference
       ON CONFLICT (booking_id) DO NOTHING
       RETURNING seq`);
    return rows.length;
  }));
}

/** Code can be deployed before migration 0016 is applied: refuse clearly instead of failing. */
async function notReadyGuard<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if ((error as { code?: string })?.code === '42P01') {
      throw new AppError(503, 'The Collection Register needs database update 0016, which has not been applied yet. Nothing was printed or changed.', 'REGISTER_NOT_READY');
    }
    throw error;
  }
}

type LineRow = {
  seq: string | number; booking_id: string; reference: string; created_at: string | Date; quantity: number; unit_price: number; total: number;
  snapshot: { coverage?: { title?: string; startsAt?: string }[] } | null; holder_name: string | null; holder_email: string | null; holder_phone: string | null;
  user_id: string; user_name: string; contact: string; verified_mobile: string | null; category: string; kind: string;
};

const collator = new Intl.Collator(['en-IN', 'bn-IN'], { sensitivity: 'base', numeric: true, ignorePunctuation: true });

/** Case-insensitive, accent-insensitive A–Z (Latin, then Bengali by script order). */
export function compareNames(a: string, b: string) {
  return collator.compare(a.trim(), b.trim());
}

function istDayStart(date: string) {
  return Date.parse(`${date}T00:00:00+05:30`);
}

async function readSnapshot(c: Client) {
  // A consistent snapshot: every statement below sees the database as of the first one.
  await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
  const lines = (await c.query<LineRow>(
    `SELECT n.seq, b.id booking_id, b.reference, b.created_at, b.quantity, b.unit_price, b.total, b.snapshot,
            b.holder_name, b.holder_email, b.holder_phone, b.user_id, u.name user_name, u.contact, u.verified_mobile, p.category, p.kind
     FROM collection_register_numbers n
     JOIN bookings b ON b.id=n.booking_id JOIN users u ON u.id=b.user_id JOIN products p ON p.id=b.product_id
     ORDER BY n.seq`)).rows;
  const units = (await c.query<UnitRow>(`${UNITS_SQL} ORDER BY b.created_at, b.reference, t.ordinal`)).rows;
  const unnumbered = (await c.query<{ n: number }>(
    `SELECT count(*)::int n FROM bookings b WHERE b.status='CONFIRMED' AND EXISTS (SELECT 1 FROM tickets t WHERE t.booking_id=b.id)
       AND NOT EXISTS (SELECT 1 FROM collection_register_numbers n WHERE n.booking_id=b.id)`)).rows[0].n;
  return { lines, units, unnumbered: Number(unnumbered) };
}

/**
 * Builds the register from a fresh snapshot. `actorId` is only for the caller's audit record.
 * A booking confirmed between numbering and reading is numbered on a second pass (at most 3).
 */
export async function collectionRegister(filters: RegisterFilters, options: { actorId: string | null; collectionInfo?: string; nowMs?: number; maxLines?: number }): Promise<CollectionRegister> {
  let numbersAssigned = 0;
  let snap: Awaited<ReturnType<typeof readSnapshot>> | null = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    numbersAssigned += await assignRegisterNumbers();
    snap = await transaction(readSnapshot);
    if (snap.unnumbered === 0) break;
  }
  if (!snap || snap.unnumbered > 0) throw new AppError(503, 'Bookings changed while the register was being prepared. Please try again.', 'REGISTER_BUSY');
  const nowMs = options.nowMs ?? Date.now();

  const unitsByBooking = new Map<string, { row: UnitRow; unit: HandoverUnit }[]>();
  for (const r of snap.units) {
    const row = { ...r, programmes: (r.programmes ?? []) as UnitProgramme[] };
    const list = unitsByBooking.get(r.booking_id) ?? [];
    list.push({ row, unit: toUnit(row, nowMs) });
    unitsByBooking.set(r.booking_id, list);
  }

  type Built = RegisterLine & { showIds: Set<string>; bookedMs: number; search: string };
  const built: Built[] = [];
  const excluded = { lines: 0, byReason: {} as Record<string, number> };
  for (const l of snap.lines) {
    const units = unitsByBooking.get(l.booking_id) ?? [];
    const collected = units.filter((u) => u.unit.status === 'HANDED_OVER').length;
    const remaining = units.filter((u) => u.unit.status === 'AVAILABLE').length;
    const eligible = collected + remaining;
    if (eligible === 0) {
      excluded.lines += 1;
      const reason = units[0]?.unit.code ?? 'NO_TICKETS';
      excluded.byReason[reason] = (excluded.byReason[reason] ?? 0) + 1;
      continue;
    }
    const email = l.holder_email || (l.contact.includes('@') ? l.contact : '');
    const mobile = l.holder_phone || l.verified_mobile || (l.contact.includes('@') ? '' : l.contact);
    const historical = (l.snapshot?.coverage ?? []).map((x) => x.title).filter((x): x is string => Boolean(x));
    const current = [...new Map(units.flatMap((u) => u.row.programmes).map((p) => [p.showId, p.title])).values()];
    const bookedAt = new Date(l.created_at);
    built.push({
      seq: Number(l.seq), bookingReference: l.reference, bookedAt: bookedAt.toISOString(), customerId: l.user_id,
      name: (l.user_name || l.holder_name || email || mobile || '').trim(), email, mobile,
      zone: zoneLabel('en', l.category), type: l.kind === 'SEASON' ? 'All Together' : 'Daily',
      programmes: historical.length ? historical : current,
      unitPrice: Number(l.unit_price), quantity: units.length || Number(l.quantity), eligible, collected, remaining,
      notCollectable: units.length - eligible, paid: Number(l.total),
      collection: remaining === 0 ? 'FULL' : collected > 0 ? 'PARTIAL' : 'NONE', personSeqs: [],
      showIds: new Set(units.flatMap((u) => u.row.programmes.map((p) => p.showId))), bookedMs: bookedAt.getTime(),
      search: [l.user_name, l.holder_name, email, mobile, l.contact, l.reference].filter(Boolean).join(' ').toLocaleLowerCase(),
    });
  }

  // A person's numbers: all their collectable lines, whatever the filters.
  const seqsByCustomer = new Map<string, number[]>();
  for (const b of built) seqsByCustomer.set(b.customerId, [...(seqsByCustomer.get(b.customerId) ?? []), b.seq]);

  const fromMs = filters.from ? istDayStart(filters.from) : -Infinity;
  const toMs = filters.to ? istDayStart(filters.to) + 86_400_000 : Infinity;
  const needle = filters.customer?.toLocaleLowerCase();
  const matched = built.filter((b) => (!needle || b.search.includes(needle))
    && b.bookedMs >= fromMs && b.bookedMs < toMs
    && (!filters.programme || b.showIds.has(filters.programme))
    && (!filters.zone || b.zone === zoneLabel('en', filters.zone))
    && (!filters.type || (filters.type === 'SEASON') === (b.type === 'All Together'))
    && (!filters.status || b.collection === filters.status));
  const maxLines = options.maxLines ?? REGISTER_MAX_LINES;
  if (matched.length > maxLines) {
    throw new AppError(413, `The register would have ${matched.length} lines (more than ${maxLines}). Narrow the filters (for example a date range) and print in parts.`, 'REGISTER_TOO_LARGE');
  }

  // A–Z by customer (one block per authoritative customer account), then by line number.
  const groupName = new Map<string, string>();
  for (const b of built) if (!groupName.has(b.customerId) || !groupName.get(b.customerId)) groupName.set(b.customerId, b.name);
  matched.sort((a, b) => compareNames(groupName.get(a.customerId) ?? '', groupName.get(b.customerId) ?? '')
    || compareNames(a.email || a.mobile, b.email || b.mobile)
    || (a.customerId < b.customerId ? -1 : a.customerId > b.customerId ? 1 : 0)
    || a.seq - b.seq);

  const lines: RegisterLine[] = matched.map((b) => {
    const line: RegisterLine & Partial<Pick<Built, 'showIds' | 'bookedMs' | 'search'>> = { ...b, personSeqs: seqsByCustomer.get(b.customerId) ?? [b.seq] };
    delete line.showIds; delete line.bookedMs; delete line.search;
    return line;
  });
  const sum = (k: 'quantity' | 'eligible' | 'paid' | 'collected' | 'remaining') => lines.reduce((n, l) => n + l[k], 0);
  return {
    generatedAt: new Date(nowMs).toISOString(),
    filters: describeRegisterFilters(filters, snap.units),
    lines,
    totals: {
      lines: lines.length, customers: new Set(lines.map((l) => l.customerId)).size,
      quantity: sum('quantity'), eligible: sum('eligible'), paid: sum('paid'), collected: sum('collected'), remaining: sum('remaining'),
      full: lines.filter((l) => l.collection === 'FULL').length, partial: lines.filter((l) => l.collection === 'PARTIAL').length, none: lines.filter((l) => l.collection === 'NONE').length,
    },
    excluded,
    numbersAssigned,
    collectionInfo: (options.collectionInfo ?? '').slice(0, 2000),
  };
}

const MARK_LABEL: Record<CollectionMark, string> = { FULL: 'Fully collected', PARTIAL: 'Partially collected', NONE: 'Not collected' };

/** The filters in words, printed on the register (an empty list = the complete register). */
export function describeRegisterFilters(f: RegisterFilters, units: UnitRow[] = []): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  if (f.customer) out.push({ label: 'Customer', value: f.customer });
  if (f.from || f.to) out.push({ label: 'Booked (IST)', value: `${f.from ?? 'first booking'} to ${f.to ?? 'today'}` });
  if (f.programme) {
    const title = units.flatMap((u) => (u.programmes ?? []) as UnitProgramme[]).find((p) => p.showId === f.programme)?.title;
    out.push({ label: 'Programme', value: title ?? f.programme });
  }
  if (f.zone) out.push({ label: 'Zone', value: zoneLabel('en', f.zone) });
  if (f.type) out.push({ label: 'Type', value: f.type === 'SEASON' ? 'All Together' : 'Daily' });
  if (f.status) out.push({ label: 'Collection', value: MARK_LABEL[f.status] });
  return out;
}
