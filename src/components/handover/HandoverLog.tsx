'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import type { LogRow, PrintReport } from '@/lib/handover-log';
import { EVENT_LABEL, STATUS_BADGE, api, ist, zoneName } from './format';
import HandoverPrint from './HandoverPrint';
import { useLiveData } from './use-live-data';

type Page = { rows: LogRow[]; total: number; page: number; pageSize: number; pages: number };
type Summary = Record<string, number | boolean>;
const EMPTY: Record<string, string> = {
  q: '', category: '', customer: '', email: '', booking: '', ticket: '', handover: '', programme: '', season: '', ticketType: '', zone: '',
  method: '', status: '', staff: '', quantityMin: '', quantityMax: '', scanFrom: '', scanTo: '', handoverFrom: '', handoverTo: '', reason: '',
};
const COLUMNS: { key: string; label: string; sort?: string }[] = [
  { key: 'time', label: 'Time (IST)', sort: 'time' }, { key: 'type', label: 'Event', sort: 'type' }, { key: 'customer', label: 'Customer', sort: 'customer' },
  { key: 'email', label: 'Email', sort: 'email' }, { key: 'booking', label: 'Booking ref.' }, { key: 'kind', label: 'Ticket type' },
  { key: 'product', label: 'Programme / Season' }, { key: 'zone', label: 'Zone' }, { key: 'quantity', label: 'Qty', sort: 'quantity' },
  { key: 'method', label: 'Method' }, { key: 'scan', label: 'Scan time' }, { key: 'handover', label: 'Handover time' },
  { key: 'collection', label: 'Collection status' },
  { key: 'staff', label: 'Scanner', sort: 'staff' }, { key: 'status', label: 'Status', sort: 'status' }, { key: 'ref', label: 'Handover ref.', sort: 'reference' },
];

/**
 * The central scan & handover log with summary cards, filters on every field, server-side sorting
 * and paging, manual and periodic refresh. Used by the scanner's Handover Dashboard and by the
 * admin "Scan & Handover Logs" (which adds CSV export). Both can print every record matching the
 * filters (Print Logs → the browser's print dialog, or Save as PDF).
 */
export default function HandoverLog({ mode, initialHandover = '', refreshSeconds = 30 }: { mode: 'scanner' | 'admin'; initialHandover?: string; refreshSeconds?: number }) {
  const [draft, setDraft] = useState<Record<string, string>>({ ...EMPTY, handover: initialHandover });
  const [filters, setFilters] = useState<Record<string, string>>({ ...EMPTY, handover: initialHandover });
  const [mine, setMine] = useState(false);
  const [sort, setSort] = useState({ by: 'time', dir: 'desc' as 'asc' | 'desc' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [error, setError] = useState('');
  const [auto, setAuto] = useState(true);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [printing, setPrinting] = useState<PrintReport | null>(null);
  const [printBusy, setPrintBusy] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (initialHandover) { setDraft((d) => ({ ...d, handover: initialHandover })); setFilters((f) => ({ ...f, handover: initialHandover })); setPage(1); }
  }, [initialHandover]);

  const queryString = useCallback(() => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v.trim()) p.set(k, v.trim());
    if (mine) p.set('mine', '1');
    p.set('sort', sort.by); p.set('dir', sort.dir); p.set('page', String(page)); p.set('pageSize', String(pageSize));
    return p;
  }, [filters, mine, sort, page, pageSize]);

  // The records and the summary cards load independently: one failing never blanks the other,
  // and each keeps its last good values, marked as not current, until it loads again.
  const list = useLiveData<Page>(`/api/handover/events?${queryString()}`, { intervalMs: refreshSeconds * 1000, auto });
  const sum = useLiveData<Summary>(`/api/handover/summary${mine ? '?mine=1' : ''}`, { intervalMs: refreshSeconds * 1000, auto });
  const data = list.data;
  const summary = sum.data;
  const loading = list.loading || sum.loading;
  const updated = list.loadedAt ?? '';
  const load = () => { list.refresh(); sum.refresh(); };

  const apply = (e?: React.FormEvent) => { e?.preventDefault(); setFilters(draft); setPage(1); };
  const clear = () => { setDraft(EMPTY); setFilters(EMPTY); setMine(false); setPage(1); };
  const sortBy = (key: string) => setSort((s) => ({ by: key, dir: s.by === key && s.dir === 'desc' ? 'asc' : 'desc' }));
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setDraft((d) => ({ ...d, [k]: e.target.value }));
  const toggleRow = (id: string) => setOpen((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const exportUrl = (level: 'events' | 'items') => { const p = queryString(); p.delete('page'); p.delete('pageSize'); p.set('level', level); return `/api/admin/handover-logs/export?${p}`; };
  const active = Object.values(filters).filter((v) => v.trim()).length + (mine ? 1 : 0);
  // Every record matching the applied filters (all pages), from the server; the page on screen is not used.
  const printLogs = async () => {
    setPrintBusy(true);
    const p = queryString(); p.delete('page'); p.delete('pageSize');
    const res = await api<PrintReport>(`/api/handover/print?${p}`, { timeoutMs: 60000 });
    setPrintBusy(false);
    if (res.ok) { setError(''); setPrinting(res.body); }
    else setError('network' in res && res.network ? 'Connection interrupted. The report could not be prepared; please try again.' : res.body.error || 'The report could not be prepared.');
  };
  const donePrinting = useCallback(() => setPrinting(null), []);

  const cards = summary ? [
    ['Total QR scans', summary.qrScans], ['Successful lookups', summary.successfulLookups], ['Email lookups', summary.emailLookups],
    ['Handover transactions', summary.handoverTransactions], ['Daily tickets handed over', summary.dailyHandedOver],
    ['Season passes handed over', summary.seasonHandedOver], ['Total tickets handed over', summary.ticketsHandedOver],
    ['Tickets remaining (all customers)', summary.ticketsRemaining], ['QR scanned again (not collected)', summary.repeatLookups],
    ['Scans of already handed-over tickets', summary.repeatScans], ['Partial handovers', summary.partialHandovers], ['Complete handovers', summary.completeHandovers],
    ['Duplicates blocked', summary.duplicatesBlocked], ['Concurrent conflicts', summary.concurrentConflicts],
    ['Failed scans', summary.failedScans], ['Failed handovers', summary.failedHandovers],
  ] as [string, number][] : [];

  return (
    <section className="stack ho-log" aria-label={mode === 'admin' ? 'Scan and handover logs' : 'Handover dashboard'}>
      {cards.length > 0 && (
        <>
          {summary?.mine ? <p className="muted ho-small">Activity counts show your own work; &quot;remaining&quot; is for all customers.</p> : null}
          <ul className={`ho-cards${sum.stale ? ' ho-cards--stale' : ''}`} aria-label={sum.stale ? 'Summary (not current)' : 'Summary'}>
            {cards.map(([label, value]) => <li key={label} className="ho-card"><strong>{Number(value).toLocaleString('en-IN')}</strong><span>{label}</span></li>)}
          </ul>
          {sum.stale && <p className="ho-stale-note" role="status" data-testid="summary-stale">Summary not current: the latest refresh failed ({sum.error}). Counts as of {ist(sum.loadedAt, true)} IST. <button type="button" className="btn btn--ghost btn--sm" onClick={sum.refresh} disabled={sum.loading}>Retry</button></p>}
        </>
      )}
      {!summary && sum.error && <p className="ho-alert ho-alert--warn" role="status" data-testid="summary-stale">Summary cards could not be loaded ({sum.error}). The records below are unaffected. <button type="button" className="btn btn--ghost btn--sm" onClick={sum.refresh} disabled={sum.loading}>Retry</button></p>}

      <form className="card stack stack--sm" onSubmit={apply} aria-label="Filters">
        <div className="ho-row">
          <label className="field ho-grow">
            <span>Search customer, email, booking, ticket, programme, staff or reference</span>
            <input type="search" value={draft.q} onChange={set('q')} placeholder="Search" />
          </label>
          <label className="field">
            <span>Show</span>
            <select value={draft.category} onChange={set('category')}>
              <option value="">All activity</option><option value="HANDOVER">Handovers</option><option value="LOOKUP">Scans and lookups</option>
              <option value="DUPLICATE">Duplicates</option><option value="FAILED">Failed or blocked</option><option value="SETTINGS">Settings changes</option>
            </select>
          </label>
        </div>
        <details>
          <summary>More filters{active ? ` (${active} active)` : ''}</summary>
          <div className="ho-filters">
            {([['customer', 'Customer name'], ['email', 'Email'], ['booking', 'Booking reference'], ['ticket', 'Ticket reference'], ['handover', 'Handover reference'],
              ['programme', 'Programme'], ['season', 'Season pass'], ['staff', 'Scanner name'], ['reason', 'Remarks / reason']] as const).map(([k, label]) => (
              <label key={k} className="field"><span>{label}</span><input value={draft[k]} onChange={set(k)} /></label>
            ))}
            <label className="field"><span>Ticket type</span><select value={draft.ticketType} onChange={set('ticketType')}><option value="">Any</option><option value="DAILY">Daily</option><option value="SEASON">Season pass</option></select></label>
            <label className="field"><span>Zone</span><select value={draft.zone} onChange={set('zone')}><option value="">Any</option><option value="Premier">Front Block</option><option value="Superior">Second Block</option><option value="Balcony">First Floor</option></select></label>
            <label className="field"><span>Method</span><select value={draft.method} onChange={set('method')}><option value="">Any</option><option value="QR">QR code</option><option value="EMAIL">Email</option><option value="ADMIN">Admin</option></select></label>
            <label className="field"><span>Status</span><select value={draft.status} onChange={set('status')}><option value="">Any</option><option value="SUCCESS">Success</option><option value="BLOCKED">Blocked</option><option value="FAILED">Failed</option><option value="INFO">Info</option></select></label>
            <label className="field"><span>Quantity from</span><input type="number" min={0} value={draft.quantityMin} onChange={set('quantityMin')} /></label>
            <label className="field"><span>Quantity to</span><input type="number" min={0} value={draft.quantityMax} onChange={set('quantityMax')} /></label>
            <label className="field"><span>Scanned from (IST date)</span><input type="date" value={draft.scanFrom} onChange={set('scanFrom')} /></label>
            <label className="field"><span>Scanned to</span><input type="date" value={draft.scanTo} onChange={set('scanTo')} /></label>
            <label className="field"><span>Handed over from (IST date)</span><input type="date" value={draft.handoverFrom} onChange={set('handoverFrom')} /></label>
            <label className="field"><span>Handed over to</span><input type="date" value={draft.handoverTo} onChange={set('handoverTo')} /></label>
          </div>
        </details>
        <div className="ho-row">
          <label className="field--check"><input type="checkbox" checked={mine} onChange={(e) => { setMine(e.target.checked); setPage(1); }} /> My Handovers</label>
          <button type="submit" className="btn btn--primary btn--sm">Apply filters</button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={clear}>Clear</button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => { void load(); }} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button>
          <label className="field--check"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Auto-refresh every {refreshSeconds}s</label>
          <button type="button" className="btn btn--ghost btn--sm ho-print-btn" onClick={() => { void printLogs(); }} disabled={printBusy}
            title="Print every record matching the filters (or save as PDF)">
            <span aria-hidden="true">🖨 </span>{printBusy ? 'Preparing report…' : 'Print Logs'}
          </button>
          {mode === 'admin' && (
            <>
              <a className="btn btn--ghost btn--sm" href={exportUrl('events')} download>Export CSV (one row per event)</a>
              <a className="btn btn--ghost btn--sm" href={exportUrl('items')} download>Export CSV (one row per ticket)</a>
            </>
          )}
        </div>
        <p className="muted ho-small" aria-live="polite">{data ? `${data.total.toLocaleString('en-IN')} records` : ''}{updated ? ` · updated ${ist(updated, true)}` : ''}</p>
      </form>

      {error && <div className="ho-alert ho-alert--bad" role="alert"><p><span aria-hidden="true">✕ </span>{error}</p></div>}
      {list.error && (
        <div className={`ho-alert ${data ? 'ho-alert--warn' : 'ho-alert--bad'}`} role="alert" data-testid="log-stale">
          <p>{data ? <><strong>Not current.</strong> The records could not be refreshed ({list.error}). Showing the records loaded at {ist(list.loadedAt, true)} IST.</> : <>The log could not be loaded: {list.error}</>}</p>
          <button type="button" className="btn btn--ghost btn--sm" onClick={list.refresh} disabled={list.loading}>{list.loading ? 'Retrying…' : 'Retry now'}</button>
        </div>
      )}
      {printing && <HandoverPrint report={printing} source={mode === 'admin' ? 'Admin · Scan & Handover Logs' : 'Staff · Handover Dashboard'} onDone={donePrinting} />}

      <div className="ho-table-wrap">
        <table className="ho-table">
          <thead>
            <tr>
              <th scope="col"><span className="sr-only">Details</span></th>
              {COLUMNS.map((c) => (
                <th key={c.key} scope="col" aria-sort={c.sort && sort.by === c.sort ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  {c.sort ? <button type="button" className="ho-sort" onClick={() => sortBy(c.sort!)}>{c.label}{sort.by === c.sort ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}</button> : c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data?.rows.length === 0 && <tr><td colSpan={COLUMNS.length + 1} className="muted">No records match these filters.</td></tr>}
            {data?.rows.map((r) => {
              const badge = STATUS_BADGE[r.status] ?? STATUS_BADGE.INFO;
              const product = [...r.programmes, ...r.seasons, ...(r.targetLabel ? [r.targetLabel] : [])].join('; ');
              const expanded = open.has(r.id);
              return (
                <Fragment key={r.id}>
                  <tr className={expanded ? 'ho-tr--open' : undefined}>
                    <td data-label="">
                      <button type="button" className="btn btn--ghost btn--sm" aria-expanded={expanded} onClick={() => toggleRow(r.id)} aria-label={`Details of ${EVENT_LABEL[r.eventType] ?? r.eventType} at ${ist(r.createdAt)}`}>{expanded ? '−' : '+'}</button>
                    </td>
                    <td data-label="Time (IST)">{ist(r.createdAt, true)}</td>
                    <td data-label="Event">{r.outcome || EVENT_LABEL[r.eventType] || r.eventType}</td>
                    <td data-label="Customer">{r.customerName ?? '—'}</td>
                    <td data-label="Email" className="ho-break">{r.customerEmail ?? '—'}</td>
                    <td data-label="Booking ref." className="ho-mono">{r.bookingReferences.join(', ') || '—'}</td>
                    <td data-label="Ticket type">{r.ticketTypes.map((t) => (t === 'SEASON' ? 'Season' : 'Daily')).join(', ') || '—'}</td>
                    <td data-label="Programme / Season">{product || '—'}</td>
                    <td data-label="Zone">{r.zones.map(zoneName).join(', ') || '—'}</td>
                    <td data-label="Qty">{r.quantity || '—'}</td>
                    <td data-label="Method">{r.method === 'QR' ? 'QR code' : r.method === 'EMAIL' ? 'Email' : r.method === 'ADMIN' ? 'Admin' : '—'}</td>
                    <td data-label="Scan time">{ist(r.scanTime)}</td>
                    <td data-label="Handover time">{ist(r.handoverTime)}</td>
                    <td data-label="Collection status">{r.collection ? `${r.collection.handedOver} of ${r.collection.eligible} handed over · ${r.collection.remaining} remaining` : '—'}</td>
                    <td data-label="Scanner">{r.staffName ?? '—'}</td>
                    <td data-label="Status"><span className={`ho-badge ho-badge--${badge.tone}`}><span aria-hidden="true">{badge.icon} </span>{badge.label}</span></td>
                    <td data-label="Handover ref." className="ho-mono">{r.handoverReference ?? '—'}</td>
                  </tr>
                  {expanded && (
                    <tr className="ho-tr--details">
                      <td colSpan={COLUMNS.length + 1}>
                        <dl className="ho-dl ho-dl--compact">
                          {r.reason && <div><dt>Remarks</dt><dd>{r.reason}</dd></div>}
                          {r.setting && <div><dt>Setting</dt><dd>{r.targetLabel ?? r.setting}: {r.previousValue === null ? '—' : r.previousValue ? 'on' : 'off'} → {r.newValue ? 'on' : 'off'}</dd></div>}
                          {r.ticketReferences.length > 0 && r.items.length === 0 && <div><dt>Tickets</dt><dd className="ho-mono">{r.ticketReferences.join(', ')}</dd></div>}
                          <div><dt>Scanner</dt><dd>{r.staffName ?? '—'} {r.staffRole ? `(${r.staffRole})` : ''}</dd></div>
                          <div><dt>Event id</dt><dd className="ho-mono">{r.id}</dd></div>
                        </dl>
                        {r.items.length > 0 && (
                          <table className="ho-subtable">
                            <caption className="sr-only">Tickets handed over in {r.handoverReference}</caption>
                            <thead><tr><th scope="col">Ticket</th><th scope="col">Booking</th><th scope="col">Type</th><th scope="col">Programme / Season</th><th scope="col">Starts</th><th scope="col">Zone</th></tr></thead>
                            <tbody>
                              {r.items.map((i) => (
                                <tr key={i.ticketReference}>
                                  <td data-label="Ticket" className="ho-mono">{i.ticketReference}</td><td data-label="Booking" className="ho-mono">{i.bookingReference}</td>
                                  <td data-label="Type">{i.kind === 'SEASON' ? 'Season pass' : 'Daily'}</td><td data-label="Programme / Season">{i.programme}</td>
                                  <td data-label="Starts">{ist(i.startsAt)}</td><td data-label="Zone">{zoneName(i.zone)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {data && data.pages > 1 && (
        <nav className="ho-row ho-pager" aria-label="Pages">
          <button type="button" className="btn btn--ghost btn--sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
          <span>Page {data.page} of {data.pages}</span>
          <button type="button" className="btn btn--ghost btn--sm" disabled={page >= data.pages} onClick={() => setPage((p) => p + 1)}>Next</button>
          <label className="field--check">Rows per page{' '}
            <select value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}>
              {[25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        </nav>
      )}
    </section>
  );
}
