// Toolbar (DESIGN.md §8.2, §10 Task B): file, save, export, zoom and settings
// actions. Native <button>s with visible labels and titles.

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
  setState(state: ToolbarState): void;
  setZoom(zoom: number): void;
  destroy(): void;
}

function button(doc: Document, label: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = doc.createElement('button');
  b.type = 'button';
  b.className = 'd2-btn';
  b.textContent = label;
  b.title = title;
  b.setAttribute('aria-label', title);
  b.addEventListener('click', onClick);
  return b;
}

export function createToolbar(doc: Document, actions: ToolbarActions): Toolbar {
  const el = doc.createElement('div');
  el.className = 'd2-toolbar-inner';

  const fileGroup = doc.createElement('div');
  fileGroup.className = 'd2-toolbar-group';
  const openBtn = button(doc, 'Open', 'Open a .d2 file', actions.onOpenFile);
  const pasteBtn = button(doc, 'Paste', 'Paste or type D2 source', actions.onPaste);
  const saveBtn = button(doc, 'Save', 'Save the D2 source (Ctrl/Cmd+S)', actions.onSave);
  saveBtn.disabled = true;
  fileGroup.append(openBtn, pasteBtn, saveBtn);

  const exportGroup = doc.createElement('div');
  exportGroup.className = 'd2-toolbar-group';
  const svgBtn = button(doc, 'SVG', 'Export the diagram as SVG', actions.onExportSvg);
  const pngBtn = button(doc, 'PNG', 'Export the diagram as PNG', actions.onExportPng);
  exportGroup.append(svgBtn, pngBtn);

  const zoomGroup = doc.createElement('div');
  zoomGroup.className = 'd2-toolbar-group';
  const zoomOut = button(doc, '−', 'Zoom out (-)', actions.onZoomOut);
  const zoomLabel = button(doc, '100%', 'Reset zoom (0)', actions.onZoomReset);
  zoomLabel.classList.add('d2-zoom-label');
  const zoomIn = button(doc, '+', 'Zoom in (+)', actions.onZoomIn);
  const fit = button(doc, 'Fit', 'Fit the diagram (F)', actions.onFit);
  zoomGroup.append(zoomOut, zoomLabel, zoomIn, fit);

  const settingsBtn = button(doc, 'Settings', 'Diagram settings', actions.onToggleSettings);
  settingsBtn.classList.add('d2-settings-btn');

  const status = doc.createElement('div');
  status.className = 'd2-toolbar-status';
  const fileName = doc.createElement('span');
  fileName.className = 'd2-toolbar-file';
  const engine = doc.createElement('span');
  engine.className = 'd2-engine-badge';
  engine.hidden = true;
  const dirty = doc.createElement('span');
  dirty.className = 'd2-dirty-dot';
  dirty.textContent = '●';
  dirty.title = 'Unsaved changes';
  dirty.hidden = true;
  status.append(dirty, fileName, engine);

  el.append(fileGroup, exportGroup, zoomGroup, settingsBtn, status);

  let zoom = 1;
  const renderZoom = (): void => {
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
  };

  return {
    el,
    setState(state: ToolbarState): void {
      saveBtn.disabled = state.canSave !== true || state.busy === true;
      dirty.hidden = state.dirty !== true;
      fileName.textContent = state.file ?? '';
      engine.hidden = !state.engine;
      engine.textContent = state.engine ? `engine: ${state.engine}` : '';
      el.classList.toggle('d2-busy', state.busy === true);
    },
    setZoom(next: number): void {
      zoom = Number.isFinite(next) ? next : 1;
      renderZoom();
    },
    destroy(): void {
      el.remove();
    },
  };
}
