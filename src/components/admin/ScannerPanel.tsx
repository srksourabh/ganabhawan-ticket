'use client';

import { useCallback, useEffect, useState } from 'react';
import { HANDOVER_DISABLED_TEXT, api, ist } from '@/components/handover/format';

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
  const [data, setData] = useState<Dashboard | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await api<Dashboard>('/api/admin/scanner');
    if (res.ok) { setData(res.body); setError(''); } else setError(res.body.error || 'Could not load scanner settings.');
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const id = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 30000);
    return () => clearInterval(id);
  }, [load]);

  async function change(enabled: boolean) {
    if (!enabled && !window.confirm('Disable physical ticket scanning? Staff will see: "' + HANDOVER_DISABLED_TEXT + '"')) return;
    setBusy(true); setError(''); setMessage('');
    const res = await api<Dashboard>('/api/admin/scanner', { method: 'POST', body: JSON.stringify({ enabled, reason: reason.trim() || undefined }) });
    setBusy(false);
    if (!res.ok) { setError('network' in res && res.network ? 'Connection interrupted: reload to see whether the change was saved.' : res.body.error || 'The change was not saved.'); return; }
    setData(res.body); setReason('');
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
          </p>
          {!s.handoverEnabled && <p className="muted ho-small">Staff currently see: &quot;{HANDOVER_DISABLED_TEXT}&quot;</p>}
          <label className="field">
            <span>Reason (optional, kept in the history)</span>
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="e.g. Collection desk open for the festival" />
          </label>
          <div className="ho-row">
            {s.handoverEnabled
              ? <button type="button" className="btn btn--danger" disabled={busy} onClick={() => { void change(false); }}>Disable physical ticket scanning</button>
              : <button type="button" className="btn btn--primary" disabled={busy || !s.ready} onClick={() => { void change(true); }}>Enable physical ticket scanning</button>}
          </div>
        </section>
      )}

      {m && (
        <ul className="ho-cards" aria-label="Collection counts">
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
