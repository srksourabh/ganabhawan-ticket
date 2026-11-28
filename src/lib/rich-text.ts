/**
 * Rich text for programme synopses: a small, dependency-free allowlist sanitizer.
 *
 * The input (from the admin editor, a paste, or the database) is tokenized and rebuilt from
 * scratch, so the output can only contain the elements and attributes listed here. Nothing is
 * filtered "in place": anything not on the allowlist is dropped, and all text is re-escaped.
 * The same function runs on the server (every write, and again on every public read) and in
 * the browser (paste and preview), and it is idempotent: sanitize(sanitize(x)) === sanitize(x).
 *
 *   Kept:     p, h2, h3, h4, ul, ol, li, blockquote, strong, em, u, s, br, a[href]
 *   Renamed:  b→strong, i→em, strike/del→s, div→p, h1→h2, h5/h6→h4
 *   Alignment: style="text-align:…", align="…" or class="rt-align-…" → class="rt-align-center|right|justify"
 *   Links:    http(s), mailto, tel, or a site path ("/…"); anything else (javascript:, data:…) loses its link
 *   Dropped with their content: script, style, iframe, object, svg, template, form controls, …
 *   Any other tag (span, font, table, img…) is removed and its text kept.
 */

const ALLOWED = new Set(['p', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'blockquote', 'strong', 'em', 'u', 's', 'br', 'a']);
const RENAME: Record<string, string> = { b: 'strong', i: 'em', strike: 's', del: 's', div: 'p', h1: 'h2', h5: 'h4', h6: 'h4' };
const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'noscript', 'noembed', 'template',
  'svg', 'math', 'head', 'title', 'textarea', 'select', 'option', 'button', 'form', 'input', 'video', 'audio', 'canvas',
  'xml', 'xmp', 'plaintext', 'noframes', 'meta', 'link', 'base',
]);
/** Blocks that cannot contain each other: opening one closes an open one (as an HTML parser would). */
const TEXT_BLOCKS = new Set(['p', 'h2', 'h3', 'h4']);
const ALIGNABLE = new Set(['p', 'h2', 'h3', 'h4', 'li', 'blockquote']);
const ALIGNMENTS = new Set(['center', 'right', 'justify']);
const VOID = new Set(['br']);

/** Longest synopsis HTML accepted per language (characters, after sanitizing). */
export const RICH_TEXT_MAX_LENGTH = 60_000;

/**
 * Removes characters that never belong in programme text: C0/C1 controls (tab and newline
 * are kept), lone UTF-16 surrogates, non-characters and bidirectional override/isolate
 * controls (which can make text display differently from what is stored). Bengali joiners
 * (ZWJ U+200D, ZWNJ U+200C) are kept: Bengali conjuncts depend on them. Normalised to NFC.
 */
export function cleanText(value: string): string {
  return withoutLoneSurrogates(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F‪-‮⁦-⁩﻿￾￿]/g, '')
    .normalize('NFC');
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

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (match, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '�';
      return String.fromCodePoint(code);
    }
    return NAMED[body.toLowerCase()] ?? match;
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
  if (!value || value.length > 2000) return null;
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

function parseAttributes(source: string): Attrs {
  const attrs: Attrs = {};
  const pattern = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    const name = match[1].toLowerCase();
    if (name in attrs) continue;
    attrs[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attrs;
}

function alignmentOf(attrs: Attrs): string | null {
  const fromStyle = /(?:^|;)\s*text-align\s*:\s*([a-z]+)/i.exec(attrs.style ?? '')?.[1]?.toLowerCase();
  const fromAlign = attrs.align?.trim().toLowerCase();
  const fromClass = /(?:^|\s)rt-align-([a-z]+)(?:\s|$)/.exec(attrs.class ?? '')?.[1];
  const value = fromStyle ?? fromAlign ?? fromClass ?? null;
  return value && ALIGNMENTS.has(value) ? value : null;
}

type Node = { tag: string; attrs: string; children: (Node | string)[] };

const START_TAG = /^<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?\s*>/;
const END_TAG = /^<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>/;

/** Sanitized, idempotent HTML for a programme synopsis (see the module comment). */
export function sanitizeRichText(input: unknown): string {
  if (typeof input !== 'string' || !input) return '';
  const html = cleanText(input);
  const root: Node = { tag: '#root', attrs: '', children: [] };
  const stack: Node[] = [root];
  const top = () => stack[stack.length - 1];
  const openIndex = (tag: string) => {
    for (let i = stack.length - 1; i > 0; i--) if (stack[i].tag === tag) return i;
    return -1;
  };
  const closeTo = (index: number) => { stack.length = index; };
  const pushText = (text: string) => {
    const decoded = cleanText(decodeEntities(text));
    if (decoded) top().children.push(decoded);
  };

  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) { pushText(html.slice(i)); break; }
    if (lt > i) pushText(html.slice(i, lt));
    const rest = html.slice(lt);
    if (rest.startsWith('<!--')) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    if (rest.startsWith('<!') || rest.startsWith('<?')) {
      const end = html.indexOf('>', lt);
      i = end === -1 ? html.length : end + 1;
      continue;
    }
    const endMatch = END_TAG.exec(rest);
    if (endMatch) {
      i = lt + endMatch[0].length;
      const raw = endMatch[1].toLowerCase();
      const tag = RENAME[raw] ?? raw;
      if (!ALLOWED.has(tag)) continue;
      const index = openIndex(tag);
      if (index > 0) closeTo(index);
      continue;
    }
    const startMatch = START_TAG.exec(rest);
    if (!startMatch) {
      // A "<" that does not start a tag is text.
      pushText('<');
      i = lt + 1;
      continue;
    }
    i = lt + startMatch[0].length;
    const raw = startMatch[1].toLowerCase();
    if (DROP_WITH_CONTENT.has(raw)) {
      const close = new RegExp(`</${raw}\\s*>`, 'i').exec(html.slice(i));
      i = close ? i + close.index + close[0].length : html.length;
      continue;
    }
    const tag = RENAME[raw] ?? raw;
    if (!ALLOWED.has(tag)) continue;
    const attrs = parseAttributes(startMatch[2] ?? '');

    // Structural fix-ups an HTML parser would make, so the rebuilt tree is well formed.
    if (TEXT_BLOCKS.has(tag) || tag === 'ul' || tag === 'ol' || tag === 'blockquote') {
      const open = stack.findIndex((node, n) => n > 0 && TEXT_BLOCKS.has(node.tag));
      if (open > 0) closeTo(open);
    }
    if (tag === 'a') {
      const link = openIndex('a');
      if (link > 0) closeTo(link);
    }
    if (tag === 'li') {
      const list = Math.max(openIndex('ul'), openIndex('ol'));
      const item = openIndex('li');
      if (item > list && item > 0) closeTo(item);
    }

    let attrText = '';
    if (tag === 'a') {
      const href = safeHref(attrs.href ?? '');
      if (!href) continue; // the link is dropped; its text is kept
      attrText = ` href="${escapeAttribute(href)}"${href.startsWith('/') ? '' : ' rel="noopener noreferrer nofollow" target="_blank"'}`;
    } else if (ALIGNABLE.has(tag)) {
      const align = alignmentOf(attrs);
      if (align) attrText = ` class="rt-align-${align}"`;
    }
    const finalTag = tag === 'li' && openIndex('ul') < 0 && openIndex('ol') < 0 ? 'p' : tag;
    const node: Node = { tag: finalTag, attrs: attrText, children: [] };
    top().children.push(node);
    if (!VOID.has(finalTag)) stack.push(node);
  }

  const serialize = (node: Node): string => node.children.map((child) => {
    if (typeof child === 'string') return escapeText(child);
    if (VOID.has(child.tag)) return `<${child.tag}>`;
    const inner = serialize(child);
    // Empty inline wrappers and links say nothing; empty lists likewise.
    if (!inner && child.tag !== 'p' && !TEXT_BLOCKS.has(child.tag)) return '';
    return `<${child.tag}${child.attrs}>${inner}</${child.tag}>`;
  }).join('');

  const out = serialize(root)
    // Trailing empty paragraphs left behind by the editor.
    .replace(/(?:<(p|h2|h3|h4)(?: class="[^"]*")?>(?:<br>|\s|&nbsp;)*<\/\1>\s*)+$/, '');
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
