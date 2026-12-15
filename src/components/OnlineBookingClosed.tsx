'use client';

import { useEffect, useState } from 'react';
import { ORGANISATION_EMAIL } from '@/lib/brand';
import { useLocale } from './LocaleProvider';

export type SalesControls = { onlineBookingOpen: boolean; dailySalesOpen: boolean; seasonSalesOpen: boolean };

/** The admin's online-booking switches, from the catalogue response when a page has it, else /api/sales-status. */
export function useSalesControls(given?: SalesControls | null) {
  const [fetched, setFetched] = useState<SalesControls | null>(null);
  useEffect(() => {
    if (given !== undefined) return;
    let live = true;
    fetch('/api/sales-status')
      .then((r) => (r.ok ? r.json() : null))
      .then((b: SalesControls | null) => { if (live && b && typeof b.onlineBookingOpen === 'boolean') setFetched(b); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [given]);
  return given === undefined ? fetched : given;
}

/**
 * Which notice a page shows for the admin's switches: null = none. 'all' when the master switch
 * is closed (or both kinds are); otherwise 'daily' / 'season' only on a page of that scope whose
 * kind is closed. Only the three sales switches count — the scanner (handover) switch never does.
 * A single closed programme or pass is shown on its own product (ClosureNotice via closedReason).
 */
export function closureNoticeScope(c: SalesControls | null, scope: 'all' | 'daily' | 'season' = 'all'): 'all' | 'daily' | 'season' | null {
  if (!c) return null;
  const master = !c.onlineBookingOpen || (!c.dailySalesOpen && !c.seasonSalesOpen);
  if (master) return 'all';
  const kindClosed = scope === 'daily' ? !c.dailySalesOpen : scope === 'season' ? !c.seasonSalesOpen : false;
  return kindClosed ? scope : null;
}

/**
 * "Online Booking Closed" notice (English and Bengali). `scope` picks which switch matters:
 * 'all' shows only when the master switch is closed (or both kinds are), 'daily' / 'season'
 * also when that kind alone is closed. Renders nothing while sales are open or unknown.
 */
export default function OnlineBookingClosed({ controls, scope = 'all', className = '' }: { controls?: SalesControls | null; scope?: 'all' | 'daily' | 'season'; className?: string }) {
  const shown = closureNoticeScope(useSalesControls(controls), scope);
  return shown ? <ClosureNotice scope={shown} className={className} /> : null;
}

/** The notice itself (used where the server already said this product's online booking is closed). */
export function ClosureNotice({ scope = 'all', className = '' }: { scope?: 'all' | 'daily' | 'season'; className?: string }) {
  const { t } = useLocale();
  const body = scope === 'daily' ? t('closure.daily') : scope === 'season' ? t('closure.season') : t('closure.body');
  return (
    <section className={`closure-notice ${className}`.trim()} role="status" aria-live="polite">
      <h2 className="closure-notice__title"><span aria-hidden="true">■ </span>{t('closure.title')}</h2>
      <p>{body}</p>
      <p className="closure-notice__contact">{t('closure.email')} <a href={`mailto:${ORGANISATION_EMAIL}`}>{ORGANISATION_EMAIL}</a></p>
    </section>
  );
}
