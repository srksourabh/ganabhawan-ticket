/**
 * Rich text for programme synopses: a small, dependency-free allowlist sanitizer.
 *
 * The input (from the admin editor, a paste, or the database) is tokenized and rebuilt from
 * scratch, so the output can only contain the elements and attributes listed here. Nothing is
 * filtered "in place": anything not on the allowlist is dropped, and all text is re-escaped.
 * The same function runs on the server (every write, and again on every public read) and in
 * the browser (paste and preview), and it is idempotent: sanitize(sanitize(x)) === sanitize(x).
 *
 *   Kept:      p, h2, h3, h4, ul, ol, li, blockquote, strong, em, u, s, br, a[href]
 *   Renamed:   b→strong, i→em, strike/del→s, div→p, h1→h2, h5/h6→h4, table rows and
 *              description terms (tr, dt, dd, caption, figcaption, address, center)→p
 *   Styles:    pasted inline formatting becomes tags (Google Docs and Word paste bold, italic,
 *              underline and strike-through as <span style=…>): font-weight ≥ 600 → strong,
 *              italic → em, underline → u, line-through → s; <b style="font-weight:normal">
 *              (the Google Docs wrapper) is not bold
 *   Alignment: style="text-align:…", align="…" or class="rt-align-…" → class="rt-align-center|right|justify"
 *   Links:     http(s), mailto, tel, or a site path ("/…"); anything else (javascript:, data:…) loses its link
 *   Dropped with their content: script, style, iframe, object, svg, template, form controls, …
 *   Any other tag (span, font, table, img, o:p…) is removed and its text kept.
 *   Empty paragraphs and headings (editor leftovers) are removed; typed blank lines are kept.
 *
 * Text is never truncated and never normalised: what the admin typed (Bengali conjuncts,
 * ZWJ/ZWNJ, precomposed or decomposed vowel signs and nukta letters) is kept exactly, except
 * characters that never belong in text (cleanText). There is no length limit here; the size of
 * a save is bounded once, for the whole request (programme-content.ts PROGRAMME_REQUEST_MAX_BYTES).
 *
 * Linear time: one forward pass with a hand-written tag scanner (no backtracking regular
 * expressions over the input, no repeated copying), so very long synopses and malformed
 * pastes stay fast in the browser and on the server.
 */

const ALLOWED = new Set(['p', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'blockquote', 'strong', 'em', 'u', 's', 'br', 'a']);
const RENAME: Record<string, string> = {
  b: 'strong', i: 'em', strike: 's', del: 's', div: 'p', h1: 'h2', h5: 'h4', h6: 'h4',
  tr: 'p', dt: 'p', dd: 'p', caption: 'p', figcaption: 'p', address: 'p', center: 'p',
};
/**
 * Elements whose content is never text for the reader. Void elements (meta, link, base, input,
 * embed, img…) are NOT listed: they have no closing tag, so they are simply dropped like any
 * unknown tag (clipboard HTML often starts with <meta charset>; searching for its closing tag
 * would discard the whole paste).
 */
const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'iframe', 'frameset', 'object', 'applet', 'noscript', 'noembed', 'template',
  'svg', 'math', 'head', 'title', 'textarea', 'select', 'option', 'button', 'form', 'video', 'audio', 'canvas',
  'xml', 'xmp', 'plaintext', 'noframes',
]);
/** Inline containers whose only meaning is their style (kept as formatting, never as tags). */
const STYLED_INLINE = new Set(['span', 'font']);
/** Blocks that cannot contain each other: opening one closes an open one (as an HTML parser would). */
const TEXT_BLOCKS = new Set(['p', 'h2', 'h3', 'h4']);
const ALIGNABLE = new Set(['p', 'h2', 'h3', 'h4', 'li', 'blockquote']);
const ALIGNMENTS = new Set(['center', 'right', 'justify']);
/** Table cells end with a space so their texts do not run together. */
const CELLS = new Set(['td', 'th']);
/** Nesting deeper than this is flattened (its text is kept): real synopses nest a few levels. */
const MAX_DEPTH = 48;

/**
 * Removes characters that never belong in programme text: C0/C1 controls (tab and newline
 * are kept), lone UTF-16 surrogates, non-characters, the byte-order mark and bidirectional
 * override/isolate controls (which can make text display differently from what is stored).
 * Everything else is kept exactly, including Bengali joiners (ZWJ U+200D, ZWNJ U+200C) and
 * the code points the admin typed: no Unicode normalisation, which would rewrite precomposed
 * য় / ড় / ঢ় (NFC decomposes them) and stop searches typed the same way from matching.
 */
export function cleanText(value: string): string {
  return withoutLoneSurrogates(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F‪-‮⁦-⁩﻿￾￿]/g, '');
}

/** Drops unpaired UTF-16 surrogates (no regex lookbehind, so older mobile Safari can load this module). */
function withoutLoneSurrogates(value: string): string {
  if (!/[\uD800-\uDFFF]/.test(value)) return value;
  let out = '';
  for (let n = 0; n < value.length; n++) {
    const code = value.charCodeAt(n);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(n + 1);
      if (next >= 0xdc00 && next <= 0xdfff) { out += value[n] + value[n + 1]; n++; }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    out += value[n];
  }
  return out;
}

/** Named character references that appear in pasted text (case-sensitive, as in HTML). */
const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', AMP: '&', LT: '<', GT: '>', QUOT: '"',
  zwj: '‍', zwnj: '‌', lrm: '‎', rlm: '‏', shy: '­',
  ensp: ' ', emsp: ' ', thinsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', bull: '•', middot: '·',
  lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„',
  laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›',
  copy: '©', reg: '®', trade: '™', deg: '°', plusmn: '±', times: '×', divide: '÷',
  frac12: '½', frac14: '¼', frac34: '¾', cent: '¢', pound: '£', yen: '¥', euro: '€',
  sect: '§', para: '¶', dagger: '†', Dagger: '‡', prime: '′', Prime: '″',
};

function decodeEntities(value: string): string {
  if (value.indexOf('&') === -1) return value;
  return value.replace(/&(#[xX][0-9a-fA-F]{1,8}|#[0-9]{1,8}|[A-Za-z][A-Za-z0-9]{1,31});/g, (match, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '�';
      return String.fromCodePoint(code);
    }
    return NAMED[body] ?? match;
  });
}

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');
}

function escapeAttribute(value: string): string {
  return escapeText(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * A link target that is safe to put in href, or null. Accepts http(s), mailto and tel URLs
 * and site paths ("/catalogue"); refuses javascript:, data:, vbscript:, protocol-relative
 * ("//host") and anything else. Whitespace and controls inside the scheme are removed
 * before checking, so "java\tscript:" is refused too.
 */
export function safeHref(raw: string): string | null {
  const value = cleanText(decodeEntities(raw)).replace(/\s+/g, '');
  if (!value) return null;
  if (/^(https?:\/\/|mailto:|tel:)/i.test(value)) {
    if (/^https?:\/\//i.test(value)) {
      try {
        const url = new URL(value);
        if (!url.hostname) return null;
      } catch {
        return null;
      }
    }
    return value;
  }
  if (value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\')) return value;
  return null;
}

type Attrs = Record<string, string>;

/** One declaration of an inline style (last one wins, as in CSS), lower-cased. */
function styleValue(style: string | undefined, property: string): string | null {
  if (!style) return null;
  let found: string | null = null;
  for (const declaration of style.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon === -1) continue;
    if (declaration.slice(0, colon).trim().toLowerCase() === property) found = declaration.slice(colon + 1).trim().toLowerCase();
  }
  return found;
}

const isBoldWeight = (weight: string | null) => weight !== null && (weight.startsWith('bold') || (/^\d+$/.test(weight) && Number(weight) >= 600));
const isNormalWeight = (weight: string | null) => weight !== null && (weight.startsWith('normal') || weight.startsWith('lighter') || (/^\d+$/.test(weight) && Number(weight) < 600));

/** Formatting carried by an inline style (Google Docs / Word pastes). */
function styleFormats(style: string | undefined): string[] {
  const formats: string[] = [];
  if (isBoldWeight(styleValue(style, 'font-weight'))) formats.push('strong');
  const fontStyle = styleValue(style, 'font-style');
  if (fontStyle && (fontStyle.startsWith('italic') || fontStyle.startsWith('oblique'))) formats.push('em');
  const decoration = styleValue(style, 'text-decoration-line') ?? styleValue(style, 'text-decoration');
  if (decoration && /\bunderline\b/.test(decoration)) formats.push('u');
  if (decoration && /\bline-through\b/.test(decoration)) formats.push('s');
  return formats;
}

function alignmentOf(attrs: Attrs, tag: string): string | null {
  const fromStyle = styleValue(attrs.style, 'text-align');
  const fromAlign = attrs.align?.trim().toLowerCase();
  const fromClass = /(?:^|\s)rt-align-([a-z]+)(?:\s|$)/.exec(attrs.class ?? '')?.[1];
  const value = fromStyle ?? fromAlign ?? fromClass ?? (tag === 'center' ? 'center' : null);
  return value && ALIGNMENTS.has(value) ? value : null;
}

const isSpace = (ch: string) => ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r' || ch === '\f';
const isNameStart = (code: number) => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

type Tag = { end: number; name: string; closing: boolean; attrs: Attrs };

/**
 * The tag starting at html[start] ('<'), or null when it is not a well-formed tag (the '<' is
 * then text). Every character is looked at once; a quoted value jumps straight to its closing
 * quote. A tag never spans another '<' outside quotes, so a failed attempt stops early.
 */
function readTag(html: string, start: number): Tag | null {
  let i = start + 1;
  const closing = html[i] === '/';
  if (closing) i++;
  if (i >= html.length || !isNameStart(html.charCodeAt(i))) return null;
  const nameStart = i;
  while (i < html.length && !isSpace(html[i]) && html[i] !== '/' && html[i] !== '>' && html[i] !== '<') i++;
  const name = html.slice(nameStart, i).toLowerCase();
  const attrs: Attrs = {};
  while (i < html.length) {
    const ch = html[i];
    if (ch === '>') return { end: i + 1, name, closing, attrs };
    if (ch === '<') return null;
    if (isSpace(ch) || ch === '/') { i++; continue; }
    const attrStart = i;
    while (i < html.length && !isSpace(html[i]) && html[i] !== '=' && html[i] !== '>' && html[i] !== '/' && html[i] !== '<') i++;
    if (i === attrStart) { i++; continue; } // a stray '=': skip it
    const attrName = html.slice(attrStart, i).toLowerCase();
    let j = i;
    while (j < html.length && isSpace(html[j])) j++;
    let value = '';
    if (html[j] === '=') {
      j++;
      while (j < html.length && isSpace(html[j])) j++;
      const quote = html[j];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, j + 1);
        if (close === -1) return null;
        value = html.slice(j + 1, close);
        i = close + 1;
      } else {
        const valueStart = j;
        while (j < html.length && !isSpace(html[j]) && html[j] !== '>' && html[j] !== '<') j++;
        value = html.slice(valueStart, j);
        i = j;
      }
    }
    if (!(attrName in attrs)) attrs[attrName] = decodeEntities(value);
  }
  return null;
}

/** tag '' = transparent: only its children are output, inside its `wrap` formatting tags. */
type Node = { tag: string; key: string; attrs: string; wrap: string[]; children: (Node | string)[] };

const closeTagPattern = new Map<string, RegExp>();
function closingTagOf(name: string): RegExp {
  let pattern = closeTagPattern.get(name);
  if (!pattern) {
    pattern = new RegExp(`</${name}[\\s/>]`, 'gi');
    closeTagPattern.set(name, pattern);
  }
  return pattern;
}

const isBlankText = (text: string) => /^[\s ]*$/.test(text);
function isBlank(node: Node): boolean {
  return node.children.every((child) => (typeof child === 'string' ? isBlankText(child) : child.tag === 'br' || (child.tag === '' && isBlank(child))));
}

/** Sanitized, idempotent HTML for a programme synopsis (see the module comment). */
export function sanitizeRichText(input: unknown): string {
  if (typeof input !== 'string' || !input) return '';
  const html = cleanText(input);
  const root: Node = { tag: '#root', key: '#root', attrs: '', wrap: [], children: [] };
  const stack: Node[] = [root];
  const top = () => stack[stack.length - 1];
  const openIndex = (key: string) => {
    for (let n = stack.length - 1; n > 0; n--) if (stack[n].key === key) return n;
    return -1;
  };
  const closeTo = (index: number) => { stack.length = index; };
  const pushText = (text: string) => {
    const decoded = cleanText(decodeEntities(text));
    if (decoded) top().children.push(decoded);
  };
  const open = (node: Node) => {
    top().children.push(node);
    stack.push(node);
  };

  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) { pushText(html.slice(i)); break; }
    if (lt > i) pushText(html.slice(i, lt));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const end = html.indexOf('>', lt);
      i = end === -1 ? html.length : end + 1;
      continue;
    }
    const tag = readTag(html, lt);
    if (!tag) {
      // A "<" that does not start a tag is text.
      pushText('<');
      i = lt + 1;
      continue;
    }
    i = tag.end;
    const raw = tag.name;

    if (tag.closing) {
      if (CELLS.has(raw)) { top().children.push(' '); continue; }
      const index = openIndex(RENAME[raw] ?? raw);
      if (index > 0) closeTo(index);
      continue;
    }

    if (DROP_WITH_CONTENT.has(raw)) {
      const pattern = closingTagOf(raw);
      pattern.lastIndex = i;
      const close = pattern.exec(html);
      const end = close ? html.indexOf('>', close.index) : -1;
      // An unclosed script/style swallows the rest (as in a browser); an unclosed <head> only
      // itself (</head> is optional in HTML, and the document's text follows it).
      if (end === -1 && raw === 'head') continue;
      i = end === -1 ? html.length : end + 1;
      continue;
    }

    const key = RENAME[raw] ?? raw;
    const styled = STYLED_INLINE.has(key);
    if (!ALLOWED.has(key) && !styled) continue; // unknown tag: dropped, its text kept
    if (key === 'br') { top().children.push({ tag: 'br', key, attrs: '', wrap: [], children: [] }); continue; }
    if (stack.length > MAX_DEPTH) continue; // too deep: flattened, text kept

    const attrs = tag.attrs;
    // Structural fix-ups an HTML parser would make, so the rebuilt tree is well formed.
    if (TEXT_BLOCKS.has(key) || key === 'ul' || key === 'ol' || key === 'blockquote') {
      const textBlock = stack.findIndex((node, n) => n > 0 && TEXT_BLOCKS.has(node.tag));
      if (textBlock > 0) closeTo(textBlock);
    }
    if (key === 'a') {
      const link = openIndex('a');
      if (link > 0) closeTo(link);
    }
    if (key === 'li') {
      const list = Math.max(openIndex('ul'), openIndex('ol'));
      const item = openIndex('li');
      if (item > list && item > 0) closeTo(item);
    }

    if (styled) {
      open({ tag: '', key, attrs: '', wrap: styleFormats(attrs.style), children: [] });
      continue;
    }
    if ((key === 'strong' && isNormalWeight(styleValue(attrs.style, 'font-weight')))
      || (key === 'em' && styleValue(attrs.style, 'font-style')?.startsWith('normal'))) {
      // e.g. Google Docs' <b style="font-weight:normal"> wrapper: not bold.
      open({ tag: '', key, attrs: '', wrap: styleFormats(attrs.style).filter((format) => format !== key), children: [] });
      continue;
    }
    let attrText = '';
    if (key === 'a') {
      const href = safeHref(attrs.href ?? '');
      if (!href) {
        open({ tag: '', key, attrs: '', wrap: [], children: [] }); // the link is dropped; its text is kept
        continue;
      }
      attrText = ` href="${escapeAttribute(href)}"${href.startsWith('/') ? '' : ' rel="noopener noreferrer nofollow" target="_blank"'}`;
    } else if (ALIGNABLE.has(key)) {
      const align = alignmentOf(attrs, raw);
      if (align) attrText = ` class="rt-align-${align}"`;
    }
    const outTag = key === 'li' && openIndex('ul') < 0 && openIndex('ol') < 0 ? 'p' : key;
    open({ tag: outTag, key, attrs: attrText, wrap: [], children: [] });
  }

  // Trailing blank paragraphs (and whitespace) left behind by the editor.
  while (root.children.length) {
    const last = root.children[root.children.length - 1];
    const blank = typeof last === 'string' ? isBlankText(last) : (TEXT_BLOCKS.has(last.tag) || last.tag === '') && isBlank(last);
    if (!blank) break;
    root.children.pop();
  }

  const serialize = (node: Node): string => {
    let out = '';
    for (const child of node.children) {
      if (typeof child === 'string') { out += escapeText(child); continue; }
      if (child.tag === 'br') { out += '<br>'; continue; }
      let inner = serialize(child);
      if (child.tag === '') {
        if (!inner) continue;
        for (let w = child.wrap.length - 1; w >= 0; w--) inner = `<${child.wrap[w]}>${inner}</${child.wrap[w]}>`;
        out += inner;
        continue;
      }
      // Empty inline wrappers, links and lists say nothing. A paragraph or heading with nothing in
      // it is an editor leftover (browsers leave empty <h3></h3> around pasted blocks) and only adds
      // stray spacing; a blank line someone typed (<p><br></p>, Word's <p>&nbsp;</p>) is kept.
      if (!inner && !TEXT_BLOCKS.has(child.tag)) continue;
      if (TEXT_BLOCKS.has(child.tag) && /^[ \t\r\n\f]*$/.test(inner)) continue;
      out += `<${child.tag}${child.attrs}>${inner}</${child.tag}>`;
    }
    return out;
  };

  const out = serialize(root);
  return richTextToPlain(out) ? out : '';
}

/** Plain text (a paste without formatting) as safe rich text: blank lines → paragraphs, line breaks → <br>. */
export function plainTextToRichText(text: string): string {
  return cleanText(text)
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p>${block.split('\n').map((line) => escapeText(line)).join('<br>')}</p>`)
    .join('');
}

/** The visible text of sanitized rich text (search, completeness checks, length hints). */
export function richTextToPlain(html: string): string {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|h2|h3|h4|li|blockquote)>/gi, '\n')
      .replace(/<[^>]*>/g, ''),
  )
    .replace(/ /g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}
