/** The programme synopsis sanitizer (src/lib/rich-text.ts): allowlist, XSS vectors, Bengali text, idempotency. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanText, plainTextToRichText, richTextToPlain, safeHref, sanitizeRichText } from '../src/lib/rich-text';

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

test('drops every attribute except safe links and alignment', () => {
  assert.equal(clean('<p onclick="alert(1)" style="color:red" id="x" class="evil">Text</p>'), '<p>Text</p>');
  assert.equal(clean('<img src=x onerror=alert(1)>Caption'), 'Caption');
  assert.equal(clean('<p><span style="font-weight:bold" onmouseover="x()">Kept</span></p>'), '<p>Kept</p>');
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

test('Bengali text (with joiners) is preserved exactly; control and bidi characters are removed', () => {
  const bn = '<p>ম্যাকবেথ ২.০ — স্বপ্নসন্ধানী ও অপরাজিত। র‍্যাব</p>'; // contains ZWJ (U+200D)
  assert.equal(clean(bn), bn.normalize('NFC'));
  assert.ok(clean(bn).includes('‍'));
  assert.equal(clean('<p>a‮b\u0000c\u0007d</p>'), '<p>abcd</p>');
  assert.equal(cleanText('x\uD800y'), 'xy', 'lone surrogate removed');
  assert.equal(cleanText('😀'), '😀', 'valid surrogate pairs kept');
  assert.equal(clean('<p>&#0;&#xD800;ok</p>'), '<p>��ok</p>');
});

test('empty or whitespace-only content is stored as empty', () => {
  for (const html of ['', '<p></p>', '<p><br></p>', '<p>&nbsp;</p><p><br></p>', '<script>x</script>', null, undefined, 42]) {
    assert.equal(clean(html), '', String(html));
  }
  assert.equal(clean('<p>Text</p><p><br></p><p></p>'), '<p>Text</p>', 'trailing empty paragraphs removed');
});

test('is idempotent', () => {
  for (const html of [
    '<div style="text-align:center"><b>A</b> &amp; <i>B</i></div><ul><li>x<li>y</ul><a href="https://x.test">l</a>',
    '<p>ম্যাকবেথ &nbsp; ২.০</p><h1>T</h1><p>1 < 2</p>',
    '<p onclick=x>a<p>b<script>c</script>',
  ]) {
    const once = clean(html);
    assert.equal(clean(once), once, html);
  }
});

test('plain-text pastes become paragraphs and line breaks; helper text extraction', () => {
  assert.equal(plainTextToRichText('Line one\nLine two\n\nSecond <para>'), '<p>Line one<br>Line two</p><p>Second &lt;para&gt;</p>');
  assert.equal(richTextToPlain('<h3>T</h3><p>a&amp;b<br>c</p><ul><li>d</li></ul>'), 'T\na&b\nc\nd');
});
