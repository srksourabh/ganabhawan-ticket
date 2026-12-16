'use client';

import { useState } from 'react';
import { HANDOVER_DISABLED_TEXT, api, ist } from '@/components/handover/format';
import { useLiveData } from '@/components/handover/use-live-data';

type Dashboard = {
  settings: { handoverEnabled: boolean; handoverChangedAt: string | null; handoverChangedByName: string | null; ready: boolean };
  metrics: { awaitingCollection: number; ticketsHandedOver: number; handoverTransactions: number; qrLookupAttempts: number; emailLookups: number; duplicateAttempts: number; activeScannerStaff: number };
  history: { id: string; eventType: string; previous: boolean | null; next: boolean | null; staffId: string; staffName: string; staffRole: string; reason: string | null; at: string }[];
};

/**
 * Scanner Management: the one switch for physical ticket collection at /gate (off by default),
 * the collection counts and every change of the switch. The server enforces the switch on
 * every scanner request; staff can still sign in and read the dashboard while it is off.
 */
export default function ScannerPanel() {
  const live = useLiveData<Dashboard>('/api/admin/scanner', { intervalMs: 30000 });
  const data = live.data;
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  // Fail closed: the switch can be changed only from a state the server has just confirmed.
  const confirmed = Boolean(data) && !live.stale;

  async function change(enabled: boolean) {
    if (!enabled && !window.confirm('Disable physical ticket scanning? Staff will see: "' + HANDOVER_DISABLED_TEXT + '"')) return;
    setBusy(true); setError(''); setMessage('');
    const res = await api<Dashboard>('/api/admin/scanner', { method: 'POST', body: JSON.stringify({ enabled, reason: reason.trim() || undefined }) });
    setBusy(false);
    if (!res.ok) {
      setError('network' in res && res.network ? 'Connection interrupted: checking whether the change was saved…' : res.body.error || 'The change was not saved.');
      live.refresh(); // re-read the real state from the server
      return;
    }
    setReason(''); live.refresh();
    setMessage(enabled ? 'Physical ticket scanning enabled.' : 'Physical ticket scanning disabled.');
  }

  const s = data?.settings;
  const m = data?.metrics;
  return (
    <div className="stack admin__panel">
      <h2 className="h3">Scanner Management</h2>
      <p className="muted">
        Physical ticket collection at <strong>/gate</strong>: scanner staff scan a customer&apos;s QR code (or search their email) and hand over
        printed tickets. It is not programme admission and never changes bookings, seats or payments. There is no programme,
        gate or time setting: while enabled, staff can hand over any eligible ticket.
      </p>
      {error && <div className="ho-alert ho-alert--bad" role="alert"><p>{error}</p></div>}
      {live.error && !data && (
        <div className="ho-alert ho-alert--bad" role="alert">
          <p>Could not load scanner settings: {live.error} The current state of the switch is not known, so it is not shown.</p>
          <button type="button" className="btn btn--ghost btn--sm" onClick={live.refresh} disabled={live.loading}>{live.loading ? 'Retrying…' : 'Retry now'}</button>
        </div>
      )}
      {live.stale && (
        <div className="ho-alert ho-alert--warn" role="alert" data-testid="scanner-stale">
          <p>
            <strong>Not current.</strong> The latest refresh failed ({live.error}). Showing the state confirmed at {ist(live.loadedAt, true)} IST;
            it may have changed since. The switch is locked until the current state is confirmed.
          </p>
          <button type="button" className="btn btn--ghost btn--sm" onClick={live.refresh} disabled={live.loading}>{live.loading ? 'Retrying…' : 'Retry now'}</button>
        </div>
      )}
      {message && <div className="ho-alert ho-alert--ok" role="status"><p><span aria-hidden="true">✓ </span>{message}</p></div>}
      {s && !s.ready && <div className="ho-alert ho-alert--warn" role="alert"><p>Database migration 0014 has not been applied: scanning stays disabled until it is.</p></div>}

      {s && (
        <section className="card stack stack--sm" aria-labelledby="scanner-switch">
          <h3 id="scanner-switch" className="ho-h3">Physical Ticket Scanning</h3>
          <p>
            <span className={`ho-badge ho-badge--${s.handoverEnabled ? 'ok' : 'bad'}`}>
              <span aria-hidden="true">{s.handoverEnabled ? '● ' : '■ '}</span>{s.handoverEnabled ? 'Enabled' : 'Disabled'}
            </span>
            {s.handoverChangedAt && <span className="muted ho-small"> · last changed {ist(s.handoverChangedAt)} by {s.handoverChangedByName}</span>}
            {live.loadedAt && <span className="muted ho-small"> · {live.stale ? 'last confirmed' : 'confirmed'} {ist(live.loadedAt, true)} IST</span>}
          </p>
          {!s.handoverEnabled && <p className="muted ho-small">Staff currently see: &quot;{HANDOVER_DISABLED_TEXT}&quot;</p>}
          <label className="field">
            <span>Reason (optional, kept in the history)</span>
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="e.g. Collection desk open for the festival" />
          </label>
          <div className="ho-row">
            {s.handoverEnabled
              ? <button type="button" className="btn btn--danger" disabled={busy || !confirmed} onClick={() => { void change(false); }}>Disable physical ticket scanning</button>
              : <button type="button" className="btn btn--primary" disabled={busy || !s.ready || !confirmed} onClick={() => { void change(true); }}>Enable physical ticket scanning</button>}
          </div>
        </section>
      )}

      {m && (
        <ul className={`ho-cards${live.stale ? ' ho-cards--stale' : ''}`} aria-label={live.stale ? 'Collection counts (not current)' : 'Collection counts'}>
          {([
            ['Tickets awaiting collection', m.awaitingCollection], ['Tickets handed over', m.ticketsHandedOver], ['Successful handovers', m.handoverTransactions],
            ['QR lookup attempts', m.qrLookupAttempts], ['Email lookups', m.emailLookups], ['Duplicate attempts blocked', m.duplicateAttempts],
            ['Active scanner staff', m.activeScannerStaff],
          ] as [string, number][]).map(([label, value]) => <li key={label} className="ho-card"><strong>{value.toLocaleString('en-IN')}</strong><span>{label}</span></li>)}
        </ul>
      )}

      {data && (
        <section className="stack stack--sm" aria-labelledby="scanner-history">
          <h3 id="scanner-history" className="ho-h3">History</h3>
          {data.history.length === 0 ? <p className="muted">Never changed: scanning has been disabled since installation.</p> : (
            <div className="ho-table-wrap">
              <table className="ho-table">
                <thead><tr><th scope="col">Time (IST)</th><th scope="col">Change</th><th scope="col">Administrator</th><th scope="col">Admin ID</th><th scope="col">Reason</th></tr></thead>
                <tbody>
                  {data.history.map((h) => (
                    <tr key={h.id}>
                      <td data-label="Time (IST)">{ist(h.at, true)}</td>
                      <td data-label="Change">{h.previous ? 'Enabled' : 'Disabled'} → <strong>{h.next ? 'Enabled' : 'Disabled'}</strong></td>
                      <td data-label="Administrator">{h.staffName} ({h.staffRole})</td>
                      <td data-label="Admin ID" className="ho-mono">{h.staffId}</td>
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
