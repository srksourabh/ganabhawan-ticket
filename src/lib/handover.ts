import { randomBytes } from 'node:crypto';
import { transaction, query, type Client } from './db';
import { AppError, requireValue } from './errors';
import { hash, normalizeContact } from './security';
import { audit } from './audit';
import { rateLimit } from './auth';
import { paymentMode } from './env';
import { GATE_ROLES } from './admin-policy';
import { assertHandoverEnabled, staffName } from './operations-settings';
import { classifyUnit, type Classification, type UnitProgramme, type UnitRow } from './handover-eligibility';
import { CONFIRMING_PAYMENT_LATERAL, REFUNDED_SQL } from './ticket-eligibility';
import { productDisplayName } from './i18n';
import type { User } from './types';

/**
 * Physical ticket handover (the /gate scanner). A separate operational event from programme
 * admission: it never touches admissions, bookings, tickets, credentials, payments, refunds or
 * pools. It only adds physical_handovers / physical_handover_items rows and central log events.
 *
 *  1. Identify the customer: scan ANY of their QR codes (credential digest → ticket → booking →
 *     the booking's owner, bookings.user_id) or type their exact email (users.contact, unique and
 *     normalised). Every booking owned by that customer record is listed, daily and season.
 *  2. Staff select tickets and confirm. performHandover re-checks everything under row locks in one
 *     transaction; UNIQUE(ticket_id, unit_key) makes a second handover of a unit impossible.
 *
 * Every lookup and handover writes one row to scan_handover_events (the central log). QR tokens are
 * never stored or returned (only their digest is used to find the credential).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * A lookup is a short session that belongs to the staff member who made it: only they can act on
 * it (refresh, handover), and only for this long — one customer at the desk. After that, scan
 * again. A retry of a handover already recorded still returns its receipt (idempotency is
 * checked before the lookup).
 */
export const LOOKUP_TTL_MINUTES = 30;
const MAX_TICKETS_PER_HANDOVER = 200;

export type LookupMethod = 'QR' | 'EMAIL';
export type Verification = 'QR_CODE' | 'BOOKING_REFERENCE' | 'CONFIRMATION_SHOWN';

type Db = { query: Client['query'] };

export interface HandoverUnit {
  ticketId: string;
  ticketReference: string;
  ordinal: number;
  bookingReference: string;
  kind: 'DAILY' | 'SEASON';
  zone: string;
  productName: string;
  programmes: UnitProgramme[];
  status: Classification['status'];
  code: Classification['code'];
  reason: string;
  handover: { reference: string; at: string; staffName: string } | null;
}

export interface DailyGroup {
  key: string;
  showId: string | null;
  title: string;
  titleBn: string;
  startsAt: string | null;
  zone: string;
  bookingReference: string;
  purchased: number;
  handedOver: number;
  remaining: number;
  units: HandoverUnit[];
}

export interface SeasonGroup {
  key: string;
  name: string;
  bookingReference: string;
  zone: string;
  purchased: number;
  handedOver: number;
  remaining: number;
  programmes: UnitProgramme[];
  units: HandoverUnit[];
}

export interface CustomerOverview {
  lookupId: string;
  method: LookupMethod;
  lookedUpAt: string;
  customer: { id: string; name: string; email: string };
  totals: { eligible: number; handedOver: number; remaining: number; ineligible: number; daily: number; season: number; dailyRemaining: number; seasonRemaining: number };
  state: 'NONE_COLLECTED' | 'PARTIAL' | 'ALL_COLLECTED' | 'NOTHING_ELIGIBLE';
  daily: DailyGroup[];
  season: SeasonGroup[];
  /**
   * The QR code scanned (method QR): which ticket, whether that ticket was already handed over, and
   * whether this same QR code had been scanned before (any staff member). Scanning never changes
   * collection status: only a confirmed handover does.
   */
  scanned: { ticketReference: string; handedOver: boolean; previousScans: number; lastScan: { at: string; staffName: string } | null } | null;
  /** Earlier activity for this customer, newest first. */
  history: {
    previousLookup: { at: string; staffName: string; method: string } | null;
    handovers: { reference: string; at: string; staffName: string; daily: number; season: number; total: number }[];
  };
}

/** Every purchased ticket, with what eligibility needs. Filter by customer or by ticket ids. */
export const UNITS_SQL = `SELECT t.id ticket_id, t.reference ticket_reference, t.ordinal, t.status ticket_status,
    b.id booking_id, b.reference booking_reference, b.status booking_status, b.user_id customer_id,
    pr.kind, pr.category zone, pr.name product_name,
    EXISTS(SELECT 1 FROM credentials cr WHERE cr.ticket_id=t.id AND cr.status='ACTIVE') active_credential,
    pay.payment_id, pay.provider_payment_id, pay.mode,
    ${REFUNDED_SQL} refunded,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('showId',s.id,'title',s.title,'titleBn',s.title_bn,'startsAt',s.starts_at,'endsAt',s.ends_at,'status',s.status) ORDER BY s.starts_at)
      FROM entitlements e JOIN shows s ON s.id=e.show_id WHERE e.ticket_id=t.id AND e.status='ACTIVE'),'[]'::jsonb) programmes,
    hi.handover_id, h.reference handover_reference, h.created_at handed_over_at, h.staff_name handed_over_by
  FROM tickets t
  JOIN bookings b ON b.id=t.booking_id
  JOIN products pr ON pr.id=b.product_id
  ${CONFIRMING_PAYMENT_LATERAL}
  LEFT JOIN physical_handover_items hi ON hi.ticket_id=t.id AND hi.unit_key='TICKET'
  LEFT JOIN physical_handovers h ON h.id=hi.handover_id`;

export async function loadUnits(db: Db, filter: { customerId?: string; ticketIds?: string[] }): Promise<UnitRow[]> {
  const rows = (await db.query<UnitRow>(
    `${UNITS_SQL} WHERE ($1::uuid IS NULL OR b.user_id=$1) AND ($2::uuid[] IS NULL OR t.id=ANY($2::uuid[]))
     ORDER BY b.created_at, b.reference, t.ordinal`,
    [filter.customerId ?? null, filter.ticketIds ?? null],
  )).rows;
  return rows.map((r) => ({ ...r, programmes: (r.programmes ?? []) as UnitProgramme[] }));
}

export function toUnit(r: UnitRow, nowMs = Date.now()): HandoverUnit {
  const c = classifyUnit(r, paymentMode(), nowMs);
  return {
    ticketId: r.ticket_id,
    ticketReference: r.ticket_reference,
    ordinal: Number(r.ordinal),
    bookingReference: r.booking_reference,
    kind: r.kind === 'SEASON' ? 'SEASON' : 'DAILY',
    zone: r.zone,
    productName: r.product_name,
    programmes: r.programmes.filter((p) => p.status === 'PUBLISHED' || r.kind !== 'SEASON'),
    status: c.status,
    code: c.code,
    reason: c.message,
    handover: r.handover_id ? { reference: r.handover_reference ?? '', at: new Date(r.handed_over_at ?? 0).toISOString(), staffName: r.handed_over_by ?? '' } : null,
  };
}

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const istClock = (v: string) => new Date(v).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const allUnitsOf = (o: CustomerOverview) => [...o.daily, ...o.season].flatMap((g) => g.units);

function emailOf(contact: string) {
  return contact.includes('@') ? contact : '';
}

type Customer = { id: string; name: string; email: string };

async function loadCustomer(db: Db, customerId: string): Promise<Customer | null> {
  const row = (await db.query<{ id: string; name: string; contact: string }>('SELECT id, name, contact FROM users WHERE id=$1', [customerId])).rows[0];
  return row ? { id: row.id, name: row.name ?? '', email: emailOf(row.contact) } : null;
}

/** Groups units for the collection screen and counts them. */
export function buildOverview(base: { lookupId: string; method: LookupMethod; lookedUpAt: string; customer: Customer; scanned: CustomerOverview['scanned']; history: CustomerOverview['history'] }, units: HandoverUnit[]): CustomerOverview {
  const daily = new Map<string, DailyGroup>();
  const season = new Map<string, SeasonGroup>();
  for (const u of units) {
    if (u.kind === 'DAILY') {
      const show = u.programmes[0];
      const key = `${show?.showId ?? 'none'}|${u.zone}|${u.bookingReference}`;
      const g = daily.get(key) ?? {
        key, showId: show?.showId ?? null, title: show?.title ?? u.productName, titleBn: show?.titleBn ?? '', startsAt: show?.startsAt ? new Date(show.startsAt).toISOString() : null,
        zone: u.zone, bookingReference: u.bookingReference, purchased: 0, handedOver: 0, remaining: 0, units: [],
      };
      g.units.push(u);
      daily.set(key, g);
    } else {
      const key = `${u.bookingReference}|${u.zone}`;
      const g = season.get(key) ?? {
        key, name: productDisplayName(u.productName, 'SEASON', u.zone, 'en'), bookingReference: u.bookingReference, zone: u.zone,
        purchased: 0, handedOver: 0, remaining: 0, programmes: u.programmes.filter((p) => p.status === 'PUBLISHED'), units: [],
      };
      g.units.push(u);
      season.set(key, g);
    }
  }
  const count = (g: { units: HandoverUnit[]; purchased: number; handedOver: number; remaining: number }) => {
    g.purchased = g.units.length;
    g.handedOver = g.units.filter((u) => u.status === 'HANDED_OVER').length;
    g.remaining = g.units.filter((u) => u.status === 'AVAILABLE').length;
  };
  daily.forEach(count);
  season.forEach(count);
  const { handedOver, remaining, ineligible, eligible, state } = collectionSnapshot(units);
  const of = (kind: string, status?: string) => units.filter((u) => u.kind === kind && (status ? u.status === status : u.status !== 'INELIGIBLE')).length;
  return {
    ...base,
    totals: { eligible, handedOver, remaining, ineligible, daily: of('DAILY'), season: of('SEASON'), dailyRemaining: of('DAILY', 'AVAILABLE'), seasonRemaining: of('SEASON', 'AVAILABLE') },
    state,
    daily: [...daily.values()].sort((a, b) => (a.startsAt ?? '').localeCompare(b.startsAt ?? '') || a.zone.localeCompare(b.zone) || a.bookingReference.localeCompare(b.bookingReference)),
    season: [...season.values()],
  };
}

/**
 * A customer's collection status, from the database's handover records (never from scan counts):
 * nothing collected yet, partly collected, everything collected, or nothing eligible at all.
 */
export function collectionSnapshot(units: Pick<HandoverUnit, 'status'>[]) {
  const handedOver = units.filter((u) => u.status === 'HANDED_OVER').length;
  const remaining = units.filter((u) => u.status === 'AVAILABLE').length;
  const ineligible = units.filter((u) => u.status === 'INELIGIBLE').length;
  const eligible = handedOver + remaining;
  const state: CustomerOverview['state'] = eligible === 0 ? 'NOTHING_ELIGIBLE' : remaining === 0 ? 'ALL_COLLECTED' : handedOver === 0 ? 'NONE_COLLECTED' : 'PARTIAL';
  return { eligible, handedOver, remaining, ineligible, state };
}

/** The collection snapshot stored with a log event (what the customer had at that moment). */
function collectionDetail(units: Pick<HandoverUnit, 'status'>[]) {
  const s = collectionSnapshot(units);
  return { collection: s.state, eligible: s.eligible, handedOver: s.handedOver, remaining: s.remaining };
}

async function customerHistory(db: Db, customerId: string, excludeEventId: string | null): Promise<CustomerOverview['history']> {
  const previous = (await db.query<{ created_at: Date; staff_name: string; method: string }>(
    `SELECT created_at, staff_name, method FROM scan_handover_events
     WHERE customer_id=$1 AND event_type IN ('QR_SCAN_SUCCESS','QR_SCAN_DUPLICATE','EMAIL_LOOKUP_SUCCESS') AND ($2::uuid IS NULL OR id<>$2)
     ORDER BY created_at DESC, seq DESC LIMIT 1`,
    [customerId, excludeEventId],
  )).rows[0];
  const handovers = (await db.query<{ reference: string; created_at: Date; staff_name: string; daily_quantity: number; season_quantity: number; total_quantity: number }>(
    'SELECT reference, created_at, staff_name, daily_quantity, season_quantity, total_quantity FROM physical_handovers WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 20',
    [customerId],
  )).rows;
  return {
    previousLookup: previous ? { at: new Date(previous.created_at).toISOString(), staffName: previous.staff_name, method: previous.method } : null,
    handovers: handovers.map((h) => ({ reference: h.reference, at: new Date(h.created_at).toISOString(), staffName: h.staff_name, daily: Number(h.daily_quantity), season: Number(h.season_quantity), total: Number(h.total_quantity) })),
  };
}

const distinct = <T,>(values: T[]) => [...new Set(values.filter((v) => v !== null && v !== undefined && v !== ''))];

/** Summary columns of a log event for a set of units. */
function unitColumns(units: HandoverUnit[]) {
  const daily = units.filter((u) => u.kind === 'DAILY');
  const season = units.filter((u) => u.kind === 'SEASON');
  return {
    booking_references: distinct(units.map((u) => u.bookingReference)),
    ticket_ids: units.map((u) => u.ticketId),
    ticket_references: units.map((u) => u.ticketReference),
    ticket_types: distinct(units.map((u) => u.kind)),
    programme_names: distinct(daily.map((u) => u.programmes[0]?.title ?? u.productName)),
    season_names: distinct(season.map((u) => productDisplayName(u.productName, 'SEASON', u.zone, 'en'))),
    zones: distinct(units.map((u) => u.zone)),
    quantity: units.length,
    daily_quantity: daily.length,
    season_quantity: season.length,
  };
}

type EventInput = {
  type: string; status: 'SUCCESS' | 'FAILED' | 'BLOCKED' | 'INFO'; method: LookupMethod | null; staff: User;
  customer?: Customer | null; units?: HandoverUnit[]; reason?: string | null; requestId?: string | null;
  lookupEventId?: string | null; scannedAt?: string | null; handoverId?: string | null; handoverReference?: string | null; detail?: unknown;
};

export async function recordEvent(db: Db, e: EventInput): Promise<{ id: string; created_at: Date }> {
  const cols = unitColumns(e.units ?? []);
  return (await db.query<{ id: string; created_at: Date }>(
    `INSERT INTO scan_handover_events(event_type,status,method,customer_id,customer_name,customer_email,booking_references,ticket_ids,ticket_references,
       ticket_types,programme_names,season_names,zones,quantity,daily_quantity,season_quantity,lookup_event_id,scanned_at,handover_id,handover_reference,
       staff_id,staff_name,staff_role,reason,request_id,detail)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26) RETURNING id, created_at`,
    [e.type, e.status, e.method, e.customer?.id ?? null, e.customer?.name ?? null, e.customer?.email ?? null,
      cols.booking_references, cols.ticket_ids, cols.ticket_references, cols.ticket_types, cols.programme_names, cols.season_names, cols.zones,
      cols.quantity, cols.daily_quantity, cols.season_quantity, e.lookupEventId ?? null, e.scannedAt ?? null, e.handoverId ?? null, e.handoverReference ?? null,
      e.staff.id, staffName(e.staff), e.staff.role, e.reason ?? null, e.requestId ?? null, JSON.stringify(e.detail ?? {})],
  )).rows[0];
}

function cleanRequestId(value: unknown) {
  if (value === undefined || value === null || value === '') return null;
  requireValue(typeof value === 'string' && UUID.test(value), 'Invalid request id.', 400);
  return value as string;
}

async function overviewFor(db: Db, customer: Customer, lookup: { id: string; created_at: Date }, method: LookupMethod, scanned: CustomerOverview['scanned']) {
  const units = (await loadUnits(db, { customerId: customer.id })).map((u) => toUnit(u));
  return buildOverview({
    lookupId: lookup.id, method, lookedUpAt: new Date(lookup.created_at).toISOString(), customer, scanned,
    history: await customerHistory(db, customer.id, lookup.id),
  }, units);
}

export type LookupResult =
  | { found: true; alreadyScanned: boolean; overview: CustomerOverview }
  | { found: false; code: 'QR_INVALID' | 'QR_REVOKED' | 'EMAIL_NOT_FOUND' | 'EMAIL_AMBIGUOUS' | 'NO_TICKETS'; message: string };

/**
 * Identify a customer from a scanned QR code. A revoked or unknown code identifies nobody (no
 * customer data is returned). Scanning a ticket that was already handed over is reported as
 * "already scanned" with the earlier handover, and the customer's remaining tickets are shown.
 */
export async function lookupByQr(staff: User, input: { token?: unknown; requestId?: unknown }): Promise<LookupResult> {
  const requestId = cleanRequestId(input.requestId);
  const token = typeof input.token === 'string' ? input.token.trim() : '';
  requireValue(token.length > 0 && token.length <= 512, 'Scan a ticket QR code.', 400);
  await rateLimit('handover-lookup:' + staff.id, 240, 600);
  return transaction(async (c) => {
    await assertHandoverEnabled(c);
    const credential = (await c.query<{ ticket_id: string; status: string; ticket_reference: string; customer_id: string; ticket_status: string }>(
      `SELECT cr.ticket_id, cr.status, t.reference ticket_reference, t.status ticket_status, b.user_id customer_id
       FROM credentials cr JOIN tickets t ON t.id=cr.ticket_id JOIN bookings b ON b.id=t.booking_id WHERE cr.digest=$1`,
      [hash(token)],
    )).rows[0];
    if (!credential) {
      const message = 'This QR code is not a valid festival ticket.';
      await recordEvent(c, { type: 'QR_SCAN_INVALID', status: 'FAILED', method: 'QR', staff, reason: message, requestId });
      return { found: false, code: 'QR_INVALID', message };
    }
    if (credential.status !== 'ACTIVE' || credential.ticket_status !== 'ACTIVE') {
      const message = 'This ticket has been cancelled. Its QR code is no longer valid.';
      await recordEvent(c, { type: 'QR_SCAN_INVALID', status: 'FAILED', method: 'QR', staff, reason: message, requestId, detail: { ticketReference: credential.ticket_reference } });
      return { found: false, code: 'QR_REVOKED', message };
    }
    const customer = await loadCustomer(c, credential.customer_id);
    requireValue(customer, 'Customer record not found.', 404);
    const units = (await loadUnits(c, { customerId: customer!.id })).map((u) => toUnit(u));
    const scannedUnit = units.find((u) => u.ticketId === credential.ticket_id);
    const alreadyScanned = scannedUnit?.status === 'HANDED_OVER';
    // Earlier scans of THIS QR code (by anyone). Informational only: a repeat scan never blocks a
    // handover and never changes what has been collected.
    const earlier = (await c.query<{ n: number; created_at: Date; staff_name: string }>(
      `SELECT count(*) OVER ()::int n, created_at, staff_name FROM scan_handover_events
       WHERE customer_id=$1 AND method='QR' AND event_type IN ('QR_SCAN_SUCCESS','QR_SCAN_DUPLICATE') AND ticket_ids @> ARRAY[$2]::uuid[]
       ORDER BY created_at DESC, seq DESC LIMIT 1`,
      [customer!.id, credential.ticket_id],
    )).rows[0];
    const previousScans = Number(earlier?.n ?? 0);
    const event = await recordEvent(c, {
      type: alreadyScanned ? 'QR_SCAN_DUPLICATE' : 'QR_SCAN_SUCCESS', status: alreadyScanned ? 'INFO' : 'SUCCESS', method: 'QR', staff, customer,
      units: scannedUnit ? [scannedUnit] : [], requestId,
      reason: alreadyScanned ? `Ticket ${credential.ticket_reference} was already handed over (${scannedUnit?.handover?.reference}).` : null,
      detail: { qrScan: previousScans === 0 ? 'FIRST' : 'REPEAT', previousScans, ...collectionDetail(units) },
    });
    const overview = buildOverview({
      lookupId: event.id, method: 'QR', lookedUpAt: new Date(event.created_at).toISOString(), customer: customer!,
      scanned: {
        ticketReference: credential.ticket_reference, handedOver: alreadyScanned, previousScans,
        lastScan: earlier ? { at: new Date(earlier.created_at).toISOString(), staffName: earlier.staff_name ?? '' } : null,
      },
      history: await customerHistory(c, customer!.id, event.id),
    }, units);
    return { found: true, alreadyScanned, overview };
  });
}

/**
 * Identify a customer by exact email (normalised like every sign-in and guest checkout). Several
 * customer records matching the same address (legacy data) are never merged: staff must give a
 * booking reference that belongs to one of them. Rate-limited per staff member.
 */
export async function lookupByEmail(staff: User, input: { email?: unknown; bookingReference?: unknown; requestId?: unknown }): Promise<LookupResult> {
  const requestId = cleanRequestId(input.requestId);
  let email = '';
  try {
    email = normalizeContact(String(input.email ?? ''));
  } catch {
    throw new AppError(400, 'Enter a valid email address.');
  }
  requireValue(email.includes('@'), 'Enter a valid email address.', 400);
  const reference = typeof input.bookingReference === 'string' ? input.bookingReference.trim().toUpperCase() : '';
  await rateLimit('handover-email:' + staff.id, 40, 600);
  return transaction(async (c) => {
    await assertHandoverEnabled(c);
    const matches = (await c.query<{ id: string }>('SELECT id FROM users WHERE lower(contact)=lower($1) ORDER BY created_at', [email])).rows;
    let customerId: string | null = matches.length === 1 ? matches[0].id : null;
    if (matches.length > 1) {
      const owner = reference
        ? (await c.query<{ user_id: string }>('SELECT user_id FROM bookings WHERE upper(reference)=$1 AND user_id=ANY($2::uuid[])', [reference, matches.map((m) => m.id)])).rows[0]
        : undefined;
      if (!owner) {
        const message = 'More than one customer record uses this email. Ask for a booking reference (GF-…) and search again with it.';
        await recordEvent(c, { type: 'EMAIL_LOOKUP_AMBIGUOUS', status: 'BLOCKED', method: 'EMAIL', staff, reason: message, requestId, detail: { candidates: matches.length } });
        return { found: false, code: 'EMAIL_AMBIGUOUS', message };
      }
      customerId = owner.user_id;
    }
    const customer = customerId ? await loadCustomer(c, customerId) : null;
    const units = customer ? (await loadUnits(c, { customerId: customer.id })).map((u) => toUnit(u)) : [];
    if (!customer || units.length === 0) {
      const message = 'No purchased tickets were found for this email address.';
      await recordEvent(c, { type: 'EMAIL_LOOKUP_NO_RESULT', status: 'FAILED', method: 'EMAIL', staff, reason: message, requestId });
      return { found: false, code: customer ? 'NO_TICKETS' : 'EMAIL_NOT_FOUND', message };
    }
    const event = await recordEvent(c, { type: 'EMAIL_LOOKUP_SUCCESS', status: 'SUCCESS', method: 'EMAIL', staff, customer, requestId, detail: collectionDetail(units) });
    const overview = buildOverview({
      lookupId: event.id, method: 'EMAIL', lookedUpAt: new Date(event.created_at).toISOString(), customer, scanned: null,
      history: await customerHistory(c, customer.id, event.id),
    }, units);
    return { found: true, alreadyScanned: false, overview };
  });
}

type LookupEvent = { id: string; customer_id: string | null; method: LookupMethod; created_at: Date; fresh: boolean; event_type: string };

/**
 * The staff member's own, recent, successful lookup. Someone else's lookup id is answered exactly
 * like an unknown one (no hint that it exists), so a copied id is useless to another account.
 */
async function loadLookup(db: Db, staff: User, lookupId: unknown): Promise<LookupEvent> {
  requireValue(typeof lookupId === 'string' && UUID.test(lookupId), 'Scan the customer again.', 400);
  const row = (await db.query<LookupEvent>(
    `SELECT e.id, e.customer_id, e.method, e.created_at, e.event_type, e.created_at > now() - $2 * interval '1 minute' fresh
     FROM scan_handover_events e
     -- …and the account still holds a handover role now (removed staff cannot finish a lookup).
     JOIN users u ON u.id=e.staff_id AND u.role = ANY($4::text[])
     WHERE e.id=$1 AND e.staff_id=$3`,
    [lookupId, LOOKUP_TTL_MINUTES, staff.id, ['owner', ...GATE_ROLES]],
  )).rows[0];
  requireValue(row && row.customer_id && ['QR_SCAN_SUCCESS', 'QR_SCAN_DUPLICATE', 'EMAIL_LOOKUP_SUCCESS'].includes(row.event_type), 'Scan the customer again.', 404);
  if (!row!.fresh) throw new AppError(409, 'This lookup has expired. Scan the QR code or search the email again.', 'LOOKUP_EXPIRED');
  return row!;
}

/** The customer of an earlier lookup, re-read (after a conflict or to refresh the screen). No new event. */
export async function refreshOverview(staff: User, lookupId: unknown): Promise<CustomerOverview> {
  return transaction(async (c) => {
    await assertHandoverEnabled(c);
    const lookup = await loadLookup(c, staff, lookupId);
    const customer = await loadCustomer(c, lookup.customer_id!);
    requireValue(customer, 'Customer record not found.', 404);
    return overviewFor(c, customer!, lookup, lookup.method, null);
  });
}

export interface HandoverReceipt {
  id: string;
  reference: string;
  createdAt: string;
  staffName: string;
  customer: Customer;
  method: LookupMethod;
  daily: number;
  season: number;
  total: number;
  items: { ticketReference: string; bookingReference: string; kind: string; zone: string; programme: string; startsAt: string | null }[];
}

export type HandoverResult =
  | { ok: true; replayed: boolean; handover: HandoverReceipt; overview: CustomerOverview }
  | {
    ok: false; code: 'ALREADY_HANDED_OVER' | 'INELIGIBLE' | 'NOT_THIS_CUSTOMER'; message: string; tickets: string[]; overview: CustomerOverview;
    /** For ALREADY_HANDED_OVER: CONCURRENT = another device recorded it after this lookup was made. */
    conflict?: 'CONCURRENT' | 'ALREADY_COLLECTED';
  };

function parseTicketIds(value: unknown): string[] {
  requireValue(Array.isArray(value) && value.length > 0, 'Select at least one ticket to hand over.', 400);
  const ids = value as unknown[];
  requireValue(ids.length <= MAX_TICKETS_PER_HANDOVER, 'Too many tickets in one handover.', 400);
  requireValue(ids.every((id) => typeof id === 'string' && UUID.test(id)), 'Invalid ticket selection.', 400);
  const unique = [...new Set((ids as string[]).map((id) => id.toLowerCase()))].sort();
  requireValue(unique.length === ids.length, 'A ticket was selected twice.', 400);
  return unique;
}

/** The verification exactly as sent (normalised), for the idempotency digest. */
function rawVerification(value: unknown) {
  const v = (value ?? {}) as { kind?: unknown; reference?: unknown };
  return { kind: typeof v.kind === 'string' ? v.kind : null, reference: typeof v.reference === 'string' ? v.reference.trim().toUpperCase() : null };
}

function parseVerification(method: LookupMethod, value: unknown): { kind: Verification; reference: string | null } {
  if (method === 'QR') return { kind: 'QR_CODE', reference: null };
  const v = (value ?? {}) as { kind?: unknown; reference?: unknown };
  if (v.kind === 'BOOKING_REFERENCE') {
    const reference = typeof v.reference === 'string' ? v.reference.trim().toUpperCase() : '';
    requireValue(/^GF-[0-9A-F]{8}$/.test(reference), 'Enter the booking reference shown on the customer\'s confirmation (GF-…).', 400);
    return { kind: 'BOOKING_REFERENCE', reference };
  }
  requireValue(v.kind === 'CONFIRMATION_SHOWN', 'Found by email: confirm the customer showed their booking confirmation, or enter a booking reference.', 400);
  return { kind: 'CONFIRMATION_SHOWN', reference: null };
}

async function receiptFor(db: Db, handoverId: string): Promise<HandoverReceipt> {
  const h = (await db.query<{ id: string; reference: string; created_at: Date; staff_name: string; customer_id: string; customer_name: string; customer_email: string; method: LookupMethod; daily_quantity: number; season_quantity: number; total_quantity: number }>(
    'SELECT * FROM physical_handovers WHERE id=$1', [handoverId])).rows[0];
  const items = (await db.query<{ ticket_reference: string; booking_reference: string; kind: string; zone: string; programme_title: string; product_name: string; starts_at: Date | null }>(
    'SELECT * FROM physical_handover_items WHERE handover_id=$1 ORDER BY kind, starts_at NULLS LAST, ticket_reference', [handoverId])).rows;
  return {
    id: h.id, reference: h.reference, createdAt: new Date(h.created_at).toISOString(), staffName: h.staff_name,
    customer: { id: h.customer_id, name: h.customer_name, email: h.customer_email }, method: h.method,
    daily: Number(h.daily_quantity), season: Number(h.season_quantity), total: Number(h.total_quantity),
    items: items.map((i) => ({ ticketReference: i.ticket_reference, bookingReference: i.booking_reference, kind: i.kind, zone: i.zone, programme: i.kind === 'SEASON' ? productDisplayName(i.product_name, 'SEASON', i.zone, 'en') : i.programme_title, startsAt: iso(i.starts_at) })),
  };
}

/**
 * Records that staff physically handed over the selected tickets. One transaction:
 *  - the scanner must be enabled (read FOR SHARE: a concurrent "disable" waits for this to finish);
 *  - the request id is an idempotency key bound to this staff member, lookup, ticket set and
 *    verification: a retry returns the original result; the same key with anything else is refused;
 *  - the customer is the one the lookup identified (never taken from the client); handovers of the
 *    same customer take turns (a per-customer transaction lock), different customers run in parallel;
 *  - the selected tickets are locked in id order, re-read and re-checked: each must belong to that
 *    customer, be eligible and not yet handed over; otherwise NOTHING is recorded except a
 *    HANDOVER_DUPLICATE_BLOCKED / HANDOVER_INELIGIBLE log event, and the current state is returned;
 *  - UNIQUE(ticket_id, unit_key) is the final guarantee against a second handover.
 * Inventory, bookings, payments and admissions are never touched.
 */
export async function performHandover(staff: User, input: { requestId?: unknown; lookupId?: unknown; ticketIds?: unknown; verification?: unknown }): Promise<HandoverResult> {
  const requestId = cleanRequestId(input.requestId);
  requireValue(requestId, 'A request id is required.', 400);
  const ticketIds = parseTicketIds(input.ticketIds);
  requireValue(typeof input.lookupId === 'string' && UUID.test(input.lookupId), 'Scan the customer again.', 400);
  const lookupId = (input.lookupId as string).toLowerCase();
  return transaction(async (c) => {
    // Same request id at the same time (double tap, retry while the first is still running): one at a time.
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['handover-request:' + requestId]);
    // The idempotency key is bound to everything the request asked for (checked before anything
    // else, so a retry still gets its original answer even after the lookup has expired).
    const digest = hash(JSON.stringify({ op: 'PHYSICAL_HANDOVER', staff: staff.id, lookup: lookupId, tickets: ticketIds, verification: rawVerification(input.verification) }));
    const replay = await replayIfDone(c, staff, requestId!, digest);
    if (replay) return replay;
    const lookup = await loadLookup(c, staff, lookupId);
    const verification = parseVerification(lookup.method, input.verification);

    await assertHandoverEnabled(c, 'share');
    const customer = await loadCustomer(c, lookup.customer_id!);
    requireValue(customer, 'Customer record not found.', 404);
    // Handovers for the SAME customer take turns (two desks serving one family); different
    // customers never wait for each other. So the collection status each one reports afterwards
    // (partial / complete, remaining) includes everything committed before it.
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['handover-customer:' + customer!.id]);
    if (verification.kind === 'BOOKING_REFERENCE') {
      const owns = (await c.query('SELECT 1 FROM bookings WHERE upper(reference)=$1 AND user_id=$2', [verification.reference, customer!.id])).rows[0];
      requireValue(owns, 'That booking reference does not belong to this customer.', 409);
    }
    await c.query('SELECT id FROM tickets WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE', [ticketIds]);
    const selected = (await loadUnits(c, { ticketIds })).map((u) => ({ row: u, unit: toUnit(u) }));
    const overview = () => overviewFor(c, customer!, lookup, lookup.method, null);

    const foreign = ticketIds.filter((id) => !selected.some((s) => s.row.ticket_id === id && s.row.customer_id === customer!.id));
    if (foreign.length > 0) {
      const message = 'A selected ticket does not belong to this customer. Nothing was handed over.';
      await recordEvent(c, { type: 'HANDOVER_INELIGIBLE', status: 'BLOCKED', method: lookup.method, staff, customer, reason: message, requestId, lookupEventId: lookup.id, scannedAt: iso(lookup.created_at) });
      return { ok: false, code: 'NOT_THIS_CUSTOMER', message, tickets: [], overview: await overview() };
    }
    const taken = selected.filter((s) => s.unit.status === 'HANDED_OVER').map((s) => s.unit);
    if (taken.length > 0) {
      // Recorded through ANOTHER lookup after this one was opened → another device got there first
      // (a concurrent conflict). Otherwise the screen was simply out of date.
      const concurrent = Boolean((await c.query(
        `SELECT 1 FROM physical_handovers WHERE reference = ANY($1::text[]) AND created_at >= $2 AND lookup_event_id IS DISTINCT FROM $3 LIMIT 1`,
        [taken.map((u) => u.handover?.reference ?? ''), lookup.created_at, lookup.id],
      )).rows[0]);
      const list = taken.map((u) => `${u.ticketReference} (${u.handover?.reference}, ${u.handover?.staffName}${u.handover ? `, ${istClock(u.handover.at)} IST` : ''})`).join(', ');
      const message = concurrent
        ? `Collection conflict: another staff member handed over ${list} while this screen was open. Nothing was handed over; the list has been refreshed.`
        : `Already handed over: ${list}. Nothing was handed over; the list has been refreshed.`;
      const conflict = concurrent ? 'CONCURRENT' as const : 'ALREADY_COLLECTED' as const;
      const after = await overview();
      await recordEvent(c, {
        type: 'HANDOVER_DUPLICATE_BLOCKED', status: 'BLOCKED', method: lookup.method, staff, customer, units: taken, reason: message, requestId,
        lookupEventId: lookup.id, scannedAt: iso(lookup.created_at), detail: { conflict, requested: ticketIds.length, ...collectionDetail(allUnitsOf(after)) },
      });
      return { ok: false, code: 'ALREADY_HANDED_OVER', conflict, message, tickets: taken.map((u) => u.ticketReference), overview: after };
    }
    const refused = selected.filter((s) => s.unit.status !== 'AVAILABLE').map((s) => s.unit);
    if (refused.length > 0) {
      const message = `Not eligible for collection: ${refused.map((u) => `${u.ticketReference} (${u.reason})`).join('; ')} Nothing was handed over.`;
      await recordEvent(c, { type: 'HANDOVER_INELIGIBLE', status: 'BLOCKED', method: lookup.method, staff, customer, units: refused, reason: message, requestId, lookupEventId: lookup.id, scannedAt: iso(lookup.created_at), detail: { codes: refused.map((u) => u.code) } });
      return { ok: false, code: 'INELIGIBLE', message, tickets: refused.map((u) => u.ticketReference), overview: await overview() };
    }

    const units = selected.map((s) => s.unit);
    const daily = units.filter((u) => u.kind === 'DAILY').length;
    const season = units.length - daily;
    let handover: { id: string; reference: string } | undefined;
    for (let attempt = 0; attempt < 3 && !handover; attempt += 1) {
      const reference = 'PH-' + randomBytes(5).toString('hex').toUpperCase();
      await c.query('SAVEPOINT handover_write');
      try {
        const created = (await c.query<{ id: string; reference: string }>(
          `INSERT INTO physical_handovers(reference,customer_id,customer_name,customer_email,method,verification,verification_reference,lookup_event_id,
             staff_id,staff_name,staff_role,request_id,request_digest,daily_quantity,season_quantity,total_quantity)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id, reference`,
          [reference, customer!.id, customer!.name, customer!.email, lookup.method, verification.kind, verification.reference, lookup.id,
            staff.id, staffName(staff), staff.role, requestId, digest, daily, season, units.length],
        )).rows[0];
        for (const s of selected) {
          const show = s.unit.kind === 'DAILY' ? s.unit.programmes[0] : undefined;
          await c.query(
            `INSERT INTO physical_handover_items(handover_id,ticket_id,unit_key,booking_id,booking_reference,ticket_reference,kind,product_name,zone,show_id,programme_title,starts_at)
             VALUES($1,$2,'TICKET',$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [created.id, s.row.ticket_id, s.row.booking_id, s.row.booking_reference, s.row.ticket_reference, s.unit.kind, s.row.product_name, s.row.zone,
              show?.showId ?? null, show?.title ?? '', show?.startsAt ?? null],
          );
        }
        await c.query('RELEASE SAVEPOINT handover_write');
        handover = created;
      } catch (error) {
        await c.query('ROLLBACK TO SAVEPOINT handover_write');
        const pg = error as { code?: string; constraint?: string };
        if (pg.code === '23505' && pg.constraint === 'physical_handovers_reference_key') continue;
        if (pg.code === '23505' && pg.constraint === 'physical_handover_items_once') {
          // Defence in depth: the row locks above already serialise handovers of the same ticket.
          const message = 'Collection conflict: a selected ticket was handed over at the same moment by another device. Nothing was handed over; the list has been refreshed.';
          await recordEvent(c, { type: 'HANDOVER_DUPLICATE_BLOCKED', status: 'BLOCKED', method: lookup.method, staff, customer, units, reason: message, requestId, lookupEventId: lookup.id, scannedAt: iso(lookup.created_at), detail: { conflict: 'CONCURRENT', requested: ticketIds.length } });
          return { ok: false, code: 'ALREADY_HANDED_OVER', conflict: 'CONCURRENT', message, tickets: units.map((u) => u.ticketReference), overview: await overview() };
        }
        throw error;
      }
    }
    requireValue(handover, 'Could not create a handover reference. Try again.', 503);
    // The customer's status after this handover (same transaction, so it includes it): partial or complete.
    const after = await overview();
    await recordEvent(c, {
      type: 'HANDOVER_SUCCESS', status: 'SUCCESS', method: lookup.method, staff, customer, units, requestId,
      lookupEventId: lookup.id, scannedAt: iso(lookup.created_at), handoverId: handover!.id, handoverReference: handover!.reference,
      detail: { verification: verification.kind, verificationReference: verification.reference, ...collectionDetail(allUnitsOf(after)) },
    });
    await audit(c, staff.id, 'handover.complete', handover!.id, { reference: handover!.reference, customerId: customer!.id, tickets: units.map((u) => u.ticketReference) });
    return { ok: true, replayed: false, handover: await receiptFor(c, handover!.id), overview: after };
  });
}

async function replayIfDone(c: Client, staff: User, requestId: string, digest: string): Promise<HandoverResult | null> {
  const done = (await c.query<{ id: string; staff_id: string; request_digest: string; customer_id: string; lookup_event_id: string | null; method: LookupMethod }>(
    'SELECT id, staff_id, request_digest, customer_id, lookup_event_id, method FROM physical_handovers WHERE request_id=$1', [requestId])).rows[0];
  if (!done) return null;
  if (done.staff_id !== staff.id || done.request_digest !== digest) {
    throw new AppError(409, 'This request id was already used for a different handover. Start the handover again.', 'IDEMPOTENCY_KEY_REUSED');
  }
  const customer = (await loadCustomer(c, done.customer_id))!;
  const handover = await receiptFor(c, done.id);
  const lookup = { id: done.lookup_event_id ?? done.id, created_at: new Date(handover.createdAt) };
  return { ok: true, replayed: true, handover, overview: await overviewFor(c, customer, lookup, done.method, null) };
}

/** Best-effort HANDOVER_FAILED log row for a handover that failed before it could be recorded. */
export async function recordHandoverFailure(staff: User, input: { requestId?: unknown; lookupId?: unknown }, reason: string) {
  try {
    const requestId = typeof input.requestId === 'string' && UUID.test(input.requestId) ? input.requestId : null;
    const lookupId = typeof input.lookupId === 'string' && UUID.test(input.lookupId) ? input.lookupId : null;
    const lookup = lookupId ? (await query<{ customer_id: string | null; method: LookupMethod; created_at: Date }>('SELECT customer_id, method, created_at FROM scan_handover_events WHERE id=$1', [lookupId]))[0] : undefined;
    const customer = lookup?.customer_id ? (await query<{ id: string; name: string; contact: string }>('SELECT id, name, contact FROM users WHERE id=$1', [lookup.customer_id]))[0] : undefined;
    await recordEvent({ query: async (sql, values) => ({ rows: await query(sql, values) }) } as Db, {
      type: 'HANDOVER_FAILED', status: 'FAILED', method: lookup?.method ?? null, staff,
      customer: customer ? { id: customer.id, name: customer.name, email: emailOf(customer.contact) } : null,
      reason: reason.slice(0, 500), requestId, lookupEventId: lookupId, scannedAt: lookup ? iso(lookup.created_at) : null,
    });
  } catch (error) {
    console.error('[handover] could not record failure', error instanceof Error ? error.message : 'error');
  }
}

let unitsInFlight: Promise<(UnitRow & { unit: HandoverUnit })[]> | null = null;

/**
 * Every purchased ticket classified: the source of the "awaiting collection" counts.
 * Concurrent callers in one server instance share a single in-flight read (Scanner Management,
 * the log summary and the report all poll it); nothing is cached once it settles, so every
 * call that starts afterwards reads the database again.
 */
export function allUnits(): Promise<(UnitRow & { unit: HandoverUnit })[]> {
  if (!unitsInFlight) {
    unitsInFlight = loadUnits({ query: async (sql, values) => ({ rows: await query(sql, values) }) } as Db, {})
      .then((rows) => rows.map((r) => ({ ...r, unit: toUnit(r) })))
      .finally(() => { unitsInFlight = null; });
  }
  return unitsInFlight;
}

/** Active scanner staff accounts (scanner or supervisor role with a password). */
export async function activeScannerStaff() {
  const row = (await query<{ n: number }>("SELECT count(*)::int n FROM users WHERE role IN ('scanner','supervisor') AND password_hash IS NOT NULL"))[0];
  return Number(row?.n ?? 0);
}

