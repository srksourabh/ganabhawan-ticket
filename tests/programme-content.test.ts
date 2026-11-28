/** Bilingual programme content model (src/lib/programme-content.ts): legacy reads, strict merges, fallbacks. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAST_MAX_ENTRIES, contentGaps, emptyProgrammeContent, mergeProgrammeContent, normalizeProgrammeContent, pickLocalized,
} from '../src/lib/programme-content';

const status400 = (e: Error & { status?: number }) => e.status === 400;

test('a legacy row ({} or junk) reads as complete empty content and never throws', () => {
  for (const raw of [{}, null, undefined, 'text', 42, [], { subtitle: 5, cast: 'x', synopsis: [] }]) {
    assert.deepEqual(normalizeProgrammeContent(raw), emptyProgrammeContent(), JSON.stringify(raw));
  }
});

test('normalising re-sanitizes stored synopses and drops unknown keys', () => {
  const out = normalizeProgrammeContent({ synopsis: { en: '<p onclick="x">Hi</p><script>bad()</script>', bn: '<p>নমস্কার</p>' }, extra: 'dropped' });
  assert.deepEqual(out.synopsis, { en: '<p>Hi</p>', bn: '<p>নমস্কার</p>' });
  assert.ok(!('extra' in out));
});

test('English and Bengali are updated independently: a language left out is kept', () => {
  const start = mergeProgrammeContent({}, {
    subtitle: { en: 'Ambition and Guilt', bn: 'স্বপ্নসন্ধানী ও অপরাজিত' },
    director: { en: 'Koushik Sen', bn: 'কৌশিক সেন' },
    synopsis: { en: '<p>English story</p>', bn: '<p>বাংলা কাহিনি</p>' },
  });
  const enOnly = mergeProgrammeContent(start, { subtitle: { en: 'Ambition & Guilt' }, synopsis: { en: '<p>New English</p>' } });
  assert.deepEqual(enOnly.subtitle, { en: 'Ambition & Guilt', bn: 'স্বপ্নসন্ধানী ও অপরাজিত' });
  assert.deepEqual(enOnly.synopsis, { en: '<p>New English</p>', bn: '<p>বাংলা কাহিনি</p>' });
  assert.deepEqual(enOnly.director, start.director, 'fields not sent are unchanged');
  const bnOnly = mergeProgrammeContent(enOnly, { synopsis: { bn: '<p>নতুন কাহিনি</p>' } });
  assert.equal(bnOnly.synopsis.en, '<p>New English</p>');
  assert.equal(bnOnly.synopsis.bn, '<p>নতুন কাহিনি</p>');
  const cleared = mergeProgrammeContent(bnOnly, { subtitle: { bn: '' } });
  assert.deepEqual(cleared.subtitle, { en: 'Ambition & Guilt', bn: '' }, 'an explicit empty string clears only that language');
});

test('cast keeps its order, drops empty rows and accepts one-language names', () => {
  const content = mergeProgrammeContent({}, {
    cast: [
      { name: { en: 'Koushik Sen', bn: 'কৌশিক সেন' }, role: { en: 'Macbeth', bn: 'ম্যাকবেথ' } },
      { name: { en: '', bn: '' }, role: { en: '', bn: '' } },
      { name: { bn: 'রেশমী সেন' } },
    ],
  });
  assert.equal(content.cast.length, 2);
  assert.equal(content.cast[0].name.bn, 'কৌশিক সেন');
  assert.deepEqual(content.cast[1], { name: { en: '', bn: 'রেশমী সেন' }, role: { en: '', bn: '' } });
  const reordered = mergeProgrammeContent(content, { cast: [content.cast[1], content.cast[0]] });
  assert.equal(reordered.cast[0].name.bn, 'রেশমী সেন');
  const many = Array.from({ length: 120 }, (_, i) => ({ name: { en: `Performer ${i + 1}` } }));
  assert.equal(mergeProgrammeContent({}, { cast: many }).cast.length, 120, 'no small artificial cast limit');
});

test('invalid content is refused with a message naming the field (400)', () => {
  const cases: [unknown, RegExp][] = [
    ['not an object', /must be an object/],
    [{ unknown: 1 }, /Unknown programme content field "unknown"/],
    [{ subtitle: 'plain string' }, /English and\/or Bengali/],
    [{ subtitle: { en: 5 } }, /English subtitle must be text/],
    [{ subtitle: { fr: 'x' } }, /unknown language "fr"/],
    [{ director: { bn: 'x'.repeat(301) } }, /Bengali director is too long/],
    [{ cast: 'x' }, /list of performers/],
    [{ cast: [{ role: { en: 'Lady Macbeth' } }] }, /Cast member 1: enter the performer's name/],
    [{ cast: Array.from({ length: CAST_MAX_ENTRIES + 1 }, () => ({ name: { en: 'x' } })) }, /at most/],
    [{ credits: [{ label: { en: 'Lighting' } }] }, /Credit 1: enter both/],
    [{ synopsis: { en: 'x'.repeat(200_001) } }, /too long/],
  ];
  for (const [patch, message] of cases) {
    assert.throws(() => mergeProgrammeContent({}, patch), (e: Error & { status?: number }) => status400(e) && message.test(e.message), JSON.stringify(patch).slice(0, 60));
  }
});

test('text fields are cleaned: single line, control and bidi characters removed, NFC', () => {
  const out = mergeProgrammeContent({}, { director: { en: '  Koushik\r\n Sen‮\u0000 ' }, subtitle: { bn: 'ো' /* NFD */ } });
  assert.equal(out.director.en, 'Koushik Sen');
  assert.equal(out.subtitle.bn, 'ো'.normalize('NFC'));
});

test('pickLocalized falls back to the other language (marked) and never invents text', () => {
  assert.deepEqual(pickLocalized({ en: 'Director', bn: 'নির্দেশনা' }, 'bn'), { text: 'নির্দেশনা', lang: 'bn', fallback: false });
  assert.deepEqual(pickLocalized({ en: 'Koushik Sen', bn: '' }, 'bn'), { text: 'Koushik Sen', lang: 'en', fallback: true });
  assert.deepEqual(pickLocalized({ en: '', bn: 'কৌশিক সেন' }, 'en'), { text: 'কৌশিক সেন', lang: 'bn', fallback: true });
  assert.equal(pickLocalized({ en: ' ', bn: '' }, 'en'), null);
});

test('contentGaps lists what each language still lacks', () => {
  const gaps = contentGaps({ title: 'Macbeth 2.0', title_bn: 'ম্যাকবেথ ২.০', synopsis: 'Short', synopsis_bn: '', programme_content: { director: { en: 'Koushik Sen' } } });
  assert.ok(!gaps.en.includes('director'));
  assert.ok(gaps.bn.includes('director'));
  assert.ok(gaps.bn.includes('summary'));
  assert.ok(!gaps.en.includes('title') && !gaps.bn.includes('title'));
});
