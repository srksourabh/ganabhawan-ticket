'use client';

import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import type { CollectionMark, CollectionRegister } from '@/lib/collection-register';
import { FESTIVAL, ORGANISATION } from '@/lib/brand';
import { ist } from '@/components/handover/format';

/** Amounts are stored in paise; printed as whole rupees (paise only when present). */
export function rupees(paise: number) {
  return `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

const MARK_TEXT: Record<CollectionMark, string> = { FULL: 'All collected', PARTIAL: 'Part collected', NONE: 'Not collected' };
const MARK_SHORT: Record<CollectionMark, string> = { FULL: 'All', PARTIAL: 'Part', NONE: '' };

/** A black-and-white tick box: ticked (all collected), half-filled (part collected) or empty. */
export function CollectionBox({ mark }: { mark: CollectionMark }) {
  return (
    <span className="cr-mark" role="img" aria-label={MARK_TEXT[mark]} data-mark={mark}>
      <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false">
        <rect x="0.75" y="0.75" width="10.5" height="10.5" fill="#fff" stroke="#000" strokeWidth="1.2" />
        {mark === 'PARTIAL' && <path d="M0.75 11.25 L11.25 0.75 L11.25 11.25 Z" fill="#000" />}
        {mark === 'FULL' && <path d="M2.4 6.3 L5 8.9 L9.8 3.2" fill="none" stroke="#000" strokeWidth="1.8" strokeLinecap="square" />}
      </svg>
      {MARK_SHORT[mark] && <span className="cr-mark__text">{MARK_SHORT[mark]}</span>}
    </span>
  );
}

/**
 * The printable Physical Ticket Collection Register (A4 landscape). Rendered at the root of <body>
 * and shown only when printing (globals.css `.ho-print-root`, `body.ho-printing`), like Print Logs.
 * Every value is rendered as text by React (escaped); nothing is injected as HTML.
 */
export default function CollectionRegisterPrint({ register, info, onDone }: { register: CollectionRegister & { generatedBy?: string }; info: string; onDone: () => void }) {
  useEffect(() => {
    document.body.classList.add('ho-printing');
    const done = () => { document.body.classList.remove('ho-printing'); onDone(); };
    window.addEventListener('afterprint', done, { once: true });
    const id = window.setTimeout(() => window.print(), 50);
    return () => { window.clearTimeout(id); window.removeEventListener('afterprint', done); document.body.classList.remove('ho-printing'); };
  }, [register, onDone]);

  const t = register.totals;
  const infoLines = info.split(/\s*\|\s*|\r?\n/).map((x) => x.trim()).filter(Boolean);
  const figures: [string, string][] = [
    ['Booking lines', t.lines.toLocaleString('en-IN')], ['Customers', t.customers.toLocaleString('en-IN')],
    ['Eligible tickets', t.eligible.toLocaleString('en-IN')], ['Amount paid', rupees(t.paid)],
    ['Handed over', t.collected.toLocaleString('en-IN')], ['Remaining', t.remaining.toLocaleString('en-IN')],
    ['Fully collected lines', t.full.toLocaleString('en-IN')], ['Partially collected lines', t.partial.toLocaleString('en-IN')],
    ['Uncollected lines', t.none.toLocaleString('en-IN')],
  ];

  return createPortal(
    <div className="ho-print-root cr-print" data-testid="collection-register-print">
      <header className="ho-print__head">
        <p className="ho-print__org">{FESTIVAL} · {ORGANISATION}</p>
        <h1>Physical Ticket Collection Register</h1>
        {infoLines.length > 0 && <p className="cr-info">{infoLines.join(' · ')}</p>}
        <dl className="ho-print__meta">
          <div><dt>Generated</dt><dd>{ist(register.generatedAt, true)} (IST){register.generatedBy ? ` by ${register.generatedBy}` : ''}</dd></div>
          <div><dt>Scope</dt><dd>{register.filters.length ? register.filters.map((f) => `${f.label}: ${f.value}`).join(' · ') : 'Complete register (no filters)'}</dd></div>
        </dl>
      </header>

      <section className="ho-print__summary">
        <ul className="cr-totals">{figures.map(([label, value]) => <li key={label}><strong>{value}</strong> {label}</li>)}</ul>
        <p className="ho-print__note">
          Key: <CollectionBox mark="FULL" /> = every ticket on the line handed over · <CollectionBox mark="PARTIAL" /> = some handed over · <CollectionBox mark="NONE" /> = none yet.
          Marks come only from confirmed physical handovers. # is the line&apos;s permanent register number (never renumbered); customers are listed A–Z.
          {register.excluded.lines > 0 && <> {register.excluded.lines.toLocaleString('en-IN')} booking line(s) with no collectable ticket (cancelled, refunded, test or unverified payment) are not listed.</>}
        </p>
      </section>

      <table className="cr-table">
        <thead>
          <tr>
            <th scope="col">Collection</th><th scope="col">#</th><th scope="col">Date / time (IST)</th><th scope="col">Name</th><th scope="col">Email / mobile</th>
            <th scope="col">Zone</th><th scope="col">Type</th><th scope="col">Show / breakup</th><th scope="col">Qty</th><th scope="col">Paid</th>
            <th scope="col">Collected</th><th scope="col">Remaining</th><th scope="col">Seq nos. (person)</th>
          </tr>
        </thead>
        <tbody>
          {register.lines.map((l, i) => (
            <tr key={l.seq} className={i > 0 && register.lines[i - 1].customerId !== l.customerId ? 'cr-newperson' : undefined}>
              <td><CollectionBox mark={l.collection} /></td>
              <td className="ho-print__mono">{l.seq}</td>
              <td>{ist(l.bookedAt, true)}<div className="ho-print__sub ho-print__mono">{l.bookingReference}</div></td>
              <td>{l.name || '—'}</td>
              <td>{l.email && <div>{l.email}</div>}{l.mobile && <div>{l.mobile}</div>}{!l.email && !l.mobile && '—'}</td>
              <td>{l.zone}</td>
              <td>{l.type}</td>
              <td>{l.programmes.join('; ') || '—'}<div className="ho-print__sub">{rupees(l.unitPrice)} × {l.quantity}</div></td>
              <td>{l.quantity}{l.notCollectable > 0 && <div className="ho-print__sub">{l.notCollectable} not collectable</div>}</td>
              <td>{rupees(l.paid)}</td>
              <td>{l.collected}</td>
              <td>{l.remaining}</td>
              <td className="ho-print__mono">{l.personSeqs.join(', ')}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="ho-print__note">End of register · {t.lines.toLocaleString('en-IN')} line(s) · generated {ist(register.generatedAt, true)} IST</p>
    </div>,
    document.body,
  );
}
