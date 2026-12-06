// Readable D2 error panel (DESIGN.md §8.5): line/column, severity, code and
// message, each entry keyboard-focusable and jumping the source pane to its range.

import type { Diagnostic, SourceRange } from '@shared/contracts';

export interface ErrorPanel {
  el: HTMLElement;
  show(diagnostics: Diagnostic[]): void;
  clear(): void;
}

function rangeOf(d: Diagnostic): SourceRange {
  const from = d.line ?? 1;
  const to = d.endLine ?? d.line ?? from;
  return { fromLine: from, toLine: Math.max(from, to) };
}

export function createErrorPanel(doc: Document, opts: { onSelect(range: SourceRange): void }): ErrorPanel {
  const el = doc.createElement('div');
  el.className = 'd2-errors';
  el.hidden = true;
  el.setAttribute('role', 'alert');
  el.setAttribute('aria-live', 'assertive');

  const header = doc.createElement('div');
  header.className = 'd2-errors-head';
  const summary = doc.createElement('span');
  summary.className = 'd2-errors-summary';
  const close = doc.createElement('button');
  close.type = 'button';
  close.className = 'd2-btn d2-btn-quiet';
  close.textContent = 'Dismiss';
  close.title = 'Hide the error panel';
  close.addEventListener('click', () => { el.hidden = true; });
  header.append(summary, close);

  const list = doc.createElement('ul');
  list.className = 'd2-errors-list';
  el.append(header, list);

  const clear = (): void => {
    el.hidden = true;
    list.replaceChildren();
    summary.textContent = '';
  };

  const show = (diagnostics: Diagnostic[]): void => {
    list.replaceChildren();
    if (!diagnostics || diagnostics.length === 0) {
      clear();
      return;
    }
    const errors = diagnostics.filter((d) => d.severity === 'error').length;
    const warnings = diagnostics.length - errors;
    const parts: string[] = [];
    if (errors > 0) parts.push(`${errors} error${errors === 1 ? '' : 's'}`);
    if (warnings > 0) parts.push(`${warnings} warning${warnings === 1 ? '' : 's'}`);
    summary.textContent = `D2 could not render this diagram — ${parts.join(', ')}`;
    for (const d of diagnostics) {
      const item = doc.createElement('li');
      item.className = `d2-error d2-error-${d.severity}`;
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'd2-error-btn';
      const where = doc.createElement('span');
      where.className = 'd2-error-where';
      const bits: string[] = [];
      if (d.line !== undefined) bits.push(`line ${d.line}${d.column !== undefined ? `:${d.column}` : ''}`);
      if (d.code) bits.push(d.code);
      if (d.file) bits.push(d.file);
      where.textContent = bits.join(' · ') || d.severity;
      const message = doc.createElement('span');
      message.className = 'd2-error-message';
      message.textContent = d.message;
      btn.append(where, message);
      btn.addEventListener('click', () => opts.onSelect(rangeOf(d)));
      item.appendChild(btn);
      list.appendChild(item);
    }
    el.hidden = false;
  };

  return { el, show, clear };
}
