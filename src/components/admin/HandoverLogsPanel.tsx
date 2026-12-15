'use client';

import { useCallback, useEffect, useState } from 'react';
import HandoverLog from '@/components/handover/HandoverLog';
import { api, ist } from '@/components/handover/format';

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
export default function HandoverLogsPanel() {
  const [view, setView] = useState<'log' | 'report'>('log');
  const [report, setReport] = useState<Report | null>(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');

  const loadReport = useCallback(async (q = '') => {
    const res = await api<Report>(`/api/admin/handover-logs/report?search=${encodeURIComponent(q)}`);
    if (res.ok) { setReport(res.body); setError(''); } else setError(res.body.error || 'Could not load the report.');
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (view === 'report') void loadReport();
  }, [view, loadReport]);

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
          {error && <div className="ho-alert ho-alert--bad" role="alert"><p>{error}</p></div>}
          {report && (
            <>
              <div className="ho-row"><button type="button" className="btn btn--ghost btn--sm" onClick={() => { void loadReport(search); }}>Refresh</button></div>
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
                <form className="ho-row" onSubmit={(e) => { e.preventDefault(); void loadReport(search); }}>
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
