// Page layout (DESIGN.md §3.4, §8.2): the app shell with named slots that
// toolbar, picker, settings, render host, editor, error panel and the
// interaction layer mount into. No text is ever set as HTML.

import type { SurfaceKind } from '@shared/contracts';

export interface LayoutSlots {
  root: HTMLElement;
  toolbar: HTMLElement;
  brand: HTMLElement;
  title: HTMLElement;
  body: HTMLElement;
  sidebar: HTMLElement;
  picker: HTMLElement;
  settings: HTMLElement;
  renderWrap: HTMLElement;
  renderHost: HTMLElement;
  empty: HTMLElement;
  error: HTMLElement;
  editor: HTMLElement;
  menu: HTMLElement;
  inspector: HTMLElement;
  popoverHost: HTMLElement;
  liveRegion: HTMLElement;
  modalHost: HTMLElement;
}

function make<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  attrs?: Record<string, string>,
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (attrs) for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

/** Build the canvas-first app shell for a surface (`panel`, `page`, `block` or `dialog`). */
export function createLayout(doc: Document, opts: { surface: SurfaceKind; title?: string }): LayoutSlots {
  const root = make(doc, 'div', 'd2-app d2-canvas-first');
  root.dataset.surface = opts.surface;
  root.dataset.d2App = '1';

  // Full-bleed canvas: everything else floats above it.
  const body = make(doc, 'div', 'd2-body');
  const main = make(doc, 'main', 'd2-main');
  const renderWrap = make(doc, 'div', 'd2-render-wrap');
  const renderHost = make(doc, 'div', 'd2-render-host');
  renderHost.setAttribute('role', 'region');
  renderHost.setAttribute('aria-label', 'Rendered diagram');
  const empty = make(doc, 'div', 'd2-empty');
  empty.hidden = true;
  const emptyTitle = make(doc, 'p', 'd2-empty-title');
  emptyTitle.textContent = 'No diagram open';
  const emptyHint = make(doc, 'p', 'd2-empty-hint');
  emptyHint.textContent = 'Pick a .d2 file from the project or paste D2 source.';
  empty.append(emptyTitle, emptyHint);
  renderWrap.append(renderHost, empty);
  main.append(renderWrap);
  body.append(main);

  // Floating chrome.
  const toolbar = make(doc, 'header', 'd2-toolbar');
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', 'D2 diagram actions');
  const brand = make(doc, 'span', 'd2-brand');
  brand.textContent = 'D2 Diagrams';
  brand.hidden = true;   // canvas-first: branding is not on the canvas
  const title = make(doc, 'span', 'd2-title');
  title.textContent = opts.title ?? '';
  title.hidden = true;
  const toolbarSlot = make(doc, 'div', 'd2-toolbar-slot');
  toolbar.append(toolbarSlot);

  // Overflow menu (file actions + settings + picker).
  const menu = make(doc, 'div', 'd2-menu-slot');
  menu.hidden = true;
  const picker = make(doc, 'div', 'd2-picker-slot');
  const settings = make(doc, 'div', 'd2-settings-slot');
  menu.append(picker, settings);

  const error = make(doc, 'div', 'd2-error-slot');

  // Source drawer (hidden until toggled or a render error occurs).
  const editor = make(doc, 'section', 'd2-editor-slot d2-source-drawer');
  editor.hidden = true;
  editor.setAttribute('aria-label', 'D2 source');

  const inspector = make(doc, 'aside', 'd2-inspector');
  inspector.setAttribute('aria-label', 'Selection details');

  const sidebar = make(doc, 'aside', 'd2-sidebar');
  sidebar.hidden = true;   // superseded by the floating menu; slots kept for compatibility
  sidebar.setAttribute('aria-label', 'Project files and settings');

  const popoverHost = make(doc, 'div', 'd2-popover-host');
  const liveRegion = make(doc, 'div', 'd2-live');
  liveRegion.setAttribute('aria-live', 'polite');
  liveRegion.setAttribute('aria-atomic', 'true');
  const modalHost = make(doc, 'div', 'd2-modal-host');

  root.append(toolbar, menu, error, editor, inspector, body, popoverHost, liveRegion, modalHost);
  return {
    root, toolbar: toolbarSlot, brand, title, body, sidebar, picker, settings,
    renderWrap, renderHost, empty, error, editor, inspector, popoverHost,
    liveRegion, modalHost, menu,
  };
}
