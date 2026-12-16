'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import HandoverLog from '@/components/handover/HandoverLog';
import { api, ist } from '@/components/handover/format';
import { useLiveData } from '@/components/handover/use-live-data';
import type { CollectionRegister } from '@/lib/collection-register';
import CollectionRegisterPrint from './CollectionRegisterPrint';

type Bucket = { key: string; label: string; startsAt?: string | null; eligible: number; handedOver: number; remaining: number };
type Report = {
  byProgramme: Bucket[]; byZone: Bucket[]; byKind: Bucket[];
  byStaff: { staffId: string; staffName: string; transactions: number; tickets: number; daily: number; season: number; lastAt: string }[];
  outstanding: { customerId: string; name: string; email: string; remaining: number; daily: number; season: number; handedOver: number; bookings: string[] }[];
  outstandingCustomers: number;
};

/**
 * Scan & Handover Logs (admin): the same central log the scanners see, with CSV export, plus
 * collection by programme, zone, ticket type and staff, and customers still to collect.
 */
const REGISTER_EMPTY = { customer: '', from: '', to: '', programme: '', zone: '', type: '', status: '' };
type RegisterState = { phase: 'idle' | 'preparing' | 'empty' | 'failed'; message?: string };

export default function HandoverLogsPanel() {
  const [view, setView] = useState<'log' | 'report'>('log');
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  // The report loads on its own (independent of the activity log); a failed refresh keeps the last
  // report on screen, marked as not current. It is refreshed on request, not automatically.
  const live = useLiveData<Report>(view === 'report' ? `/api/admin/handover-logs/report?search=${encodeURIComponent(appliedSearch)}` : null, { auto: false, timeoutMs: 30000 });
  const report = live.data;
  const error = live.error && !report ? live.error : '';
  const loadReport = (q: string) => { if (q === appliedSearch) live.refresh(); else setAppliedSearch(q); };

  const [regFilters, setRegFilters] = useState(REGISTER_EMPTY);
  const [regInfo, setRegInfo] = useState('');
  const [regState, setRegState] = useState<RegisterState>({ phase: 'idle' });
  const [printing, setPrinting] = useState<(CollectionRegister & { generatedBy?: string }) | null>(null);
  const regBusy = useRef(false);
  useEffect(() => {
    if (view !== 'report') return;
    const controller = new AbortController();
    void api<{ collectionInfo: string }>('/api/admin/handover-logs/register?config=1', { signal: controller.signal })
      .then((r) => { if (r.ok) setRegInfo((v) => v || r.body.collectionInfo); });
    return () => controller.abort();
  }, [view]);
  const setReg = (k: keyof typeof REGISTER_EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setRegFilters((f) => ({ ...f, [k]: e.target.value }));
  /** A fresh snapshot of EVERY matching line from the server (never the page on screen). One at a time. */
  const printRegister = async () => {
    if (regBusy.current) return;
    regBusy.current = true;
    setRegState({ phase: 'preparing' });
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(regFilters)) if (v.trim()) p.set(k, v.trim());
    const res = await api<CollectionRegister & { generatedBy?: string }>(`/api/admin/handover-logs/register?${p}`, { timeoutMs: 60000 });
    regBusy.current = false;
    if (!res.ok) {
      setRegState({ phase: 'failed', message: 'network' in res && res.network ? 'Connection interrupted or the server took too long. Nothing was printed; please try again.' : res.body.error || 'The register could not be prepared.' });
      return;
    }
    if (res.body.lines.length === 0) { setRegState({ phase: 'empty' }); return; }
    setRegState({ phase: 'idle' });
    setPrinting(res.body);
  };
  const donePrinting = useCallback(() => setPrinting(null), []);

  const bucketTable = (title: string, rows: Bucket[], withDate = false) => (
    <section className="stack stack--sm" aria-label={title}>
      <h4 className="ho-h3">{title}</h4>
      <div className="ho-table-wrap">
        <table className="ho-table">
          <thead><tr><th scope="col">{title.replace('By ', '')}</th>{withDate && <th scope="col">Starts (IST)</th>}<th scope="col">Eligible</th><th scope="col">Handed over</th><th scope="col">Remaining</th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={withDate ? 5 : 4} className="muted">No eligible tickets.</td></tr>}
            {rows.map((b) => (
              <tr key={b.key}>
                <td data-label="Name">{b.label}</td>{withDate && <td data-label="Starts (IST)">{ist(b.startsAt)}</td>}
                <td data-label="Eligible">{b.eligible}</td><td data-label="Handed over">{b.handedOver}</td><td data-label="Remaining">{b.remaining}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );

  return (
    <div className="stack admin__panel">
      <h2 className="h3">Scan &amp; Handover Logs</h2>
      <p className="muted">Every QR scan, email lookup, physical handover, blocked duplicate and switch change. Times are India Standard Time. Exports use the filters shown and are recorded in the audit log.</p>
      <div className="ho-tabs" role="tablist" aria-label="Logs or report">
        <button type="button" role="tab" className="ho-tab" aria-selected={view === 'log'} onClick={() => setView('log')}>Activity log</button>
        <button type="button" role="tab" className="ho-tab" aria-selected={view === 'report'} onClick={() => setView('report')}>Collection report</button>
      </div>
      {view === 'log' && <HandoverLog mode="admin" />}
      {view === 'report' && (
        <div className="stack">
          <section className="card stack stack--sm cr-register" aria-labelledby="cr-title">
            <h3 id="cr-title" className="ho-h3">Physical Ticket Collection Register</h3>
            <p className="muted ho-small">A–Z list of every booking line that can be collected, with its permanent register number, what was paid and a tick box: ticked = all handed over, half = some, empty = none. Prepared fresh from the server every time (all matching lines, not one page). Each print is recorded in the audit log.</p>
            <div className="ho-filters">
              <label className="field"><span>Customer (name, email, mobile or booking)</span><input type="search" value={regFilters.customer} onChange={setReg('customer')} maxLength={200} /></label>
              <label className="field"><span>Booked from (IST)</span><input type="date" value={regFilters.from} onChange={setReg('from')} /></label>
              <label className="field"><span>Booked to (IST)</span><input type="date" value={regFilters.to} onChange={setReg('to')} /></label>
              <label className="field"><span>Programme</span>
                <select value={regFilters.programme} onChange={setReg('programme')}>
                  <option value="">All programmes</option>
                  {(report?.byProgramme ?? []).filter((b) => b.key !== 'unknown').map((b) => <option key={b.key} value={b.key}>{b.label}{b.startsAt ? ` · ${ist(b.startsAt)}` : ''}</option>)}
                </select>
              </label>
              <label className="field"><span>Zone</span>
                <select value={regFilters.zone} onChange={setReg('zone')}><option value="">All zones</option><option value="Premier">Front block</option><option value="Superior">Second block</option><option value="Balcony">First floor</option></select>
              </label>
              <label className="field"><span>Type</span>
                <select value={regFilters.type} onChange={setReg('type')}><option value="">Daily and All Together</option><option value="DAILY">Daily</option><option value="SEASON">All Together</option></select>
              </label>
              <label className="field"><span>Collection</span>
                <select value={regFilters.status} onChange={setReg('status')}><option value="">All lines</option><option value="NONE">Not collected</option><option value="PARTIAL">Partially collected</option><option value="FULL">Fully collected</option></select>
              </label>
            </div>
            <label className="field"><span>Collection information printed under the title (this print only; separate lines with |)</span>
              <input value={regInfo} onChange={(e) => setRegInfo(e.target.value)} maxLength={500} placeholder="e.g. Ganabhawan Auditorium | 17–18 Dec 2026 | 11 AM–2 PM and 5–7 PM | Please bring photo ID" />
            </label>
            <div className="ho-row">
              <button type="button" className="btn btn--primary btn--sm" onClick={() => { void printRegister(); }} disabled={regState.phase === 'preparing'} aria-busy={regState.phase === 'preparing'} data-testid="print-register">
                {regState.phase === 'preparing' ? 'Preparing register…' : 'Print Collection Register'}
              </button>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => { setRegFilters(REGISTER_EMPTY); setRegState({ phase: 'idle' }); }} disabled={regState.phase === 'preparing'}>Clear filters</button>
            </div>
            {regState.phase === 'preparing' && <p className="muted ho-small" role="status">Preparing the complete register from the server…</p>}
            {regState.phase === 'empty' && <p className="ho-alert ho-alert--warn" role="status" data-testid="register-empty">No booking lines match these filters. Nothing was printed.</p>}
            {regState.phase === 'failed' && (
              <div className="ho-alert ho-alert--bad" role="alert" data-testid="register-failed">
                <p>{regState.message}</p>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => { void printRegister(); }}>Try again</button>
              </div>
            )}
          </section>
          {printing && <CollectionRegisterPrint register={printing} info={regInfo} onDone={donePrinting} />}

          {error && (
            <div className="ho-alert ho-alert--bad" role="alert">
              <p>Could not load the report: {error}</p>
              <button type="button" className="btn btn--ghost btn--sm" onClick={live.refresh} disabled={live.loading}>{live.loading ? 'Retrying…' : 'Retry'}</button>
            </div>
          )}
          {live.stale && (
            <div className="ho-alert ho-alert--warn" role="alert" data-testid="report-stale">
              <p><strong>Not current.</strong> The report could not be refreshed ({live.error}). Showing the report loaded at {ist(live.loadedAt, true)} IST.</p>
            </div>
          )}
          {report && (
            <>
              <div className="ho-row">
                <button type="button" className="btn btn--ghost btn--sm" onClick={live.refresh} disabled={live.loading}>{live.loading ? 'Refreshing…' : 'Refresh'}</button>
                {live.loadedAt && <span className="muted ho-small">Loaded {ist(live.loadedAt, true)} IST</span>}
              </div>
              {bucketTable('By ticket type', report.byKind)}
              {bucketTable('By zone', report.byZone)}
              {bucketTable('By programme', report.byProgramme, true)}
              <section className="stack stack--sm" aria-label="By staff">
                <h4 className="ho-h3">By staff</h4>
                <div className="ho-table-wrap">
                  <table className="ho-table">
                    <thead><tr><th scope="col">Staff</th><th scope="col">Handovers</th><th scope="col">Tickets</th><th scope="col">Daily</th><th scope="col">Season</th><th scope="col">Last (IST)</th></tr></thead>
                    <tbody>
                      {report.byStaff.length === 0 && <tr><td colSpan={6} className="muted">No handovers yet.</td></tr>}
                      {report.byStaff.map((s) => (
                        <tr key={s.staffId}><td data-label="Staff">{s.staffName}</td><td data-label="Handovers">{s.transactions}</td><td data-label="Tickets">{s.tickets}</td>
                          <td data-label="Daily">{s.daily}</td><td data-label="Season">{s.season}</td><td data-label="Last (IST)">{ist(s.lastAt)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
              <section className="stack stack--sm" aria-label="Outstanding collections">
                <h4 className="ho-h3">Customers with tickets still to collect ({report.outstandingCustomers})</h4>
                <form className="ho-row" onSubmit={(e) => { e.preventDefault(); loadReport(search); }}>
                  <label className="field ho-grow"><span>Search name, email or booking reference</span><input type="search" value={search} onChange={(e) => setSearch(e.target.value)} /></label>
                  <button type="submit" className="btn btn--ghost btn--sm">Search</button>
                </form>
                <div className="ho-table-wrap">
                  <table className="ho-table">
                    <thead><tr><th scope="col">Customer</th><th scope="col">Email</th><th scope="col">Remaining</th><th scope="col">Daily</th><th scope="col">Season</th><th scope="col">Already collected</th><th scope="col">Bookings</th></tr></thead>
                    <tbody>
                      {report.outstanding.length === 0 && <tr><td colSpan={7} className="muted">Nothing outstanding.</td></tr>}
                      {report.outstanding.map((o) => (
                        <tr key={o.customerId}><td data-label="Customer">{o.name}</td><td data-label="Email" className="ho-break">{o.email || '—'}</td><td data-label="Remaining">{o.remaining}</td>
                          <td data-label="Daily">{o.daily}</td><td data-label="Season">{o.season}</td><td data-label="Already collected">{o.handedOver}</td><td data-label="Bookings" className="ho-mono">{o.bookings.join(', ')}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </div>
      )}
    </div>
  );
}
