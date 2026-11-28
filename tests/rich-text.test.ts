/** The programme synopsis sanitizer (src/lib/rich-text.ts): allowlist, XSS vectors, Bengali text, idempotency. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanText, plainTextToRichText, richTextToPlain, safeHref, sanitizeRichText } from '../src/lib/rich-text';
import { longSynopsis } from './helpers/long-synopsis';

const clean = sanitizeRichText;

test('keeps the supported formatting', () => {
  const html = '<h3>Act One</h3><p><strong>Bold</strong>, <em>italic</em>, <u>underline</u>.</p><ul><li>One</li><li>Two</li></ul><ol><li>First</li></ol><h4>Note</h4><blockquote>Quote</blockquote>';
  assert.equal(clean(html), html);
});

test('renames equivalent tags and keeps their text', () => {
  assert.equal(clean('<div><b>Bold</b> and <i>it</i></div>'), '<p><strong>Bold</strong> and <em>it</em></p>');
  assert.equal(clean('<h1>Big</h1><h6>Small</h6>'), '<h2>Big</h2><h4>Small</h4>');
});

test('removes scripts, styles, iframes and their content', () => {
  for (const html of [
    '<p>Hi</p><script>alert(1)</script>',
    '<p>Hi</p><SCRIPT type="text/javascript">alert(1)</SCRIPT >',
    '<p>Hi</p><style>body{display:none}</style>',
    '<p>Hi</p><iframe src="https://evil.test"></iframe>',
    '<p>Hi</p><svg><script>alert(1)</script></svg>',
    '<p>Hi</p><template><img src=x onerror=alert(1)></template>',
    '<p>Hi</p><!-- <script>alert(1)</script> -->',
  ]) {
    const out = clean(html);
    assert.equal(out, '<p>Hi</p>', html);
  }
});

test('drops every attribute except safe links and alignment; inline bold/italic styles become tags', () => {
  assert.equal(clean('<p onclick="alert(1)" style="color:red" id="x" class="evil">Text</p>'), '<p>Text</p>');
  assert.equal(clean('<img src=x onerror=alert(1)>Caption'), 'Caption');
  // The handler is dropped; the bold the style expresses is kept as <strong> (pastes from Docs/Word).
  assert.equal(clean('<p><span style="font-weight:bold" onmouseover="x()">Kept</span></p>'), '<p><strong>Kept</strong></p>');
  assert.equal(clean('<p><span style="color:red;font-size:40px">Plain</span></p>'), '<p>Plain</p>');
});

test('refuses dangerous link targets but keeps the link text', () => {
  for (const href of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', '&#106;avascript:alert(1)', 'data:text/html,<script>', 'vbscript:x', '//evil.test/x', ' javascript:alert(1)']) {
    assert.equal(clean(`<p><a href="${href}">Click</a></p>`), '<p>Click</p>', href);
  }
});

test('keeps safe links, opening external ones in a new tab without referrer', () => {
  assert.equal(clean('<a href="https://example.org/a?b=1&amp;c=2">Site</a>'), '<a href="https://example.org/a?b=1&amp;c=2" rel="noopener noreferrer nofollow" target="_blank">Site</a>');
  assert.equal(clean('<a href="/catalogue">Programme</a>'), '<a href="/catalogue">Programme</a>');
  assert.equal(clean('<a href="mailto:info@example.org">Mail</a>'), '<a href="mailto:info@example.org" rel="noopener noreferrer nofollow" target="_blank">Mail</a>');
  assert.equal(safeHref('https://'), null);
  assert.equal(safeHref('/\\evil.test'), null);
  const longUrl = `https://example.org/${'a'.repeat(5000)}`;
  assert.equal(safeHref(longUrl), longUrl, 'no arbitrary URL length cap');
});

test('attribute values cannot break out of quotes', () => {
  const out = clean('<a href="https://ok.test/&quot; onmouseover=&quot;alert(1)">x</a>');
  assert.ok(!/onmouseover="/.test(out), out);
  assert.ok(out.includes('&quot;'), out);
});

test('alignment from the editor becomes a fixed class', () => {
  assert.equal(clean('<p style="text-align: center;">Centred</p>'), '<p class="rt-align-center">Centred</p>');
  assert.equal(clean('<div align="right">Right</div>'), '<p class="rt-align-right">Right</p>');
  assert.equal(clean('<h3 style="text-align:justify">J</h3>'), '<h3 class="rt-align-justify">J</h3>');
  assert.equal(clean('<p style="text-align:left">Left is the default</p>'), '<p>Left is the default</p>');
  assert.equal(clean('<p style="text-align:url(x)">Bad</p>'), '<p>Bad</p>');
});

test('text is escaped; stray angle brackets stay text', () => {
  assert.equal(clean('<p>1 < 2 & 3 > 2</p>'), '<p>1 &lt; 2 &amp; 3 &gt; 2</p>');
  assert.equal(clean('<scr<script>ipt>alert(1)</script>'), '&lt;scr');
  assert.equal(clean('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>'), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
});

test('malformed and unclosed markup becomes well-formed', () => {
  assert.equal(clean('<p>One<p>Two'), '<p>One</p><p>Two</p>');
  assert.equal(clean('<ul><li>A<li>B</ul>'), '<ul><li>A</li><li>B</li></ul>');
  assert.equal(clean('<strong>never closed'), '<strong>never closed</strong>');
  assert.equal(clean('</p></strong>stray closers'), 'stray closers');
  assert.equal(clean('<li>orphan item</li>'), '<p>orphan item</p>');
  assert.equal(clean('<a href="/x">one<a href="/y">two</a>'), '<a href="/x">one</a><a href="/y">two</a>');
});

test('Bengali is kept exactly as typed: joiners, precomposed and decomposed letters, no normalisation', () => {
  const zwj = '<p>র‍্যাব ও কি‌ছু</p>';
  assert.equal(clean(zwj), zwj);
  // Precomposed য় ড় ঢ় (U+09DF/U+09DC/U+09DD) are Unicode composition exclusions: NFC would
  // decompose them, so stored text would no longer match what the admin (or a visitor searching) typed.
  const precomposed = 'নয়ন বড় আষাঢ়';
  const decomposed = 'নয়ন বড়';
  assert.equal(clean(`<p>${precomposed}</p>`), `<p>${precomposed}</p>`);
  assert.equal(clean(`<p>${decomposed}</p>`), `<p>${decomposed}</p>`);
  assert.equal(cleanText(precomposed), precomposed);
  assert.equal(clean('<p>a‮b\u0000c\u0007d</p>'), '<p>abcd</p>');
  assert.equal(cleanText('x\uD800y'), 'xy', 'lone surrogate removed');
  assert.equal(cleanText('😀'), '😀', 'valid surrogate pairs kept');
  assert.equal(clean('<p>&#0;&#xD800;ok</p>'), '<p>��ok</p>');
});

test('common named entities decode (including Bengali joiners) instead of showing as text', () => {
  assert.equal(clean('<p>র&zwj;্য ক&zwnj;ি &mdash; &ndash; &hellip; &ldquo;q&rdquo; &copy; &Dagger;&dagger;</p>'), '<p>র‍্য ক‌ি — – … “q” © ‡†</p>');
  assert.equal(clean('<p>&unknownentity; &amp;</p>'), '<p>&amp;unknownentity; &amp;</p>', 'unknown names stay visible text');
});

test('pastes from web pages, Google Docs and Word keep their text and formatting', () => {
  // Chrome puts <meta charset> first: a void element must not swallow the rest of the paste.
  assert.equal(clean("<meta charset='utf-8'><p>Act <b>one</b></p><p>Two</p>"), '<p>Act <strong>one</strong></p><p>Two</p>');
  // Google Docs: <b style="font-weight:normal"> wraps everything; real bold/italic are styled spans.
  assert.equal(
    clean('<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:400;">Plain </span><span style="font-weight:700;">Bold</span> <span style="font-style:italic;">Italic</span> <span style="text-decoration:underline;">U</span></p></b>'),
    '<p>Plain <strong>Bold</strong> <em>Italic</em> <u>U</u></p>',
  );
  // Word: office namespace tags (<o:p>), conditional comments, head/style.
  assert.equal(
    clean("<html><head><meta name=Generator content='Microsoft Word 15'><style>p{margin:0}</style></head><body><!--StartFragment--><p class=MsoNormal align=center style='text-align:center'><b>Act one</b><o:p></o:p></p><!--[if !supportLists]--><p>Two<o:p>&nbsp;</o:p></p><!--[endif]--><!--EndFragment--></body></html>"),
    '<p class="rt-align-center"><strong>Act one</strong></p><p>Two&nbsp;</p>',
  );
  assert.equal(clean('<table><tr><td>Lighting</td><td>Sudip</td></tr><tr><td>Music</td><td>Mayukh</td></tr></table>'), '<p>Lighting Sudip </p><p>Music Mayukh </p>');
  assert.equal(clean('<head><title>T</title><p>Body text</p>'), '<p>Body text</p>', 'an unclosed <head> drops only itself');
  assert.equal(clean('<p>Kept</p><script>never closed <p>gone'), '<p>Kept</p>', 'an unclosed <script> swallows the rest, as in a browser');
});

test('empty or whitespace-only content is stored as empty', () => {
  for (const html of ['', '<p></p>', '<p><br></p>', '<p>&nbsp;</p><p><br></p>', '<script>x</script>', null, undefined, 42]) {
    assert.equal(clean(html), '', String(html));
  }
  assert.equal(clean('<p>Text</p><p><br></p><p></p>'), '<p>Text</p>', 'trailing empty paragraphs removed');
  // Editor leftovers (browsers leave empty headings around pasted blocks) go; typed blank lines stay.
  assert.equal(
    clean('<h3>Title</h3><h3></h3><p>Text</p><p></p><p>\n</p><h4> </h4><p><br></p><p>More</p>'),
    '<h3>Title</h3><p>Text</p><p><br></p><p>More</p>',
  );
  assert.equal(clean('<p>A</p><p>&nbsp;</p><p>B</p>'), '<p>A</p><p>&nbsp;</p><p>B</p>', "Word's blank line is kept");
});

test('never truncates: long formatted English and Bengali synopses come back whole and unchanged', () => {
  for (const lang of ['en', 'bn'] as const) {
    for (const target of [500, 20_000, 200_000, 1_000_000]) {
      const { html, plain, endMarker } = longSynopsis(lang, target);
      const out = clean(html);
      assert.equal(out.length, html.length, `${lang} ${target}`);
      assert.equal(out, html, `${lang} ${target}: identical`);
      assert.ok(plain.length >= target && plain.endsWith(endMarker));
    }
  }
});

test('runs in linear time, even on hostile input (no lock-ups on huge or malformed pastes)', () => {
  const cases: [string, string][] = [
    ['unclosed tags', '<a '.repeat(200_000)],
    ['empty paragraphs then text', '<p></p>'.repeat(150_000) + 'x'],
    ['unclosed quotes', '<a x="'.repeat(150_000)],
    ['angle brackets', '<<a<'.repeat(150_000)],
    ['formatted 1M characters', longSynopsis('bn', 1_000_000).html],
  ];
  for (const [label, html] of cases) {
    const started = performance.now();
    clean(html);
    const ms = performance.now() - started;
    // Quadratic parsing took 6 s for 60 KB of '<a ' (before this fix); linear takes well under a second.
    assert.ok(ms < 4000, `${label}: ${Math.round(ms)} ms`);
  }
});

test('very deep nesting is flattened safely (text kept, no stack overflow)', () => {
  const out = clean('<strong>'.repeat(100_000) + 'deep' + '</strong>'.repeat(100_000));
  assert.ok(out.includes('deep'));
  assert.ok((out.match(/<strong>/g) ?? []).length <= 48);
});

test('is idempotent', () => {
  for (const html of [
    '<div style="text-align:center"><b>A</b> &amp; <i>B</i></div><ul><li>x<li>y</ul><a href="https://x.test">l</a>',
    '<p>ম্যাকবেথ &nbsp; ২.০</p><h1>T</h1><p>1 < 2</p>',
    '<p onclick=x>a<p>b<script>c</script>',
    '<b style="font-weight:normal"><p><span style="font-weight:700">x</span><span style="font-style:italic">y</span></p></b>',
    longSynopsis('bn', 3_000).html,
  ]) {
    const once = clean(html);
    assert.equal(clean(once), once, html.slice(0, 60));
  }
});

test('plain-text pastes become paragraphs and line breaks; helper text extraction', () => {
  assert.equal(plainTextToRichText('Line one\nLine two\n\nSecond <para>'), '<p>Line one<br>Line two</p><p>Second &lt;para&gt;</p>');
  assert.equal(richTextToPlain('<h3>T</h3><p>a&amp;b<br>c</p><ul><li>d</li></ul>'), 'T\na&b\nc\nd');
});
