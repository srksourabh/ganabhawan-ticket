'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { CustomerOverview, HandoverReceipt, HandoverUnit, LookupResult } from '@/lib/handover';
import QrScanner from './QrScanner';
import { CONNECTION_INTERRUPTED_TEXT, api, ist, plural, zoneName } from './format';

type Verification = { kind: 'BOOKING_REFERENCE'; reference: string } | { kind: 'CONFIRMATION_SHOWN' };
type Pending = { requestId: string; lookupId: string; ticketIds: string[]; verification?: Verification };
type Phase = 'search' | 'looking' | 'overview' | 'submitting' | 'interrupted' | 'success';
type Notice = { tone: 'err' | 'warn' | 'ok'; title?: string; text: string } | null;

const BOOKING_REF = /^GF-[0-9A-F]{8}$/;

/**
 * Scan & Handover: identify the customer (QR or exact email), show every ticket they bought,
 * let staff select what is physically handed over, confirm, and record it. The server decides
 * eligibility and duplicates; this screen only shows what it returns.
 */
export default function ScanHandover({ enabled, onDisabled, onOpenDashboard }: {
  enabled: boolean;
  onDisabled: () => void;
  onOpenDashboard: (handoverReference?: string) => void;
}) {
  const [phase, setPhase] = useState<Phase>('search');
  const [notice, setNotice] = useState<Notice>(null);
  const [overview, setOverview] = useState<CustomerOverview | null>(null);
  const [alreadyScanned, setAlreadyScanned] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [email, setEmail] = useState('');
  const [bookingRef, setBookingRef] = useState('');
  const [needsRef, setNeedsRef] = useState(false);
  const [verifyKind, setVerifyKind] = useState<'' | 'BOOKING_REFERENCE' | 'CONFIRMATION_SHOWN'>('');
  const [verifyRef, setVerifyRef] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [receipt, setReceipt] = useState<HandoverReceipt | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  /** The last confirmation sent; kept until its outcome is known, so a retry reuses its request id. */
  const [pending, setPending] = useState<Pending | null>(null);
  const busy = useRef(false);
  const router = useRouter();
  const headingRef = useRef<HTMLHeadingElement>(null);

  const units = useMemo(() => (overview ? [...overview.daily, ...overview.season].flatMap((g) => g.units) : []), [overview]);
  const availableIds = useMemo(() => units.filter((u) => u.status === 'AVAILABLE').map((u) => u.ticketId), [units]);
  const picked = units.filter((u) => selected.has(u.ticketId));
  const pickedDaily = picked.filter((u) => u.kind === 'DAILY').length;
  const pickedSeason = picked.length - pickedDaily;
  const emailMethod = overview?.method === 'EMAIL';
  const verification: Verification | undefined = !emailMethod ? undefined
    : verifyKind === 'BOOKING_REFERENCE' ? { kind: 'BOOKING_REFERENCE', reference: verifyRef.trim().toUpperCase() }
      : verifyKind === 'CONFIRMATION_SHOWN' ? { kind: 'CONFIRMATION_SHOWN' } : undefined;
  const verified = !emailMethod || verifyKind === 'CONFIRMATION_SHOWN' || (verifyKind === 'BOOKING_REFERENCE' && BOOKING_REF.test(verifyRef.trim().toUpperCase()));

  useEffect(() => { if (phase === 'overview' || phase === 'success') headingRef.current?.focus(); }, [phase]);

  function reset() {
    setPhase('search'); setNotice(null); setOverview(null); setAlreadyScanned(false); setSelected(new Set());
    setEmail(''); setBookingRef(''); setNeedsRef(false); setVerifyKind(''); setVerifyRef(''); setReceipt(null); setShowDetails(false);
    setPending(null);
  }

  function showOverview(next: CustomerOverview, scannedDuplicate = false) {
    setOverview(next);
    setAlreadyScanned(scannedDuplicate);
    // Keep only selections that are still available.
    const still = new Set([...next.daily, ...next.season].flatMap((g) => g.units).filter((u) => u.status === 'AVAILABLE').map((u) => u.ticketId));
    setSelected((prev) => new Set([...prev].filter((id) => still.has(id))));
    setPhase('overview');
  }

  function refused(status: number, body: { error?: string; code?: string }) {
    if (status === 423 || body.code === 'HANDOVER_DISABLED') { onDisabled(); setPhase('search'); return; }
    if (status === 401) { router.replace('/gate/login'); return; }
    setNotice({ tone: 'err', text: body.error || 'The request was refused. Please try again.' });
  }

  async function lookup(payload: Record<string, unknown>) {
    if (busy.current || !enabled) return;
    busy.current = true;
    setNotice(null);
    setPhase('looking');
    const res = await api<LookupResult>('/api/handover/lookup', { method: 'POST', body: JSON.stringify({ ...payload, requestId: crypto.randomUUID() }) });
    busy.current = false;
    if (!res.ok) {
      setPhase(overview ? 'overview' : 'search');
      if ('network' in res && res.network) { setNotice({ tone: 'err', text: 'Connection interrupted. The lookup did not complete. Please try again.' }); return; }
      refused(res.status, res.body);
      return;
    }
    const r = res.body;
    if (!r.found) {
      setPhase('search');
      if (r.code === 'EMAIL_AMBIGUOUS') setNeedsRef(true);
      setNotice({ tone: r.code === 'EMAIL_AMBIGUOUS' ? 'warn' : 'err', title: r.code.startsWith('QR') ? 'QR code not recognised' : undefined, text: r.message });
      return;
    }
    setSelected(new Set());
    setVerifyKind(''); setVerifyRef('');
    showOverview(r.overview, r.alreadyScanned);
  }

  async function refresh() {
    if (!overview) return;
    const res = await api<{ overview: CustomerOverview }>(`/api/handover/customer?lookupId=${encodeURIComponent(overview.lookupId)}`);
    if (res.ok) { setPending(null); setNotice({ tone: 'ok', text: 'Customer details refreshed.' }); showOverview(res.body.overview, alreadyScanned); return; }
    if ('network' in res && res.network) { setNotice({ tone: 'err', text: 'Still offline. Check the connection and try again.' }); return; }
    if (res.body.code === 'LOOKUP_EXPIRED') { setNotice({ tone: 'warn', text: res.body.error ?? 'Scan the customer again.' }); return; }
    refused(res.status, res.body);
  }

  async function submit(p: Pending) {
    if (busy.current) return;
    busy.current = true;
    setPending(p);
    setConfirming(false);
    setNotice(null);
    setPhase('submitting');
    const res = await api<{ ok: true; replayed: boolean; handover: HandoverReceipt; overview: CustomerOverview }>(
      '/api/handover/confirm', { method: 'POST', body: JSON.stringify(p), timeoutMs: 25000 });
    busy.current = false;
    if (res.ok) {
      setPending(null);
      setReceipt(res.body.handover);
      setOverview(res.body.overview);
      setSelected(new Set());
      setPhase('success');
      return;
    }
    // No answer, or the server could not confirm the outcome (database unreachable or lost during
    // saving): the status is unknown — never shown as "not handed over". Retry resends the same request id.
    if (('network' in res && res.network) || res.status >= 500) { setPhase('interrupted'); return; }
    const body = res.body as { error?: string; message?: string; code?: string; overview?: CustomerOverview };
    setPending(null);
    if (body.overview) {
      showOverview(body.overview, alreadyScanned);
      setNotice({ tone: 'err', title: body.code === 'ALREADY_HANDED_OVER' ? 'Already handed over' : 'Not handed over',
        text: `${body.message ?? body.error} Nothing was recorded. The list below has been refreshed.` });
      return;
    }
    setPhase('overview');
    refused(res.status, { error: body.error, code: body.code });
  }

  function toggle(u: HandoverUnit) {
    if (u.status !== 'AVAILABLE') return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(u.ticketId)) next.delete(u.ticketId); else next.add(u.ticketId);
      return next;
    });
  }

  if (!enabled) return null;

  // ---------------------------------------------------------------- success
  if (phase === 'success' && receipt) {
    return (
      <section className="ho-success" aria-labelledby="ho-success-title">
        <span className="ho-success__icon" aria-hidden="true">✓</span>
        <h2 id="ho-success-title" ref={headingRef} tabIndex={-1}>Physical Tickets Handed Over Successfully</h2>
        <dl className="ho-dl">
          <div><dt>Handover reference</dt><dd className="ho-mono">{receipt.reference}</dd></div>
          <div><dt>Customer</dt><dd>{receipt.customer.name}<br /><span className="muted">{receipt.customer.email}</span></dd></div>
          <div><dt>Tickets handed over</dt><dd>{plural(receipt.total, 'ticket')}{' '}({receipt.daily} daily, {plural(receipt.season, 'season pass', 'season passes')})</dd></div>
          <div><dt>Handed over by</dt><dd>{receipt.staffName}</dd></div>
          <div><dt>Time (IST)</dt><dd>{ist(receipt.createdAt, true)}</dd></div>
          {overview && <div><dt>Still to collect</dt><dd>{overview.totals.remaining === 0 ? 'Nothing: all eligible tickets collected' : plural(overview.totals.remaining, 'ticket')}</dd></div>}
        </dl>
        {showDetails && (
          <ul className="ho-items" aria-label="Tickets in this handover">
            {receipt.items.map((i) => (
              <li key={i.ticketReference}>
                <span className="ho-mono">{i.ticketReference}</span> · {i.kind === 'SEASON' ? 'Season pass' : 'Daily'} · {i.programme}
                {i.startsAt ? ` · ${ist(i.startsAt)}` : ''} · {zoneName(i.zone)}
              </li>
            ))}
          </ul>
        )}
        <div className="ho-actions">
          <button type="button" className="btn btn--primary" onClick={reset}>Scan Next Customer</button>
          <button type="button" className="btn btn--ghost" aria-expanded={showDetails} onClick={() => setShowDetails((v) => !v)}>
            {showDetails ? 'Hide Handover Details' : 'View Handover Details'}
          </button>
          <button type="button" className="btn btn--ghost" onClick={() => onOpenDashboard(receipt.reference)}>View Handover Dashboard</button>
        </div>
      </section>
    );
  }

  // ---------------------------------------------------------------- interrupted
  if (phase === 'interrupted' && pending) {
    const p = pending;
    return (
      <section className="ho-interrupted" role="alert" aria-live="assertive">
        <h2>Handover status unknown</h2>
        <p>{CONNECTION_INTERRUPTED_TEXT}</p>
        <p className="muted">Retrying is safe: the same request is sent again and can never record the tickets twice.</p>
        <div className="ho-actions">
          <button type="button" className="btn btn--primary" onClick={() => { void submit(p); }}>Retry Handover</button>
          <button type="button" className="btn btn--ghost" onClick={() => { void refresh(); }}>Check customer status</button>
          <button type="button" className="btn btn--ghost" onClick={() => onOpenDashboard()}>Open Handover Dashboard</button>
        </div>
      </section>
    );
  }

  // ---------------------------------------------------------------- search
  if (phase === 'search' || phase === 'looking' || !overview) {
    return (
      <section className="stack" aria-label="Find the customer">
        {notice && <NoticeBanner notice={notice} />}
        <QrScanner disabled={phase === 'looking'} onScan={(token) => { void lookup({ method: 'QR', token }); }} />
        <form
          className="card stack stack--sm"
          onSubmit={(e) => { e.preventDefault(); if (email.trim()) void lookup({ method: 'EMAIL', email, bookingReference: bookingRef.trim() || undefined }); }}
        >
          <h2 className="ho-h3">Search by Customer Email</h2>
          <label className="field">
            <span>Customer email (exact)</span>
            <input type="email" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false} value={email}
              onChange={(e) => { setEmail(e.target.value); setNeedsRef(false); }} placeholder="name@example.com" required />
          </label>
          {needsRef && (
            <label className="field">
              <span>Booking reference (required: more than one record uses this email)</span>
              <input value={bookingRef} onChange={(e) => setBookingRef(e.target.value.toUpperCase())} placeholder="GF-1A2B3C4D" autoCapitalize="characters" spellCheck={false} />
            </label>
          )}
          <button type="submit" className="btn btn--ghost btn--block" disabled={phase === 'looking' || !email.trim()}>
            {phase === 'looking' ? 'Searching…' : 'Search by Customer Email'}
          </button>
        </form>
        {phase === 'looking' && <p className="muted" role="status">Looking up the customer…</p>}
      </section>
    );
  }

  // ---------------------------------------------------------------- overview
  const o = overview;
  const scannedUnit = o.scanned ? units.find((u) => u.ticketReference === o.scanned!.ticketReference) : undefined;
  const allSelected = availableIds.length > 0 && availableIds.every((id) => selected.has(id));
  return (
    <section className="stack ho-overview" aria-labelledby="ho-customer">
      <div className="card ho-customer">
        <p className="eyebrow">{o.method === 'QR' ? 'Found by QR code' : 'Found by email'} · {ist(o.lookedUpAt)}</p>
        <h2 id="ho-customer" ref={headingRef} tabIndex={-1}>{o.customer.name}</h2>
        <p className="muted ho-break">{o.customer.email}</p>
        <ul className="ho-totals" aria-label="Ticket totals">
          <li><strong>{o.totals.eligible}</strong><span>Purchased (eligible)</span></li>
          <li><strong>{o.totals.handedOver}</strong><span>Handed over</span></li>
          <li><strong>{o.totals.remaining}</strong><span>Remaining</span></li>
        </ul>
        <p className="muted ho-small">{o.totals.dailyRemaining} daily and {plural(o.totals.seasonRemaining, 'season pass', 'season passes')} remaining
          {o.totals.ineligible > 0 ? ` · ${o.totals.ineligible} not eligible for collection` : ''}</p>
        <div className="ho-row">
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => { void refresh(); }}>Refresh</button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={reset}>Scan Next Customer</button>
        </div>
      </div>

      {notice && <NoticeBanner notice={notice} />}
      {alreadyScanned && (
        <div className="ho-alert ho-alert--warn" role="alert">
          <strong><span aria-hidden="true">⚠ </span>Already Scanned</strong>
          <p>
            Ticket {o.scanned?.ticketReference} was already handed over
            {scannedUnit?.handover ? ` on ${ist(scannedUnit.handover.at)} by ${scannedUnit.handover.staffName} (${scannedUnit.handover.reference})` : ''}.
            {o.totals.remaining > 0 ? ` The customer still has ${plural(o.totals.remaining, 'ticket')} to collect, listed below.` : ''}
          </p>
        </div>
      )}
      {o.state === 'ALL_COLLECTED' && (
        <div className="ho-alert ho-alert--ok" role="status">
          <strong><span aria-hidden="true">✓ </span>All Physical Tickets Already Handed Over</strong>
          <p>This customer has no eligible tickets left to collect.</p>
        </div>
      )}
      {o.state === 'NOTHING_ELIGIBLE' && (
        <div className="ho-alert ho-alert--bad" role="alert">
          <strong><span aria-hidden="true">✕ </span>No tickets eligible for physical collection</strong>
          <p>None of this customer&apos;s tickets can be handed over. The reason is shown with each ticket. Refer the customer to the administrator.</p>
        </div>
      )}
      {(o.history.previousLookup || o.history.handovers.length > 0) && (
        <details className="card ho-history">
          <summary>Earlier activity for this customer</summary>
          {o.history.previousLookup && <p className="ho-small">Last looked up {ist(o.history.previousLookup.at)} by {o.history.previousLookup.staffName} ({o.history.previousLookup.method === 'QR' ? 'QR' : 'email'}).</p>}
          <ul className="ho-small">
            {o.history.handovers.map((h) => (
              <li key={h.reference}><span className="ho-mono">{h.reference}</span> · {ist(h.at)} · {h.staffName} · {plural(h.total, 'ticket')}</li>
            ))}
          </ul>
        </details>
      )}

      {o.daily.length > 0 && (
        <section aria-labelledby="ho-daily" className="stack stack--sm">
          <h3 id="ho-daily" className="ho-h3">Daily programme tickets</h3>
          {o.daily.map((g) => (
            <article key={g.key} className="card ho-group">
              <header>
                <h4>{g.title}</h4>
                <p className="muted ho-small">{ist(g.startsAt)} · {zoneName(g.zone)} · Booking <span className="ho-mono">{g.bookingReference}</span></p>
                <p className="ho-small">Purchased {g.purchased} · Handed over {g.handedOver} · Remaining {g.remaining}</p>
              </header>
              <UnitList units={g.units} selected={selected} onToggle={toggle} />
            </article>
          ))}
        </section>
      )}
      {o.season.length > 0 && (
        <section aria-labelledby="ho-season" className="stack stack--sm">
          <h3 id="ho-season" className="ho-h3">All Together season passes</h3>
          <p className="muted ho-small">One physical pass per season ticket, valid for every programme listed.</p>
          {o.season.map((g) => (
            <article key={g.key} className="card ho-group">
              <header>
                <h4>{g.name}</h4>
                <p className="muted ho-small">{zoneName(g.zone)} · Booking <span className="ho-mono">{g.bookingReference}</span></p>
                <p className="ho-small">Purchased {g.purchased} · Handed over {g.handedOver} · Remaining {g.remaining}</p>
                {g.programmes.length > 0 && (
                  <details className="ho-small"><summary>Covers {plural(g.programmes.length, 'programme')}</summary>
                    <ul>{g.programmes.map((p) => <li key={p.showId}>{p.title} · {ist(p.startsAt as unknown as string)}</li>)}</ul>
                  </details>
                )}
              </header>
              <UnitList units={g.units} selected={selected} onToggle={toggle} />
            </article>
          ))}
        </section>
      )}

      {availableIds.length > 0 && (
        <div className="ho-bar" role="region" aria-label="Selection">
          <p className="ho-bar__summary" aria-live="polite">
            {picked.length === 0 ? 'No tickets selected.' : `${plural(picked.length, 'ticket')} selected for physical handover.`}
          </p>
          {emailMethod && (
            <fieldset className="ho-verify">
              <legend>Check that this is the customer (email lookup)</legend>
              <label className="field--check"><input type="radio" name="verify" checked={verifyKind === 'BOOKING_REFERENCE'} onChange={() => setVerifyKind('BOOKING_REFERENCE')} /> Customer gave a booking reference</label>
              {verifyKind === 'BOOKING_REFERENCE' && (
                <input aria-label="Booking reference given by the customer" value={verifyRef} onChange={(e) => setVerifyRef(e.target.value.toUpperCase())} placeholder="GF-1A2B3C4D" spellCheck={false} />
              )}
              <label className="field--check"><input type="radio" name="verify" checked={verifyKind === 'CONFIRMATION_SHOWN'} onChange={() => setVerifyKind('CONFIRMATION_SHOWN')} /> Customer showed the booking confirmation</label>
            </fieldset>
          )}
          <div className="ho-row">
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setSelected(new Set(availableIds))} disabled={allSelected}>Select All</button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setSelected(new Set())} disabled={picked.length === 0}>Clear Selection</button>
          </div>
          <button type="button" className="btn btn--primary btn--block" disabled={picked.length === 0 || !verified || phase === 'submitting'} onClick={() => setConfirming(true)}>
            {phase === 'submitting' ? 'Recording handover…' : 'Handover Physically'}
          </button>
        </div>
      )}

      {confirming && (
        <ConfirmDialog
          count={picked.length} daily={pickedDaily} season={pickedSeason} customer={o.customer.name}
          onCancel={() => setConfirming(false)}
          onConfirm={() => { void submit({ requestId: crypto.randomUUID(), lookupId: o.lookupId, ticketIds: picked.map((u) => u.ticketId), verification }); }}
        />
      )}
    </section>
  );
}

function NoticeBanner({ notice }: { notice: NonNullable<Notice> }) {
  const icon = notice.tone === 'ok' ? '✓' : notice.tone === 'warn' ? '⚠' : '✕';
  return (
    <div className={`ho-alert ho-alert--${notice.tone === 'err' ? 'bad' : notice.tone}`} role={notice.tone === 'ok' ? 'status' : 'alert'}>
      {notice.title && <strong><span aria-hidden="true">{icon} </span>{notice.title}</strong>}
      <p>{!notice.title && <span aria-hidden="true">{icon} </span>}{notice.text}</p>
    </div>
  );
}

function UnitList({ units, selected, onToggle }: { units: HandoverUnit[]; selected: Set<string>; onToggle: (u: HandoverUnit) => void }) {
  return (
    <ul className="ho-units">
      {units.map((u) => {
        const on = selected.has(u.ticketId);
        if (u.status === 'AVAILABLE') {
          return (
            <li key={u.ticketId}>
              <label className={`ho-unit ho-unit--available${on ? ' ho-unit--selected' : ''}`}>
                <input type="checkbox" className="ho-unit__input" checked={on} onChange={() => onToggle(u)} />
                <span className="ho-unit__check" aria-hidden="true">{on ? '✓' : ''}</span>
                <span className="ho-unit__ref ho-mono">{u.ticketReference}</span>
                <span className="ho-badge ho-badge--info">{on ? 'Selected' : 'Ready to hand over'}</span>
              </label>
            </li>
          );
        }
        return (
          <li key={u.ticketId}>
            <div className={`ho-unit ${u.status === 'HANDED_OVER' ? 'ho-unit--done' : 'ho-unit--ineligible'}`}>
              <span className="ho-unit__check" aria-hidden="true">{u.status === 'HANDED_OVER' ? '✓' : '✕'}</span>
              <span className="ho-unit__ref ho-mono">{u.ticketReference}</span>
              {u.status === 'HANDED_OVER' ? (
                <span className="ho-badge ho-badge--ok">Handed over{u.handover ? ` · ${ist(u.handover.at)} · ${u.handover.staffName}` : ''}</span>
              ) : (
                <span className="ho-badge ho-badge--bad">Not eligible: {u.reason}</span>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function ConfirmDialog({ count, daily, season, customer, onCancel, onConfirm }: {
  count: number; daily: number; season: number; customer: string; onCancel: () => void; onConfirm: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmed = useRef(false);
  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancel]);
  return (
    <div className="ho-modal" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="ho-modal__box" role="dialog" aria-modal="true" aria-labelledby="ho-confirm-title" aria-describedby="ho-confirm-text">
        <h2 id="ho-confirm-title">Confirm physical handover</h2>
        <p id="ho-confirm-text">Confirm that you have physically handed over the selected tickets to the customer.</p>
        <p className="ho-small"><strong>{plural(count, 'ticket')}</strong> for {customer}: {daily} daily, {plural(season, 'season pass', 'season passes')}.</p>
        <div className="ho-actions">
          <button ref={cancelRef} type="button" className="btn btn--ghost" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn btn--primary" onClick={() => { if (confirmed.current) return; confirmed.current = true; onConfirm(); }}>Confirm Handover</button>
        </div>
      </div>
    </div>
  );
}
