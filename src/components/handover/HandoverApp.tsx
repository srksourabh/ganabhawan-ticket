'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import ScanHandover from './ScanHandover';
import HandoverLog from './HandoverLog';
import { HANDOVER_DISABLED_TEXT, api } from './format';

type Status = { enabled: boolean; ready: boolean; entryPolicy?: 'PHYSICAL_TICKET_ONLY' | 'DIGITAL_QR'; staff: { id: string; name: string; role: string } };
type Tab = 'scan' | 'dashboard';

/**
 * /gate: physical ticket handover for scanner staff. No programme, gate or time selection.
 * The server enforces the admin's on/off switch on every request; this screen re-reads it
 * every 30 seconds so a change reaches open devices quickly. The dashboard stays available
 * while collection is closed.
 */
export default function HandoverApp() {
  const router = useRouter();
  const [status, setStatus] = useState<Status | null>(null);
  const [problem, setProblem] = useState('');
  const [tab, setTab] = useState<Tab>('scan');
  const [dashboardRef, setDashboardRef] = useState('');
  const scanTab = useRef<HTMLButtonElement>(null);
  const dashTab = useRef<HTMLButtonElement>(null);

  const check = useCallback(async () => {
    const res = await api<Status>('/api/handover/status');
    if (res.ok) { setStatus(res.body); setProblem(''); return; }
    if (res.status === 401) { router.replace('/gate/login'); return; }
    if (res.status === 403) { setProblem('This account is not a scanner account. Sign in with your scanner staff account.'); return; }
    if ('network' in res && res.network) setProblem('Connection interrupted. Check the network; the scanner will reconnect automatically.');
  }, [router]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void check();
    const id = setInterval(() => { if (document.visibilityState === 'visible') void check(); }, 30000);
    return () => clearInterval(id);
  }, [check]);

  const openTab = (next: Tab, focus = false) => { setTab(next); if (focus) (next === 'scan' ? scanTab : dashTab).current?.focus(); };
  const onTabKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); openTab(tab === 'scan' ? 'dashboard' : 'scan', true); }
  };
  const enabled = Boolean(status?.enabled);

  return (
    <main className="ho-app" id="main">
      <header className="ho-head">
        <div>
          <p className="eyebrow">Ganabhavan Hall · Staff</p>
          <h1>Physical Ticket Handover</h1>
        </div>
        {status && (
          <div className="ho-head__meta">
            <span className={`ho-badge ho-badge--${enabled ? 'ok' : 'bad'}`} role="status">
              <span aria-hidden="true">{enabled ? '● ' : '■ '}</span>{enabled ? 'Collection open' : 'Collection closed'}
            </span>
            <span className="ho-small">Signed in as <strong>{status.staff.name}</strong></span>
          </div>
        )}
      </header>

      {problem && <div className="ho-alert ho-alert--bad" role="alert"><p>{problem} {problem.startsWith('This account') && <Link href="/gate/login">Staff sign-in</Link>}</p></div>}
      {status && !enabled && (
        <div className="ho-alert ho-alert--bad ho-closed" role="alert">
          <strong><span aria-hidden="true">■ </span>Collection closed</strong>
          <p>{HANDOVER_DISABLED_TEXT}</p>
        </div>
      )}

      <div className="ho-tabs" role="tablist" aria-label="Handover">
        <button ref={scanTab} type="button" role="tab" id="tab-scan" aria-controls="panel-scan" aria-selected={tab === 'scan'} tabIndex={tab === 'scan' ? 0 : -1}
          className="ho-tab" onClick={() => openTab('scan')} onKeyDown={onTabKey}>Scan &amp; Handover</button>
        <button ref={dashTab} type="button" role="tab" id="tab-dashboard" aria-controls="panel-dashboard" aria-selected={tab === 'dashboard'} tabIndex={tab === 'dashboard' ? 0 : -1}
          className="ho-tab" onClick={() => openTab('dashboard')} onKeyDown={onTabKey}>Handover Dashboard</button>
      </div>

      <div role="tabpanel" id="panel-scan" aria-labelledby="tab-scan" hidden={tab !== 'scan'}>
        {status && enabled && (
          <ScanHandover
            enabled={enabled}
            onDisabled={() => { void check(); }}
            onOpenDashboard={(ref) => { setDashboardRef(ref ?? ''); setTab('dashboard'); }}
          />
        )}
        {status && !enabled && <p className="muted">Scanning and email search are unavailable until an administrator opens physical ticket collection. The Handover Dashboard is still available.</p>}
        {!status && !problem && <p className="muted" role="status">Loading…</p>}
      </div>
      <div role="tabpanel" id="panel-dashboard" aria-labelledby="tab-dashboard" hidden={tab !== 'dashboard'}>
        {status && tab === 'dashboard' && <HandoverLog mode="scanner" initialHandover={dashboardRef} />}
      </div>

      {status?.entryPolicy === 'DIGITAL_QR' ? (
        <p className="ho-small ho-foot">
          <Link href="/gate/admission">Programme admission (door scanning)</Link> is separate: handing over physical tickets never admits anyone to a programme.
        </p>
      ) : (
        <p className="ho-small ho-foot">Entry to the auditorium is by physical ticket only. Customer QR codes are used here, for collecting physical tickets, and are not accepted at the door.</p>
      )}
    </main>
  );
}
