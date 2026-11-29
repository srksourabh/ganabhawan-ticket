/**
 * The public programme presentation (src/components/ProgrammeDetails.tsx), rendered to HTML:
 * the visitor's language picks every field, missing text falls back to the other language
 * (marked with its lang), older programmes still render, a long synopsis is complete in the
 * page (behind "Read the full synopsis"), and unsafe stored HTML never reaches the page.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ProgrammeDetails, { ProgrammeTitleCard, type ProgrammeShow } from '../src/components/ProgrammeDetails';
import type { Locale } from '../src/lib/i18n';
import { longSynopsis } from './helpers/long-synopsis';

const render = (show: ProgrammeShow, locale: Locale) => renderToStaticMarkup(createElement(ProgrammeDetails, { show, locale }));
const card = (show: ProgrammeShow, locale: Locale) =>
  renderToStaticMarkup(createElement(ProgrammeTitleCard, { show, locale, posterSrc: '/p.jpg', genre: 'Drama', troupe: 'Swapnasandhani', when: '19 Dec' }));

const macbeth: ProgrammeShow = {
  title: 'Macbeth 2.0',
  title_bn: 'ম্যাকবেথ ২.০',
  synopsis: 'Ambition, prophecy and guilt.',
  synopsis_bn: 'উচ্চাকাঙ্ক্ষা, ভবিষ্যদ্বাণী ও অপরাধবোধ।',
  programme_content: {
    subtitle: { en: 'Ambition and Guilt', bn: 'স্বপ্নসন্ধানী ও অপরাজিত' },
    sourceMaterial: { en: 'William Shakespeare', bn: 'উইলিয়াম শেক্সপিয়র' },
    adaptation: { en: 'Bengali Adaptation', bn: 'স্বপনবরণ আচার্য' },
    director: { en: 'Koushik Sen', bn: '' }, // Bengali not written yet
    synopsis: { en: '<p><strong>Macbeth</strong> returns.</p>', bn: '<p><strong>ম্যাকবেথ</strong> ফিরে আসে।</p>' },
    cast: [{ name: { en: 'Reshmi Sen', bn: 'রেশমী সেন' }, role: { en: 'Lady Macbeth', bn: 'লেডি ম্যাকবেথ' } }],
    credits: [{ label: { en: 'Lighting', bn: 'আলো' }, value: { en: 'Sudip Sanyal', bn: 'সুদীপ সান্যাল' } }],
  },
};

test('English: every field in English, with English labels', () => {
  const html = render(macbeth, 'en');
  for (const text of ['About the play', 'Ambition, prophecy and guilt.', 'Original play', 'William Shakespeare', 'Adaptation', 'Bengali Adaptation',
    'Director', 'Koushik Sen', 'Lighting', 'Sudip Sanyal', 'Cast', 'Reshmi Sen', 'Lady Macbeth', 'Synopsis', '<p><strong>Macbeth</strong> returns.</p>']) {
    assert.ok(html.includes(text), text);
  }
  assert.ok(!/[ঀ-৿]/.test(html), 'no Bengali text in the English view');
  assert.ok(card(macbeth, 'en').includes('Ambition and Guilt'));
});

test('Bengali: every field in Bengali; a field not written in Bengali shows the English text, marked lang="en"', () => {
  const html = render(macbeth, 'bn');
  for (const text of ['নাটক পরিচিতি', 'উচ্চাকাঙ্ক্ষা, ভবিষ্যদ্বাণী ও অপরাধবোধ।', 'মূল নাটক', 'উইলিয়াম শেক্সপিয়র', 'রূপান্তর', 'স্বপনবরণ আচার্য',
    'নির্দেশনা', 'আলো', 'সুদীপ সান্যাল', 'অভিনয়ে', 'রেশমী সেন', 'লেডি ম্যাকবেথ', 'কাহিনি', '<p><strong>ম্যাকবেথ</strong> ফিরে আসে।</p>']) {
    assert.ok(html.includes(text), text);
  }
  assert.ok(html.includes('<dd lang="en">Koushik Sen</dd>'), 'fallback is the real English text, never an invented translation');
  assert.ok(!html.includes('William Shakespeare') && !html.includes('returns.'));
  const title = card(macbeth, 'bn');
  assert.ok(title.includes('ম্যাকবেথ ২.০') && title.includes('স্বপ্নসন্ধানী ও অপরাজিত'));
});

test('older programmes render as before: summary only, or nothing at all', () => {
  const legacy: ProgrammeShow = { title: 'Old play', title_bn: 'পুরনো নাটক', synopsis: 'An existing summary.', synopsis_bn: 'আগের সংক্ষিপ্তসার।', programme_content: {} };
  const en = render(legacy, 'en');
  assert.ok(en.includes('An existing summary.'));
  assert.ok(!en.includes('Cast') && !en.includes('Synopsis') && !en.includes('<dl'));
  assert.ok(render(legacy, 'bn').includes('আগের সংক্ষিপ্তসার।'));
  assert.equal(render({ title: 'Bare', programme_content: undefined }, 'en'), '');
  assert.equal(render({ title: 'Bare', synopsis: '', synopsis_bn: '', programme_content: { cast: [], credits: [] } }, 'bn'), '');
  assert.ok(card(legacy, 'bn').includes('পুরনো নাটক'));
});

test('a long synopsis is complete in the page (collapsed behind "Read more", never cut)', () => {
  for (const lang of ['en', 'bn'] as const) {
    const long = longSynopsis(lang, 20_000);
    const html = render({ ...macbeth, programme_content: { synopsis: { [lang]: long.html } } }, lang);
    assert.ok(html.includes(long.html), `${lang}: the whole synopsis markup is in the page`);
    assert.ok(html.includes(long.endMarker));
    assert.ok(html.includes('programme-info__synopsis--collapsed'));
    assert.ok(html.includes(lang === 'en' ? 'Read the full synopsis' : 'সম্পূর্ণ কাহিনি পড়ুন'));
  }
});

test('unsafe HTML stored outside the editor never reaches the page', () => {
  const html = render({ ...macbeth, programme_content: { synopsis: { en: '<p onclick="x()">Hi</p><script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">l</a>' } } }, 'en');
  assert.ok(html.includes('<p>Hi</p>'));
  assert.ok(!/<script|onerror|onclick|javascript:/i.test(html), html);
});
