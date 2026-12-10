'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, ist, zoneName } from '@/components/handover/format';

type Zone = { zone: string; productId: string | null; enabled: boolean | null; remaining: number; state: string };
type Performance = { id: string; title: string; startsAt: string; status: string; state: string; zones: Zone[] };
type View = {
  settings: { onlineBookingOpen: boolean; dailySalesOpen: boolean; seasonSalesOpen: boolean; salesChangedAt: string | null; salesChangedByName: string | null; ready: boolean };
  serverSwitches: { publicSales: boolean; seasonTicketSales: boolean };
  performances: Performance[];
  seasons: { id: string; name: string; zone: string; enabled: boolean; version: number }[];
  history: { id: string; eventType: string; setting: string; label: string; previous: boolean | null; next: boolean | null; staffName: string; staffId: string; reason: string | null; at: string }[];
};
type Control = 'ONLINE_BOOKING' | 'DAILY' | 'SEASON';

const STATE_LABEL: Record<string, string> = {
  ON_SALE: 'On sale', SOLD_OUT: 'Sold out', SALES_CLOSED: 'Online booking closed', SCHEDULED: 'Booking not open yet', DRAFT: 'Not published', ENDED: 'Ended', CANCELLED: 'Cancelled',
};

/**
 * Booking Sales Management: the master online-booking switch, the daily and season switches,
 * and per-programme and per-season-pass sales. Closing never unpublishes, cancels or refunds:
 * customers see "Online booking closed", and payments already in progress still complete.
 */
export default function SalesPanel() {
  const [data, setData] = useState<View | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await api<View>('/api/admin/sales-controls');
    if (res.ok) { setData(res.body); setError(''); } else setError(res.body.error || 'Could not load sales settings.');
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function run(work: () => Promise<{ ok: boolean; error?: string }>, done: string) {
    setBusy(true); setError(''); setMessage('');
    const r = await work();
    setBusy(false);
    if (!r.ok) { setError(r.error || 'The change was not saved.'); return; }
    setMessage(done);
    setReason('');
    await load();
  }
  const fail = (res: { ok: false; body: { error?: string }; network?: boolean }) =>
    ({ ok: false, error: res.network ? 'Connection interrupted: reload to see whether the change was saved.' : res.body.error });

  function setControl(control: Control, open: boolean, label: string) {
    if (!open && !window.confirm(`Close ${label}? Customers will see "Online booking closed". Existing bookings stay valid; payments already in progress still complete.`)) return;
    void run(async () => {
      const res = await api<View>('/api/admin/sales-controls', { method: 'POST', body: JSON.stringify({ control, open, reason: reason.trim() || undefined }) });
      return res.ok ? { ok: true } : fail(res);
    }, `${label}: ${open ? 'opened' : 'closed'}.`);
  }
  function setProgramme(p: Performance, open: boolean) {
    void run(async () => {
      const res = await api(`/api/admin/shows/${p.id}/sales`, { method: 'POST', body: JSON.stringify({ open }) });
      return res.ok ? { ok: true } : fail(res);
    }, `${p.title}: online booking ${open ? 'opened' : 'closed'}.`);
  }
  function setSeason(s: View['seasons'][number], open: boolean) {
    void run(async () => {
      const res = await api(`/api/admin/seasons/${s.id}`, { method: 'PATCH', body: JSON.stringify({ enabled: open, version: s.version }) });
      return res.ok ? { ok: true } : fail(res);
    }, `${s.name}: online booking ${open ? 'opened' : 'closed'}.`);
  }

  const s = data?.settings;
  const switchRow = (control: Control, label: string, open: boolean, note: string, effective: boolean) => (
    <div className="card stack stack--sm" key={control}>
      <h4 className="ho-h3">{label}</h4>
      <p>
        <span className={`ho-badge ho-badge--${open ? 'ok' : 'bad'}`}><span aria-hidden="true">{open ? '● ' : '■ '}</span>{open ? 'Open' : 'Closed'}</span>
        {open && !effective && <span className="ho-small"> · <span aria-hidden="true">⚠ </span>closed for customers by the master switch</span>}
      </p>
      <p className="muted ho-small">{note}</p>
      <div>
        {open
          ? <button type="button" className="btn btn--danger btn--sm" disabled={busy} onClick={() => setControl(control, false, label)}>Close {label.toLowerCase()}</button>
          : <button type="button" className="btn btn--primary btn--sm" disabled={busy || !s?.ready} onClick={() => setControl(control, true, label)}>Open {label.toLowerCase()}</button>}
      </div>
    </div>
  );

  return (
    <div className="stack admin__panel">
      <h2 className="h3">Booking Sales Management</h2>
      <p className="muted">
        Stop or resume online ticket sales. Programmes stay published and visible; customers see
        &quot;Online booking has been closed. Please contact Ganabhawan Hall directly.&quot; Existing bookings, seats and payments are not changed, and a
        payment the customer has already made is always confirmed. Physical ticket collection is controlled separately (Scanner Management).
      </p>
      {error && <div className="ho-alert ho-alert--bad" role="alert"><p>{error}</p></div>}
      {message && <div className="ho-alert ho-alert--ok" role="status"><p><span aria-hidden="true">✓ </span>{message}</p></div>}
      {s && !s.ready && <div className="ho-alert ho-alert--warn" role="alert"><p>Database migration 0014 has not been applied: these switches cannot be changed yet (sales stay open).</p></div>}
      {data && (!data.serverSwitches.publicSales || !data.serverSwitches.seasonTicketSales) && (
        <div className="ho-alert ho-alert--warn" role="status">
          <p>Server setting also in force: {!data.serverSwitches.publicSales ? 'all public sales are paused (ALLOW_PUBLIC_SALES). ' : ''}{!data.serverSwitches.seasonTicketSales ? 'season ticket sales are off (SEASON_TICKET_SALES_ENABLED).' : ''}</p>
        </div>
      )}

      {s && (
        <>
          <label className="field">
            <span>Reason (optional, kept in the history)</span>
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="e.g. Remaining seats sold at the box office" />
          </label>
          {s.salesChangedAt && <p className="muted ho-small">Last changed {ist(s.salesChangedAt)} by {s.salesChangedByName}.</p>}
          <div className="ho-filters">
            {switchRow('ONLINE_BOOKING', 'Online booking', s.onlineBookingOpen, 'Master switch: when closed, no daily ticket or season pass can be booked online, whatever the other switches say.', true)}
            {switchRow('DAILY', 'Daily ticket sales', s.dailySalesOpen, 'All single-programme tickets.', s.onlineBookingOpen)}
            {switchRow('SEASON', 'Season pass sales', s.seasonSalesOpen, 'All Together season passes.', s.onlineBookingOpen)}
          </div>
        </>
      )}

      {data && (
        <section className="stack stack--sm" aria-labelledby="sales-programmes">
          <h3 id="sales-programmes" className="ho-h3">Programmes</h3>
          <p className="muted ho-small">Close or reopen one programme&apos;s online booking (all zones). Zone-level control stays under Availability.</p>
          <div className="ho-table-wrap">
            <table className="ho-table">
              <thead><tr><th scope="col">Programme</th><th scope="col">Starts (IST)</th><th scope="col">Status</th><th scope="col">Zones</th><th scope="col">Action</th></tr></thead>
              <tbody>
                {data.performances.filter((p) => p.state !== 'ENDED').map((p) => {
                  const anyOpen = p.zones.some((z) => z.enabled);
                  return (
                    <tr key={p.id}>
                      <td data-label="Programme">{p.title}</td>
                      <td data-label="Starts (IST)">{ist(p.startsAt)}</td>
                      <td data-label="Status">{STATE_LABEL[p.state] ?? p.state}{s && (!s.onlineBookingOpen || !s.dailySalesOpen) && p.state === 'ON_SALE' ? ' (closed for customers by a switch above)' : ''}</td>
                      <td data-label="Zones">{p.zones.map((z) => `${zoneName(z.zone)}: ${z.enabled ? 'on' : 'off'}`).join(' · ')}</td>
                      <td data-label="Action">
                        {p.state === 'CANCELLED' || p.status !== 'PUBLISHED' ? '—' : anyOpen
                          ? <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => setProgramme(p, false)}>Close online booking</button>
                          : <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => setProgramme(p, true)}>Open online booking</button>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {data && data.seasons.length > 0 && (
        <section className="stack stack--sm" aria-labelledby="sales-seasons">
          <h3 id="sales-seasons" className="ho-h3">Season passes</h3>
          <div className="ho-table-wrap">
            <table className="ho-table">
              <thead><tr><th scope="col">Season pass</th><th scope="col">Zone</th><th scope="col">Online booking</th><th scope="col">Action</th></tr></thead>
              <tbody>
                {data.seasons.map((p) => (
                  <tr key={p.id}>
                    <td data-label="Season pass">{p.name}</td>
                    <td data-label="Zone">{zoneName(p.zone)}</td>
                    <td data-label="Online booking"><span className={`ho-badge ho-badge--${p.enabled ? 'ok' : 'bad'}`}>{p.enabled ? '● Open' : '■ Closed'}</span></td>
                    <td data-label="Action">
                      {p.enabled
                        ? <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => setSeason(p, false)}>Close online booking</button>
                        : <button type="button" className="btn btn--ghost btn--sm" disabled={busy} onClick={() => setSeason(p, true)}>Open online booking</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {data && (
        <section className="stack stack--sm" aria-labelledby="sales-history">
          <h3 id="sales-history" className="ho-h3">History</h3>
          {data.history.length === 0 ? <p className="muted">No changes yet.</p> : (
            <div className="ho-table-wrap">
              <table className="ho-table">
                <thead><tr><th scope="col">Time (IST)</th><th scope="col">What</th><th scope="col">Change</th><th scope="col">Administrator</th><th scope="col">Reason</th></tr></thead>
                <tbody>
                  {data.history.map((h) => (
                    <tr key={h.id}>
                      <td data-label="Time (IST)">{ist(h.at, true)}</td>
                      <td data-label="What">{h.label}</td>
                      <td data-label="Change">{h.previous === null ? '—' : h.previous ? 'Open' : 'Closed'} → <strong>{h.next ? 'Open' : 'Closed'}</strong></td>
                      <td data-label="Administrator">{h.staffName} <span className="ho-mono muted">{h.staffId.slice(0, 8)}</span></td>
                      <td data-label="Reason">{h.reason || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
