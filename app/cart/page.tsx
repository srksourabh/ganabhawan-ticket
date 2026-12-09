'use client';

import Link from 'next/link';
import { useState } from 'react';
import { AuditoriumSketch } from '@/components/AuditoriumMap';
import { useCart } from '@/components/CartProvider';
import { useLocale } from '@/components/LocaleProvider';
import { FESTIVAL, FESTIVAL_BN } from '@/lib/brand';
import OnlineBookingClosed from '@/components/OnlineBookingClosed';
import { dateLocale, kindLabel, productDisplayName, zoneLabel } from '@/lib/i18n';

const money = (paise: number, locale: string) => `₹${(paise / 100).toLocaleString(locale)}`;

export default function CartPage() {
  const cart = useCart();
  const { locale, t } = useLocale();
  const dl = dateLocale(locale);
  const [notice, setNotice] = useState('');

  function changeQty(productId: string, quantity: number) {
    const result = cart.updateQty(productId, quantity);
    setNotice(result.ok ? '' : result.message || t('cart.updateFail'));
  }

  return (
    <main style={{ minHeight: '100vh' }}>
      <section className="container" style={{ padding: '2.5rem 0 3.5rem', maxWidth: 720 }}>
        <p className="eyebrow">{locale === 'bn' ? FESTIVAL_BN : FESTIVAL}</p>
        <h1 style={{ fontSize: 'clamp(2rem, 6vw, 3rem)', margin: '0 0 .5rem' }}>{t('cart.title')}</h1>
        <p style={{ color: 'var(--muted)', margin: '0 0 1.5rem' }}>{t('cart.limitHint', { max: cart.maxTickets })}</p>
        <OnlineBookingClosed className="cart-closure" />

        {notice && <p role="alert" className="alert alert--error">{notice}</p>}
        {/* After sign-in the guest cart joined the account cart: say what could not be added. */}
        {cart.notices.length > 0 && (
          <div role="status" className="banner" style={{ marginBottom: '1rem' }}>
            {cart.notices.map((n) => (
              <p key={n.productId + n.reason} style={{ margin: 0 }}>
                {cart.items.find((i) => i.productId === n.productId)?.name ?? t('cart.aTicket')} {t(`cart.notice.${n.reason}` as const)}
              </p>
            ))}
            <button type="button" className="btn btn--ghost btn--sm" onClick={cart.dismissNotices}>{t('cart.dismiss')}</button>
          </div>
        )}

        {cart.lastOrder && (
          <div role="status" className={`banner ${cart.lastOrder.outcome === 'paid' ? 'banner--ok' : 'banner--err'}`} style={{ marginBottom: '1rem' }}>
            <p style={{ margin: 0 }}>
              {cart.lastOrder.outcome === 'paid'
                ? t('cart.orderConfirmed', { ref: cart.lastOrder.reference })
                : t('cart.orderRefunded', { ref: cart.lastOrder.reference })}
            </p>
            <p style={{ margin: '.5rem 0 0', display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
              <Link href={`/receipts/${cart.lastOrder.checkoutId}`}>{t('receipt.viewReceipt')}</Link>
              <Link href="/tickets">{t('receipt.viewTickets')}</Link>
            </p>
          </div>
        )}
        {cart.items.length === 0 ? (
          <div className="card" style={{ textAlign: 'center', padding: '3.5rem 1.5rem' }}>
            <span style={{ fontSize: '3.5rem', display: 'block', marginBottom: '1rem' }} aria-hidden="true">🎭</span>
            <h2 style={{ fontSize: '1.4rem', margin: '0 0 0.5rem', color: 'var(--burgundy-text)' }}>{t('cart.empty')}</h2>
            <p style={{ color: 'var(--muted)', margin: '0 0 1.75rem', maxWidth: 360, marginInline: 'auto' }}>
              {locale === 'bn' ? 'উৎসবের ১৩টি নাটকের টিকিট এখনই বেছে নিন।' : 'Explore 13 plays, October prologue to December finale, and secure your seats.'}
            </p>
            <Link href="/catalogue" className="btn btn--primary" style={{ minWidth: 200, display: 'inline-flex' }}>
              <span>{t('cart.browse')}</span>
              <span className="btn__icon" aria-hidden="true">→</span>
            </Link>
          </div>
        ) : (
          <div className="stack">
            {cart.items.map((item) => (
              <article key={item.productId} className="card grid--cart-line cart-line">
                <AuditoriumSketch category={item.category} />
                <div>
                  <p className="eyebrow" style={{ margin: 0 }}>{kindLabel(locale, item.kind)} · {zoneLabel(locale, item.category)}</p>
                  <h3 style={{ fontSize: '1.1rem', margin: '.3rem 0' }}>{productDisplayName(item.name, item.kind, item.category, locale)}</h3>
                  {item.state && item.state !== 'SELLABLE' && (
                    <p role="status" className="banner banner--err" style={{ margin: '.25rem 0' }}>{item.closedReason === 'ONLINE_BOOKING_CLOSED' ? t('catalogue.onlineClosed') : t('cart.lineUnavailable')}</p>
                  )}
                  {item.showTitle && (
                    <p style={{ color: 'var(--muted)', fontSize: '.85rem', margin: 0 }}>
                      {item.showTitle} · {new Date(item.startsAt).toLocaleString(dl, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })}
                    </p>
                  )}
                  <strong style={{ display: 'block', marginTop: '.5rem' }}>{money(item.unitPrice, dl)} {t('cart.each')}</strong>
                </div>

                <div className="stack stack--sm" style={{ alignItems: 'flex-end' }}>
                  <div className="qty-stepper">
                    <button type="button" onClick={() => changeQty(item.productId, item.quantity - 1)} aria-label={t('cart.decrease', { name: item.name })}>–</button>
                    <span aria-live="polite">{item.quantity}</span>
                    <button type="button" onClick={() => changeQty(item.productId, item.quantity + 1)} aria-label={t('cart.increase', { name: item.name })}>+</button>
                  </div>
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => cart.remove(item.productId)}>{t('cart.remove')}</button>
                </div>
              </article>
            ))}

            <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 700, fontSize: '1.1rem' }}>
              <span>{t('cart.total')}</span>
              <span>{money(cart.total, dl)}</span>
            </div>

            <Link href="/cart/checkout" className="btn btn--primary btn--block">{t('cart.checkout')}</Link>
            <p className="alert alert--info" role="note" style={{ margin: 0 }}>{t('cart.holdInfo')}</p>
            <p className="muted" style={{ margin: 0 }}>{t('checkout.intro')}</p>
            <p className="banner banner--err" role="note">{t('checkout.noRefunds')} {t('checkout.pickup')}</p>
          </div>
        )}
      </section>
    </main>
  );
}
