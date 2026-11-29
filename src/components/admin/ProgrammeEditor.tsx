'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Desktop, DeviceMobile, Eye, Plus, Trash } from '@phosphor-icons/react';
import { defaultDailyClose } from '@/lib/availability';
import { STAGE_PHOTOS } from '@/lib/brand';
import { fromLocalInput, toLocalInput } from '@/lib/ist-input';
import {
  CAST_NAME_MAX, CREDIT_LABEL_MAX, CREDIT_VALUE_MAX, PROGRAMME_REQUEST_MAX_BYTES, PROGRAMME_TEXT_FIELDS, PROGRAMME_TOO_LARGE_MESSAGE, TITLE_MAX,
  normalizeProgrammeContent, type ContentLanguage, type Localized, type ProgrammeTextField,
} from '@/lib/programme-content';
import { richTextToPlain, sanitizeRichText } from '@/lib/rich-text';
import ProgrammeDetails, { ProgrammeTitleCard } from '@/components/ProgrammeDetails';
import RichTextEditor from './RichTextEditor';

/**
 * Admin → Dramas → New / Edit: the whole programme on one page, in sections.
 *
 *   1 Basic information (schedule, runtime, genre, troupe, poster)
 *   2–5 Bilingual content behind one English | বাংলা switch: title, subtitle, summary; credits;
 *       cast; full synopsis. Both languages stay in memory (and both synopsis editors stay
 *       mounted), so switching language never loses an unsaved word. Each language is typed by
 *       the admin; nothing is copied or translated from the other.
 *   6 Publishing & preview: status, All Together, and a preview that renders the real public
 *     components (ProgrammeDetails) in either language at desktop or phone width.
 *
 * Saving sends one request (POST /api/admin/shows or PATCH /api/admin/shows/:id). The server
 * validates and sanitizes everything again (catalogue.ts, programme-content.ts); `version`
 * makes a save from an outdated copy fail with a clear message instead of overwriting.
 */
export type EditorShow = {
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
  all_together?: 'INCLUDED' | 'EXCLUDED' | 'PARTIAL' | 'NO_PASS';
  programme_content?: unknown;
  version?: number;
};

type Row<T> = T & { key: string };
type Draft = {
  title: Localized;
  summary: Localized;
  fields: Record<ProgrammeTextField, Localized>;
  synopsis: Localized;
  cast: Row<{ name: Localized; role: Localized }>[];
  credits: Row<{ label: Localized; value: Localized }>[];
  troupe: string;
  startsAt: string;
  salesClosesAt: string;
  runtime: string;
  genre: string;
  language: string;
  status: string;
  artwork: string;
  allTogether: boolean;
};

const LANGS: { id: ContentLanguage; label: string; name: string }[] = [
  { id: 'en', label: 'English', name: 'English' },
  { id: 'bn', label: 'বাংলা', name: 'Bengali' },
];
const FIELD_LABEL: Record<ProgrammeTextField, string> = {
  subtitle: 'Subtitle / tagline',
  sourceMaterial: 'Original play / source material',
  adaptation: 'Translation / adaptation',
  director: 'Director',
};
const FIELD_HINT: Partial<Record<ProgrammeTextField, Record<ContentLanguage, string>>> = {
  subtitle: { en: 'e.g. Ambition and Guilt', bn: 'যেমন: উচ্চাকাঙ্ক্ষা ও অপরাধবোধ' },
  sourceMaterial: { en: 'e.g. William Shakespeare', bn: 'যেমন: উইলিয়াম শেক্সপিয়র' },
};
const TEXT_SECTION: Record<ProgrammeTextField, 'about' | 'credits'> = {
  subtitle: 'about', sourceMaterial: 'credits', adaptation: 'credits', director: 'credits',
};

let rowCounter = 0;
const newKey = () => `row-${Date.now().toString(36)}-${(rowCounter++).toString(36)}`;
const emptyL = (): Localized => ({ en: '', bn: '' });
const isPosterUrl = (artwork: string) => artwork.startsWith('/') || artwork.startsWith('http');

function draftFrom(show: EditorShow | null): Draft {
  const content = normalizeProgrammeContent(show?.programme_content);
  const fields = {} as Record<ProgrammeTextField, Localized>;
  for (const { key } of PROGRAMME_TEXT_FIELDS) fields[key] = { ...content[key] };
  return {
    title: { en: show?.title ?? '', bn: show?.title_bn ?? '' },
    summary: { en: show?.synopsis ?? '', bn: show?.synopsis_bn ?? '' },
    fields,
    synopsis: { ...content.synopsis },
    cast: content.cast.map((m) => ({ key: newKey(), name: { ...m.name }, role: { ...m.role } })),
    credits: content.credits.map((c) => ({ key: newKey(), label: { ...c.label }, value: { ...c.value } })),
    troupe: show?.troupe ?? '',
    startsAt: show ? toLocalInput(show.starts_at) : '',
    salesClosesAt: show ? toLocalInput(show.sales_closes_at || defaultDailyClose(show.starts_at).toISOString()) : '',
    runtime: String(show?.runtime ?? 90),
    genre: show?.genre ?? 'Drama',
    language: show?.language ?? 'Bengali',
    status: show?.status ?? 'PUBLISHED',
    artwork: show?.artwork ?? '',
    allTogether: show?.all_together === 'INCLUDED',
  };
}

/** Both synopses as the server will store them. Computed once per change (long synopses). */
const cleanSynopsisOf = (draft: Draft): Localized => ({ en: sanitizeRichText(draft.synopsis.en), bn: sanitizeRichText(draft.synopsis.bn) });

/** The draft as the server will store it (keys dropped, synopsis sanitized) — for change detection. */
function comparable(draft: Draft, synopsis: Localized) {
  return JSON.stringify({
    ...draft,
    synopsis,
    cast: draft.cast.map(({ name, role }) => ({ name, role })),
    credits: draft.credits.map(({ label, value }) => ({ label, value })),
  });
}

function contentPayload(draft: Draft, synopsis: Localized) {
  return {
    ...draft.fields,
    synopsis,
    cast: draft.cast.map(({ name, role }) => ({ name, role })),
    credits: draft.credits.map(({ label, value }) => ({ label, value })),
  };
}

type Problem = { field: string; lang?: ContentLanguage; message: string };

function validate(draft: Draft): Problem[] {
  const problems: Problem[] = [];
  if (!draft.title.en.trim()) problems.push({ field: 'title', lang: 'en', message: 'Enter the programme title in English.' });
  if (!draft.title.bn.trim()) problems.push({ field: 'title', lang: 'bn', message: 'Enter the programme title in Bengali (বাংলা).' });
  if (!draft.troupe.trim()) problems.push({ field: 'troupe', message: 'Enter the troupe / company.' });
  if (!draft.startsAt) problems.push({ field: 'startsAt', message: 'Choose the date and time of the performance.' });
  const runtime = Number(draft.runtime);
  if (!Number.isInteger(runtime) || runtime <= 0) problems.push({ field: 'runtime', message: 'Runtime must be a whole number of minutes.' });
  if (!draft.genre.trim()) problems.push({ field: 'genre', message: 'Enter the genre.' });
  draft.cast.forEach((m, i) => {
    if (!m.name.en.trim() && !m.name.bn.trim() && (m.role.en.trim() || m.role.bn.trim())) {
      problems.push({ field: `cast-${m.key}`, message: `Cast member ${i + 1}: enter the performer's name (or remove the row).` });
    }
  });
  draft.credits.forEach((c, i) => {
    const hasLabel = c.label.en.trim() || c.label.bn.trim();
    const hasValue = c.value.en.trim() || c.value.bn.trim();
    if ((hasLabel || hasValue) && !(hasLabel && hasValue)) {
      problems.push({ field: `credit-${c.key}`, message: `Credit ${i + 1}: enter both the role (e.g. Lighting) and the name.` });
    }
  });
  return problems;
}

/** Fields still empty in one language (shown on the language switch; never blocks saving except the title). */
function gaps(draft: Draft, lang: ContentLanguage, synopsis: Localized) {
  let missing = 0;
  if (!draft.title[lang].trim()) missing++;
  if (!draft.summary[lang].trim()) missing++;
  for (const { key } of PROGRAMME_TEXT_FIELDS) if (!draft.fields[key][lang].trim()) missing++;
  if (!richTextToPlain(synopsis[lang])) missing++;
  missing += draft.cast.filter((m) => !m.name[lang].trim()).length;
  return missing;
}

function move<T>(list: T[], from: number, to: number) {
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

type Props = {
  show: EditorShow | null;
  /** All Together cannot be chosen yet (no pass exists). */
  allTogetherUnavailable: boolean;
  /** Migration 0013 applied (from /api/admin/shows): bilingual details can be saved. */
  contentReady?: boolean;
  onSaved: (saved: EditorShow, message: string, created: boolean) => void;
  onClose: () => void;
  onDirtyChange: (dirty: boolean) => void;
};

export default function ProgrammeEditor({ show, allTogetherUnavailable, contentReady = true, onSaved, onClose, onDirtyChange }: Props) {
  const uid = useId();
  const creating = !show;
  const [current, setCurrent] = useState<EditorShow | null>(show);
  const [draft, setDraft] = useState<Draft>(() => draftFrom(show));
  const [baseline, setBaseline] = useState(() => {
    const initial = draftFrom(show);
    return comparable(initial, cleanSynopsisOf(initial));
  });
  const [lang, setLang] = useState<ContentLanguage>('en');
  const [problems, setProblems] = useState<Problem[]>([]);
  const [serverError, setServerError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState('');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState(false);
  const [previewLang, setPreviewLang] = useState<ContentLanguage>('en');
  const [previewWidth, setPreviewWidth] = useState<'desktop' | 'mobile'>('desktop');
  const [announce, setAnnounce] = useState('');
  const inFlight = useRef(false);
  const errorRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLElement>(null);

  const synopsisEn = draft.synopsis.en;
  const synopsisBn = draft.synopsis.bn;
  const cleanSynopsis = useMemo(() => ({ en: sanitizeRichText(synopsisEn), bn: sanitizeRichText(synopsisBn) }), [synopsisEn, synopsisBn]);
  const synopsisLength = useMemo(
    () => ({ en: richTextToPlain(cleanSynopsis.en).length, bn: richTextToPlain(cleanSynopsis.bn).length }),
    [cleanSynopsis],
  );
  const dirty = useMemo(() => comparable(draft, cleanSynopsis) !== baseline, [draft, cleanSynopsis, baseline]);
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  // Closing the tab or reloading with unsaved changes asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const update = useCallback((change: (d: Draft) => Draft) => {
    setSaved('');
    setDraft((d) => change(d));
  }, []);
  const setLocalized = (key: 'title' | 'summary', language: ContentLanguage, value: string) =>
    update((d) => ({ ...d, [key]: { ...d[key], [language]: value } }));
  const setField = (key: ProgrammeTextField, language: ContentLanguage, value: string) =>
    update((d) => ({ ...d, fields: { ...d.fields, [key]: { ...d.fields[key], [language]: value } } }));
  const setSynopsisEn = useCallback((html: string) => update((d) => ({ ...d, synopsis: { ...d.synopsis, en: html } })), [update]);
  const setSynopsisBn = useCallback((html: string) => update((d) => ({ ...d, synopsis: { ...d.synopsis, bn: html } })), [update]);

  const problemFor = (field: string, language?: ContentLanguage) =>
    problems.find((p) => p.field === field && (language === undefined || p.lang === undefined || p.lang === language));

  function close() {
    if (dirty && !window.confirm('You have unsaved changes to this programme. Discard them?')) return;
    onClose();
  }

  async function uploadPoster(file: File) {
    setUploading(true);
    setServerError('');
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/api/admin/upload', { method: 'POST', body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setServerError(data.error || 'Poster upload failed.'); return; }
      update((d) => ({ ...d, artwork: String(data.url) }));
    } catch {
      setServerError('Network problem: the poster was not uploaded. Check the connection and try again.');
    } finally {
      setUploading(false);
    }
  }

  async function reloadLatest() {
    if (!current) return;
    if (dirty && !window.confirm('Reloading replaces your unsaved changes with the latest saved version. Continue?')) return;
    try {
      const res = await fetch('/api/admin/shows', { cache: 'no-store' });
      const data = await res.json();
      const latest = (data.shows as EditorShow[] | undefined)?.find((s) => s.id === current.id);
      if (!res.ok || !latest) throw new Error('reload');
      const next = draftFrom(latest);
      setCurrent(latest);
      setDraft(next);
      setBaseline(comparable(next, cleanSynopsisOf(next)));
      setConflict(false);
      setServerError('');
      setSaved('Loaded the latest saved version.');
    } catch {
      setServerError('Could not load the latest version. Check the connection and try again.');
    }
  }

  async function save(event?: React.FormEvent) {
    event?.preventDefault();
    if (inFlight.current) return; // one save at a time, even on a double click
    setSaved('');
    setServerError('');
    setConflict(false);
    const found = validate(draft);
    setProblems(found);
    if (found.length) {
      const first = found[0];
      if (first.lang) setLang(first.lang);
      requestAnimationFrame(() => errorRef.current?.focus());
      return;
    }
    const payload: Record<string, unknown> = {
      title: draft.title.en,
      titleBn: draft.title.bn,
      troupe: draft.troupe,
      synopsis: draft.summary.en,
      synopsisBn: draft.summary.bn,
      content: contentPayload(draft, cleanSynopsis),
      startsAt: fromLocalInput(draft.startsAt),
      salesClosesAt: draft.salesClosesAt ? fromLocalInput(draft.salesClosesAt) : '',
      runtime: Number(draft.runtime),
      genre: draft.genre,
      language: draft.language,
      status: draft.status,
      artwork: draft.artwork || 'red',
      confirmCancellation: false,
    };
    // All Together: a new programme is included only if ticked; an edit sends it only when changed.
    if (creating) payload.allTogether = draft.allTogether;
    else if (draft.allTogether !== (current?.all_together === 'INCLUDED')) payload.allTogether = draft.allTogether;
    if (!creating) payload.version = current?.version ?? 1;
    if (!creating && draft.status === 'CANCELLED' && current?.status !== 'CANCELLED') {
      const typed = window.prompt(
        `Cancelling "${current?.title}" voids every ticket and starts full refunds immediately. This cannot be undone.\n\nType the performance title to confirm:`,
      );
      if ((typed ?? '').trim() !== (current?.title ?? '').trim()) {
        setServerError('Cancellation not confirmed. Nothing was changed.');
        return;
      }
      payload.confirmCancellation = true;
    }
    // The synopsis has no length limit; one save is bounded (the server refuses larger requests
    // too). Say so clearly instead of sending: nothing is ever cut short.
    const body = JSON.stringify(payload);
    const bytes = new TextEncoder().encode(body).length;
    if (bytes > PROGRAMME_REQUEST_MAX_BYTES) {
      setServerError(`${PROGRAMME_TOO_LARGE_MESSAGE} (This save is ${(bytes / (1024 * 1024)).toFixed(1)} MB.) Your text is still here.`);
      requestAnimationFrame(() => errorRef.current?.focus());
      return;
    }

    inFlight.current = true;
    setSaving(true);
    try {
      const res = await fetch(creating ? '/api/admin/shows' : `/api/admin/shows/${current!.id}`, {
        method: creating ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 409 && /Someone else saved/.test(String(data.error))) setConflict(true);
        setServerError(data.error || (res.status === 401 || res.status === 403
          ? 'Your session has ended or you do not have permission. Sign in again; your edits are still here.'
          : 'The programme could not be saved. Your edits are still here; try again.'));
        requestAnimationFrame(() => errorRef.current?.focus());
        return;
      }
      const savedShow = { ...(current ?? {}), ...data, all_together: payload.allTogether === undefined ? current?.all_together : (payload.allTogether ? 'INCLUDED' : 'EXCLUDED') } as EditorShow;
      const next = draftFrom(savedShow);
      setCurrent(savedShow);
      setDraft(next);
      setBaseline(comparable(next, cleanSynopsisOf(next)));
      setProblems([]);
      const message = creating
        ? `Programme "${savedShow.title}" created with its English and Bengali content.`
        : `Saved. ${savedShow.status === 'PUBLISHED' ? 'The public programme page shows these changes now.' : `Status: ${savedShow.status} — not shown on the public site.`}`;
      setSaved(message);
      onSaved(savedShow, message, creating);
    } catch {
      setServerError('Network problem: the programme was not saved. Your edits are still here — check the connection and press Save again.');
      requestAnimationFrame(() => errorRef.current?.focus());
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  function openPreview() {
    setPreview(true);
    setPreviewLang(lang);
    requestAnimationFrame(() => previewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  const other: ContentLanguage = lang === 'en' ? 'bn' : 'en';
  const langName = LANGS.find((l) => l.id === lang)!.name;
  const inputLang = (language: ContentLanguage) => (language === 'bn' ? 'bn' : 'en');
  const previewShow = {
    title: draft.title.en || '(English title)',
    title_bn: draft.title.bn,
    synopsis: draft.summary.en,
    synopsis_bn: draft.summary.bn,
    programme_content: contentPayload(draft, cleanSynopsis),
  };
  const posterSrc = isPosterUrl(draft.artwork) ? draft.artwork : STAGE_PHOTOS[0];
  const previewWhen = draft.startsAt
    ? new Date(fromLocalInput(draft.startsAt)).toLocaleString(previewLang === 'bn' ? 'bn-IN' : 'en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })
    : '';

  /** One single-line text input for the active language. */
  const textInput = (key: ProgrammeTextField, language: ContentLanguage) => {
    const max = PROGRAMME_TEXT_FIELDS.find((f) => f.key === key)!.max;
    const otherValue = draft.fields[key][language === 'en' ? 'bn' : 'en'];
    return (
      <label className="field" key={`${key}-${language}`}>
        <span>{FIELD_LABEL[key]} <span className="pe-lang-tag">{language === 'en' ? 'EN' : 'বাংলা'}</span></span>
        <input
          value={draft.fields[key][language]}
          onChange={(e) => setField(key, language, e.target.value)}
          lang={inputLang(language)}
          maxLength={max}
          placeholder={FIELD_HINT[key]?.[language] ?? ''}
        />
        {otherValue && <small className="pe-other" lang={language === 'en' ? 'bn' : 'en'}>{language === 'en' ? 'বাংলা' : 'English'}: {otherValue}</small>}
      </label>
    );
  };

  return (
    <form className="pe card" onSubmit={save} noValidate aria-labelledby={`${uid}-title`}>
      <header className="pe__head">
        <div>
          <p className="eyebrow">{creating ? 'New programme' : 'Edit programme'}</p>
          <h3 id={`${uid}-title`} className="h3">{creating ? 'New drama' : current?.title}</h3>
          {!creating && current?.title_bn && <p className="muted pe__subhead" lang="bn">{current.title_bn}</p>}
        </div>
        <span className={`pe-status${dirty ? ' pe-status--dirty' : ''}`} role="status">{dirty ? 'Unsaved changes' : 'All changes saved'}</span>
      </header>

      <div ref={errorRef} tabIndex={-1} className="pe__alerts">
        {problems.length > 0 && (
          <div className="banner banner--err" role="alert">
            <strong>Please fix {problems.length === 1 ? 'this' : `these ${problems.length} things`} before saving:</strong>
            <ul className="pe__problems">{problems.map((p) => <li key={`${p.field}-${p.lang ?? ''}`}>{p.message}</li>)}</ul>
          </div>
        )}
        {serverError && (
          <div className="banner banner--err" role="alert">
            {serverError}
            {conflict && <> <button type="button" className="btn btn--ghost btn--sm" onClick={() => { void reloadLatest(); }}>Load the latest version</button></>}
          </div>
        )}
        {saved && <p className="banner banner--ok" role="status">{saved}</p>}
      </div>

      {/* 1 — Basic programme information */}
      <section className="pe-section" aria-labelledby={`${uid}-basic`}>
        <h4 id={`${uid}-basic`} className="pe-section__title"><span className="pe-section__num">1</span> Basic programme information</h4>
        <div className="pe-grid">
          <label className="field">
            <span>Troupe / company <span className="pe-req">required</span></span>
            <input value={draft.troupe} onChange={(e) => update((d) => ({ ...d, troupe: e.target.value }))} aria-invalid={!!problemFor('troupe')} required />
          </label>
          <label className="field">
            <span>Date &amp; time (IST) <span className="pe-req">required</span></span>
            <input type="datetime-local" value={draft.startsAt} onChange={(e) => update((d) => ({ ...d, startsAt: e.target.value }))} aria-invalid={!!problemFor('startsAt')} required />
          </label>
          <label className="field">
            <span>Daily tickets close (IST)</span>
            <input type="datetime-local" value={draft.salesClosesAt} onChange={(e) => update((d) => ({ ...d, salesClosesAt: e.target.value }))} />
          </label>
          <label className="field">
            <span>Runtime (minutes)</span>
            <input type="number" min={1} inputMode="numeric" value={draft.runtime} onChange={(e) => update((d) => ({ ...d, runtime: e.target.value }))} aria-invalid={!!problemFor('runtime')} />
          </label>
          <label className="field">
            <span>Genre</span>
            <input value={draft.genre} onChange={(e) => update((d) => ({ ...d, genre: e.target.value }))} aria-invalid={!!problemFor('genre')} />
          </label>
          <label className="field">
            <span>Performance language</span>
            <input value={draft.language} onChange={(e) => update((d) => ({ ...d, language: e.target.value }))} />
          </label>
        </div>
        <div className="pe-grid">
          <label className="field">
            <span>Poster image</span>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              disabled={uploading}
              onChange={(e) => { const file = e.target.files?.[0]; if (file) void uploadPoster(file); }}
            />
            {uploading && <small className="muted" role="status">Uploading…</small>}
          </label>
          <label className="field">
            <span>Or poster URL</span>
            <input
              value={isPosterUrl(draft.artwork) ? draft.artwork : ''}
              placeholder="/api/posters/… or https://…"
              onChange={(e) => update((d) => ({ ...d, artwork: e.target.value }))}
            />
          </label>
        </div>
        {isPosterUrl(draft.artwork) && (
          <div className="admin__poster-preview pe-poster">
            <img src={draft.artwork} alt="Poster preview" />
          </div>
        )}
      </section>

      {/* Language switch for sections 2–5 (independent of the public site's language); it stays
          pinned only while one of those sections is on screen. */}
      <div className="pe-bilingual">
      <div className="pe-langbar" role="tablist" aria-label="Content language">
        {LANGS.map((l) => {
          const missing = gaps(draft, l.id, cleanSynopsis);
          const titleMissing = !draft.title[l.id].trim();
          return (
            <button
              key={l.id}
              type="button"
              role="tab"
              id={`${uid}-tab-${l.id}`}
              aria-selected={lang === l.id}
              aria-controls={`${uid}-panel`}
              className={`pe-langbar__tab${lang === l.id ? ' pe-langbar__tab--on' : ''}`}
              lang={l.id}
              onClick={() => setLang(l.id)}
            >
              <span className="pe-langbar__name">{l.label}</span>
              <span className={`pe-langbar__count${titleMissing ? ' pe-langbar__count--warn' : missing === 0 ? ' pe-langbar__count--ok' : ''}`}>
                {missing === 0 ? 'Complete' : titleMissing ? 'Title missing' : `${missing} empty`}
              </span>
            </button>
          );
        })}
      </div>

      <div id={`${uid}-panel`} role="tabpanel" aria-labelledby={`${uid}-tab-${lang}`} className="pe-panel">
        {!contentReady && (
          <p className="banner" role="note">
            The database update for programme details (migration 0013) is not applied yet. Titles, short summaries and everything
            else can be saved now; the subtitle, credits, cast and full synopsis can be saved once the update is applied.
          </p>
        )}
        <p className="muted pe-panel__note">
          Editing the <strong>{langName}</strong> content. Each language is written separately; empty fields show the other language on the public page.
        </p>

        {/* 2/3 — Programme information in the active language */}
        <section className="pe-section" aria-labelledby={`${uid}-about`}>
          <h4 id={`${uid}-about`} className="pe-section__title"><span className="pe-section__num">2</span> {langName} programme information</h4>
          <label className="field">
            <span>Programme title <span className="pe-lang-tag">{lang === 'en' ? 'EN' : 'বাংলা'}</span> <span className="pe-req">required</span></span>
            <input
              value={draft.title[lang]}
              onChange={(e) => setLocalized('title', lang, e.target.value)}
              lang={inputLang(lang)}
              maxLength={TITLE_MAX}
              aria-invalid={!!problemFor('title', lang)}
              aria-describedby={problemFor('title', lang) ? `${uid}-title-err` : undefined}
              required
            />
            {problemFor('title', lang) && <small id={`${uid}-title-err`} className="pe-error">{problemFor('title', lang)!.message}</small>}
            {draft.title[other] && <small className="pe-other" lang={other}>{other === 'en' ? 'English' : 'বাংলা'}: {draft.title[other]}</small>}
          </label>
          {PROGRAMME_TEXT_FIELDS.filter((f) => TEXT_SECTION[f.key] === 'about').map((f) => textInput(f.key, lang))}
          <label className="field">
            <span>Short summary <span className="pe-lang-tag">{lang === 'en' ? 'EN' : 'বাংলা'}</span></span>
            <textarea
              rows={3}
              value={draft.summary[lang]}
              onChange={(e) => setLocalized('summary', lang, e.target.value)}
              lang={inputLang(lang)}
            />
            <small className="muted">Usually one or two sentences, shown above the credits. No length limit.</small>
          </label>
        </section>

        {/* 4 — Credits */}
        <section className="pe-section" aria-labelledby={`${uid}-credits`}>
          <h4 id={`${uid}-credits`} className="pe-section__title"><span className="pe-section__num">3</span> Programme credits</h4>
          <div className="pe-grid">
            {PROGRAMME_TEXT_FIELDS.filter((f) => TEXT_SECTION[f.key] === 'credits').map((f) => textInput(f.key, lang))}
          </div>
          <div className="pe-list">
            <p className="pe-list__title">Additional credits <span className="muted">(lighting, music, set design…)</span></p>
            {draft.credits.length === 0 && <p className="muted pe-list__empty">No additional credits yet.</p>}
            <ol className="pe-rows">
              {draft.credits.map((credit, index) => (
                <li key={credit.key} className={`pe-row${problemFor(`credit-${credit.key}`) ? ' pe-row--err' : ''}`}>
                  <span className="pe-row__num" aria-hidden="true">{index + 1}</span>
                  <div className="pe-row__fields">
                    <label className="field">
                      <span>Role <span className="pe-lang-tag">{lang === 'en' ? 'EN' : 'বাংলা'}</span></span>
                      <input
                        value={credit.label[lang]}
                        lang={inputLang(lang)}
                        maxLength={CREDIT_LABEL_MAX}
                        placeholder={lang === 'en' ? 'e.g. Lighting' : 'যেমন: আলো'}
                        onChange={(e) => update((d) => ({ ...d, credits: d.credits.map((c) => c.key === credit.key ? { ...c, label: { ...c.label, [lang]: e.target.value } } : c) }))}
                      />
                    </label>
                    <label className="field">
                      <span>Name <span className="pe-lang-tag">{lang === 'en' ? 'EN' : 'বাংলা'}</span></span>
                      <input
                        value={credit.value[lang]}
                        lang={inputLang(lang)}
                        maxLength={CREDIT_VALUE_MAX}
                        onChange={(e) => update((d) => ({ ...d, credits: d.credits.map((c) => c.key === credit.key ? { ...c, value: { ...c.value, [lang]: e.target.value } } : c) }))}
                      />
                    </label>
                    {(credit.label[other] || credit.value[other]) && (
                      <small className="pe-other" lang={other}>{other === 'en' ? 'English' : 'বাংলা'}: {credit.label[other]} — {credit.value[other]}</small>
                    )}
                    {problemFor(`credit-${credit.key}`) && <small className="pe-error">{problemFor(`credit-${credit.key}`)!.message}</small>}
                  </div>
                  <div className="pe-row__actions">
                    <button type="button" className="pe-icon-btn" aria-label={`Move credit ${index + 1} up`} disabled={index === 0}
                      onClick={() => { update((d) => ({ ...d, credits: move(d.credits, index, index - 1) })); setAnnounce(`Credit moved to position ${index}.`); }}><ArrowUp size={18} /></button>
                    <button type="button" className="pe-icon-btn" aria-label={`Move credit ${index + 1} down`} disabled={index === draft.credits.length - 1}
                      onClick={() => { update((d) => ({ ...d, credits: move(d.credits, index, index + 1) })); setAnnounce(`Credit moved to position ${index + 2}.`); }}><ArrowDown size={18} /></button>
                    <button type="button" className="pe-icon-btn pe-icon-btn--danger" aria-label={`Remove credit ${index + 1}`}
                      onClick={() => { update((d) => ({ ...d, credits: d.credits.filter((c) => c.key !== credit.key) })); setAnnounce('Credit removed.'); }}><Trash size={18} /></button>
                  </div>
                </li>
              ))}
            </ol>
            <button type="button" className="btn btn--ghost btn--sm pe-add"
              onClick={() => update((d) => ({ ...d, credits: [...d.credits, { key: newKey(), label: emptyL(), value: emptyL() }] }))}>
              <Plus size={16} /> Add credit
            </button>
          </div>
        </section>

        {/* 5 — Cast */}
        <section className="pe-section" aria-labelledby={`${uid}-cast`}>
          <h4 id={`${uid}-cast`} className="pe-section__title"><span className="pe-section__num">4</span> Cast and performers</h4>
          <p className="muted pe-section__hint">Listed in this order on the public page. Enter each name in English and in বাংলা (switch language above); the order is shared.</p>
          {draft.cast.length === 0 && <p className="muted pe-list__empty">No performers yet.</p>}
          <ol className="pe-rows">
            {draft.cast.map((member, index) => (
              <li key={member.key} className={`pe-row${problemFor(`cast-${member.key}`) ? ' pe-row--err' : ''}`}>
                <span className="pe-row__num" aria-hidden="true">{index + 1}</span>
                <div className="pe-row__fields">
                  <label className="field">
                    <span>Performer name <span className="pe-lang-tag">{lang === 'en' ? 'EN' : 'বাংলা'}</span></span>
                    <input
                      value={member.name[lang]}
                      lang={inputLang(lang)}
                      maxLength={CAST_NAME_MAX}
                      onChange={(e) => update((d) => ({ ...d, cast: d.cast.map((m) => m.key === member.key ? { ...m, name: { ...m.name, [lang]: e.target.value } } : m) }))}
                    />
                  </label>
                  <label className="field">
                    <span>Role / character <span className="muted">(optional)</span></span>
                    <input
                      value={member.role[lang]}
                      lang={inputLang(lang)}
                      maxLength={CAST_NAME_MAX}
                      onChange={(e) => update((d) => ({ ...d, cast: d.cast.map((m) => m.key === member.key ? { ...m, role: { ...m.role, [lang]: e.target.value } } : m) }))}
                    />
                  </label>
                  {(member.name[other] || member.role[other]) && (
                    <small className="pe-other" lang={other}>{other === 'en' ? 'English' : 'বাংলা'}: {member.name[other]}{member.role[other] ? ` — ${member.role[other]}` : ''}</small>
                  )}
                  {problemFor(`cast-${member.key}`) && <small className="pe-error">{problemFor(`cast-${member.key}`)!.message}</small>}
                </div>
                <div className="pe-row__actions">
                  <button type="button" className="pe-icon-btn" aria-label={`Move performer ${index + 1} up`} disabled={index === 0}
                    onClick={() => { update((d) => ({ ...d, cast: move(d.cast, index, index - 1) })); setAnnounce(`Performer moved to position ${index}.`); }}><ArrowUp size={18} /></button>
                  <button type="button" className="pe-icon-btn" aria-label={`Move performer ${index + 1} down`} disabled={index === draft.cast.length - 1}
                    onClick={() => { update((d) => ({ ...d, cast: move(d.cast, index, index + 1) })); setAnnounce(`Performer moved to position ${index + 2}.`); }}><ArrowDown size={18} /></button>
                  <button type="button" className="pe-icon-btn pe-icon-btn--danger" aria-label={`Remove performer ${index + 1}`}
                    onClick={() => { update((d) => ({ ...d, cast: d.cast.filter((m) => m.key !== member.key) })); setAnnounce('Performer removed.'); }}><Trash size={18} /></button>
                </div>
              </li>
            ))}
          </ol>
          <button type="button" className="btn btn--ghost btn--sm pe-add"
            onClick={() => update((d) => ({ ...d, cast: [...d.cast, { key: newKey(), name: emptyL(), role: emptyL() }] }))}>
            <Plus size={16} /> Add performer
          </button>
          <p className="sr-only" aria-live="polite">{announce}</p>
        </section>

        {/* 6 — Synopsis: both editors stay mounted so switching language keeps the text and undo history. */}
        <section className="pe-section" aria-labelledby={`${uid}-synopsis`}>
          <h4 id={`${uid}-synopsis`} className="pe-section__title"><span className="pe-section__num">5</span> Full synopsis <span className="pe-lang-tag">{lang === 'en' ? 'EN' : 'বাংলা'}</span></h4>
          <p id={`${uid}-synopsis-hint`} className="muted pe-section__hint">Formatting: paragraphs, headings, bold, italic, lists, links and alignment. Pasted text keeps only these formats.</p>
          <div hidden={lang !== 'en'}>
            <RichTextEditor id={`${uid}-syn-en`} value={draft.synopsis.en} onChange={setSynopsisEn} lang="en" labelledBy={`${uid}-synopsis`} describedBy={`${uid}-synopsis-hint`} placeholder="Write the English synopsis…" />
          </div>
          <div hidden={lang !== 'bn'}>
            <RichTextEditor id={`${uid}-syn-bn`} value={draft.synopsis.bn} onChange={setSynopsisBn} lang="bn" labelledBy={`${uid}-synopsis`} describedBy={`${uid}-synopsis-hint`} placeholder="বাংলায় কাহিনি লিখুন…" />
          </div>
          <p className="muted pe-count">
            {synopsisLength[lang].toLocaleString('en-IN')} characters · no length limit
          </p>
        </section>
      </div>
      </div>

      {/* 7 — Publishing and preview */}
      <section className="pe-section" aria-labelledby={`${uid}-publish`} ref={previewRef}>
        <h4 id={`${uid}-publish`} className="pe-section__title"><span className="pe-section__num">6</span> Publishing and preview</h4>
        <div className="pe-grid">
          <label className="field">
            <span>Status</span>
            <select value={draft.status} onChange={(e) => update((d) => ({ ...d, status: e.target.value }))}>
              <option value="PUBLISHED">Published — on the public site</option>
              <option value="DRAFT">Draft — hidden from the public site</option>
              <option value="CANCELLED">Cancelled — voids tickets and refunds (owner only)</option>
            </select>
          </label>
          <div className="field">
            <span>All Together — Every Play</span>
            <label className="field--check pe-check">
              <input
                type="checkbox"
                checked={draft.allTogether}
                disabled={allTogetherUnavailable}
                onChange={(e) => update((d) => ({ ...d, allTogether: e.target.checked }))}
                aria-describedby={`${uid}-at-help`}
              />
              <span>Include this programme in All Together</span>
            </label>
            <small id={`${uid}-at-help`} className="muted">
              Applies to new purchases; passes already bought keep their programmes. New programmes are not included unless ticked.
            </small>
          </div>
        </div>

        <div className="pe-preview-bar">
          <button type="button" className="btn btn--ghost btn--sm" aria-expanded={preview} onClick={() => (preview ? setPreview(false) : openPreview())}>
            <Eye size={16} /> {preview ? 'Hide preview' : 'Show preview'}
          </button>
          {preview && (
            <>
              <div className="pe-seg" role="group" aria-label="Preview language">
                {LANGS.map((l) => (
                  <button key={l.id} type="button" lang={l.id} aria-pressed={previewLang === l.id} className={`pe-seg__btn${previewLang === l.id ? ' pe-seg__btn--on' : ''}`} onClick={() => setPreviewLang(l.id)}>{l.label}</button>
                ))}
              </div>
              <div className="pe-seg" role="group" aria-label="Preview width">
                <button type="button" aria-pressed={previewWidth === 'desktop'} className={`pe-seg__btn${previewWidth === 'desktop' ? ' pe-seg__btn--on' : ''}`} onClick={() => setPreviewWidth('desktop')}><Desktop size={16} /> Desktop</button>
                <button type="button" aria-pressed={previewWidth === 'mobile'} className={`pe-seg__btn${previewWidth === 'mobile' ? ' pe-seg__btn--on' : ''}`} onClick={() => setPreviewWidth('mobile')}><DeviceMobile size={16} /> Phone</button>
              </div>
            </>
          )}
        </div>
        {preview && (
          <div className={`pe-preview pe-preview--${previewWidth}`} aria-label={`Preview in ${previewLang === 'bn' ? 'Bengali' : 'English'}`} lang={previewLang}>
            <div className="pick">
              <ProgrammeTitleCard
                show={previewShow}
                locale={previewLang}
                posterSrc={posterSrc}
                genre={draft.genre}
                troupe={draft.troupe}
                when={previewWhen}
              />
              <ProgrammeDetails show={previewShow} locale={previewLang} />
            </div>
            <p className="muted pe-preview__note">
              How the programme appears on the public programme page when visitors choose {previewLang === 'bn' ? 'বাংলা' : 'English'} in the site header.
              Ticket zones and prices are not shown here and are not changed by this form.
            </p>
          </div>
        )}
      </section>

      <div className="pe-actions">
        <span className={`pe-status${dirty ? ' pe-status--dirty' : ''} pe-actions__status`} aria-hidden="true">{dirty ? 'Unsaved changes' : saving ? 'Saving…' : 'Saved'}</span>
        <button type="button" className="btn btn--ghost" onClick={close} disabled={saving}>{dirty ? 'Discard' : 'Close'}</button>
        <button type="button" className="btn btn--ghost" onClick={openPreview} disabled={saving}><Eye size={16} /> Preview</button>
        <button type="submit" className="btn btn--primary" disabled={saving || uploading} aria-busy={saving}>
          {saving ? 'Saving…' : creating ? 'Create programme' : draft.status === 'PUBLISHED' && current?.status !== 'PUBLISHED' ? 'Save & publish' : 'Save changes'}
        </button>
      </div>
    </form>
  );
}
