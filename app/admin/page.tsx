'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AUDITORIUM_HOUSE, AUDITORIUM_PHOTO } from '@/lib/brand';
import { fromLocalInput, toLocalInput } from '@/lib/ist-input';
import { contentGaps } from '@/lib/programme-content';
import ProgrammeEditor, { type EditorShow } from '@/components/admin/ProgrammeEditor';
import InventoryPanel from '@/components/admin/InventoryPanel';
import AvailabilityPanel from '@/components/admin/AvailabilityPanel';
import SeasonsPanel from '@/components/admin/SeasonsPanel';
import StaffPanel from '@/components/admin/StaffPanel';
import MetricsPanel from '@/components/admin/MetricsPanel';
import PricingPanel from '@/components/admin/PricingPanel';
import ScannerPanel from '@/components/admin/ScannerPanel';
import SalesPanel from '@/components/admin/SalesPanel';
import HandoverLogsPanel from '@/components/admin/HandoverLogsPanel';
import { zoneLabel } from '@/lib/i18n';

type Tab = 'festival' | 'shows' | 'availability' | 'seasons' | 'prices' | 'zones' | 'inventory' | 'staff' | 'metrics' | 'sales' | 'scanner' | 'handover';
/** What each role can open. The UI only mirrors this: every admin API checks the role itself. */
const TABS: { id: Tab; label: string; roles: string[] }[] = [
  { id: 'festival', label: 'Festival & theatre', roles: ['owner', 'inventory'] },
  { id: 'shows', label: 'Dramas', roles: ['owner', 'inventory'] },
  { id: 'availability', label: 'Availability', roles: ['owner', 'inventory'] },
  { id: 'seasons', label: 'Seasons', roles: ['owner', 'inventory'] },
  { id: 'prices', label: 'Ticket prices', roles: ['owner', 'inventory'] },
  { id: 'inventory', label: 'Inventory', roles: ['owner', 'inventory'] },
  { id: 'zones', label: 'Auditorium zones', roles: ['owner', 'inventory'] },
  { id: 'staff', label: 'Staff', roles: ['owner'] },
  { id: 'metrics', label: 'Metrics', roles: ['owner', 'inventory', 'finance'] },
  { id: 'sales', label: 'Booking Sales Management', roles: ['owner', 'inventory'] },
  { id: 'scanner', label: 'Scanner Management', roles: ['owner', 'inventory'] },
  { id: 'handover', label: 'Scan & Handover Logs', roles: ['owner', 'inventory', 'finance', 'desk'] },
];
const CATALOGUE_ROLES = ['owner', 'inventory'];
/** Tabs that show the festival / programme / product catalogue. A catalogue failure is shown only here. */
const CATALOGUE_TABS = ['festival', 'shows', 'prices', 'zones', 'metrics'];
const CATALOGUE_TIMEOUT_MS = 20000;

type Festival = {
  id: string;
  name: string;
  name_bn: string;
  venue: string;
  address: string;
  status: string;
  contact_email: string;
  terms: string;
  hold_minutes: number;
  max_quantity: number;
  theater_photo?: string;
  booking_opens_at?: string | null;
  season_closes_at?: string | null;
};

type Show = {
  id: string;
  title: string;
  title_bn: string;
  troupe: string;
  synopsis: string;
  synopsis_bn: string;
  starts_at: string;
  runtime: number;
  genre: string;
  status: string;
  language: string;
  artwork: string;
  sales_closes_at?: string | null;
  /** All Together — Every Play inclusion (programme-inclusion.ts), from /api/admin/shows. */
  all_together?: 'INCLUDED' | 'EXCLUDED' | 'PARTIAL' | 'NO_PASS';
  /** English and Bengali subtitle, credits, cast and full synopsis (programme-content.ts). */
  programme_content?: unknown;
  version?: number;
};

const INCLUSION_LABEL: Record<NonNullable<Show['all_together']>, string> = {
  INCLUDED: 'In All Together', EXCLUDED: 'Not in All Together', PARTIAL: 'In All Together (some zones only)', NO_PASS: 'No All Together pass yet',
};

type Product = {
  id: string;
  name: string;
  name_bn: string;
  category: string;
  kind: string;
  price: number;
  version: number;
  enabled: boolean;
  show_id: string | null;
  available: number;
};

const money = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;
function isPosterUrl(artwork: string) {
  return artwork.startsWith('/') || artwork.startsWith('http');
}

export default function AdminPage() {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [profile, setProfile] = useState<{ contact: string; name: string; role: string } | null>(null);
  const [festival, setFestival] = useState<Festival | null>(null);
  const [shows, setShows] = useState<Show[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [tab, setTab] = useState<Tab>('festival');
  const router = useRouter();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  /** Why the catalogue could not be loaded ('' = loaded or not needed). Independent of the other tabs. */
  const [catalogueError, setCatalogueError] = useState('');
  const [catalogueLoading, setCatalogueLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editingShow, setEditingShow] = useState<Show | null>(null);
  const [creating, setCreating] = useState(false);
  /** The programme editor has unsaved changes: leaving it (another drama, another tab) asks first. */
  const [editorDirty, setEditorDirty] = useState(false);
  /** Migration 0013 applied (bilingual programme details can be saved); from /api/admin/shows. */
  const [contentReady, setContentReady] = useState(true);
  const [theaterUpload] = useState('');
  const [inclusionFilter, setInclusionFilter] = useState<'all' | 'included' | 'excluded'>('all');
  const [deletingShow, setDeletingShow] = useState<Show | null>(null);
  /** One delete request at a time: state updates are not visible to a second click in the same tick. */
  const deleteInFlight = useRef(false);
  /** Whether new season-ticket sales are open (runtime setting, read-only here; null = could not be read). */
  const [seasonSales, setSeasonSales] = useState<{ open: boolean; setting: string } | null>(null);

  /**
   * The festival, programme and product catalogue. Each part loads on its own (with a timeout), so
   * one slow or failed part never hides the others, and a failure never affects Scanner Management,
   * the logs or any other tab: they load their own data.
   */
  const loadCatalogue = useCallback(async () => {
    setCatalogueLoading(true);
    const get = (url: string) => fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(CATALOGUE_TIMEOUT_MS) }).catch(() => null);
    const [fRes, sRes, pRes, ssRes] = await Promise.all([get('/api/admin/festival'), get('/api/admin/shows'), get('/api/admin/products'), get('/api/admin/festival/season-sales')]);
    setSeasonSales(ssRes?.ok ? await ssRes.json().catch(() => null) : null);
    const failed: string[] = [];
    if (fRes?.ok) setFestival((await fRes.json()).festival); else failed.push('festival settings');
    if (sRes?.ok) {
      const showsBody = await sRes.json();
      setShows(showsBody.shows || []);
      setContentReady(showsBody.programmeContentReady !== false);
    } else failed.push('programmes');
    if (pRes?.ok) setProducts((await pRes.json()).products || []); else failed.push('ticket products');
    setCatalogueError(failed.length ? `Could not load admin catalogue (${failed.join(', ')}). The server did not answer in time or was unavailable. Nothing was changed.` : '');
    setCatalogueLoading(false);
  }, []);

  const load = useCallback(async () => {
    setError('');
    const me = await fetch('/api/admin/me');
    if (me.status === 401) {
      setAllowed(false);
      return;
    }
    if (!me.ok) {
      setAllowed(false);
      setError('Admin access denied.');
      return;
    }
    const body = await me.json();
    if (body.role === 'customer') {
      setAllowed(false);
      setError('Staff sign-in required for the admin panel.');
      return;
    }
    // Gate staff work at the scanner; the dashboard is not theirs (its APIs refuse them too).
    if (body.role === 'scanner' || body.role === 'supervisor') {
      router.replace('/gate');
      return;
    }
    setProfile({ contact: body.contact, name: body.name, role: body.role });
    setAllowed(true);
    if (!CATALOGUE_ROLES.includes(body.role)) {
      const first = TABS.find((t) => t.roles.includes(body.role));
      if (first) setTab(first.id);
      return;
    }
    await loadCatalogue();
  }, [router, loadCatalogue]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load().catch(() => setAllowed(false));
  }, [load]);

  function confirmLeaveEditor() {
    return !editorDirty || window.confirm('You have unsaved changes to a programme. Discard them?');
  }

  async function saveFestival(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!festival) return;
    setBusy(true);
    setMessage('');
    setError('');
    const form = new FormData(event.currentTarget);
    const body = {
      name: String(form.get('name') || ''),
      nameBn: String(form.get('nameBn') || ''),
      venue: String(form.get('venue') || ''),
      address: String(form.get('address') || ''),
      contactEmail: String(form.get('contactEmail') || ''),
      terms: String(form.get('terms') || ''),
      status: String(form.get('status') || festival.status),
      holdMinutes: Number(form.get('holdMinutes') || festival.hold_minutes),
      maxQuantity: Number(form.get('maxQuantity') || festival.max_quantity),
      theaterPhoto: theaterUpload || String(form.get('theaterPhoto') || festival.theater_photo || AUDITORIUM_PHOTO),
      bookingOpensAt: String(form.get('bookingOpensAt') || '') ? fromLocalInput(String(form.get('bookingOpensAt'))) : '',
      seasonClosesAt: fromLocalInput(String(form.get('seasonClosesAt') || '')),
    };
    const res = await fetch('/api/admin/festival', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(data.error || 'Save failed.');
      return;
    }
    setMessage('Festival & theatre settings saved.');
    await load();
  }

  /** Include or exclude one programme in All Together (new purchases only; existing passes keep their programmes). */
  async function setInclusion(show: Show, include: boolean) {
    setBusy(true); setMessage(''); setError('');
    const res = await fetch(`/api/admin/shows/${show.id}/all-together`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ include }),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    if (!res || !res.ok) { setError((data as { error?: string }).error || 'Could not change All Together inclusion. Nothing was changed.'); return; }
    setMessage(include
      ? `"${show.title}" is now included in All Together — Every Play for new purchases.${(data as { unpublished?: boolean }).unpublished ? ' All Together sales pause until it is published.' : ''}`
      : `"${show.title}" is no longer included in All Together for new purchases. Passes already bought keep it.`);
    await load();
  }

  /** Programme editor saved (ProgrammeEditor): a new programme stays open for editing; the list refreshes. */
  function programmeSaved(saved: EditorShow, note: string, created: boolean) {
    setError('');
    setMessage(note);
    if (created) {
      setCreating(false);
      setEditingShow(saved as Show);
    }
    void load().catch(() => undefined);
  }

  /** The server decides: only a programme with no sales, holds, tickets, ledger or scans is deleted (catalogue.ts deleteShow). */
  async function deleteShow(show: Show) {
    if (deleteInFlight.current) return;
    deleteInFlight.current = true;
    setBusy(true);
    setMessage('');
    setError('');
    const res = await fetch(`/api/admin/shows/${show.id}`, { method: 'DELETE' }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    setDeletingShow(null);
    if (!res || !res.ok) {
      setBusy(false);
      deleteInFlight.current = false;
      setError(data.error || 'Could not delete the programme. Nothing was changed.');
      return;
    }
    if (editingShow?.id === show.id) setEditingShow(null);
    setShows((current) => current.filter((s) => s.id !== show.id));
    setMessage(`Programme "${show.title}" deleted.`);
    await load().catch(() => undefined);
    setBusy(false);
    deleteInFlight.current = false;
  }

  async function saveProduct(product: Product, priceRupees: number, enabled: boolean, name: string) {
    setBusy(true);
    setError('');
    setMessage('');
    const res = await fetch(`/api/admin/products/${product.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        price: Math.round(priceRupees * 100),
        enabled,
        version: product.version,
        name,
      }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(data.error || 'Price update failed — refresh and retry.');
      return;
    }
    setMessage(`Updated ${name}.`);
    await load();
  }

  if (allowed === null) {
    return <main className="page-pad"><p className="muted">Loading admin dashboard…</p></main>;
  }

  if (!allowed) {
    return (
      <main className="page-pad">
        <div className="card stack" style={{ maxWidth: 480, margin: '2rem auto' }}>
          <h1 className="h2">Admin dashboard</h1>
          <p>{error || 'Staff access required.'}</p>
          <p className="muted">Sign in with your email and password to manage festival, theatre, posters, and shows.</p>
          <Link className="btn btn--primary" href="/admin/login">Admin sign-in</Link>
        </div>
      </main>
    );
  }

  const seasonProducts = products.filter((p) => p.kind === 'SEASON');
  const theaterPhoto = festival?.theater_photo || AUDITORIUM_PHOTO;

  return (
    <main className="page-pad admin">
      <div className="admin__head">
        <div>
          <p className="eyebrow">Staff · {profile?.role}</p>
          <h1 className="h2">Admin dashboard</h1>
          <p className="muted">{profile?.name || profile?.contact}</p>
        </div>
        <div className="admin__tabs" role="tablist">
          <Link className="btn btn--primary" href="/admin/accounts">Accounts</Link>
          <Link className="btn btn--ghost" href="/admin/sheet">Sold tickets</Link>
          <Link className="btn btn--ghost" href="/gate">Check tickets</Link>
          {TABS.filter((t) => profile && t.roles.includes(profile.role)).map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={tab === id ? 'btn btn--primary' : 'btn btn--ghost'}
              onClick={() => { if (id !== tab && confirmLeaveEditor()) setTab(id); }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {profile && !TABS.some((t) => t.roles.includes(profile.role)) && (
        <p className="banner" role="status">
          This account has no dashboard sections. Desk staff work with the organiser; ask the owner if you need access to something.
        </p>
      )}
      {message && <p className="banner banner--ok" role="status">{message}</p>}
      {error && <p className="banner banner--err" role="alert">{error}</p>}
      {catalogueError && CATALOGUE_TABS.includes(tab) && (
        <div className="banner banner--err" role="alert" data-testid="catalogue-error">
          <p>{catalogueError}</p>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => { void loadCatalogue(); }} disabled={catalogueLoading}>{catalogueLoading ? 'Retrying…' : 'Retry'}</button>
        </div>
      )}

      {tab === 'festival' && festival && (
        <form className="card stack admin__panel" onSubmit={saveFestival}>
          <h2 className="h3">Festival & theatre</h2>
          <div className="admin__grid-2">
            <label className="field">
              <span>Festival name</span>
              <input name="name" defaultValue={festival.name} required />
            </label>
            <label className="field">
              <span>Festival name (Bengali)</span>
              <input name="nameBn" defaultValue={festival.name_bn} lang="bn" />
            </label>
            <label className="field">
              <span>Theatre / venue name</span>
              <input name="venue" defaultValue={festival.venue} required />
            </label>
            <label className="field">
              <span>Address</span>
              <input name="address" defaultValue={festival.address} />
            </label>
            <label className="field">
              <span>Contact email</span>
              <input name="contactEmail" type="email" defaultValue={festival.contact_email} required />
              <small className="muted">Not shown to customers: ticket emails, receipts and ticket pages show the support address from the SUPPORT_EMAIL server setting (Cloudflare Worker variable).</small>
            </label>
            <label className="field">
              <span>Publication status</span>
              <select name="status" defaultValue={festival.status}>
                {['DRAFT', 'PUBLISHED', 'PAUSED', 'CLOSED'].map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label className="field">
              <span>Booking opens (IST, optional)</span>
              <input name="bookingOpensAt" type="datetime-local" defaultValue={festival.booking_opens_at ? toLocalInput(festival.booking_opens_at) : ''} />
            </label>
            <label className="field">
              <span>Season tickets close (IST)</span>
              <input name="seasonClosesAt" type="datetime-local" defaultValue={toLocalInput(festival.season_closes_at || '2026-12-19T13:30:00.000Z')} required />
            </label>
            <label className="field">
              <span>Hold minutes</span>
              <input name="holdMinutes" type="number" min={1} max={30} defaultValue={festival.hold_minutes} />
            </label>
            <label className="field">
              <span>Max tickets per checkout</span>
              <input name="maxQuantity" type="number" min={1} max={20} defaultValue={festival.max_quantity} />
            </label>
          </div>
          <label className="field">
            <span>Auditorium photo URL</span>
            <input name="theaterPhoto" defaultValue={theaterPhoto} />
          </label>
          <div className="admin__photo-preview">
            { }
            <img src={theaterPhoto} alt={`${festival.venue} auditorium`} />
          </div>
          <label className="field">
            <span>Terms</span>
            <textarea name="terms" rows={4} defaultValue={festival.terms} />
            <small className="muted">The booking page, checkout and ticket email always tell the audience to come to the auditorium before the show, show the ticket email or SMS and a valid photo ID, and collect the physical ticket before the show. Season tickets are handed over together on the first day.</small>
          </label>
          <button className="btn btn--primary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save festival'}</button>
        </form>
      )}

      {tab === 'shows' && (
        <div className="stack admin__panel">
          <div className="admin__row">
            <h2 className="h3">Dramas & schedule</h2>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => {
                if (!confirmLeaveEditor()) return;
                setCreating(true);
                setEditingShow(null);
              }}
            >
              New drama
            </button>
          </div>

          {(creating || editingShow) && (
            <ProgrammeEditor
              key={editingShow?.id ?? 'new'}
              show={editingShow}
              allTogetherUnavailable={editingShow ? editingShow.all_together === 'NO_PASS' : shows[0]?.all_together === 'NO_PASS'}
              contentReady={contentReady}
              onSaved={programmeSaved}
              onClose={() => { setCreating(false); setEditingShow(null); setEditorDirty(false); }}
              onDirtyChange={setEditorDirty}
            />
          )}

          <div className="admin__row" role="group" aria-label="All Together inclusion">
            <p style={{ margin: 0 }} role="status">
              <strong>{shows.filter((s) => s.all_together === 'INCLUDED' && s.status !== 'CANCELLED').length}</strong> programmes in All Together — Every Play
              <span className="muted"> (cancelled programmes are never counted)</span>
            </p>
            <label className="field" style={{ margin: 0 }}>
              <span className="sr-only">Show programmes</span>
              <select value={inclusionFilter} onChange={(e) => setInclusionFilter(e.target.value as typeof inclusionFilter)}>
                <option value="all">All programmes</option>
                <option value="included">In All Together</option>
                <option value="excluded">Not in All Together</option>
              </select>
            </label>
          </div>
          <div className="admin__show-list">
            {shows.filter((s) => inclusionFilter === 'all'
              || (inclusionFilter === 'included' ? s.all_together === 'INCLUDED' : s.all_together !== 'INCLUDED')).map((show) => (
              <article key={show.id} className="card admin__show-card">
                <div className="admin__show-art">
                  {isPosterUrl(show.artwork) ? (
                     
                    <img src={show.artwork} alt="" />
                  ) : (
                    <div className={`admin__show-swatch admin__show-swatch--${show.artwork}`} />
                  )}
                </div>
                <div>
                  <p className="eyebrow">{show.status} · {show.genre} · {INCLUSION_LABEL[show.all_together ?? 'NO_PASS']}</p>
                  <h3>{show.title}</h3>
                  <p className="muted" lang="bn">{show.title_bn}</p>
                  <p className="muted">
                    {new Date(show.starts_at).toLocaleString('en-IN', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Asia/Kolkata' })}
                    {' · '}{show.runtime} min · {show.troupe}
                  </p>
                  <ContentStatus show={show} />
                </div>
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={() => {
                    if (editingShow?.id !== show.id && !confirmLeaveEditor()) return;
                    setEditingShow(show);
                    setCreating(false);
                  }}
                >
                  Edit
                </button>
                {show.all_together !== 'NO_PASS' && show.status !== 'CANCELLED' && (
                  show.all_together === 'INCLUDED'
                    ? <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => { void setInclusion(show, false); }}>Exclude from All Together</button>
                    : <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => { void setInclusion(show, true); }}>Include in All Together</button>
                )}
                <button type="button" className="btn btn--danger" disabled={busy} onClick={() => setDeletingShow(show)}>
                  Delete
                </button>
                {deletingShow?.id === show.id && (
                  <div className="card stack stack--sm admin__confirm" role="alertdialog" aria-labelledby={`delete-${show.id}`}>
                    <h4 id={`delete-${show.id}`} className="h3">Delete this programme?</h4>
                    <p>Programme: <strong>{show.title}</strong></p>
                    <p className="muted">
                      Only a programme that has never been sold, reserved or scanned can be deleted, and then it is removed permanently.
                      A programme with bookings or tickets is never deleted: its bookings, payments and tickets are kept, and you will be told
                      to unpublish it (Draft) or cancel it instead.
                    </p>
                    <div className="admin__row">
                      <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => setDeletingShow(null)}>Cancel</button>
                      <button type="button" className="btn btn--danger" disabled={busy} onClick={() => { void deleteShow(show); }}>
                        {busy ? 'Deleting…' : 'Delete programme'}
                      </button>
                    </div>
                  </div>
                )}
              </article>
            ))}
          </div>
        </div>
      )}

      {tab === 'prices' && (
        <div className="stack admin__panel">
          <h2 className="h3">Ticket prices by zone</h2>
          <PricingPanel onChanged={() => { void load(); }} />
          <section className="card stack stack--sm" aria-labelledby="season-sales-heading">
            <h3 id="season-sales-heading" className="h3">Season-ticket sales</h3>
            {seasonSales === null ? (
              <p className="muted" role="status">Could not read the current setting. Refresh the page.</p>
            ) : (
              <>
                <p role="status" style={{ margin: 0 }}>
                  <strong>{seasonSales.open ? 'Open' : 'Closed'}</strong>
                  {seasonSales.open ? ': customers can buy season tickets.' : ': new season-ticket purchases are refused.'}
                </p>
                <p className="muted" style={{ margin: 0 }}>
                  Set by the operator in the server configuration (<code>{seasonSales.setting}</code>), not from this page. Daily tickets are not affected. Season tickets already bought stay valid. Customers can buy only while public sales are also open; each zone still needs &quot;On sale&quot; below. Create, edit and delete season tickets under <strong>Seasons</strong>.
                </p>
              </>
            )}
          </section>
          <p className="muted">Prices follow the hall: Front block is the front of the ground floor, Second block the back, First floor upstairs. The stage is not for sale.</p>
          <p className="muted">Ticket options below: display name and &quot;On sale&quot;. Daily prices come from <strong>Price per programme</strong> and All Together prices from <strong>All Together — final prices</strong> above.</p>
          <img className="auditorium__plan" src={AUDITORIUM_HOUSE} alt="Auditorium plan with Front block, Second block, First floor, and the stage" />
          <div className="grid">
            {products.map((product) => (
              <form
                key={product.id}
                className="card stack stack--sm"
                onSubmit={(event) => {
                  event.preventDefault();
                  const form = new FormData(event.currentTarget);
                  // Prices are set above (shared pricing); this form keeps the current price.
                  saveProduct(
                    product,
                    product.price / 100,
                    form.get('enabled') === 'on',
                    String(form.get('name') || product.name),
                  );
                }}
              >
                <p className="eyebrow">{product.kind === 'SEASON' ? 'All Together' : 'Daily'} · {zoneLabel('en', product.category)}</p>
                <label className="field">
                  <span>Display name</span>
                  <input name="name" defaultValue={product.name} />
                </label>
                <label className="field field--check">
                  <input name="enabled" type="checkbox" defaultChecked={product.enabled} />
                  <span>On sale ({product.available} available)</span>
                </label>
                <p className="muted" style={{ margin: 0 }}>{money(product.price)}</p>
                <button className="btn btn--primary" type="submit" disabled={busy}>Update</button>
              </form>
            ))}
          </div>
        </div>
      )}

      {tab === 'seasons' && <SeasonsPanel onChanged={() => { void load(); }} />}
      {tab === 'availability' && <AvailabilityPanel onChanged={() => { void load(); }} />}
      {tab === 'inventory' && <InventoryPanel onChanged={() => { void load(); }} />}
      {tab === 'staff' && profile?.role === 'owner' && <StaffPanel />}
      {tab === 'metrics' && <MetricsPanel shows={shows} />}
      {tab === 'sales' && <SalesPanel />}
      {tab === 'scanner' && <ScannerPanel />}
      {tab === 'handover' && <HandoverLogsPanel />}

      {tab === 'zones' && (
        <div className="card stack admin__panel">
          <h2 className="h3">Auditorium zones (guest map)</h2>
          <p className="muted">
            Guests choose a zone on this plan. Hovering Front block, Second block, or First floor lights that block and shows its price. Chairs are not sold one by one.
          </p>
          <div className="admin__zone-legend">
            <div><strong>Stage</strong> — bottom of the picture (not for sale)</div>
            <div><strong>Front block</strong> — ground floor, front, nearest the stage</div>
            <div><strong>Second block</strong> — ground floor, back, under the first floor</div>
            <div><strong>First floor</strong> — upstairs</div>
            <div><strong>All Together</strong> — festival pass for the chosen zone</div>
          </div>
          <img className="auditorium__plan" src={AUDITORIUM_HOUSE} alt="Auditorium seating plan" />
          <ul className="admin__zone-prices">
            {seasonProducts.map((p) => (
              <li key={p.id}>{zoneLabel('en', p.category)} · All Together · {money(p.price)}</li>
            ))}
          </ul>
          <Link className="btn btn--primary" href="/catalogue">Preview guest catalogue</Link>
        </div>
      )}
    </main>
  );
}

/** Which bilingual content is still empty, per language (never blocks anything; a nudge for the editor). */
function ContentStatus({ show }: { show: Show }) {
  const gaps = contentGaps(show);
  const ok = gaps.en.length === 0 && gaps.bn.length === 0;
  return (
    <p className={`admin__content-status${ok ? ' admin__content-status--ok' : ''}`}>
      Content · English {gaps.en.length === 0 ? 'complete' : `${gaps.en.length} empty`} · <span lang="bn">বাংলা</span> {gaps.bn.length === 0 ? 'complete' : `${gaps.bn.length} empty`}
    </p>
  );
}
