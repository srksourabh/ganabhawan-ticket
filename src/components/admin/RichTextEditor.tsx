'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Eraser, Link as LinkIcon, LinkBreak, ListBullets, ListNumbers, Paragraph, TextAlignCenter, TextAlignJustify,
  TextAlignLeft, TextAlignRight, TextB, TextHFour, TextHThree, TextItalic, TextUnderline,
} from '@phosphor-icons/react';
import { plainTextToRichText, safeHref, sanitizeRichText } from '@/lib/rich-text';

/**
 * A small rich-text editor for programme synopses: a contentEditable area plus a toolbar
 * (paragraph, headings, bold, italic, underline, lists, links, alignment, clear formatting).
 * No editor library: the browser's editing commands do the work, and everything the editor
 * produces is cleaned by the same allowlist sanitizer the server applies on save
 * (rich-text.ts), so the stored HTML can only contain those formats. Pastes are sanitized
 * before they are inserted. Works with Bengali input methods and mobile keyboards (the browser
 * owns composition; nothing here intercepts key presses).
 */
type Props = {
  id: string;
  value: string;
  onChange: (html: string) => void;
  lang: 'en' | 'bn';
  labelledBy: string;
  describedBy?: string;
  placeholder?: string;
};

type Active = {
  bold?: boolean; italic?: boolean; underline?: boolean; insertUnorderedList?: boolean; insertOrderedList?: boolean;
  justifyCenter?: boolean; justifyRight?: boolean; justifyFull?: boolean; block?: string;
};

function ToolButton({ label, pressed, onClick, children }: { label: string; pressed?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      className={`rte__btn${pressed ? ' rte__btn--on' : ''}`}
      aria-label={label}
      title={label}
      aria-pressed={pressed === undefined ? undefined : pressed}
      // Keep the text selection in the editor while clicking the toolbar.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export default function RichTextEditor({ id, value, onChange, lang, labelledBy, describedBy, placeholder }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  /** The HTML this editor last reported, so a parent re-render with the same value never resets the caret. */
  const reported = useRef<string | null>(null);
  const [active, setActive] = useState<Active>({});
  const [linkError, setLinkError] = useState('');
  const [empty, setEmpty] = useState(!value);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (value !== reported.current && value !== el.innerHTML) el.innerHTML = value;
    reported.current = value;
    setEmpty(!el.textContent?.trim());
  }, [value]);

  const emit = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const html = el.innerHTML;
    reported.current = html;
    setEmpty(!el.textContent?.trim());
    onChange(html);
  }, [onChange]);

  const refreshActive = useCallback(() => {
    const el = ref.current;
    const selection = typeof document !== 'undefined' ? document.getSelection() : null;
    if (!el || !selection || selection.rangeCount === 0 || !el.contains(selection.anchorNode)) return;
    const state = (command: string) => {
      try { return document.queryCommandState(command); } catch { return false; }
    };
    let block = '';
    try { block = String(document.queryCommandValue('formatBlock') || '').toLowerCase().replace(/[<>]/g, ''); } catch { block = ''; }
    setActive({
      bold: state('bold'), italic: state('italic'), underline: state('underline'),
      insertUnorderedList: state('insertUnorderedList'), insertOrderedList: state('insertOrderedList'),
      justifyCenter: state('justifyCenter'), justifyRight: state('justifyRight'), justifyFull: state('justifyFull'),
      block,
    });
  }, []);

  useEffect(() => {
    document.addEventListener('selectionchange', refreshActive);
    return () => document.removeEventListener('selectionchange', refreshActive);
  }, [refreshActive]);

  function run(command: string, argument?: string) {
    const el = ref.current;
    if (!el) return;
    el.focus();
    try {
      document.execCommand('defaultParagraphSeparator', false, 'p');
      document.execCommand(command, false, argument);
    } catch {
      // An unsupported command leaves the text unchanged.
    }
    emit();
    refreshActive();
  }

  function addLink() {
    setLinkError('');
    const entered = window.prompt('Link address (https://…, mailto:…, or a page on this site such as /catalogue):', 'https://');
    if (entered === null) return;
    const href = safeHref(entered.trim());
    if (!href) {
      setLinkError('That link was not added: use an address starting with https://, http://, mailto:, tel: or /.');
      return;
    }
    const selection = document.getSelection();
    if (selection && !selection.isCollapsed && ref.current?.contains(selection.anchorNode)) run('createLink', href);
    else run('insertHTML', sanitizeRichText(`<a href="${href.replace(/"/g, '&quot;')}">${href.replace(/</g, '&lt;')}</a>`));
  }

  return (
    <div className={`rte${empty ? ' rte--empty' : ''}`}>
      <div className="rte__toolbar" role="toolbar" aria-label="Synopsis formatting" aria-controls={id}>
        <div className="rte__group">
          <ToolButton label="Paragraph" pressed={active.block === 'p' || active.block === 'div'} onClick={() => run('formatBlock', '<p>')}><Paragraph size={18} /></ToolButton>
          <ToolButton label="Heading" pressed={active.block === 'h3'} onClick={() => run('formatBlock', '<h3>')}><TextHThree size={18} /></ToolButton>
          <ToolButton label="Subheading" pressed={active.block === 'h4'} onClick={() => run('formatBlock', '<h4>')}><TextHFour size={18} /></ToolButton>
        </div>
        <div className="rte__group">
          <ToolButton label="Bold" pressed={!!active.bold} onClick={() => run('bold')}><TextB size={18} weight="bold" /></ToolButton>
          <ToolButton label="Italic" pressed={!!active.italic} onClick={() => run('italic')}><TextItalic size={18} /></ToolButton>
          <ToolButton label="Underline" pressed={!!active.underline} onClick={() => run('underline')}><TextUnderline size={18} /></ToolButton>
        </div>
        <div className="rte__group">
          <ToolButton label="Bulleted list" pressed={!!active.insertUnorderedList} onClick={() => run('insertUnorderedList')}><ListBullets size={18} /></ToolButton>
          <ToolButton label="Numbered list" pressed={!!active.insertOrderedList} onClick={() => run('insertOrderedList')}><ListNumbers size={18} /></ToolButton>
        </div>
        <div className="rte__group">
          <ToolButton label="Add link" onClick={addLink}><LinkIcon size={18} /></ToolButton>
          <ToolButton label="Remove link" onClick={() => run('unlink')}><LinkBreak size={18} /></ToolButton>
        </div>
        <div className="rte__group">
          <ToolButton label="Align left" pressed={!active.justifyCenter && !active.justifyRight && !active.justifyFull} onClick={() => run('justifyLeft')}><TextAlignLeft size={18} /></ToolButton>
          <ToolButton label="Align centre" pressed={!!active.justifyCenter} onClick={() => run('justifyCenter')}><TextAlignCenter size={18} /></ToolButton>
          <ToolButton label="Align right" pressed={!!active.justifyRight} onClick={() => run('justifyRight')}><TextAlignRight size={18} /></ToolButton>
          <ToolButton label="Justify" pressed={!!active.justifyFull} onClick={() => run('justifyFull')}><TextAlignJustify size={18} /></ToolButton>
        </div>
        <div className="rte__group">
          <ToolButton label="Clear formatting" onClick={() => { run('removeFormat'); run('formatBlock', '<p>'); }}><Eraser size={18} /></ToolButton>
        </div>
      </div>
      <div
        id={id}
        ref={ref}
        className="rte__area rich-text"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        data-placeholder={placeholder}
        lang={lang}
        spellCheck
        onInput={emit}
        onBlur={emit}
        onKeyUp={refreshActive}
        onMouseUp={refreshActive}
        onFocus={() => { try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch { /* ignore */ } }}
        onPaste={(event) => {
          // Only allowlisted formatting is pasted (Word / web page markup is cleaned first).
          event.preventDefault();
          const html = event.clipboardData.getData('text/html');
          const text = event.clipboardData.getData('text/plain');
          const safe = html ? sanitizeRichText(html) : plainTextToRichText(text);
          if (!safe) return;
          const el = ref.current;
          if (el && !el.textContent?.trim()) {
            // Pasting a whole synopsis into an empty editor: take it exactly as cleaned. (The
            // browser's insertHTML would merge it into a leftover empty block, e.g. a heading.)
            el.innerHTML = safe;
            const range = document.createRange();
            range.selectNodeContents(el);
            range.collapse(false);
            const selection = document.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(range);
            emit();
            refreshActive();
            return;
          }
          run('insertHTML', safe);
        }}
        onDrop={(event) => {
          // Dropped files and markup are not inserted (images are not part of a synopsis).
          event.preventDefault();
        }}
      />
      {linkError && <p className="pe-error" role="alert">{linkError}</p>}
    </div>
  );
}
