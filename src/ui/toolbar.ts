// Canvas-first floating toolbar + separate zoom cluster.
// One compact floating toolbar: icon buttons with title + aria-label; file
// actions (Open / Paste / Save / SVG / PNG / Settings) live in an overflow
// menu. Zoom (− / % / + / Fit) floats in a corner. No text-only wide bar.
// Native <button>s; no innerHTML anywhere.

const SVG_NS = 'http://www.w3.org/2000/svg';

export interface ToolbarActions {
  onOpenFile(): void;
  onPaste(): void;
  onSave(): void;
  onExportSvg(): void;
  onExportPng(): void;
  onFit(): void;
  onZoomIn(): void;
  onZoomOut(): void;
  onZoomReset(): void;
  onToggleSettings(): void;
  onToggleSource(): void;
  onToggleMenu(): void;
  onToggleAnnotations(): void;
}

export interface ToolbarState {
  file?: string;
  dirty?: boolean;
  canSave?: boolean;
  engine?: string;
  busy?: boolean;
}

export interface Toolbar {
  el: HTMLElement;
  zoomEl: HTMLElement;
  menuBtn: HTMLButtonElement;
  sourceBtn: HTMLButtonElement;
  annotationsBtn: HTMLButtonElement;
  setState(state: ToolbarState): void;
  setZoom(zoom: number): void;
  setMenuOpen(open: boolean): void;
  setSourceOpen(open: boolean): void;
  setAnnotationsOpen(open: boolean): void;
  setAnnotationCount(count: number): void;
  destroy(): void;
}

// ---- icons (inline SVG, currentColor) ----

function icon(doc: Document, name: string): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const paths: Record<string, string[]> = {
    menu: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
    annotations: ['M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2z', 'M8 8h8', 'M8 12h5'],
    source: ['M8 6l-5 6 5 6', 'M16 6l5 6-5 6', 'M13 4l-2 16'],
    folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
    clipboard: ['M9 4h6a1 1 0 0 1 1 1v1h2a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h2V5a1 1 0 0 1 1-1z', 'M9 4v2h6V4'],
    save: ['M5 3h12l4 4v14H3V3z', 'M7 3v5h10V3', 'M7 21v-8h10v8'],
    svg: ['M4 4h16v16H4z', 'M8 15l2-6 2 4 2-4 2 6'],
    png: ['M4 5h16v14H4z', 'M4 16l4-4 3 3 4-4 5 5', 'M15 9h.01'],
    settings: ['M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z'],
    minus: ['M5 12h14'],
    plus: ['M12 5v14', 'M5 12h14'],
    fit: ['M4 9V4h5', 'M20 9V4h-5', 'M4 15v5h5', 'M20 15v5h-5'],
  };
  for (const d of paths[name] ?? []) {
    const p = doc.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '1.8');
    p.setAttribute('stroke-linecap', 'round');
    p.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(p);
  }
  return svg;
}

function iconButton(doc: Document, iconName: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = doc.createElement('button');
  b.type = 'button';
  b.className = 'd2-btn d2-icon-btn';
  b.title = title;
  b.setAttribute('aria-label', title);
  b.appendChild(icon(doc, iconName));
  b.addEventListener('click', onClick);
  return b;
}

function textButton(doc: Document, label: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = doc.createElement('button');
  b.type = 'button';
  b.className = 'd2-btn d2-zoom-label';
  b.textContent = label;
  b.title = title;
  b.setAttribute('aria-label', title);
  b.addEventListener('click', onClick);
  return b;
}

function menuItem(doc: Document, iconName: string, label: string, onClick: () => void, classExtra = ''): HTMLButtonElement {
  const b = doc.createElement('button');
  b.type = 'button';
  b.className = `d2-menu-item ${classExtra}`.trim();
  b.title = label;
  b.setAttribute('aria-label', label);
  const text = doc.createElement('span');
  text.className = 'd2-menu-label';
  text.textContent = label;
  b.append(icon(doc, iconName), text);
  b.addEventListener('click', onClick);
  return b;
}

export function createToolbar(doc: Document, actions: ToolbarActions): Toolbar {
  const el = doc.createElement('div');
  el.className = 'd2-toolbar-inner';

  const menuBtn = iconButton(doc, 'menu', 'Menu', actions.onToggleMenu);
  menuBtn.classList.add('d2-menu-btn');
  menuBtn.setAttribute('aria-haspopup', 'menu');
  menuBtn.setAttribute('aria-expanded', 'false');

  const sourceBtn = iconButton(doc, 'source', 'D2 source (Ctrl+.)', actions.onToggleSource);
  sourceBtn.classList.add('d2-source-btn');
  sourceBtn.setAttribute('aria-pressed', 'false');
  sourceBtn.setAttribute('aria-expanded', 'false');
  sourceBtn.setAttribute('aria-controls', 'd2-source-drawer');

  const annotationsBtn = iconButton(doc, 'annotations', 'Annotations', actions.onToggleAnnotations);
  annotationsBtn.classList.add('d2-annotations-btn');
  annotationsBtn.setAttribute('aria-pressed', 'false');
  annotationsBtn.setAttribute('aria-expanded', 'false');
  annotationsBtn.setAttribute('aria-controls', 'd2-annotations-drawer');
  const annotationBadge = doc.createElement('span');
  annotationBadge.className = 'd2-count-badge';
  annotationBadge.textContent = '0';
  annotationBadge.hidden = true;
  annotationBadge.setAttribute('aria-hidden', 'true');   // count also spoken in title + aria-label
  annotationsBtn.appendChild(annotationBadge);

  el.append(menuBtn, sourceBtn, annotationsBtn);

  // ---- overflow menu contents (rendered into `.d2-menu-slot`, toggled by app) ----
  // We expose a `menuPanel` element through the root for app wiring.
  const menuPanel = doc.createElement('div');
  menuPanel.className = 'd2-menu-panel';
  menuPanel.setAttribute('role', 'menu');
  menuPanel.setAttribute('aria-label', 'File actions and settings');
  menuPanel.hidden = true;

  const openBtn = menuItem(doc, 'folder', 'Open', actions.onOpenFile);
  const pasteBtn = menuItem(doc, 'clipboard', 'Paste', actions.onPaste);
  const saveBtn = menuItem(doc, 'save', 'Save', actions.onSave);
  const svgBtn = menuItem(doc, 'svg', 'SVG', actions.onExportSvg);
  const pngBtn = menuItem(doc, 'png', 'PNG', actions.onExportPng);
  const settingsBtn = menuItem(doc, 'settings', 'Settings', actions.onToggleSettings);

  menuPanel.append(openBtn, pasteBtn, saveBtn, svgBtn, pngBtn, settingsBtn);
  el.dataset.menuPanel = '1';
  // Stash panel on element; app moves it into `.d2-menu-slot`.
  (el as HTMLElement & { menuPanel?: HTMLElement; saveBtn?: HTMLButtonElement }).menuPanel = menuPanel;
  (el as HTMLElement & { saveBtn?: HTMLButtonElement }).saveBtn = saveBtn;

  // ---- zoom cluster (separate floating corner) ----
  const zoomEl = doc.createElement('div');
  zoomEl.className = 'd2-zoom';
  zoomEl.setAttribute('role', 'group');
  zoomEl.setAttribute('aria-label', 'Zoom');

  const zoomOut = textButton(doc, '−', 'Zoom out (-)', actions.onZoomOut);
  const zoomLabel = textButton(doc, '100%', 'Reset zoom (0)', actions.onZoomReset);
  const zoomIn = textButton(doc, '+', 'Zoom in (+)', actions.onZoomIn);
  const fit = textButton(doc, 'Fit', 'Fit the diagram (F)', actions.onFit);
  zoomOut.classList.remove('d2-zoom-label'); zoomOut.classList.add('d2-icon-btn');
  zoomOut.title = 'Zoom out (-)';
  zoomOut.setAttribute('aria-label', 'Zoom out (-)');
  zoomIn.classList.remove('d2-zoom-label'); zoomIn.classList.add('d2-icon-btn');
  zoomIn.title = 'Zoom in (+)';
  zoomIn.setAttribute('aria-label', 'Zoom in (+)');
  zoomEl.append(zoomOut, zoomLabel, zoomIn, fit);

  let zoom = 1;
  const renderZoom = (): void => {
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    zoomLabel.title = `Zoom ${Math.round(zoom * 100)}% — reset (0)`;
    zoomLabel.setAttribute('aria-label', zoomLabel.title);
  };

  let destroyed = false;
  return {
    el,
    zoomEl,
    menuBtn,
    sourceBtn,
    annotationsBtn,
    setState(state: ToolbarState): void {
      if (destroyed) return;
      saveBtn.disabled = state.canSave !== true || state.busy === true;
      el.classList.toggle('d2-busy', state.busy === true);
      el.title = state.file ?? '';
      // engine badge removed from view; exposed as tooltip + Settings row
      const titleSuffix = state.engine ? ` — engine: ${state.engine}` : '';
      sourceBtn.title = `D2 source (Ctrl+.)${titleSuffix}`;
      menuBtn.title = `Menu${titleSuffix}`;
    },
    setZoom(next: number): void {
      zoom = Number.isFinite(next) ? next : 1;
      renderZoom();
    },
    setMenuOpen(open: boolean): void {
      menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      el.classList.toggle('d2-menu-open', open);
    },
    setSourceOpen(open: boolean): void {
      sourceBtn.setAttribute('aria-pressed', open ? 'true' : 'false');
      sourceBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      sourceBtn.classList.toggle('d2-active', open);
    },
    setAnnotationsOpen(open: boolean): void {
      annotationsBtn.setAttribute('aria-pressed', open ? 'true' : 'false');
      annotationsBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      annotationsBtn.classList.toggle('d2-active', open);
    },
    setAnnotationCount(count: number): void {
      const n = Number.isFinite(count) ? Math.max(0, Math.round(count)) : 0;
      annotationBadge.hidden = n === 0;
      annotationBadge.textContent = String(n);
      const shown = n === 0 ? '' : ` (${n})`;
      const title = `Annotations${shown}`;
      annotationsBtn.title = title;
      annotationsBtn.setAttribute('aria-label', title);
    },
    destroy(): void {
      destroyed = true;
      el.remove();
      zoomEl.remove();
      menuPanel.remove();
    },
  };
}

/** Menu panel element created by `createToolbar`; app re-parents it. */
export function takeMenuPanel(el: HTMLElement): HTMLElement | null {
  const withPanel = el as HTMLElement & { menuPanel?: HTMLElement };
  return withPanel.menuPanel ?? null;
}
