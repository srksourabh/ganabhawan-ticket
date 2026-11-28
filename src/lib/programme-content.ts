/**
 * Bilingual programme content: everything about a programme that the admin writes in English
 * and Bengali independently, beyond the title and short summary.
 *
 * Storage: shows.programme_content (jsonb, migration 0013). The title and the short summary keep
 * their existing columns (shows.title / title_bn, shows.synopsis / synopsis_bn), which bookings,
 * tickets, carts and search already use. Nothing here is ever translated automatically: a field
 * missing in one language is shown in the other language (marked with its own lang attribute),
 * never invented.
 *
 * Adding a new per-language text field later = one entry in PROGRAMME_TEXT_FIELDS (no migration):
 * older rows simply read it as empty.
 *
 * Length: the full synopsis and the short summary have no character limit in either language.
 * The only bound is the size of one save request (PROGRAMME_REQUEST_MAX_BYTES), a safeguard
 * against oversized uploads that is refused with a clear message, never by truncating.
 * Single-line fields (names, subtitle, credits) keep generous per-field limits.
 *
 * Pure and isomorphic: used by the API (validation), the public catalogue and the admin editor.
 */
import { AppError } from './errors';
import { cleanText, richTextToPlain, sanitizeRichText } from './rich-text';

export type ContentLanguage = 'en' | 'bn';
export const CONTENT_LANGUAGES: readonly ContentLanguage[] = ['en', 'bn'];
export type Localized = { en: string; bn: string };

/** Single-line, per-language text fields, in display order. */
export const PROGRAMME_TEXT_FIELDS = [
  { key: 'subtitle', max: 200 },
  { key: 'sourceMaterial', max: 300 },
  { key: 'adaptation', max: 300 },
  { key: 'director', max: 300 },
] as const;
export type ProgrammeTextField = (typeof PROGRAMME_TEXT_FIELDS)[number]['key'];

export interface CastMember { name: Localized; role: Localized }
export interface ProgrammeCredit { label: Localized; value: Localized }

export type ProgrammeContent = { v: 1 } & Record<ProgrammeTextField, Localized> & {
  /** Full synopsis, sanitized rich-text HTML (rich-text.ts). */
  synopsis: Localized;
  cast: CastMember[];
  /** Additional credits (lighting, music, set design…), in display order. */
  credits: ProgrammeCredit[];
};

export const CAST_NAME_MAX = 200;
/** A credit's role ("Lighting") and its names (which may list several people). */
export const CREDIT_LABEL_MAX = 300;
export const CREDIT_VALUE_MAX = 1000;
/** Abuse guards only, far above any real programme. */
export const CAST_MAX_ENTRIES = 500;
export const CREDITS_MAX_ENTRIES = 100;
/** Checked only when a title is changed, so an existing longer title never blocks other edits. */
export const TITLE_MAX = 300;

/**
 * Largest programme create/update request accepted (bytes of JSON): a safeguard against
 * oversized uploads, not a synopsis limit. 2 MB holds about 600,000 Bengali or 2,000,000
 * English characters of synopsis per save, far beyond any programme text.
 */
export const PROGRAMME_REQUEST_MAX_BYTES = 2 * 1024 * 1024;
export const PROGRAMME_TOO_LARGE_MESSAGE =
  'This programme is too large to save in one go: one save can hold up to 2 MB of text (about 600,000 Bengali or 2,000,000 English characters). Nothing was saved.';

const LANGUAGE_NAME: Record<ContentLanguage, string> = { en: 'English', bn: 'Bengali' };
const FIELD_NAME: Record<ProgrammeTextField, string> = {
  subtitle: 'subtitle', sourceMaterial: 'original play / source', adaptation: 'adaptation', director: 'director',
};

const emptyLocalized = (): Localized => ({ en: '', bn: '' });

export function emptyProgrammeContent(): ProgrammeContent {
  const content = { v: 1, synopsis: emptyLocalized(), cast: [], credits: [] } as unknown as ProgrammeContent;
  for (const { key } of PROGRAMME_TEXT_FIELDS) content[key] = emptyLocalized();
  return content;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const bad = (message: string) => new AppError(400, message, 'INVALID_PROGRAMME_CONTENT');

/** A single line of text: cleaned (rich-text.ts cleanText), line breaks folded to spaces, trimmed. */
export function singleLine(value: string): string {
  return cleanText(value).replace(/\s*[\r\n]+\s*/g, ' ').trim();
}

/** Multi-line plain text (the short summary): cleaned, Windows line endings folded, trimmed. */
export function plainText(value: string): string {
  return cleanText(value).replace(/\r\n?/g, '\n').trim();
}

type Mode = 'strict' | 'lenient';

function readString(value: unknown, mode: Mode, what: string): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (mode === 'strict') throw bad(`${what} must be text.`);
  return '';
}

/**
 * One language pair. In strict mode a missing language keeps `current` (so English can be
 * updated without touching Bengali, and the other way round); an empty string clears it.
 */
function readLocalized(
  raw: unknown, current: Localized, mode: Mode, what: string, max: number, clean: (s: string) => string,
): Localized {
  if (raw === undefined) return { ...current };
  if (raw === null) return emptyLocalized();
  if (!isObject(raw)) {
    if (mode === 'strict') throw bad(`${what} must give English and/or Bengali text.`);
    return { ...current };
  }
  const out = { ...current };
  for (const lang of CONTENT_LANGUAGES) {
    if (raw[lang] === undefined) continue;
    const label = `${LANGUAGE_NAME[lang]} ${what}`;
    const text = clean(readString(raw[lang], mode, label));
    if (mode === 'strict' && text.length > max) throw bad(`${capitalise(label)} is too long (at most ${max} characters).`);
    out[lang] = text;
  }
  if (mode === 'strict') {
    for (const key of Object.keys(raw)) if (key !== 'en' && key !== 'bn') throw bad(`${capitalise(what)}: unknown language "${key}". Use "en" or "bn".`);
  }
  return out;
}

function readSynopsis(raw: unknown, current: Localized, mode: Mode): Localized {
  if (raw === undefined) return { ...current };
  if (raw === null) return emptyLocalized();
  if (!isObject(raw)) {
    if (mode === 'strict') throw bad('The full synopsis must give English and/or Bengali text.');
    return { ...current };
  }
  const out = { ...current };
  for (const lang of CONTENT_LANGUAGES) {
    if (raw[lang] === undefined) continue;
    const label = `${LANGUAGE_NAME[lang]} full synopsis`;
    // No length limit: the whole request is bounded once (PROGRAMME_REQUEST_MAX_BYTES).
    out[lang] = sanitizeRichText(readString(raw[lang], mode, label));
  }
  if (mode === 'strict') {
    for (const key of Object.keys(raw)) if (key !== 'en' && key !== 'bn') throw bad(`Full synopsis: unknown language "${key}". Use "en" or "bn".`);
  }
  return out;
}

const hasText = (value: Localized) => Boolean(value.en || value.bn);

function readCast(raw: unknown, current: CastMember[], mode: Mode): CastMember[] {
  if (raw === undefined) return current.map((m) => ({ name: { ...m.name }, role: { ...m.role } }));
  if (raw === null) return [];
  if (!Array.isArray(raw)) {
    if (mode === 'strict') throw bad('Cast must be a list of performers.');
    return [];
  }
  if (mode === 'strict' && raw.length > CAST_MAX_ENTRIES) throw bad(`Cast can list at most ${CAST_MAX_ENTRIES} performers.`);
  const out: CastMember[] = [];
  raw.forEach((entry, index) => {
    const where = `Cast member ${index + 1}`;
    if (!isObject(entry)) {
      if (mode === 'strict') throw bad(`${where} is not valid.`);
      return;
    }
    const name = readLocalized(entry.name, emptyLocalized(), mode, `${where} name`, CAST_NAME_MAX, singleLine);
    const role = readLocalized(entry.role, emptyLocalized(), mode, `${where} role`, CAST_NAME_MAX, singleLine);
    if (!hasText(name)) {
      if (mode === 'strict' && hasText(role)) throw bad(`${where}: enter the performer's name in English or Bengali (or remove the row).`);
      return; // an entirely empty row is dropped
    }
    out.push({ name, role });
  });
  return out;
}

function readCredits(raw: unknown, current: ProgrammeCredit[], mode: Mode): ProgrammeCredit[] {
  if (raw === undefined) return current.map((c) => ({ label: { ...c.label }, value: { ...c.value } }));
  if (raw === null) return [];
  if (!Array.isArray(raw)) {
    if (mode === 'strict') throw bad('Credits must be a list.');
    return [];
  }
  if (mode === 'strict' && raw.length > CREDITS_MAX_ENTRIES) throw bad(`At most ${CREDITS_MAX_ENTRIES} additional credits can be listed.`);
  const out: ProgrammeCredit[] = [];
  raw.forEach((entry, index) => {
    const where = `Credit ${index + 1}`;
    if (!isObject(entry)) {
      if (mode === 'strict') throw bad(`${where} is not valid.`);
      return;
    }
    const label = readLocalized(entry.label, emptyLocalized(), mode, `${where} role`, CREDIT_LABEL_MAX, singleLine);
    const value = readLocalized(entry.value, emptyLocalized(), mode, `${where} name`, CREDIT_VALUE_MAX, singleLine);
    if (!hasText(label) && !hasText(value)) return; // empty row
    if (!hasText(label) || !hasText(value)) {
      if (mode === 'strict') throw bad(`${where}: enter both the role (e.g. Lighting) and the name, in English or Bengali.`);
      return;
    }
    out.push({ label, value });
  });
  return out;
}

const KNOWN_KEYS = new Set<string>(['v', 'synopsis', 'cast', 'credits', ...PROGRAMME_TEXT_FIELDS.map((f) => f.key)]);

function read(current: ProgrammeContent, raw: unknown, mode: Mode): ProgrammeContent {
  if (raw === undefined || raw === null) return mode === 'strict' ? cloneContent(current) : emptyProgrammeContent();
  if (!isObject(raw)) {
    if (mode === 'strict') throw bad('Programme content must be an object.');
    return emptyProgrammeContent();
  }
  if (mode === 'strict') {
    for (const key of Object.keys(raw)) if (!KNOWN_KEYS.has(key)) throw bad(`Unknown programme content field "${key}".`);
  }
  const out = emptyProgrammeContent();
  for (const { key, max } of PROGRAMME_TEXT_FIELDS) {
    out[key] = readLocalized(raw[key], current[key], mode, FIELD_NAME[key], max, singleLine);
  }
  out.synopsis = readSynopsis(raw.synopsis, current.synopsis, mode);
  out.cast = readCast(raw.cast, current.cast, mode);
  out.credits = readCredits(raw.credits, current.credits, mode);
  return out;
}

function cloneContent(content: ProgrammeContent): ProgrammeContent {
  return read(emptyProgrammeContent(), content, 'lenient');
}

/**
 * Stored or legacy value → complete, safe content. Never throws: an old row ('{}'), a missing
 * field or a wrong type reads as empty; the synopsis is sanitized again on every read.
 */
export function normalizeProgrammeContent(raw: unknown): ProgrammeContent {
  return read(emptyProgrammeContent(), raw, 'lenient');
}

/**
 * Applies an admin's change to the stored content (strict: AppError 400 with a message naming
 * the field). Fields and languages left out are kept as they are; "" clears a value; cast and
 * credits are replaced as whole lists (their order is the display order).
 */
export function mergeProgrammeContent(current: unknown, patch: unknown): ProgrammeContent {
  return read(normalizeProgrammeContent(current), patch, 'strict');
}

/** Whether anything at all is written (any field, either language, cast or credits). */
export function hasProgrammeContent(content: ProgrammeContent): boolean {
  const filled = (value: Localized) => Boolean(value.en || value.bn);
  return PROGRAMME_TEXT_FIELDS.some(({ key }) => filled(content[key]))
    || filled(content.synopsis) || content.cast.length > 0 || content.credits.length > 0;
}

export interface PickedText { text: string; lang: ContentLanguage; fallback: boolean }

/** The text for `locale`, or the other language's text when that one is empty (never invented). */
export function pickLocalized(value: Localized | null | undefined, locale: ContentLanguage): PickedText | null {
  if (!value) return null;
  const other: ContentLanguage = locale === 'bn' ? 'en' : 'bn';
  if (value[locale]?.trim()) return { text: value[locale], lang: locale, fallback: false };
  if (value[other]?.trim()) return { text: value[other], lang: other, fallback: true };
  return null;
}

export type CompletenessField = 'title' | 'summary' | ProgrammeTextField | 'synopsis' | 'cast';

/** Which fields are still empty in each language (admin overview; never blocks saving). */
export function contentGaps(show: {
  title?: string | null; title_bn?: string | null; synopsis?: string | null; synopsis_bn?: string | null; programme_content?: unknown;
}): Record<ContentLanguage, CompletenessField[]> {
  const content = normalizeProgrammeContent(show.programme_content);
  const result: Record<ContentLanguage, CompletenessField[]> = { en: [], bn: [] };
  const title: Localized = { en: show.title ?? '', bn: show.title_bn ?? '' };
  const summary: Localized = { en: show.synopsis ?? '', bn: show.synopsis_bn ?? '' };
  for (const lang of CONTENT_LANGUAGES) {
    if (!title[lang].trim()) result[lang].push('title');
    if (!summary[lang].trim()) result[lang].push('summary');
    for (const { key } of PROGRAMME_TEXT_FIELDS) if (!content[key][lang]) result[lang].push(key);
    if (!richTextToPlain(content.synopsis[lang])) result[lang].push('synopsis');
    if (content.cast.some((m) => !m.name[lang])) result[lang].push('cast');
  }
  return result;
}

function capitalise(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
