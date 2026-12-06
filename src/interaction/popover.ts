// Task C (DESIGN.md §10 Task C popover.ts, §8.2 keyboard reach to popover).
// Lightweight accessible popover surface. Native semantic HTML + ARIA; Escape closes;
// focus is moved in and restored on close. Never innerHTML.

import { el, clear } from './a11y';

export interface PopoverOptions {
  host: HTMLElement;              // popoverHost slot; popover is appended here (positioned)
  doc: Document;
  label: string;                  // accessible name (untrusted-safe; set via attribute)
  returnFocus?: Element | null;   // element to restore focus to on close
  anchor?: Element | null;        // diagram element the popover sits next to
  className?: string;
  onClose?: (reason: string) => void;
}

export interface Box { left: number; top: number; width: number; height: number }

/**
 * Place a popover of `size` next to `anchor` inside `host` (all in the same
 * viewport coordinate space): below the anchor when it fits, else above, else
 * the side with more room; horizontally centred on the anchor; always clamped
 * inside the host with `margin`. Returns host-relative left/top.
 */
export function computePopoverPosition(
  anchor: Box,
  host: Box,
  size: { width: number; height: number },
  opts: { gap?: number; margin?: number } = {},
): { left: number; top: number; placement: 'below' | 'above' } {
  const gap = opts.gap ?? 8;
  const margin = opts.margin ?? 8;
  const maxLeft = Math.max(margin, host.width - size.width - margin);
  const maxTop = Math.max(margin, host.height - size.height - margin);
  const anchorLeft = anchor.left - host.left;
  const anchorTop = anchor.top - host.top;
  const anchorBottom = anchorTop + anchor.height;

  const roomBelow = host.height - anchorBottom - gap - margin;
  const roomAbove = anchorTop - gap - margin;
  const below = roomBelow >= size.height || (roomAbove < size.height && roomBelow >= roomAbove);
  const rawTop = below ? anchorBottom + gap : anchorTop - gap - size.height;
  const rawLeft = anchorLeft + anchor.width / 2 - size.width / 2;
  return {
    left: Math.round(Math.min(maxLeft, Math.max(margin, rawLeft))),
    top: Math.round(Math.min(maxTop, Math.max(margin, rawTop))),
    placement: below ? 'below' : 'above',
  };
}

function boxOf(el: Element): Box | null {
  try {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  } catch {
    return null;
  }
}

export interface Popover {
  readonly el: HTMLElement;
  readonly body: HTMLElement;
  readonly header: HTMLElement;
  close(reason?: string): void;
  readonly isOpen: boolean;
  setTitle(text: string): void;
  focusFirst(): void;
}

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * Keep Tab / Shift+Tab inside `root` (focus trap). Call from a keydown handler on the dialog;
 * returns true when it handled the key.
 */
export function trapTab(root: HTMLElement, ev: KeyboardEvent): boolean {
  if (ev.key !== 'Tab') return false;
  const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((n) => !n.hasAttribute('disabled'));
  if (items.length === 0) {
    ev.preventDefault();
    root.focus();
    return true;
  }
  const first = items[0] as HTMLElement;
  const last = items[items.length - 1] as HTMLElement;
  const active = root.ownerDocument.activeElement;
  if (ev.shiftKey && (active === first || active === root || !root.contains(active))) {
    ev.preventDefault();
    last.focus();
    return true;
  }
  if (!ev.shiftKey && (active === last || !root.contains(active))) {
    ev.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

export function createPopover(opts: PopoverOptions): Popover {
  const doc = opts.doc;
  const root = el(doc, 'div', `d2-popover ${opts.className ?? ''}`.trim());
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', opts.label);
  root.setAttribute('tabindex', '-1');

  const header = el(doc, 'div', 'd2-pop-head');
  const titleEl = el(doc, 'div', 'd2-pop-title');
  titleEl.textContent = opts.label;
  header.appendChild(titleEl);

  const closeBtn = el(doc, 'button', 'd2-btn d2-btn--ghost d2-btn--small d2-pop-close', 'Close');
  closeBtn.setAttribute('type', 'button');
  closeBtn.setAttribute('aria-label', 'Close');
  header.appendChild(closeBtn);

  const body = el(doc, 'div', 'd2-pop-body');

  root.appendChild(header);
  root.appendChild(body);

  // Clear any stale popover in the host, then append.
  clear(opts.host);
  opts.host.appendChild(root);

  let open = true;
  let returnFocus: Element | null = opts.returnFocus ?? null;

  const onKeydown = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape' || ev.key === 'Esc') {
      ev.preventDefault();
      ev.stopPropagation();
      close('escape');
      return;
    }
    trapTab(root, ev);
  };
  const onCloseClick = (): void => close('close-button');

  root.addEventListener('keydown', onKeydown);
  closeBtn.addEventListener('click', onCloseClick);

  // Anchor next to the clicked node. The anchor's rect is captured once, now,
  // so panning/zooming afterwards does not drag the popover around; a content
  // size change (Ask/Annotate sections expanding) re-clamps it inside the host.
  const anchorBox = opts.anchor ? boxOf(opts.anchor) : null;
  const reposition = (): void => {
    if (!anchorBox) return;
    const hostBox = boxOf(opts.host);
    const width = root.offsetWidth;
    const height = root.offsetHeight;
    if (!hostBox || hostBox.width <= 0 || hostBox.height <= 0 || width <= 0 || height <= 0) return;
    const pos = computePopoverPosition(anchorBox, hostBox, { width, height });
    root.style.left = `${pos.left}px`;
    root.style.top = `${pos.top}px`;
    root.dataset.placement = pos.placement;
  };
  reposition();
  let resizeObserver: ResizeObserver | null = null;
  const RO = (doc.defaultView as (Window & { ResizeObserver?: typeof ResizeObserver }) | null)?.ResizeObserver;
  if (anchorBox && typeof RO === 'function') {
    try { resizeObserver = new RO(() => reposition()); resizeObserver.observe(root); } catch { resizeObserver = null; }
  }

  function close(reason = 'closed'): void {
    if (!open) return;
    open = false;
    resizeObserver?.disconnect();
    root.removeEventListener('keydown', onKeydown);
    closeBtn.removeEventListener('click', onCloseClick);
    if (root.parentNode) root.parentNode.removeChild(root);
    opts.onClose?.(reason);
    // Restore focus to the element that opened us.
    const rf = returnFocus;
    if (rf && typeof (rf as HTMLElement).focus === 'function') {
      try { (rf as HTMLElement).focus(); } catch { /* ignore */ }
    }
  }

  const popover: Popover = {
    el: root,
    body,
    header,
    close,
    get isOpen() { return open; },
    setTitle(text: string) { titleEl.textContent = text; root.setAttribute('aria-label', text); },
    focusFirst() { focusFirst(root); },
  };

  // Move focus into the popover.
  queueMicrotaskSafe(() => focusFirst(root));
  return popover;
}

function focusFirst(root: HTMLElement): void {
  const focusable = root.querySelector<HTMLElement>(FOCUSABLE);
  (focusable ?? root).focus();
}

function queueMicrotaskSafe(fn: () => void): void {
  if (typeof queueMicrotask === 'function') queueMicrotask(fn);
  else fn();
}

// ---- small form helpers (native controls; textContent only) ----

export interface FieldOpts { label: string; id: string; }

export function labeledTextarea(doc: Document, opts: FieldOpts & { value?: string; maxLength?: number; placeholder?: string; rows?: number }): { wrap: HTMLElement; input: HTMLTextAreaElement; label: HTMLLabelElement } {
  const wrap = el(doc, 'div', 'd2-field');
  const label = el(doc, 'label', 'd2-label', opts.label);
  label.setAttribute('for', opts.id);
  const input = el(doc, 'textarea', 'd2-input');
  input.id = opts.id;
  input.rows = opts.rows ?? 3;
  if (opts.maxLength !== undefined) input.maxLength = opts.maxLength;
  if (opts.placeholder !== undefined) input.placeholder = opts.placeholder;
  if (opts.value !== undefined) input.value = opts.value;
  wrap.appendChild(label);
  wrap.appendChild(input);
  return { wrap, input, label };
}

export function labeledInput(doc: Document, opts: FieldOpts & { value?: string; maxLength?: number; placeholder?: string; type?: string }): { wrap: HTMLElement; input: HTMLInputElement; label: HTMLLabelElement } {
  const wrap = el(doc, 'div', 'd2-field');
  const label = el(doc, 'label', 'd2-label', opts.label);
  label.setAttribute('for', opts.id);
  const input = el(doc, 'input', 'd2-input');
  input.id = opts.id;
  input.type = opts.type ?? 'text';
  if (opts.maxLength !== undefined) input.maxLength = opts.maxLength;
  if (opts.placeholder !== undefined) input.placeholder = opts.placeholder;
  if (opts.value !== undefined) input.value = opts.value;
  wrap.appendChild(label);
  wrap.appendChild(input);
  return { wrap, input, label };
}

export function labeledSelect(doc: Document, opts: FieldOpts & { value?: string; options: Array<{ value: string; label: string }> }): { wrap: HTMLElement; select: HTMLSelectElement; label: HTMLLabelElement } {
  const wrap = el(doc, 'div', 'd2-field');
  const label = el(doc, 'label', 'd2-label', opts.label);
  label.setAttribute('for', opts.id);
  const select = el(doc, 'select', 'd2-input');
  select.id = opts.id;
  for (const o of opts.options) {
    const opt = el(doc, 'option');
    opt.value = o.value;
    opt.textContent = o.label;
    if (opts.value === o.value) opt.selected = true;
    select.appendChild(opt);
  }
  wrap.appendChild(label);
  wrap.appendChild(select);
  return { wrap, select, label };
}

export function button(doc: Document, label: string, opts?: { className?: string; type?: 'button' | 'submit'; primary?: boolean; danger?: boolean; ariaLabel?: string }): HTMLButtonElement {
  const cls = ['d2-btn', opts?.className ?? ''];
  if (opts?.primary) cls.push('d2-btn--primary');
  if (opts?.danger) cls.push('d2-btn--danger');
  const b = el(doc, 'button', cls.filter(Boolean).join(' ').trim(), label);
  b.setAttribute('type', opts?.type ?? 'button');
  if (opts?.ariaLabel !== undefined) b.setAttribute('aria-label', opts.ariaLabel);
  return b;
}
