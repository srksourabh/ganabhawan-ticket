'use client';

import { useId, useMemo, useState, type ComponentType } from 'react';
import { BookOpen, CalendarBlank, Clock, FilmSlate, MaskHappy, PenNib, Sparkle, UsersThree, type IconProps } from '@phosphor-icons/react';
import { t as translate, type Locale } from '@/lib/i18n';
import { normalizeProgrammeContent, pickLocalized, PROGRAMME_TEXT_FIELDS, type PickedText } from '@/lib/programme-content';
import { richTextToPlain } from '@/lib/rich-text';

/**
 * The public presentation of a programme's bilingual content. Used by the catalogue (with the
 * site-wide language from the header switcher, LocaleProvider) and by the admin editor's
 * preview (with the preview language chosen there), so the preview is the real markup.
 *
 * Each value is shown in the requested language; when an admin has not written it in that
 * language yet, the other language's text is shown (with its own lang attribute) rather than
 * nothing, and nothing is ever translated automatically.
 */
export type ProgrammeShow = {
  title: string;
  title_bn?: string | null;
  synopsis?: string | null;
  synopsis_bn?: string | null;
  programme_content?: unknown;
};

/** lang attribute for text shown in the other language than the page's. */
const langOf = (picked: PickedText | null, locale: Locale) => (picked && picked.lang !== locale ? picked.lang : undefined);

export function programmeTitle(show: ProgrammeShow, locale: Locale) {
  return pickLocalized({ en: show.title ?? '', bn: show.title_bn ?? '' }, locale);
}

export function programmeSubtitle(show: ProgrammeShow, locale: Locale) {
  // Only the subtitle is read (normalising the whole content would sanitize both synopses).
  const raw = show.programme_content;
  const subtitle = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).subtitle : undefined;
  return pickLocalized(normalizeProgrammeContent({ subtitle }).subtitle, locale);
}

/**
 * The selected programme's heading card (poster, genre, title, subtitle, troupe, time).
 * With `date` and `time` the time is shown as two labelled chips (calendar, clock) instead of `when`.
 */
export function ProgrammeTitleCard({
  show, locale, posterSrc, genre, troupe, when, whenIso, date, time,
}: {
  show: ProgrammeShow; locale: Locale; posterSrc: string; genre?: string; troupe?: string; when: string; whenIso?: string; date?: string; time?: string;
}) {
  const title = programmeTitle(show, locale);
  const subtitle = programmeSubtitle(show, locale);
  return (
    <div className="pick__title-card">
      <img className="pick__poster" src={posterSrc} alt={title?.text ?? ''} />
      <div className="pick__meta">
        {genre && <p className="pick__genre">{genre}</p>}
        <h3 lang={langOf(title, locale)}>{title?.text}</h3>
        {subtitle && <p className="pick__subtitle" lang={langOf(subtitle, locale)}>{subtitle.text}</p>}
        {troupe && <p className="pick__troupe">{troupe}</p>}
        {date && time ? (
          <time className="pick__when" dateTime={whenIso}>
            <span className="pick__when-item"><CalendarBlank aria-hidden="true" weight="regular" />{date}</span>
            <span className="pick__when-item"><Clock aria-hidden="true" weight="regular" />{time}</span>
          </time>
        ) : (
          <time dateTime={whenIso}>{when}</time>
        )}
      </div>
    </div>
  );
}

/** Cast members named on the phone credit tiles (all of them are listed under Cast & Credits). */
const CAST_HIGHLIGHTS = 3;

/** Synopses longer than this (visible characters) start collapsed behind "Read the full synopsis". */
const COLLAPSE_AFTER = 700;

const FIELD_LABEL = {
  subtitle: null,
  sourceMaterial: 'programme.source',
  adaptation: 'programme.adaptation',
  director: 'programme.director',
} as const;

/** Icons for the compact credit rows of the catalogue (parts="credits"); custom credits share one. */
const FIELD_ICON: Record<string, ComponentType<IconProps>> = {
  director: FilmSlate,
  sourceMaterial: BookOpen,
  adaptation: PenNib,
};

/**
 * `parts` lets a layout place the pieces apart (the catalogue puts the credits under the
 * programme's identity and the story beside it): 'all' (default, as in the admin preview),
 * 'credits' (labelled credit rows with the cast as one row), 'story' (summary and full synopsis
 * only) or 'highlights' (phones: director, original play, adaptation and cast size as tiles).
 */
export default function ProgrammeDetails({ show, locale, parts = 'all' }: { show: ProgrammeShow; locale: Locale; parts?: 'all' | 'credits' | 'story' | 'highlights' }) {
  const t = (key: Parameters<typeof translate>[1]) => translate(locale, key);
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  // Normalising sanitizes both synopses (rich-text.ts): done once per programme, not per render.
  const content = useMemo(() => normalizeProgrammeContent(show.programme_content), [show.programme_content]);
  const summary = pickLocalized({ en: show.synopsis ?? '', bn: show.synopsis_bn ?? '' }, locale);

  const credits: { label: string; labelLang?: string; value: PickedText; icon?: ComponentType<IconProps> }[] = [];
  for (const { key } of PROGRAMME_TEXT_FIELDS) {
    const labelKey = FIELD_LABEL[key];
    if (!labelKey) continue;
    const value = pickLocalized(content[key], locale);
    if (value) credits.push({ label: t(labelKey), value, icon: FIELD_ICON[key] });
  }
  for (const credit of content.credits) {
    const label = pickLocalized(credit.label, locale);
    const value = pickLocalized(credit.value, locale);
    if (label && value) credits.push({ label: label.text, labelLang: langOf(label, locale), value });
  }

  const cast = content.cast
    .map((member) => ({ name: pickLocalized(member.name, locale), role: pickLocalized(member.role, locale) }))
    .filter((member): member is { name: PickedText; role: PickedText | null } => member.name !== null);

  const synopsisPicked = pickLocalized(content.synopsis, locale);
  // Already sanitized by normalizeProgrammeContent (the whole saved synopsis; nothing is cut).
  const synopsisHtml = synopsisPicked?.text ?? '';
  const collapsible = synopsisHtml ? richTextToPlain(synopsisHtml).length > COLLAPSE_AFTER : false;

  if (parts === 'highlights') {
    // Phones: the main credits as a strip of tiles (director, original play, adaptation, and the
    // first cast members by name; the full cast is in the credits section).
    const tiles = credits.filter((credit) => credit.icon).map((credit) => ({ ...credit, valueLang: langOf(credit.value, locale), text: credit.value.text }));
    if (cast.length > 0) {
      const names = cast.slice(0, CAST_HIGHLIGHTS).map((member) => member.name.text).join('\n');
      tiles.push({ label: t('programme.cast'), value: cast[0].name, icon: UsersThree, valueLang: langOf(cast[0].name, locale), text: names });
    }
    if (tiles.length === 0) return null;
    return (
      <ul className="programme-highlights" aria-label={t('programme.credits')} lang={locale}>
        {tiles.map((tile, index) => {
          const Icon = tile.icon ?? Sparkle;
          return (
            <li key={`${tile.label}-${index}`} className="programme-highlights__tile">
              <Icon className="programme-highlights__icon" aria-hidden="true" />
              <strong className="programme-highlights__label">{tile.label}</strong>
              <span className="programme-highlights__value" lang={tile.valueLang}>{tile.text}</span>
            </li>
          );
        })}
      </ul>
    );
  }

  const showStory = parts !== 'credits';
  const showCredits = parts !== 'story';
  const hasStory = Boolean(summary || synopsisHtml);
  const hasCredits = credits.length > 0 || cast.length > 0;
  if ((!showStory || !hasStory) && (!showCredits || !hasCredits)) return null;

  if (parts === 'credits') {
    // One labelled row per credit (icon, label, value); the cast is one row of names (with roles).
    return (
      <section className={`programme-info programme-info--${parts}`} aria-label={t('programme.credits')} lang={locale}>
        <dl className="programme-info__credits">
          {credits.map((credit, index) => {
            const Icon = credit.icon ?? Sparkle;
            return (
              <div key={`${credit.label}-${index}`} className="programme-info__credit">
                <dt lang={credit.labelLang}><Icon className="programme-info__icon" aria-hidden="true" />{credit.label}</dt>
                <dd lang={langOf(credit.value, locale)}>{credit.value.text}</dd>
              </div>
            );
          })}
          {cast.length > 0 && (
            <div className="programme-info__credit programme-info__credit--cast">
              <dt><UsersThree className="programme-info__icon" aria-hidden="true" />{t('programme.performers')}</dt>
              <dd>
                {cast.map((member, index) => (
                  <span key={`${member.name.text}-${index}`} className="programme-info__cast-item">
                    <span className="programme-info__cast-name" lang={langOf(member.name, locale)}>{member.name.text}</span>
                    {member.role && <span className="programme-info__cast-role" lang={langOf(member.role, locale)}> ({member.role.text})</span>}
                    {index < cast.length - 1 && ', '}
                  </span>
                ))}
              </dd>
            </div>
          )}
        </dl>
      </section>
    );
  }

  return (
    <section className={`programme-info${parts === 'story' ? ' programme-info--story' : ''}`} aria-labelledby={`${id}-about`} lang={locale}>
      {parts === 'story' && <MaskHappy className="programme-info__mask" aria-hidden="true" weight="fill" />}
      <h3 id={`${id}-about`} className="programme-info__eyebrow">{t(parts === 'story' ? 'programme.aboutDrama' : 'programme.about')}</h3>
      {summary && <p className="programme-info__summary" lang={langOf(summary, locale)}>{summary.text}</p>}

      {showCredits && credits.length > 0 && (
        <dl className="programme-info__credits" aria-label={t('programme.credits')}>
          {credits.map((credit, index) => (
            <div key={`${credit.label}-${index}`} className="programme-info__credit">
              <dt lang={credit.labelLang}>{credit.label}</dt>
              <dd lang={langOf(credit.value, locale)}>{credit.value.text}</dd>
            </div>
          ))}
        </dl>
      )}

      {showCredits && cast.length > 0 && (
        <div className="programme-info__block">
          <h4 className="programme-info__heading">{t('programme.cast')}</h4>
          <ul className="programme-info__cast">
            {cast.map((member, index) => (
              <li key={`${member.name.text}-${index}`}>
                <span className="programme-info__cast-name" lang={langOf(member.name, locale)}>{member.name.text}</span>
                {member.role && <span className="programme-info__cast-role" lang={langOf(member.role, locale)}>{member.role.text}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {synopsisHtml && (
        <div className="programme-info__block">
          <h4 className="programme-info__heading">{t('programme.synopsis')}</h4>
          <div
            id={`${id}-synopsis`}
            className={`rich-text programme-info__synopsis${collapsible && !expanded ? ' programme-info__synopsis--collapsed' : ''}`}
            lang={langOf(synopsisPicked, locale)}
            // Sanitized on save (server) and again here (rich-text.ts allowlist): no scripts,
            // event handlers, styles or unsafe links can reach the page.
            dangerouslySetInnerHTML={{ __html: synopsisHtml }}
          />
          {collapsible && (
            <button
              type="button"
              className="btn btn--ghost btn--sm programme-info__more"
              aria-expanded={expanded}
              aria-controls={`${id}-synopsis`}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? t('programme.readLess') : t('programme.readMore')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
