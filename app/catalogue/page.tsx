'use client';

import Link from 'next/link';
import { Clock, Storefront, Ticket, UsersThree } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AUDITORIUM_HOUSE_CATALOGUE, DEFAULT_VENUE, DEFAULT_VENUE_BN, FESTIVAL, FESTIVAL_BN, STAGE_PHOTOS } from '@/lib/brand';
import AuditoriumMap, { type AuditoriumCategory, type AuditoriumZone } from '@/components/AuditoriumMap';
import { useCart } from '@/components/CartProvider';
import { useLocale } from '@/components/LocaleProvider';
import { dateLocale, localized, productDisplayName, zoneLabel, zoneWhere, type MessageKey } from '@/lib/i18n';
import type { SeasonPricing } from '@/lib/pricing';
import SeasonPrice from '@/components/SeasonPrice';
import { performanceStatus, STATUS_KEY } from '@/lib/performance-status';
import ProgrammeDetails, { ProgrammeTitleCard } from '@/components/ProgrammeDetails';
import { pickLocalized } from '@/lib/programme-content';
import OnlineBookingClosed, { type SalesControls } from '@/components/OnlineBookingClosed';

type Show = {
  id: string; title: string; title_bn: string; troupe: string; synopsis: string; synopsis_bn: string; starts_at: string; genre: string; artwork?: string;
  /** English and Bengali subtitle, credits, cast and full synopsis, as saved in the admin panel. */
  programme_content?: unknown;
};
type Product = {
  id: string;
  name: string;
  name_bn: string;
  category: string;
  kind: 'DAILY' | 'SEASON';
  price: number;
  version: number;
  available: number;
  coverage: { id: string; title: string; starts_at: string }[];
  /** Server-decided (availability.ts): only SELLABLE can be added to the cart. */
  state?: 'SELLABLE' | 'SOLD_OUT' | 'CLOSED';
  /** Set when an administrator closed online booking (Booking Sales Management or the programme's sales switch). */
  closedReason?: 'ONLINE_BOOKING_CLOSED';
  /** All Together only, server-computed (pricing.ts): the shared per-programme price × programmes. */
  pricing?: SeasonPricing;
  /** Daily only: the zone's online seats (performance-card status tag). */
  capacity?: number;
};

const money = (paise: number, locale: string) => `₹${(paise / 100).toLocaleString(locale)}`;
/** "Sat, 19 Dec 2026" in IST (the booking details show the same day as "19 Dec 2026"). */
function cardDate(iso: string, locale: string) {
  const parts = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).formatToParts(new Date(iso));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('weekday')}, ${part('day')} ${part('month')} ${part('year')}`;
}
const ZONE_ORDER: AuditoriumCategory[] = ['Premier', 'Superior', 'Balcony'];
/** Short location for the seat-map legend ("Ground floor, front"). */
const ZONE_SHORT: Record<AuditoriumCategory, MessageKey> = { Premier: 'map.premierShort', Superior: 'map.superiorShort', Balcony: 'map.balconyShort' };
/** The text unchanged, with its first occurrence of `phrase` (if any) in bold. */
function emphasize(text: string, phrase: string) {
  const at = phrase ? text.indexOf(phrase) : -1;
  if (at < 0) return text;
  return <>{text.slice(0, at)}<strong>{phrase}</strong>{text.slice(at + phrase.length)}</>;
}

export default function CataloguePage() {
  const cart = useCart();
  const { locale, t } = useLocale();
  const dl = dateLocale(locale);
  const [data, setData] = useState<{ shows: Show[]; products: Product[]; festival?: { name: string; name_bn?: string; venue: string; theater_photo?: string }; salesControls?: SalesControls }>();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<{ title: string; description: string; kind: string; showId?: string; productId?: string }[]>([]);
  const [error, setError] = useState('');
  const [selectedShowId, setSelectedShowId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [pickedZone, setPickedZone] = useState<string | null>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const [railScroll, setRailScroll] = useState({ overflow: false, left: false, right: false, thumb: 1, pos: 0 });

  useEffect(() => {
    let cancelled = false;

    async function load(attempt = 0) {
      try {
        const response = await fetch('/api/catalogue', { cache: 'no-store' });
        if (!response.ok) throw new Error(`catalogue ${response.status}`);
        const body = await response.json();
        if (!cancelled) {
          setData(body);
          setError('');
        }
      } catch {
        if (cancelled) return;
        if (attempt < 4) {
          await new Promise((resolve) => setTimeout(resolve, 400 * 2 ** attempt));
          return load(attempt + 1);
        }
        setError(t('catalogue.error'));
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [t]);

  useEffect(() => {
    const value = query.trim();
    if (value.length < 2) return;
    const timer = setTimeout(() => {
      fetch(`/api/catalogue/search?q=${encodeURIComponent(value)}`)
        .then((response) => response.json())
        .then((body) => setResults(body.results || []))
        .catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);

  // A programme can be opened directly: /catalogue?show=<id> (the URL follows the selection).
  useEffect(() => {
    try {
      const fromUrl = new URLSearchParams(window.location.search).get('show');
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (fromUrl) setSelectedShowId(fromUrl);
    } catch {
      // ignore
    }
  }, []);

  function selectShow(id: string) {
    setSelectedShowId(id);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('show', id);
      window.history.replaceState(window.history.state, '', url);
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 3200);
    return () => clearTimeout(timer);
  }, [notice]);

  const shows = useMemo(() => [...(data?.shows || [])].sort((a, b) => +new Date(a.starts_at) - +new Date(b.starts_at)), [data]);
  const products = useMemo(() => data?.products || [], [data]);
  const visibleResults = query.trim().length >= 2 ? results : [];
  const venueRaw = data?.festival?.venue || DEFAULT_VENUE;
  const venue = locale === 'bn' && venueRaw === DEFAULT_VENUE ? DEFAULT_VENUE_BN : venueRaw;
  const festivalName = localized(
    data?.festival?.name || FESTIVAL,
    data?.festival?.name_bn || FESTIVAL_BN,
    locale,
  );

  // An unknown or no longer listed id (old link) falls back to the first programme.
  const effectiveShowId = (selectedShowId && shows.some((show) => show.id === selectedShowId) ? selectedShowId : shows[0]?.id) ?? null;
  const selectedShow = shows.find((show) => show.id === effectiveShowId) ?? null;

  useEffect(() => {
    const rail = railRef.current;
    if (!rail || shows.length === 0) {
      setRailScroll({ overflow: false, left: false, right: false, thumb: 1, pos: 0 });
      return;
    }
    function update() {
      const el = railRef.current;
      if (!el) return;
      const max = el.scrollWidth - el.clientWidth;
      const overflow = max > 4;
      setRailScroll({
        overflow,
        left: overflow && el.scrollLeft > 4,
        right: overflow && el.scrollLeft < max - 4,
        // Scroll progress bar under the rail: visible share and position.
        thumb: el.scrollWidth > 0 ? Math.min(1, el.clientWidth / el.scrollWidth) : 1,
        pos: max > 0 ? Math.min(1, Math.max(0, el.scrollLeft / max)) : 0,
      });
    }
    update();
    // Images can change scrollWidth after first paint.
    const images = rail.querySelectorAll('img');
    images.forEach((img) => {
      if (!img.complete) img.addEventListener('load', update, { once: true });
    });
    rail.addEventListener('scroll', update, { passive: true });
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    resize?.observe(rail);
    window.addEventListener('resize', update);
    return () => {
      rail.removeEventListener('scroll', update);
      resize?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [shows.length, data]);

  function scrollRail(direction: 1 | -1) {
    const rail = railRef.current;
    if (!rail) return;
    const step = Math.max(rail.clientWidth * 0.75, 280);
    const reduceMotion = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    rail.scrollBy({ left: direction * step, behavior: reduceMotion ? 'auto' : 'smooth' });
  }

  const zones: AuditoriumZone[] = useMemo(() => {
    if (!selectedShow) return [];
    return ZONE_ORDER.map((category) => {
      const product = products.find((p) => p.kind === 'DAILY' && p.category === category && p.coverage.some((c) => c.id === selectedShow.id));
      const season = products.find((p) => p.kind === 'SEASON' && p.category === category);
      return {
        category,
        productId: product?.id ?? null,
        price: product?.price ?? 0,
        available: product?.state === 'SELLABLE' ? product.available : 0,
        closed: product?.state === 'CLOSED',
        onlineClosed: product?.closedReason === 'ONLINE_BOOKING_CLOSED',
        seasonPrice: season?.price ?? null,
        seasonAvailable: season?.available ?? null,
      };
    });
  }, [products, selectedShow]);

  const [now] = useState(() => Date.now());
  const dailyClosed = selectedShow ? new Date(selectedShow.starts_at).getTime() <= now : false;
  // Every daily zone of this programme closed online by an admin while online and daily booking are
  // otherwise open (the master and daily switches have their own notice). Not for a programme that
  // has started, is sold out, or whose sales window ended, nor when only some zones are closed.
  const controls = data?.salesControls;
  const programmeZones = zones.filter((zone) => zone.productId);
  const programmeClosedOnline = !dailyClosed && Boolean(controls?.onlineBookingOpen && controls.dailySalesOpen)
    && programmeZones.length > 0 && programmeZones.every((zone) => zone.closed && zone.onlineClosed);
  // Card tags from the same daily-ticket states and seat counts the zone list below shows.
  const showStatus = useMemo(() => new Map(shows.map((show) => [show.id, performanceStatus(
    products.filter((p) => p.kind === 'DAILY' && p.coverage.some((c) => c.id === show.id))
      .map((p) => ({ state: p.state, available: p.available, capacity: p.capacity })),
    show.starts_at, now,
  )])), [shows, products, now]);
  const seasonLines = ZONE_ORDER.map((category) => {
    const product = products.find((p) => p.kind === 'SEASON' && p.category === category);
    return { category, product: product ?? null };
  });

  function showStill(show: Show, index: number) {
    const art = show.artwork;
    if (art && (art.startsWith('/') || art.startsWith('http'))) return art;
    return STAGE_PHOTOS[index % STAGE_PHOTOS.length];
  }

  function handleAddSeason(product: Product) {
    const outcome = cart.add({
      productId: product.id,
      name: productDisplayName(localized(product.name, product.name_bn, locale), product.kind, product.category, locale),
      category: product.category,
      kind: product.kind,
      showTitle: t('catalogue.season'),
      // The season's own first covered performance (not the festival's first show).
      startsAt: product.coverage[0]?.starts_at || shows[0]?.starts_at || new Date().toISOString(),
      unitPrice: product.price,
      version: product.version,
    });
    setNotice(
      outcome.ok
        ? t('catalogue.addedSeason', { category: zoneLabel(locale, product.category) })
        : outcome.message || t('catalogue.addFail'),
    );
  }

  function addLine(product: Product, showTitle: string, startsAt: string, added: string) {
    const outcome = cart.add({
      productId: product.id,
      name: productDisplayName(localized(product.name, product.name_bn, locale), product.kind, product.category, locale),
      category: product.category,
      kind: product.kind,
      showTitle,
      startsAt,
      unitPrice: product.price,
      version: product.version,
    });
    setNotice(outcome.ok ? added : outcome.message || t('catalogue.addFail'));
  }

  function handleAddDaily(zone: AuditoriumZone) {
    if (!selectedShow || !zone.productId || zone.available <= 0) return;
    const product = products.find((p) => p.id === zone.productId);
    if (!product) return;
    addLine(
      product,
      localized(selectedShow.title, selectedShow.title_bn, locale),
      selectedShow.starts_at,
      t('catalogue.added', { category: zoneLabel(locale, zone.category), title: localized(selectedShow.title, selectedShow.title_bn, locale) }),
    );
  }

  function handleAddSeasonFor(category: string) {
    const product = products.find((p) => p.kind === 'SEASON' && p.category === category);
    if (!product || product.available <= 0) return;
    handleAddSeason(product);
  }

  return (
    <main className="catalogue-page">
      <section className="container catalogue-page__intro">
        <p className="eyebrow">{t('catalogue.eyebrow', { venue })}</p>
        <h1>{t('catalogue.title')}</h1>
        <p className="catalogue-page__lede">
          {t('catalogue.intro', { festival: festivalName, venue })}
        </p>
        {data && <OnlineBookingClosed controls={data.salesControls ?? null} />}

        <div className="catalogue-page__search-wrap">
          <span className="catalogue-search-icon" aria-hidden="true">🔍</span>
          <input
            className="catalogue-page__search"
            aria-label={t('catalogue.search')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('catalogue.searchPlaceholder')}
          />
        </div>

        {visibleResults.length > 0 && (
          <div className="stack stack--sm catalogue-page__results">
            {visibleResults.map((result) => {
              const key = `${result.kind}-${result.productId || result.showId || result.title}`;
              if (result.kind === 'show' && result.showId) {
                // The programme's own title and summary in the selected language (fallback: the other language).
                const hit = shows.find((item) => item.id === result.showId);
                const summary = hit ? pickLocalized({ en: hit.synopsis, bn: hit.synopsis_bn }, locale) : null;
                return (
                  <button
                    key={key}
                    type="button"
                    className="card catalogue-search-hit"
                    onClick={() => {
                      selectShow(result.showId!);
                      setQuery('');
                      setResults([]);
                    }}
                  >
                    <strong>{hit ? localized(hit.title, hit.title_bn, locale) : result.title}</strong>
                    <p className="muted" lang={summary && summary.lang !== locale ? summary.lang : undefined}>{summary ? summary.text : result.description}</p>
                  </button>
                );
              }
              if (result.productId) {
                const product = products.find((p) => p.id === result.productId);
                return (
                  <article key={key} className="card catalogue-search-hit">
                    <strong>{result.title}</strong>
                    <p className="muted">{result.description}</p>
                    {product && product.available > 0 ? (
                      <button type="button" className="btn btn--ghost" onClick={() => {
                        const show = shows.find((item) => product.coverage.some((c) => c.id === item.id));
                        addLine(
                          product,
                          product.kind === 'SEASON' ? t('catalogue.season') : localized(show?.title || product.name, show?.title_bn || product.name_bn, locale),
                          show?.starts_at || shows[0]?.starts_at || new Date().toISOString(),
                          product.kind === 'SEASON'
                            ? t('catalogue.addedSeason', { category: zoneLabel(locale, product.category) })
                            : t('catalogue.added', { category: zoneLabel(locale, product.category), title: show?.title || product.name }),
                        );
                      }}>
                        {t('catalogue.addToCart')}
                      </button>
                    ) : null}
                  </article>
                );
              }
              return (
                <article key={key} className="card">
                  <strong>{result.title}</strong>
                  <p className="muted">{result.description}</p>
                </article>
              );
            })}
          </div>
        )}

        {query.trim().length >= 2 && visibleResults.length === 0 && (
          <p className="muted" role="status">{t('catalogue.searchEmpty')}</p>
        )}

        {error && <p role="alert" className="alert alert--error">{error}</p>}
        {!data && !error && <p role="status">{t('catalogue.loading')}</p>}
      </section>

      {shows.length > 0 && selectedShow && (
        <section className="container catalogue-page__shows">
          <h2 className="catalogue-page__shows-title">{t('catalogue.choose')}</h2>
          <div className={`pick-rail-wrap${railScroll.overflow ? ' pick-rail-wrap--scrollable' : ''}${railScroll.left ? ' pick-rail-wrap--left' : ''}${railScroll.right ? ' pick-rail-wrap--right' : ''}`}>
            {railScroll.overflow && (
              <button
                type="button"
                className="pick-rail__arrow pick-rail__arrow--prev"
                aria-label={t('catalogue.scrollPrev')}
                disabled={!railScroll.left}
                onClick={() => scrollRail(-1)}
              >
                <span aria-hidden="true">‹</span>
              </button>
            )}
            <div ref={railRef} className="pick-rail" role="tablist" aria-label={t('catalogue.performances')}>
              {shows.map((show, index) => (
                <button
                  key={show.id}
                  type="button"
                  role="tab"
                  aria-selected={effectiveShowId === show.id}
                  onClick={() => selectShow(show.id)}
                  className={`show-rail${effectiveShowId === show.id ? ' show-rail--on' : ''}`}
                >
                  <img src={showStill(show, index)} alt="" />
                  <span className="show-rail__body">
                    <span className="show-rail__title">{localized(show.title, show.title_bn, locale)}</span>
                    <time className="show-rail__when" dateTime={show.starts_at}>
                      <span className="show-rail__date">
                        {cardDate(show.starts_at, dl)}
                      </span>
                      <span className="show-rail__time">
                        {new Date(show.starts_at).toLocaleTimeString(dl, { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}
                      </span>
                    </time>
                    {showStatus.get(show.id) && (
                      <span className={`show-rail__tag show-rail__tag--${showStatus.get(show.id)!.toLowerCase().replace('_', '-')}`}>
                        {t(STATUS_KEY[showStatus.get(show.id)!])}
                      </span>
                    )}
                  </span>
                </button>
              ))}
            </div>
            {railScroll.overflow && (
              <button
                type="button"
                className="pick-rail__arrow pick-rail__arrow--next"
                aria-label={t('catalogue.scrollNext')}
                disabled={!railScroll.right}
                onClick={() => scrollRail(1)}
              >
                <span aria-hidden="true">›</span>
              </button>
            )}
          </div>
          {railScroll.overflow && (
            <div className="pick-rail__progress" aria-hidden="true">
              <span style={{ width: `${railScroll.thumb * 100}%`, left: `${railScroll.pos * (1 - railScroll.thumb) * 100}%` }} />
            </div>
          )}

          {/* One outer container for the programme and its daily tickets (a divider between them). */}
          <div className="programme-panel">
          <article className="pick spotlight" aria-label={localized(selectedShow.title, selectedShow.title_bn, locale)}>
            {/* 1 — the programme. Desktop: poster | title, time and credits | About the drama.
                Phones: poster beside the title, credit tiles, About the drama, then Cast & Credits. */}
            <div className="spotlight__grid">
              <div className="spotlight__identity">
                <ProgrammeTitleCard
                  show={selectedShow}
                  locale={locale}
                  posterSrc={showStill(selectedShow, Math.max(0, shows.findIndex((s) => s.id === selectedShow.id)))}
                  genre={selectedShow.genre}
                  troupe={selectedShow.troupe}
                  when={new Date(selectedShow.starts_at).toLocaleString(dl, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })}
                  whenIso={selectedShow.starts_at}
                  date={cardDate(selectedShow.starts_at, dl)}
                  time={new Date(selectedShow.starts_at).toLocaleTimeString(dl, { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}
                />
                <ProgrammeDetails key={`${selectedShow.id}-highlights`} show={selectedShow} locale={locale} parts="highlights" />
              </div>
              {/* Follows the header language switcher (LocaleProvider), like everything else on the page. */}
              <div id="spotlight-credits" className="spotlight__credits">
                {/* Phones: a visible heading for the full credits (desktop shows them under the title). */}
                <h4 className="spotlight__credits-title"><UsersThree aria-hidden="true" />{t('programme.castCredits')}</h4>
                <ProgrammeDetails key={`${selectedShow.id}-credits`} show={selectedShow} locale={locale} parts="credits" />
              </div>
              <div id="spotlight-story" className="spotlight__story">
                <ProgrammeDetails key={`${selectedShow.id}-story`} show={selectedShow} locale={locale} parts="story" />
              </div>
            </div>
          </article>

          {/* 2 — daily tickets: the hall plan and its legend beside the three zones. */}
          <section className="seats" aria-labelledby="seats-title">
            <header className="seats__head">
              <Ticket className="seats__icon" aria-hidden="true" />
              <h3 id="seats-title" className="seats__title">{t('catalogue.seatsTitle')}</h3>
              <p className="seats__hint">{t('catalogue.seatsHint')}</p>
              {data?.salesControls?.onlineBookingOpen && <OnlineBookingClosed controls={data.salesControls} scope="daily" />}
            </header>
            <div className="seats__body">
              <div className="seats__map">
                <AuditoriumMap
                  compact
                  zones={zones}
                  selectedProductId={zones.find((zone) => zone.category === pickedZone)?.productId ?? null}
                  onSelectZone={(zone) => setPickedZone(zone.category)}
                />
              </div>
              <ul className="seats__legend" aria-hidden="true">
                {ZONE_ORDER.map((category) => (
                  <li key={category}>
                    <span className={`auditorium__dot auditorium__dot--${category.toLowerCase()}`} />
                    <span>
                      <strong>{zoneLabel(locale, category)}</strong>
                      <small>({t(ZONE_SHORT[category])})</small>
                    </span>
                  </li>
                ))}
              </ul>
              <div className="pick__ticket-col seats__zones">
                <ul className="pick__zones zone-rows">
                  {zones.map((zone) => {
                    const closed = dailyClosed || zone.closed;
                    const state = closed ? 'closed' : zone.available > 0 ? 'available' : 'sold-out';
                    return (
                      <li key={zone.category} className={`zone-row zone-row--${zone.category.toLowerCase()}${closed ? ' zone-row--closed' : ''}${pickedZone === zone.category ? ' pick__zone--on' : ''}`}>
                        <div className="zone-row__info">
                          <strong className="zone-row__name">{zoneLabel(locale, zone.category)}</strong>
                          <p className="zone-row__where">
                            <span className="zone-row__where-long">{zoneWhere(locale, zone.category)}</span>
                            {/* Phones: the short location ("Ground floor, front"). */}
                            <span className="zone-row__where-short">{t(ZONE_SHORT[zone.category])}</span>
                          </p>
                        </div>
                        <p className="zone-row__price">
                          <span className="zone-row__price-label">{t('catalogue.daily')}</span>
                          <strong>{money(zone.price, dl)}</strong>
                        </p>
                        <span className={`zone-card__badge zone-card__badge--${state} zone-row__badge`}>
                          {closed ? t(zone.onlineClosed ? 'catalogue.onlineClosed' : 'catalogue.closed') : zone.available > 0 ? t('map.available', { count: zone.available }) : t('map.soldOut')}
                        </span>
                        <div className="pick__actions zone-row__action">
                          <button type="button" className="btn btn--primary btn--sm" disabled={closed || zone.available <= 0 || !zone.productId} onClick={() => handleAddDaily(zone)}>
                            {closed ? t(zone.onlineClosed ? 'catalogue.onlineClosed' : 'catalogue.closed') : zone.available > 0 ? t('catalogue.addDaily') : t('catalogue.soldOut')}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
                {/* This programme's online booking closed by an admin (Booking Sales Management): send people to the hall's counter. */}
                {programmeClosedOnline && (
                  <p className="pick__note seats__counter" role="note" data-testid="counter-note">
                    <Storefront className="seats__counter-icon" aria-hidden="true" />
                    <span>{emphasize(t('catalogue.counterNote'), t('catalogue.counterEmphasis'))}</span>
                  </p>
                )}
                <p className="alert alert--info pick__note seats__hold" role="note">
                  <Clock className="seats__hold-icon" aria-hidden="true" />
                  <span>{emphasize(t('cart.holdInfo'), t('cart.holdEmphasis'))}</span>
                </p>
                {notice && <p role="status" className="alert alert--info pick__note">{notice}</p>}
                {cart.count > 0 && (
                  <Link href="/cart" className="btn btn--primary seats__cart">{t('book.reserve')}</Link>
                )}
              </div>
            </div>
          </section>
          </div>

          {/* 3 — the season pass: its own product, its own look. */}
          <section className="season-panel card" aria-labelledby="season-title">
            <div className="season-panel__copy">
              <p className="season-panel__badge">{t('catalogue.season')}</p>
              <h3 id="season-title">{t('catalogue.seasonTitle')}</h3>
              <p className="muted">{t('catalogue.seasonHint')}</p>
              {data?.salesControls?.onlineBookingOpen && <OnlineBookingClosed controls={data.salesControls} scope="season" />}
            </div>
            <div className="season-panel__body">
              <figure className="season-panel__plan">
                <img className="auditorium__plan auditorium__plan--compact" src={AUDITORIUM_HOUSE_CATALOGUE} alt="Auditorium plan: Front block in front of the stage, Second block behind it, First floor above" />
                <ul className="season-panel__legend" aria-hidden="true">
                  {ZONE_ORDER.map((category) => (
                    <li key={category}><span className={`auditorium__dot auditorium__dot--${category.toLowerCase()}`} />{zoneLabel(locale, category)}</li>
                  ))}
                </ul>
              </figure>
              <ul className="pick__zones season-cards">
                {seasonLines.map((line) => {
                  // Server-decided (availability.ts): CLOSED when any covered performance can no longer be sold.
                  const seasonClosed = line.product?.state === 'CLOSED';
                  const closedLabel = t(line.product?.closedReason === 'ONLINE_BOOKING_CLOSED' ? 'catalogue.onlineClosed' : 'catalogue.closed');
                  const available = line.product?.state === 'SELLABLE' ? line.product.available : 0;
                  const closed = seasonClosed || available <= 0 || !line.product;
                  const state = seasonClosed ? 'closed' : available > 0 ? 'available' : 'sold-out';
                  return (
                    <li key={line.category} className={`season-card season-card--${line.category.toLowerCase()}`}>
                      <div className="season-card__head">
                        <strong className="season-card__name">{zoneLabel(locale, line.category)}</strong>
                        <p className="season-card__where">{zoneWhere(locale, line.category)}</p>
                      </div>
                      {line.product && <SeasonPrice price={line.product.price} pricing={line.product.pricing} />}
                      <div className="season-card__foot">
                        <span className={`zone-card__badge zone-card__badge--${state}`}>
                          {seasonClosed ? closedLabel : available > 0 ? t('map.available', { count: available }) : t('map.soldOut')}
                        </span>
                        <div className="pick__actions">
                          <button type="button" className="btn btn--gold btn--sm" disabled={closed} onClick={() => handleAddSeasonFor(line.category)}>
                            {seasonClosed ? closedLabel : available > 0 ? t('catalogue.addSeason') : t('catalogue.soldOut')}
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          </section>
        </section>
      )}
    </main>
  );
}
