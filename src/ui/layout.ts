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

/** Build the app shell for a surface (`panel`, `page` or `block`). */
export function createLayout(doc: Document, opts: { surface: SurfaceKind; title?: string }): LayoutSlots {
  const root = make(doc, 'div', 'd2-app');
  root.dataset.surface = opts.surface;
  root.dataset.d2App = '1';

  const toolbar = make(doc, 'header', 'd2-toolbar');
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', 'D2 diagram actions');
  const brand = make(doc, 'span', 'd2-brand');
  brand.textContent = 'D2 Diagrams';
  const title = make(doc, 'span', 'd2-title');
  title.textContent = opts.title ?? '';
  const toolbarSlot = make(doc, 'div', 'd2-toolbar-slot');
  toolbar.append(brand, title, toolbarSlot);

  const body = make(doc, 'div', 'd2-body');

  const sidebar = make(doc, 'aside', 'd2-sidebar');
  sidebar.setAttribute('aria-label', 'Project files and settings');
  const picker = make(doc, 'div', 'd2-picker-slot');
  const settings = make(doc, 'div', 'd2-settings-slot');
  sidebar.append(picker, settings);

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
  const error = make(doc, 'div', 'd2-error-slot');
  const editor = make(doc, 'section', 'd2-editor-slot');
  main.append(renderWrap, error, editor);

  const inspector = make(doc, 'aside', 'd2-inspector');
  inspector.setAttribute('aria-label', 'Selection details');
  body.append(sidebar, main, inspector);

  const popoverHost = make(doc, 'div', 'd2-popover-host');
  const liveRegion = make(doc, 'div', 'd2-live');
  liveRegion.setAttribute('aria-live', 'polite');
  liveRegion.setAttribute('aria-atomic', 'true');
  const modalHost = make(doc, 'div', 'd2-modal-host');

  root.append(toolbar, body, popoverHost, liveRegion, modalHost);
  return {
    root, toolbar: toolbarSlot, brand, title, body, sidebar, picker, settings,
    renderWrap, renderHost, empty, error, editor, inspector, popoverHost,
    liveRegion, modalHost,
  };
}
