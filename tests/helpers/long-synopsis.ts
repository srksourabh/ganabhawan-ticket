/**
 * Long, richly formatted synopses for testing that nothing is truncated, reordered or altered.
 * The HTML is in the sanitizer's canonical form (sanitize(html) === html), so a stored value can
 * be compared for exact equality. Every block carries a unique marker (en-12.3) and the text
 * ends with an END marker, so a cut or a reordering is detected, not just a length change.
 *
 * Bengali covers what must survive unchanged: conjuncts with ZWJ/ZWNJ, precomposed nukta
 * letters (য় ড় ঢ় — which Unicode NFC would decompose), the decomposed form, khanda ta, Bengali
 * digits and typographic punctuation.
 */
import { richTextToPlain } from '../../src/lib/rich-text';

const BN = [
  'ম্যাকবেথ ফিরে আসে উচ্চাকাঙ্ক্ষা ও অপরাধবোধের গল্পে।',
  'স্বপ্নসন্ধানী প্রযোজনা, নির্দেশনা কৌশিক সেন।',
  'র‍্যাব ও কি‌ছু — যুক্তাক্ষর অটুট থাকে।',
  'নয়ন, বড়, আষাঢ় — পূর্বসংযুক্ত অক্ষর যেমন লেখা তেমন।',
  'নয়ন — বিযুক্ত রূপও যেমন লেখা তেমনই থাকে।',
  'হঠাৎ, উৎসব — খণ্ড ত; সংখ্যা ১২৩৪৫৬৭৮৯০।',
  '“উদ্ধৃতি”, ‘একক’ আর তিন বিন্দু… এবং ১ < ২ & ৩ > ২।',
];
const EN = [
  'Macbeth returns in a tale of ambition & guilt.',
  'Produced by Swapnasandhani, directed by Koushik Sen.',
  'Typography survives: “quotes”, ‘single’, an em—dash, an ellipsis… and 1 < 2 > 0.',
  'A non breaking space stays exactly where it was typed.',
];

const escape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');

export interface LongSynopsis { html: string; plain: string; endMarker: string; firstMarker: string }

/** At least `target` visible characters of formatted synopsis in one language. */
export function longSynopsis(lang: 'en' | 'bn', target: number): LongSynopsis {
  const sentences = lang === 'bn' ? BN : EN;
  const parts: string[] = [];
  let visible = 0;
  for (let n = 1; visible < target; n++) {
    const s = (k: number) => escape(`${sentences[(n + k) % sentences.length]} (${lang}-${n}.${k})`);
    let block: string;
    switch (n % 7) {
      case 1: block = `<h3>${s(0)}</h3>`; break;
      case 2: block = `<p>${s(1)} <strong>${s(2)}</strong> <em>${s(3)}</em></p>`; break;
      case 3: block = `<p class="rt-align-center">${s(4)}</p>`; break;
      case 4: block = `<ul><li>${s(5)}</li><li><u>${s(6)}</u></li></ul>`; break;
      case 5: block = `<ol><li>${s(7)}</li><li>${s(8)}</li></ol>`; break;
      case 6: block = `<p>${s(9)} <a href="https://example.org/programme/${n}" rel="noopener noreferrer nofollow" target="_blank">${s(10)}</a> <a href="/catalogue">${s(11)}</a></p>`; break;
      default: block = `<h4>${s(12)}</h4><blockquote>${s(13)}</blockquote>`;
    }
    parts.push(block);
    visible += richTextToPlain(block).length + 1;
  }
  const endMarker = `[[END-${lang}-${target}]]`;
  parts.push(`<p class="rt-align-right">${endMarker}</p>`);
  const html = parts.join('');
  return { html, plain: richTextToPlain(html), endMarker, firstMarker: `(${lang}-1.0)` };
}

/** The lengths the acceptance criteria name (testing lengths, not limits). */
export const SYNOPSIS_TEST_LENGTHS = [500, 2_000, 5_000, 10_000, 20_000] as const;
