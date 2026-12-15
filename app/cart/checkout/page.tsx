'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { AuditoriumSketch } from '@/components/AuditoriumMap';
import { useCart, type CartItem } from '@/components/CartProvider';
import { useLocale } from '@/components/LocaleProvider';
import { FESTIVAL, FESTIVAL_BN } from '@/lib/brand';
import OnlineBookingClosed from '@/components/OnlineBookingClosed';
import { dateLocale, kindLabel, productDisplayName, zoneLabel, type MessageKey } from '@/lib/i18n';
import MobileVerify from '@/components/MobileVerify';
import { CheckoutLineError, createClientCheckout, createClientCheckoutOrder, payExistingOrder, prefillFromContact } from '@/lib/razorpay-checkout';

const money = (paise: number, locale: string) => `₹${(paise / 100).toLocaleString(locale)}`;

/** unavailable: the server refused this line (closed, sold out, changed); it must be removed before paying. */
type LineStatus = 'pending' | 'processing' | 'held' | 'ordered' | 'confirmed' | 'error' | 'unavailable';
type LineState = {
  item: CartItem;
  status: LineStatus;
  message?: string;
};

/** crypto.randomUUID is missing on older Safari and on plain-http origins. */
function newCheckoutKey() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return 'chk-' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function updateAll(lines: LineState[], patch: Partial<LineState>): LineState[] {
  return lines.map((line) => ({ ...line, ...patch }));
}

const STATUS_KEYS: Record<LineStatus, MessageKey> = {
  pending: 'checkout.status.pending',
  processing: 'checkout.status.processing',
  held: 'checkout.status.held',
  ordered: 'checkout.status.ordered',
  confirmed: 'checkout.status.confirmed',
  error: 'checkout.status.error',
  unavailable: 'checkout.status.unavailable',
};

export default function CheckoutPage() {
  const cart = useCart();
  const router = useRouter();
  const { locale, t } = useLocale();
  const dl = dateLocale(locale);
  const [authChecked, setAuthChecked] = useState(false);
  const [lines, setLines] = useState<LineState[]>([]);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);
  const [me, setMe] = useState<{ contact?: string; name?: string; mobile?: string | null; mobileEnabled?: boolean }>({});
  const [buyer, setBuyer] = useState({ name: '', email: '', phone: '' });
  const [buyerError, setBuyerError] = useState('');
  const runningRef = useRef(false);
  /** One key per checkout attempt: a retried request reuses it; after a failure the next attempt gets a new one. */
  const checkoutKey = useRef(newCheckoutKey());
  /** Booking attempts already recorded for this buyer and line: a retry reuses them instead of recording (and rate-counting) again. */
  const recordedAttempts = useRef(new Map<string, string>());
  const [serverTotal, setServerTotal] = useState<number | null>(null);

  useEffect(() => {
    fetch('/api/auth/me')
      .then((res) => {
        if (res.status === 401) {
          setAuthChecked(true);
          return;
        }
        return res.json();
      })
      .then((body) => {
        if (body?.contact) {
          setMe({ contact: body.contact, name: body.name, mobile: body.mobile ?? null, mobileEnabled: body.mobileEnabled === true });
          setBuyer((current) => ({
            name: current.name || body.name || '',
            email: current.email || (String(body.contact).includes('@') ? body.contact : ''),
            phone: current.phone || (body.mobile && !String(body.mobile).includes('@') ? body.mobile : (!String(body.contact).includes('@') ? body.contact : '')),
          }));
        }
        setAuthChecked(true);
      })
      .catch(() => setAuthChecked(true));
  }, [router]);

  useEffect(() => {
    // Lines the server already knows cannot be bought start as unavailable (no Pay button).
    if (!running && !done) {
      setLines(cart.items.map((item) => (item.state && item.state !== 'SELLABLE'
        ? { item, status: 'unavailable', message: t(item.state === 'SOLD_OUT' ? 'catalogue.soldOut' : item.closedReason === 'ONLINE_BOOKING_CLOSED' ? 'catalogue.onlineClosed' : 'catalogue.closed') }
        : { item, status: 'pending' })));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart.items, running]);

  /**
   * ONE checkout for the whole cart: the server holds every line atomically,
   * prices them, and creates ONE Razorpay order for the total. The cart is
   * cleared only after the server confirms the booking; a dismissed or failed
   * payment leaves the cart as it is, ready to retry.
   */
  async function runCheckout() {
    if (runningRef.current) return; // double-click / repeated submit
    if (lines.some((line) => line.status === 'unavailable')) return;
    const name = buyer.name.trim();
    const accountEmail = me.contact?.includes('@') ? me.contact : '';
    const email = (accountEmail || buyer.email).trim();
    const phone = buyer.phone.trim();
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || phone.replace(/\D/g, '').length < 10) {
      setBuyerError(t('checkout.detailsRequired'));
      return;
    }
    setBuyerError('');
    runningRef.current = true;
    try {
      if (!me.contact) {
        const guest = await fetch('/api/auth/guest', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, email, phone }),
        });
        const guestBody = await guest.json().catch(() => ({}));
        if (!guest.ok) throw new Error(guestBody.error || t('checkout.detailsRequired'));
        setMe((current) => ({ ...current, contact: email, name }));
      }
    } catch (error) {
      runningRef.current = false;
      setRunning(false);
      setBuyerError(error instanceof Error ? error.message : t('checkout.detailsRequired'));
      return;
    }
    setRunning(true);
    setDone(false);
    let checkoutId: string | null = null;
    try {
      setLines((prev) => updateAll(prev, { status: 'processing', message: undefined }));
      // Lead capture per line (the checkout name becomes each booking's holder).
      const attempts = await Promise.all(lines.map(async (line) => {
        const attemptKey = [line.item.productId, line.item.quantity, name, email, phone].join('|');
        const known = recordedAttempts.current.get(attemptKey);
        if (known) return { productId: line.item.productId, attemptId: known };
        const res = await fetch('/api/booking-attempts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, email, phone, contact: me.contact || email, productId: line.item.productId, quantity: line.item.quantity }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || 'Enter your name and mobile or email before checkout.');
        if (body.id) recordedAttempts.current.set(attemptKey, body.id as string);
        return { productId: line.item.productId, attemptId: body.id as string | undefined };
      }));
      const checkout = await createClientCheckout(
        lines.map((line) => ({
          productId: line.item.productId,
          quantity: line.item.quantity,
          version: line.item.version,
          attemptId: attempts.find((a) => a.productId === line.item.productId)?.attemptId,
        })),
        checkoutKey.current,
      );
      if (checkout.unauthenticated) { router.replace('/login?next=/cart/checkout'); throw new Error('Sign-in required.'); }
      checkoutId = checkout.id;
      // Remember which lines this checkout covers, so the cart can reconcile with
      // the server even if this tab never sees the payment result.
      cart.rememberCheckout({ id: checkout.id, reference: checkout.reference, lines: lines.map((l) => ({ productId: l.item.productId, quantity: l.item.quantity })) });
      setServerTotal(checkout.total);
      setLines((prev) => updateAll(prev, { status: 'held' }));
      const order = await createClientCheckoutOrder(checkout.id);
      setLines((prev) => updateAll(prev, { status: 'ordered' }));
      await payExistingOrder(order, {
        name: locale === 'bn' ? FESTIVAL_BN : FESTIVAL,
        description: lines.length === 1 ? `${productDisplayName(lines[0].item.name, lines[0].item.kind, lines[0].item.category, locale)} × ${lines[0].item.quantity}` : `${lines.length} ticket types · ${checkout.reference}`,
        ...prefillFromContact(phone, name),
        prefillEmail: email,
        prefillContact: phone,
        prefillName: name,
      });
      // Confirmed by the server (payExistingOrder throws unless status is CONFIRMED).
      setLines((prev) => updateAll(prev, { status: 'confirmed', message: checkout.reference }));
      // Remove exactly the paid lines (lines added meanwhile stay), from server state.
      if ((await cart.reconcileWithServer()) !== 'paid') {
        for (const line of lines) {
          const current = cart.items.find((i) => i.productId === line.item.productId);
          if (current && current.quantity === line.item.quantity) cart.remove(line.item.productId);
        }
      }
      router.push(`/thank-you?checkout=${checkoutId}`);
    } catch (error) {
      // The browser may have missed the result (closed modal, lost network) while
      // the server confirmed via webhook/reconciliation: trust the server.
      if (checkoutId && (await cart.reconcileWithServer()) === 'paid') {
        setLines((prev) => updateAll(prev, { status: 'confirmed' }));
        router.push(`/thank-you?checkout=${checkoutId}`);
        return;
      }
      const refund = error instanceof Error && error.message === 'REFUND_REQUIRED';
      // Next attempt is a new request; the server reuses the same live checkout
      // if the cart is unchanged, or replaces it if the cart changed.
      checkoutKey.current = newCheckoutKey();
      // The server named the line it cannot sell. Nothing was held and no payment
      // order exists: mark only that line, and block payment until it is removed.
      if (error instanceof CheckoutLineError && error.productId && lines.some((l) => l.item.productId === error.productId)) {
        const failed = error.productId;
        setServerTotal(null);
        setLines((prev) => prev.map((line) => (line.item.productId === failed
          ? { ...line, status: 'unavailable', message: error.message }
          : { ...line, status: 'pending', message: undefined })));
        return;
      }
      setLines((prev) => updateAll(prev, {
        status: 'error',
        message: refund ? t('pay.refunded') : error instanceof Error && /cancelled/i.test(error.message) ? t('pay.cancelled') : error instanceof Error ? error.message : t('pay.failed'),
      }));
      if (refund && checkoutId) router.push(`/receipts/${checkoutId}`);
    } finally {
      runningRef.current = false;
      setRunning(false);
      setDone(true);
    }
  }

  if (!authChecked) {
    return (
      <main className="page-pad">
        <section className="container" style={{ maxWidth: 560 }}>
          <p role="status">{t('checkout.checking')}</p>
        </section>
      </main>
    );
  }

  if (lines.length === 0) {
    return (
      <main className="page-pad">
        <section className="container" style={{ maxWidth: 560 }}>
          <div className="card stack" style={{ textAlign: 'center' }}>
            <p>{done ? t('checkout.processed') : t('checkout.empty')}</p>
            <Link href="/catalogue" className="btn btn--primary">{t('cart.browse')}</Link>
          </div>
        </section>
      </main>
    );
  }

  // The server's total is authoritative once a checkout exists; before that, the cart's estimate is shown.
  const total = serverTotal ?? lines.reduce((sum, l) => sum + l.item.unitPrice * l.item.quantity, 0);
  const blocked = lines.some((l) => l.status === 'unavailable');

  function removeLine(productId: string) {
    cart.remove(productId);
    setServerTotal(null);
    setDone(false); // the lines re-sync from the cart
    setLines((prev) => prev.filter((l) => l.item.productId !== productId).map((l) => ({ ...l, status: 'pending', message: undefined })));
  }

  return (
    <main className="page-pad">
      <section className="container" style={{ maxWidth: 640 }}>
        <p className="eyebrow">{locale === 'bn' ? FESTIVAL_BN : FESTIVAL}</p>
        <h1 className="h2">{t('checkout.title')}</h1>
        <p className="muted">{t('checkout.intro')}</p>
        <OnlineBookingClosed />
        <p className="banner" role="note"><strong>{t('terms.title')}.</strong> {t('checkout.pickup')}</p>
        <p className="banner banner--err" role="note">{t('checkout.noRefunds')}</p>

        <div className="stack">
          {lines.map((line) => (
            <article key={line.item.productId} className="card stack stack--sm">
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '.75rem', flexWrap: 'wrap' }}>
                <div className="book-plan">
                  <AuditoriumSketch category={line.item.category} />
                  <div>
                  <p className="eyebrow">{kindLabel(locale, line.item.kind)} · {zoneLabel(locale, line.item.category)}</p>
                  <h3 className="h3">{productDisplayName(line.item.name, line.item.kind, line.item.category, locale)}</h3>
                  {line.item.showTitle && (
                    <p className="muted">
                      {line.item.showTitle} · {new Date(line.item.startsAt).toLocaleString(dl, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })}
                    </p>
                  )}
                  <p>{line.item.quantity} × {money(line.item.unitPrice, dl)}</p>
                  </div>
                </div>
                <span
                  className={`banner ${line.status === 'error' ? 'banner--err' : line.status === 'confirmed' ? 'banner--ok' : ''}`}
                  role="status"
                >
                  {t(STATUS_KEYS[line.status])}
                </span>
              </div>
              {line.status === 'unavailable' && (
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                  <p className="banner banner--err" style={{ margin: 0 }}>{line.message}</p>
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => removeLine(line.item.productId)}>{t('checkout.removeLine')}</button>
                </div>
              )}
            </article>
          ))}

          {!blocked && lines[0]?.message && (
            <p role={lines[0].status === 'error' ? 'alert' : 'status'} className={lines[0].status === 'error' ? 'banner banner--err' : 'muted'}>
              {lines[0].status === 'confirmed' ? t('checkout.ref', { ref: lines[0].message }) : lines[0].message}
            </p>
          )}
          {blocked && <p role="alert" className="banner banner--err">{t('checkout.blocked')}</p>}

          <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 700 }}>
            <span>{t('cart.total')}</span>
            <span>{money(total, dl)}</span>
          </div>

          <form className="card stack" onSubmit={(event) => { event.preventDefault(); void runCheckout(); }} noValidate>
            <h2 className="h3">{t('checkout.buyer')}</h2>
            <label className="field">
              <span>{t('checkout.name')}</span>
              <input name="buyerName" autoComplete="name" required value={buyer.name} disabled={running} aria-invalid={Boolean(buyerError && !buyer.name.trim()) || undefined} onChange={(event) => setBuyer((current) => ({ ...current, name: event.target.value }))} />
            </label>
            <label className="field">
              <span>{t('checkout.email')}</span>
              <input name="buyerEmail" type="email" autoComplete="email" required value={me.contact?.includes('@') ? me.contact : buyer.email} readOnly={Boolean(me.contact?.includes('@'))} disabled={running} aria-invalid={Boolean(buyerError && !(me.contact?.includes('@') ? me.contact : buyer.email).trim()) || undefined} onChange={(event) => { if (!me.contact?.includes('@')) setBuyer((current) => ({ ...current, email: event.target.value })); }} />
              {me.contact?.includes('@') && <small className="muted">{t('checkout.emailLocked')}</small>}
            </label>
            <label className="field">
              <span>{t('checkout.phone')}</span>
              <input name="buyerPhone" type="tel" autoComplete="tel" inputMode="tel" required value={buyer.phone} disabled={running} aria-invalid={Boolean(buyerError && buyer.phone.replace(/\D/g, '').length < 10) || undefined} onChange={(event) => setBuyer((current) => ({ ...current, phone: event.target.value }))} />
            </label>
            {buyerError && <p role="alert" className="banner banner--err">{buyerError}</p>}
            {blocked ? (
              <Link href="/cart" className="btn btn--ghost btn--block">{t('checkout.editCart')}</Link>
            ) : (
              <button type="submit" className="btn btn--primary btn--block" disabled={running}>
                {running ? t('checkout.processing') : t('checkout.pay', { amount: money(total, dl) })}
              </button>
            )}
          </form>

          <p className="muted" style={{ margin: 0 }}>{t('checkout.pickup')}</p>

          {/* Email-only accounts may buy; a verified mobile only adds the SMS confirmation (offered only while the server has mobile features on). */}
          {me.mobileEnabled && me.contact?.includes('@') && !me.mobile && !running && (
            <MobileVerify onVerified={(mobile) => setMe((current) => ({ ...current, mobile }))} />
          )}

          {done && lines.some((l) => l.status === 'error') && (
            <p className="muted">{t('checkout.retryHint')}</p>
          )}
        </div>
      </section>
    </main>
  );
}
