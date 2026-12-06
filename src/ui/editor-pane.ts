// D2 source pane with debounced live re-render (DESIGN.md §8.5):
// textarea + line gutter, dirty marker, Ctrl/Cmd+S save, Ctrl/Cmd+Enter render,
// diagnostics marked in the gutter, and line-range focus from the error panel.

import type { Diagnostic, SourceRange } from '@shared/contracts';
import { EDIT_DEBOUNCE_MS, MAX_SOURCE_CHARS } from '@shared/constants';

export interface EditorPaneOptions {
  onChange(source: string): void;
  onSave(source: string): void;
  onRender(source: string): void;
  onCursor?(line: number, column: number): void;
  debounceMs?: number;
}

export interface EditorPane {
  el: HTMLElement;
  setSource(source: string, opts?: { dirty?: boolean; readOnly?: boolean }): void;
  getSource(): string;
  markSaved(): void;
  setDirty(dirty: boolean): void;
  setReadOnly(readOnly: boolean): void;
  setDiagnostics(diagnostics: Diagnostic[]): void;
  focusRange(range: SourceRange): void;
  setStatus(text: string): void;
  /** Show/highlight manual Render when live re-render is paused for large sources. */
  setLiveRenderPaused(paused: boolean): void;
  destroy(): void;
}

function lineOffsets(text: string): number[] {
  const offsets = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) offsets.push(i + 1);
  }
  return offsets;
}

export function createEditorPane(doc: Document, opts: EditorPaneOptions): EditorPane {
  const debounceMs = opts.debounceMs ?? EDIT_DEBOUNCE_MS;
  const el = doc.createElement('section');
  el.className = 'd2-editor';

  const head = doc.createElement('header');
  head.className = 'd2-editor-head';
  const title = doc.createElement('span');
  title.className = 'd2-editor-title';
  title.textContent = 'D2 source';
  const dirtyMark = doc.createElement('span');
  dirtyMark.className = 'd2-editor-dirty';
  dirtyMark.textContent = 'unsaved';
  dirtyMark.hidden = true;
  const status = doc.createElement('span');
  status.className = 'd2-editor-status';
  status.setAttribute('role', 'status');
  const saveBtn = doc.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'd2-btn';
  saveBtn.textContent = 'Save';
  saveBtn.title = 'Save the D2 source (Ctrl/Cmd+S)';
  const renderBtn = doc.createElement('button');
  renderBtn.type = 'button';
  renderBtn.className = 'd2-btn d2-btn-quiet';
  renderBtn.textContent = 'Render';
  renderBtn.title = 'Render now (Ctrl/Cmd+Enter)';
  head.append(title, dirtyMark, status, saveBtn, renderBtn);

  const body = doc.createElement('div');
  body.className = 'd2-editor-body';
  const gutter = doc.createElement('pre');
  gutter.className = 'd2-gutter';
  gutter.setAttribute('aria-hidden', 'true');
  const textarea = doc.createElement('textarea');
  textarea.className = 'd2-source';
  textarea.spellcheck = false;
  textarea.autocomplete = 'off';
  textarea.setAttribute('autocapitalize', 'off');
  textarea.setAttribute('autocorrect', 'off');
  textarea.setAttribute('wrap', 'off');
  textarea.setAttribute('aria-label', 'D2 source');
  textarea.maxLength = MAX_SOURCE_CHARS;
  body.append(gutter, textarea);

  const foot = doc.createElement('div');
  foot.className = 'd2-editor-foot';
  const cursor = doc.createElement('span');
  cursor.className = 'd2-editor-cursor';
  cursor.textContent = 'Ln 1, Col 1';
  const length = doc.createElement('span');
  length.className = 'd2-editor-length';
  length.textContent = '0 chars';
  foot.append(cursor, length);

  el.append(head, body, foot);

  let diagnostics: Diagnostic[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;

  const updateDirty = (): void => {
    dirtyMark.hidden = !dirty;
    el.classList.toggle('d2-dirty', dirty);
  };

  const renderGutter = (): void => {
    const lineCount = textarea.value.split('\n').length;
    const errorLines = new Set<number>();
    for (const d of diagnostics) if (d.line !== undefined) errorLines.add(d.line);
    const shown = Math.min(lineCount, 20000);
    const rows: string[] = [];
    for (let i = 1; i <= shown; i++) rows.push(errorLines.has(i) ? `▸${i}` : String(i));
    if (lineCount > shown) rows.push('…');
    gutter.textContent = rows.join('\n');
    gutter.scrollTop = textarea.scrollTop;
    length.textContent = `${textarea.value.length} chars${lineCount > 1 ? ` · ${lineCount} lines` : ''}`;
  };

  const updateCursor = (): void => {
    const pos = textarea.selectionStart;
    const before = textarea.value.slice(0, pos);
    const line = before.split('\n').length;
    const column = pos - before.lastIndexOf('\n');
    cursor.textContent = `Ln ${line}, Col ${column}`;
    opts.onCursor?.(line, column);
  };

  const flush = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    opts.onChange(textarea.value);
  };

  const schedule = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      opts.onChange(textarea.value);
    }, debounceMs);
  };

  const onInput = (): void => {
    dirty = true;
    updateDirty();
    renderGutter();
    updateCursor();
    schedule();
  };

  textarea.addEventListener('input', onInput);
  textarea.addEventListener('scroll', () => { gutter.scrollTop = textarea.scrollTop; });
  textarea.addEventListener('keyup', updateCursor);
  textarea.addEventListener('click', updateCursor);
  textarea.addEventListener('select', updateCursor);

  textarea.addEventListener('keydown', (e: KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'Tab') {
      e.preventDefault();
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      textarea.setRangeText('  ', start, end, 'end');
      onInput();
      return;
    }
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      flush();
      opts.onSave(textarea.value);
      return;
    }
    if (mod && e.key === 'Enter') {
      e.preventDefault();
      flush();
      opts.onRender(textarea.value);
    }
  });

  saveBtn.addEventListener('click', () => { flush(); opts.onSave(textarea.value); });
  renderBtn.addEventListener('click', () => { flush(); opts.onRender(textarea.value); });

  const setDirty = (next: boolean): void => {
    dirty = next;
    updateDirty();
  };

  return {
    el,
    setSource(source: string, o?: { dirty?: boolean; readOnly?: boolean }): void {
      textarea.value = typeof source === 'string' ? source : '';
      if (o?.readOnly !== undefined) {
        textarea.readOnly = o.readOnly;
        el.classList.toggle('d2-editor-readonly', o.readOnly);
      }
      if (o?.dirty !== undefined) setDirty(o.dirty);
      textarea.scrollTop = 0;
      renderGutter();
      updateCursor();
    },
    getSource: () => textarea.value,
    markSaved: () => setDirty(false),
    setDirty,
    setReadOnly(readOnly: boolean): void {
      textarea.readOnly = readOnly;
      el.classList.toggle('d2-editor-readonly', readOnly);
    },
    setDiagnostics(next: Diagnostic[]): void {
      diagnostics = Array.isArray(next) ? next : [];
      const hasError = diagnostics.some((d) => d.severity === 'error');
      textarea.setAttribute('aria-invalid', hasError ? 'true' : 'false');
      renderGutter();
    },
    focusRange(range: SourceRange): void {
      const offsets = lineOffsets(textarea.value);
      const lineCount = offsets.length;
      const fromLine = Math.min(Math.max(1, range.fromLine), lineCount);
      const toLine = Math.min(Math.max(fromLine, range.toLine), lineCount);
      const start = offsets[fromLine - 1] ?? 0;
      const end = toLine < lineCount ? offsets[toLine] ?? textarea.value.length : textarea.value.length;
      textarea.focus();
      textarea.setSelectionRange(start, Math.max(start, end));
      const lineHeight = Number.parseFloat(doc.defaultView?.getComputedStyle(textarea).lineHeight ?? '') || 18;
      textarea.scrollTop = Math.max(0, (fromLine - 3) * lineHeight);
      gutter.scrollTop = textarea.scrollTop;
      updateCursor();
    },
    setStatus(text: string): void {
      status.textContent = text;
    },
    setLiveRenderPaused(paused: boolean): void {
      renderBtn.hidden = false;
      renderBtn.classList.toggle('d2-btn-primary', paused);
      renderBtn.setAttribute('data-paused', paused ? 'true' : 'false');
      renderBtn.title = paused
        ? 'Live render paused for large source; press Render (Ctrl/Cmd+Enter)'
        : 'Render now (Ctrl/Cmd+Enter)';
    },
    destroy(): void {
      if (timer !== undefined) clearTimeout(timer);
      el.remove();
    },
  };
}
