'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { readCookieConsent, writeCookieConsent, type CookieConsent } from '@/lib/cookie-consent';
import { useLocale } from './LocaleProvider';

export default function CookieBanner() {
  const { t } = useLocale();
  const [visible, setVisible] = useState(false);
  const pathname = usePathname() ?? '';
  /** Staff screens (sign-in, scanner, admin): a compact banner that never covers their controls. */
  const staff = /^\/(gate|admin)(\/|$)/.test(pathname);
  const ref = useRef<HTMLDivElement>(null);

  // While the banner is shown, publish its height so pages can keep their last controls clear of it.
  useEffect(() => {
    const root = document.documentElement;
    const el = ref.current;
    if (!visible || !el) { root.style.removeProperty('--cookie-space'); return; }
    const update = () => root.style.setProperty('--cookie-space', `${Math.ceil(el.getBoundingClientRect().height)}px`);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => { observer.disconnect(); root.style.removeProperty('--cookie-space'); };
  }, [visible, staff]);

  useEffect(() => {
    // Consent lives in browser storage: read after mount so the server and first client render match.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setVisible(readCookieConsent() === null);
  }, []);

  function choose(value: CookieConsent) {
    writeCookieConsent(value);
    setVisible(false);
  }

  if (!visible) return null;

  return (
    <div ref={ref} className={`cookie-banner${staff ? ' cookie-banner--compact' : ''}`} role="dialog" aria-labelledby="cookie-banner-title" aria-describedby="cookie-banner-body">
      <div className="cookie-banner__inner">
        <h2 id="cookie-banner-title" className="cookie-banner__title">
          {t('cookies.title')}
        </h2>
        <p id="cookie-banner-body" className="cookie-banner__body">
          {t('cookies.body')}{' '}
          <Link href="/privacy">{t('cookies.privacy')}</Link>
        </p>
        <div className="cookie-banner__actions">
          <button type="button" className="btn btn--primary" onClick={() => choose('accepted')}>
            {t('cookies.accept')}
          </button>
          <button type="button" className="btn btn--ghost" onClick={() => choose('declined')}>
            {t('cookies.decline')}
          </button>
        </div>
      </div>
    </div>
  );
}
