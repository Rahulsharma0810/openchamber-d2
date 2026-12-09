// App shell (DESIGN.md §3.2, §8): wires render, interaction and storage modules
// together. No untrusted string is ever assigned as HTML; every annotation,
// label or message is plain text.

import type {
  AppDeps,
  AppHandle,
  DiagramRef,
  DiagramView,
  Diagnostic,
  InteractionController,
  InteractionDeps,
  RenderOutcome,
  Settings,
  SourceRange,
  Unsub,
  Viewport,
} from '@shared/contracts';
import type { DiagramState } from '@shared/types';
import type { AppBus, AppEvents } from '@shared/protocol';
import { MAX_SOURCE_CHARS, POLL_MS_DEFAULT } from '@shared/constants';
import { isLiveRenderPaused } from '../render/live-render';
import { diagramIdForFile, validateProjectPath } from '@shared/paths';
import { hashSource, normalizeNewlines, shortHash } from '@shared/hash';
import {
  D2_PANEL_SURFACE_ID,
  PENDING_OPEN_KEY,
  isPendingOpenFresh,
  pendingOpenForFile,
  pendingOpenForSource,
  pendingOpenTitle,
  parsePendingOpen,
  type PendingOpen,
} from '@shared/pending-open';
import { createViewport } from '../render/viewport';
import { applyHostReady, prefersReducedMotion } from '../render/theme';
import { exportPng, exportSvg, sanitizedSvgText } from '../render/export';
import type { ExportOptions } from '../render/export';
import { trapTab } from '../interaction/popover';
import { createLayout } from './layout';
import { createToolbar } from './toolbar';
import { createEditorPane } from './editor-pane';
import { createErrorPanel } from './error-panel';
import { createFilePicker } from './file-picker';
import { createSettingsPanel } from './settings-panel';

type AppDepsWithRoot = AppDeps & { root?: HTMLElement };

const DEFAULT_SETTINGS: Settings = {
  layout: 'dagre',
  sketch: false,
  pad: 100,
  themeLight: 0,
  themeDark: 200,
  askMode: 'compose',
  sidecar: 'ask',
  pollMs: POLL_MS_DEFAULT,
  allowExternalImages: false,
  pngScale: 2,
  exportTransparent: false,
  playground: false,
};

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---- source drawer persistence (per user; localStorage best-effort) ----

const SOURCE_OPEN_KEY = 'openchamber-d2.source.open';
const SOURCE_SIZE_KEY = 'openchamber-d2.source.size';
const ANNOTATIONS_OPEN_KEY = 'openchamber-d2.annotations.open';
const SOURCE_SIZE_MIN = 280;
const SOURCE_SIZE_DEFAULT = 420;

function sourceSizeMax(): number {
  const win = typeof window !== 'undefined' ? window : null;
  const vw = win?.innerWidth ?? 1200;
  return Math.max(SOURCE_SIZE_MIN + 40, Math.round(vw * 0.7));
}

function clampSourceSize(n: number): number {
  if (!Number.isFinite(n)) return SOURCE_SIZE_DEFAULT;
  return Math.max(SOURCE_SIZE_MIN, Math.min(sourceSizeMax(), Math.round(n)));
}

function readStoredSourceOpen(): boolean {
  try { return window.localStorage.getItem(SOURCE_OPEN_KEY) === '1'; } catch { return false; }
}

function readStoredAnnotationsOpen(): boolean {
  try { return window.localStorage.getItem(ANNOTATIONS_OPEN_KEY) === '1'; } catch { return false; }
}

function readStoredSourceSize(): number {
  try {
    const raw = window.localStorage.getItem(SOURCE_SIZE_KEY);
    const n = raw === null ? SOURCE_SIZE_DEFAULT : Number(raw);
    return clampSourceSize(n);
  } catch { return SOURCE_SIZE_DEFAULT; }
}

function persistSourcePref(key: string, value: string): void {
  try { window.localStorage.setItem(key, value); } catch { /* per-user persistence is best-effort */ }
}

/** Minimal in-page event bus (DESIGN.md §4.7). */
export function createBus(): AppBus {
  const map = new Map<keyof AppEvents, Set<(event: never) => void>>();
  return {
    on<K extends keyof AppEvents>(type: K, fn: (event: AppEvents[K]) => void): Unsub {
      const set = map.get(type) ?? new Set<(event: never) => void>();
      set.add(fn as (event: never) => void);
      map.set(type, set);
      return () => { set.delete(fn as (event: never) => void); };
    },
    emit<K extends keyof AppEvents>(type: K, event: AppEvents[K]): void {
      const set = map.get(type);
      if (!set) return;
      for (const fn of [...set]) {
        try { (fn as (value: AppEvents[K]) => void)(event); } catch { /* listener errors are isolated */ }
      }
    },
  };
}

interface CurrentDiagram {
  diagramId: string;
  file?: string;
  title?: string;
  source: string;
  savedSource: string;
  dirty: boolean;
}

// Storage is polled while the panel is visible (the SDK has no storage change event). The extension service
// (which idle-stops) is asked only on open/focus/visible and for a bounded window after those events.
const PENDING_OPEN_POLL_MS = 1500;
const PENDING_OPEN_SERVICE_EVERY = 5;        // within the window, every 5th poll also asks the service
const PENDING_OPEN_SERVICE_WINDOW_MS = 45_000;

export function createApp(deps: AppDeps): AppHandle {
  const doc = deps.doc;
  const host = deps.host;
  const root = (deps as AppDepsWithRoot).root ?? doc.body;
  const slots = createLayout(doc, { surface: deps.surface });
  if (root === doc.body) root.appendChild(slots.root);
  else root.replaceChildren(slots.root);

  let mode: 'light' | 'dark' = 'light';
  let appliedMode: 'light' | 'dark' | null = null;
  let directory: string | null | undefined;
  let current: CurrentDiagram | null = null;
  let lastView: DiagramView | null = null;
  let interaction: InteractionController | null = null;
  let storeUnsub: Unsub | null = null;
  let renderSeq = 0;
  let lastRenderKey = '';
  let preview: { previous: string; source: string } | null = null;
  let settingsTimer: ReturnType<typeof setTimeout> | undefined;
  let diskUnwatch: Unsub | null = null;
  let savingSelf = false;
  let sidecarBanner: HTMLElement | null = null;
  let sourceOpen = deps.surface === 'block' ? false : readStoredSourceOpen();
  let sourceSize = readStoredSourceSize();
  let menuOpen = false;
  let annotationsOpen = deps.surface === 'block' ? false : readStoredAnnotationsOpen();
  let consumingPendingOpen = false;
  let pendingServiceUntil = 0;   // service may be asked for the plugin's record until this time (ms epoch)
  /** open / ready / focus / became visible: ask now (storage + service) and keep asking for a bounded window. */
  const openEvent = (): void => {
    pendingServiceUntil = Date.now() + (deps.pendingOpenTiming?.serviceWindowMs ?? PENDING_OPEN_SERVICE_WINDOW_MS);
    void consumePendingOpen();
  };
  const unsubs: Unsub[] = [];

  const viewport: Viewport = createViewport({
    minZoom: 0.1,
    maxZoom: 8,
    dragThreshold: 4,
    reducedMotion: prefersReducedMotion(doc),
    wheelRequiresActivation: deps.surface === 'block',
    // Keep Fit clear of the floating toolbar (top-centre pill) so the diagram is centred in the free area.
    fitInsets: () => {
      const svgEl = slots.renderHost.querySelector('svg');
      const bar = slots.toolbar.querySelector<HTMLElement>('.d2-toolbar') ?? slots.toolbar;
      if (!svgEl || deps.surface === 'block') return {};
      const s = svgEl.getBoundingClientRect();
      const b = bar.getBoundingClientRect();
      if (b.width <= 0 || b.height <= 0 || s.height <= 0) return {};
      const overlap = b.bottom - s.top;
      return overlap > 0 && b.top - s.top < s.height / 3 ? { top: Math.min(overlap + 4, s.height / 3) } : {};
    },
  });

  const getSettings = (): Settings => {
    try { return deps.settings.get(); } catch { return DEFAULT_SETTINGS; }
  };

  const announce = (message: string): void => {
    slots.liveRegion.textContent = message;
  };

  const toast = (kind: 'info' | 'success' | 'error', message: string): void => {
    try { host.toast({ kind, message }); } catch { /* host toast is best-effort */ }
    announce(message);
  };

  const errorPanel = createErrorPanel(doc, {
    onSelect: (range: SourceRange) => editor.focusRange(range),
  });
  slots.error.appendChild(errorPanel.el);

  const editor = createEditorPane(doc, {
    onChange: (source) => { void onEditorChange(source); },
    onSave: () => { void save(); },
    onRender: () => { void renderCurrent('editor', true); },
  });
  slots.editor.id = 'd2-source-drawer';
  slots.editor.appendChild(editor.el);
  slots.inspector.id = 'd2-annotations-drawer';

  // Source drawer resize handle + close button.
  const resizeHandle = doc.createElement('div');
  resizeHandle.className = 'd2-source-resize';
  resizeHandle.tabIndex = 0;
  resizeHandle.setAttribute('role', 'separator');
  resizeHandle.setAttribute('aria-label', 'Resize source drawer');
  resizeHandle.title = 'Drag to resize';
  slots.editor.prepend(resizeHandle);

  const sourceCloseBtn = doc.createElement('button');
  sourceCloseBtn.type = 'button';
  sourceCloseBtn.className = 'd2-btn d2-btn-quiet d2-source-close';
  sourceCloseBtn.textContent = '×';
  sourceCloseBtn.title = 'Close source (Ctrl+.)';
  sourceCloseBtn.setAttribute('aria-label', 'Close source (Ctrl+.)');
  sourceCloseBtn.addEventListener('click', () => { setSourceOpen(false); });
  const editorHead = editor.el.querySelector('.d2-editor-head');
  if (editorHead) editorHead.prepend(sourceCloseBtn);

  const listD2FilesWithProjectFallback = async (opts?: { maxDepth?: number; maxFiles?: number }): Promise<{ files: string[]; truncated: boolean }> => {
    const local = await deps.files.listD2Files(opts).catch(() => ({ files: [], truncated: false }));
    if (local.files.length > 0) return local;
    // Session directory may not be project directory: ask the extension service
    // to list `.d2` in session + discovered project directory.
    try {
      const res = await host.serviceRequest({
        method: 'POST',
        path: '/list-d2',
        body: JSON.stringify({
          directory: directory ?? deps.files.projectDir ?? null,
          maxDepth: opts?.maxDepth,
          maxFiles: opts?.maxFiles,
        }),
      });
      if (res.status === 200) {
        const parsed = JSON.parse(res.body) as { files?: unknown; truncated?: unknown };
        if (Array.isArray(parsed.files)) {
          return {
            files: parsed.files.filter((f): f is string => typeof f === 'string'),
            truncated: parsed.truncated === true || local.truncated,
          };
        }
      }
    } catch { /* keep local empty result */ }
    return local;
  };

  const picker = createFilePicker(doc, {
    list: (opts) => listD2FilesWithProjectFallback(opts),
    onOpen: (file) => { void open(file); },
    onOpenSource: (source, title) => { void openSource(source, title); },
  });
  slots.picker.appendChild(picker.el);

  const settingsPanel = createSettingsPanel(doc, {
    settings: deps.settings,
    onChange: () => scheduleSettingsRender(),
  });
  slots.settings.appendChild(settingsPanel.el);

  // ---- drawer / menu state ----
  const applySourceDrawer = (): void => {
    slots.editor.hidden = !sourceOpen;
    slots.root.classList.toggle('d2-source-open', sourceOpen);
    slots.root.style.setProperty('--d2-source-size', `${sourceSize}px`);
    slots.editor.style.setProperty('--d2-source-size', `${sourceSize}px`);
    toolbar?.setSourceOpen(sourceOpen);
  };

  const setSourceOpen = (open: boolean, opts: { persist?: boolean } = {}): void => {
    if (deps.surface === 'block') return;   // chat blocks stay compact; no source drawer
    const persist = opts.persist !== false;
    if (sourceOpen === open) { applySourceDrawer(); return; }
    sourceOpen = open;
    applySourceDrawer();
    if (persist) persistSourcePref(SOURCE_OPEN_KEY, open ? '1' : '0');
    // re-fit after layout change
    const raf = doc.defaultView?.requestAnimationFrame;
    if (raf) raf(() => viewport.fit()); else viewport.fit();
  };

  const setMenuOpen = (open: boolean): void => {
    menuOpen = open;
    slots.menu.hidden = !open;
    toolbar?.setMenuOpen(open);
  };

  const toggleSource = (): void => { setSourceOpen(!sourceOpen); };

  // ---- annotations inspector drawer (collapsed by default; per-user persistence) ----
  const applyAnnotationsDrawer = (): void => {
    slots.inspector.hidden = !annotationsOpen;
    slots.root.classList.toggle('d2-annotations-open', annotationsOpen);
    toolbar?.setAnnotationsOpen(annotationsOpen);
  };

  const setAnnotationsOpen = (open: boolean, opts: { persist?: boolean } = {}): void => {
    if (deps.surface === 'block') return;   // chat blocks: inspector is disabled
    const persist = opts.persist !== false;
    if (annotationsOpen === open) { applyAnnotationsDrawer(); return; }
    annotationsOpen = open;
    applyAnnotationsDrawer();
    if (persist) persistSourcePref(ANNOTATIONS_OPEN_KEY, open ? '1' : '0');
  };

  const toggleAnnotations = (): void => { setAnnotationsOpen(!annotationsOpen); };

  // ---- chat block → panel hand-off ----
  // No SDK `openSurface` file target exists in OpenChamber 2.9.0. We write a
  // pending-open record to extension storage only (never a project file), then open `d2-diagrams`; the
  // panel reads + clears it on open + focus. Inline source is only shown in
  // memory; it is saved to a project `.d2` only if the user picks Save.
  const openInPanel = async (): Promise<void> => {
    if (!current) { announce('No diagram to open.'); return; }
    let pending: PendingOpen | null;
    if (current.file !== undefined) {
      pending = pendingOpenForFile(current.file, current.title ?? current.file);
    } else {
      const source = normalizeNewlines(current.source || editor.getSource());
      if (source.trim().length === 0) { toast('info', 'No diagram source to open.'); return; }
      pending = pendingOpenForSource(source, current.title ?? 'Pasted D2');
    }
    if (pending === null) { toast('error', `Cannot open ${current.file ?? 'diagram'}: invalid path.`); return; }
    try { await host.storage.set(PENDING_OPEN_KEY, pending); }
    catch (err) { toast('error', `Could not hand off diagram: ${messageOf(err)}`); return; }
    try { await host.openSurface(D2_PANEL_SURFACE_ID); }
    catch (err) {
      // Leave the pending record in storage; panel reads it on open/focus.
      toast('error', `Could not open D2 Diagrams panel: ${messageOf(err)}`);
      return;
    }
    announce(`Opening ${pendingOpenTitle(pending)} in D2 Diagrams.`);
  };

  const toolbar = createToolbar(doc, {
    onOpenFile: () => { picker.focus(); },
    onPaste: () => { picker.focusPaste(); },
    onSave: () => { void save(); },
    onExportSvg: () => { void exportCurrent('svg'); },
    onExportPng: () => { void exportCurrent('png'); },
    onFit: () => viewport.fit(),
    onZoomIn: () => viewport.zoomBy(1.2),
    onZoomOut: () => viewport.zoomBy(1 / 1.2),
    onZoomReset: () => viewport.setState({ zoom: 1, x: 0, y: 0 }),
    onToggleSettings: () => { setMenuOpen(true); settingsPanel.toggle(); },
    onToggleSource: toggleSource,
    onToggleMenu: () => { setMenuOpen(!menuOpen); },
    onToggleAnnotations: toggleAnnotations,
  });
  slots.toolbar.appendChild(toolbar.el);
  slots.root.appendChild(toolbar.zoomEl);

  // Compact chat preview chrome: one explicit hand-off; hide all panel toolbars.
  let blockMeta: HTMLElement | null = null;
  if (deps.surface === 'block') {
    const actions = doc.createElement('div');
    actions.className = 'd2-block-actions';
    const openPanelBtn = doc.createElement('button');
    openPanelBtn.type = 'button';
    openPanelBtn.className = 'd2-btn d2-btn-primary d2-open-panel-btn';
    openPanelBtn.textContent = 'Open in panel';
    openPanelBtn.title = 'Open this diagram in D2 Diagrams';
    openPanelBtn.setAttribute('aria-label', 'Open in panel');
    openPanelBtn.addEventListener('click', () => { void openInPanel(); });
    actions.appendChild(openPanelBtn);
    slots.root.appendChild(actions);

    blockMeta = doc.createElement('div');
    blockMeta.className = 'd2-block-meta';
    blockMeta.hidden = true;
    blockMeta.setAttribute('role', 'note');
    slots.root.appendChild(blockMeta);
  }

  // Re-parent the overflow menu panel; fill it with picker + settings.
  {
    const menuPanel = (toolbar.el as HTMLElement & { menuPanel?: HTMLElement }).menuPanel
      ?? toolbar.el.querySelector<HTMLElement>('.d2-menu-panel');
    const panel = menuPanel ?? doc.createElement('div');
    panel.classList.add('d2-menu-panel');
    slots.menu.replaceChildren(panel);
    panel.appendChild(slots.picker);
    panel.appendChild(slots.settings);
    slots.menu.hidden = !menuOpen;
  }

  // Source drawer + menu keyboard shortcuts (Ctrl/Cmd + ., Escape) + click-outside.
  const onDocKeydown = (ev: KeyboardEvent): void => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === '.') {
      ev.preventDefault();
      ev.stopPropagation();
      toggleSource();
      return;
    }
    if (ev.key === 'Escape' || ev.key === 'Esc') {
      if (menuOpen) { setMenuOpen(false); ev.stopPropagation(); }
    }
  };
  doc.addEventListener('keydown', onDocKeydown, true);
  unsubs.push(() => { doc.removeEventListener('keydown', onDocKeydown, true); });

  const onDocClick = (ev: MouseEvent): void => {
    if (!menuOpen) return;
    const target = ev.target as Node | null;
    if (target && slots.root.contains(target)) {
      // inside app; check whether inside menu or menu button
      let node: Node | null = target;
      while (node && node !== slots.root) {
        if (node === slots.menu || node === toolbar.menuBtn) return;
        node = node.parentNode;
      }
    }
    setMenuOpen(false);
  };
  doc.addEventListener('click', onDocClick, true);
  unsubs.push(() => { doc.removeEventListener('click', onDocClick, true); });

  // Source drawer resizing (pointer + keyboard); size persisted per user.
  let resizing = false;
  let resizeStart = 0;
  let resizeSize = sourceSize;
  const isNarrow = (): boolean => (doc.defaultView?.innerWidth ?? 1200) <= 720;

  const onResizePointerDown = (ev: PointerEvent): void => {
    ev.preventDefault();
    resizing = true;
    resizeStart = isNarrow() ? ev.clientY : ev.clientX;
    resizeSize = sourceSize;
    try { resizeHandle.setPointerCapture(ev.pointerId); } catch { /* unsupported */ }
  };
  const onResizePointerMove = (ev: PointerEvent): void => {
    if (!resizing) return;
    // right drawer: dragging left widens; bottom sheet: dragging up heightens
    const delta = isNarrow() ? resizeStart - ev.clientY : resizeStart - ev.clientX;
    sourceSize = clampSourceSize(resizeSize + delta);
    applySourceDrawer();
  };
  const onResizePointerUp = (ev: PointerEvent): void => {
    if (!resizing) return;
    resizing = false;
    try { resizeHandle.releasePointerCapture(ev.pointerId); } catch { /* unsupported */ }
    persistSourcePref(SOURCE_SIZE_KEY, String(sourceSize));
    viewport.fit();
  };
  const onResizeKey = (ev: KeyboardEvent): void => {
    const step = ev.shiftKey ? 48 : 16;
    let delta = 0;
    if (isNarrow()) {
      if (ev.key === 'ArrowUp') delta = step;
      else if (ev.key === 'ArrowDown') delta = -step;
    } else {
      if (ev.key === 'ArrowLeft') delta = step;
      else if (ev.key === 'ArrowRight') delta = -step;
    }
    if (delta === 0) return;
    ev.preventDefault();
    sourceSize = clampSourceSize(sourceSize + delta);
    applySourceDrawer();
    persistSourcePref(SOURCE_SIZE_KEY, String(sourceSize));
  };
  resizeHandle.addEventListener('pointerdown', onResizePointerDown);
  resizeHandle.addEventListener('pointermove', onResizePointerMove);
  resizeHandle.addEventListener('pointerup', onResizePointerUp);
  resizeHandle.addEventListener('pointercancel', onResizePointerUp);
  resizeHandle.addEventListener('keydown', onResizeKey);
  // NOTE: listeners on the handle are removed with the drawer; doc-level cleanup is above.

  viewport.onChange(() => toolbar.setZoom(viewport.getState().zoom));
  applySourceDrawer();
  applyAnnotationsDrawer();

  const refOf = (): DiagramRef => ({
    diagramId: current?.diagramId ?? 'inline:empty',
    ...(current?.file !== undefined ? { file: current.file } : {}),
  });

  const updateToolbar = (): void => {
    toolbar.setState({
      ...(current?.file !== undefined ? { file: current.file } : current?.title ? { file: current.title } : {}),
      dirty: current?.dirty === true,
      canSave: current !== null && preview === null,
      ...(lastView ? { engine: lastView.engine } : {}),
    });
    try { settingsPanel.setEngine(lastView?.engine); } catch { /* settings not ready */ }
    editor.setDirty(current?.dirty === true);
  };

  const updateBlockMeta = (view: DiagramView): void => {
    const hostEl = blockMeta;
    if (hostEl === null) return;
    const totalCount = view.elements.size;
    const componentCount = [...view.elements.values()].filter((info) => info.kind === 'node' || info.kind === 'container').length;
    const nodeCount = [...view.elements.values()].filter((info) => info.kind === 'node').length;
    let renderedSize = 0;
    try {
      const nested = view.svg.querySelector('svg.d2-svg') as SVGSVGElement | null;
      const box = nested?.viewBox?.baseVal;
      if (box && Number.isFinite(box.width) && Number.isFinite(box.height)) renderedSize = Math.max(box.width, box.height, box.width * box.height / 1000);
    } catch { renderedSize = 0; }

    const BIG_NODES = 15;
    const BIG_TOTAL = 30;
    const BIG_SIZE = 1200;
    const large = nodeCount >= BIG_NODES || componentCount >= BIG_NODES || totalCount >= BIG_TOTAL || renderedSize >= BIG_SIZE;
    if (!large) { hostEl.hidden = true; hostEl.textContent = ''; return; }
    const shownCount = componentCount > 0 ? componentCount : totalCount;
    hostEl.hidden = false;
    hostEl.textContent = `Large diagram · ${shownCount} nodes`;
  };

  const mountView = (view: DiagramView): void => {
    const isBlock = deps.surface === 'block';
    const keepState = !isBlock && lastView !== null && lastView.diagramId === view.diagramId;
    const previous = keepState ? viewport.getState() : null;
    try { interaction?.detach(); } catch { /* interaction is optional */ }
    slots.renderHost.replaceChildren(view.svg);
    viewport.mount(view.svg);

    // Chat compact preview: fixed height + always fitted; no retained zoom/pan.
    if (previous) viewport.setState(previous);
    else {
      const raf = doc.defaultView?.requestAnimationFrame;
      if (raf) raf(() => viewport.fit());
      else viewport.fit();
    }
    if (isBlock) {
      const raf = doc.defaultView?.requestAnimationFrame;
      if (raf) raf(() => viewport.fit());
      else viewport.fit();
      updateBlockMeta(view);
    }

    lastView = view;
    slots.empty.hidden = true;
    try { interaction?.attach(view, refOf()); } catch (err) { announce(`Interaction unavailable: ${messageOf(err)}`); }
  };

  const handleOutcome = (outcome: RenderOutcome): void => {
    if (outcome.ok) {
      mountView(outcome.view);
      errorPanel.clear();
      editor.setDiagnostics([]);
    } else {
      errorPanel.show(outcome.diagnostics);
      editor.setDiagnostics(outcome.diagnostics);
      if (outcome.engineFailure) announce(`D2 engine failed: ${outcome.engineFailure.reason}`);
      // Canvas-first: render errors reveal the source drawer; the error list stays readable.
      if (deps.surface !== 'block') setSourceOpen(true);
    }
    updateToolbar();
  };

  const renderCurrent = async (origin: 'editor' | 'disk' | 'proposal-preview', force = false): Promise<void> => {
    if (!current) return;
    const seq = ++renderSeq;
    const req = {
      diagramId: current.diagramId,
      ...(current.file !== undefined ? { file: current.file } : {}),
      source: current.source,
      settings: getSettings(),
      mode,
    };
    // optimize-render #3: skip re-render when source + settings + mode are
    // unchanged since the last successful render, unless forced.
    const renderKey = JSON.stringify([req.diagramId, req.source, req.settings, req.mode]);
    if (!force && lastRenderKey === renderKey && lastView !== null && origin === 'editor') return;
    deps.bus.emit('source:changed', { diagramId: current.diagramId, source: current.source, origin });
    editor.setStatus('Rendering…');
    const outcome = await deps.renderer.render(req);
    if (seq !== renderSeq) return;
    if (outcome.ok) { editor.setStatus(`Rendered · ${outcome.view.engine}`); lastRenderKey = renderKey; }
    else editor.setStatus('Render failed — keeping the last good diagram');
    handleOutcome(outcome);
  };

  const subscribeStore = (): void => {
    storeUnsub?.();
    storeUnsub = null;
    if (!current) return;
    const ref = refOf();
    try {
      // The store itself raises a precise `agent:attention` when a sidecar refresh brings in agent changes.
      storeUnsub = deps.store.subscribe(ref, (_state: DiagramState) => { checkSidecarPrompt(); });
    } catch (err) {
      announce(`Annotation sync is unavailable: ${messageOf(err)}`);
    }
  };

  /** R4: sidecar mode defaults to `ask`; when annotations exist but export is unconfirmed, ask the user once. */
  const removeSidecarBanner = (): void => {
    sidecarBanner?.remove();
    sidecarBanner = null;
  };

  const checkSidecarPrompt = (): void => {
    if (!current?.file) { removeSidecarBanner(); return; }
    let pending = false;
    try { pending = deps.store.status(refOf()).sidecar === 'ask-pending'; } catch { pending = false; }
    if (!pending) { removeSidecarBanner(); return; }
    if (sidecarBanner) return;
    const ref = refOf();
    const sidecarName = `${ref.file}.annotations.json`;
    const banner = doc.createElement('div');
    banner.className = 'd2-sidecar-prompt';
    banner.setAttribute('role', 'group');
    banner.setAttribute('aria-label', 'Export annotations');
    const text = doc.createElement('p');
    text.className = 'd2-muted';
    text.textContent = `Export annotations to ${sidecarName} so the agent can read them and they travel with the project?`;
    const row = doc.createElement('div');
    row.className = 'd2-row';
    const decide = (enable: boolean): void => {
      void (async () => {
        try {
          await deps.store.confirmSidecar(ref, enable);
          removeSidecarBanner();
          toast(enable ? 'success' : 'info', enable ? `Annotations are exported to ${sidecarName}` : 'Annotations stay in this extension only for now');
        } catch (err) {
          toast('error', `Could not update the sidecar setting: ${messageOf(err)}`);
        }
      })();
    };
    const yes = doc.createElement('button');
    yes.type = 'button';
    yes.className = 'd2-btn d2-btn-primary';
    yes.textContent = 'Export';
    yes.addEventListener('click', () => decide(true));
    const no = doc.createElement('button');
    no.type = 'button';
    no.className = 'd2-btn d2-btn-quiet';
    no.textContent = 'Not now';
    no.addEventListener('click', () => decide(false));
    row.append(yes, no);
    banner.append(text, row);
    slots.error.appendChild(banner);
    sidecarBanner = banner;
    announce('Annotations are not exported to a sidecar yet. Choose Export or Not now.');
  };

  /** Re-read the open .d2 file; apply it when nothing local would be lost. */
  const reloadFromDisk = async (): Promise<void> => {
    const cur = current;
    if (!cur || cur.file === undefined || preview) return;
    const file = cur.file;
    let text: string;
    try {
      text = normalizeNewlines(await deps.files.readText(file));
    } catch (err) {
      announce(`Could not re-read ${file}: ${messageOf(err)}`);
      return;
    }
    if (current !== cur || current.file !== file || preview) return;
    if (text === cur.savedSource) return;                       // our own write, or no real change
    if (text.length > MAX_SOURCE_CHARS) {
      toast('error', `${file} changed on disk but is over ${MAX_SOURCE_CHARS} characters; not reloaded`);
      return;
    }
    // `cur.dirty` lags the textarea by the typing debounce, so also compare the live editor text.
    if (cur.dirty || normalizeNewlines(editor.getSource()) !== cur.savedSource) {
      toast('info', `${file} changed on disk. Your unsaved edits are kept; save to overwrite it, or reopen the file to load the disk version.`);
      return;
    }
    cur.source = text;
    cur.savedSource = text;
    editor.setSource(text, { dirty: false });
    editor.markSaved();
    updateToolbar();
    announce(`${file} changed on disk; reloaded.`);
    await renderCurrent('disk');
  };

  const unwatchDisk = (): void => {
    try { diskUnwatch?.(); } catch { /* ignore */ }
    diskUnwatch = null;
  };

  const watchDisk = (file: string): void => {
    unwatchDisk();
    try {
      diskUnwatch = deps.files.watch([file], () => { void reloadFromDisk(); });
    } catch (err) {
      announce(`Not watching ${file} for external edits: ${messageOf(err)}`);
    }
  };

  const setCurrent = (next: { diagramId: string; file?: string; title?: string; source: string }): void => {
    preview = null;
    current = { ...next, savedSource: next.source, dirty: false };
    editor.setReadOnly(false);
    editor.setSource(next.source, { dirty: false });
    editor.markSaved();
    editor.setDiagnostics([]);
    errorPanel.clear();
    slots.empty.hidden = true;
    picker.setActive(next.file);
    slots.title.textContent = next.file ?? next.title ?? '';
    removeSidecarBanner();
    if (next.file !== undefined) watchDisk(next.file); else unwatchDisk();
    subscribeStore();
    updateToolbar();
  };

  const closeCurrent = (): void => {
    renderSeq++;
    storeUnsub?.();
    storeUnsub = null;
    unwatchDisk();
    removeSidecarBanner();
    try { interaction?.detach(); } catch { /* optional */ }
    lastView = null;
    current = null;
    preview = null;
    slots.renderHost.replaceChildren();
    slots.empty.hidden = false;
    slots.title.textContent = '';
    errorPanel.clear();
    editor.setSource('', { dirty: false, readOnly: false });
    editor.setDiagnostics([]);
    picker.setActive(undefined);
    updateToolbar();
  };

  /** Read a project-relative `.d2` file; on NOT_FOUND retry through the
   * extension service, resolving against the session or project directory. */
  const readD2WithProjectFallback = async (file: string): Promise<string> => {
    try {
      return await deps.files.readText(file);
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      const msg = messageOf(err);
      const notFound = code === 'NOT_FOUND' || /file not found|not found/i.test(msg);
      if (!notFound) throw err;
      try {
        const dir = directory ?? deps.files.projectDir ?? null;
        const res = await host.serviceRequest({
          method: 'POST',
          path: '/read-d2',
          body: JSON.stringify({ file, directory: dir }),
        });
        if (res.status === 200) {
          const parsed = JSON.parse(res.body) as { content?: unknown };
          if (typeof parsed.content === 'string') return parsed.content;
        }
      } catch { /* fall back to the original error */ }
      throw err;
    }
  };

  const open = async (file: string): Promise<void> => {
    const check = validateProjectPath(file, { ext: '.d2' });
    if (!check.ok || check.path === undefined) {
      toast('error', `Cannot open ${file}: ${check.reason ?? 'invalid path'}`);
      return;
    }
    const path = check.path;
    try {
      // A directory is never a diagram. Other stat kinds ('file', 'other', 'missing',
      // or a stat that itself failed) are not trusted: `readText` re-checks and
      // surfaces the real read error, so a host that reports a readable file
      // imprecisely (e.g. `kind: 'other'` in a sandboxed block frame) still opens.
      const stat = await deps.files.stat(path).catch(() => null);
      if (stat !== null && stat.kind === 'directory') {
        toast('error', `Cannot open ${path}: not a file`);
        return;
      }
      const source = normalizeNewlines(await readD2WithProjectFallback(path));
      if (source.length > MAX_SOURCE_CHARS) {
        toast('error', `${path} is ${source.length} characters; the limit is ${MAX_SOURCE_CHARS}`);
        return;
      }
      setCurrent({ diagramId: diagramIdForFile(path), file: path, source });
      deps.bus.emit('diagram:opened', { diagramId: diagramIdForFile(path), file: path });
      try {
        void deps.store.load(refOf()).then(() => checkSidecarPrompt()).catch((err: unknown) => {
          toast('error', `Could not load annotations for ${path}: ${messageOf(err)}`);
        });
      } catch (err) {
        announce(`Annotations unavailable: ${messageOf(err)}`);
      }
      await renderCurrent('disk');
    } catch (err) {
      toast('error', `Cannot open ${path}: ${messageOf(err)}`);
    }
  };

  const openSource = async (source: string, title?: string): Promise<void> => {
    const text = normalizeNewlines(source);
    if (text.length > MAX_SOURCE_CHARS) {
      toast('error', `D2 source is ${text.length} characters; the limit is ${MAX_SOURCE_CHARS}`);
      return;
    }
    const digest = shortHash(await hashSource(text), 12);
    setCurrent({ diagramId: `inline:${digest}`, title: title ?? 'Pasted D2', source: text });
    await renderCurrent('disk');
  };

  const ensureCurrent = async (source: string): Promise<void> => {
    const digest = shortHash(await hashSource(source), 12);
    current = { diagramId: `inline:${digest}`, title: 'Pasted D2', source, savedSource: '', dirty: true };
    slots.empty.hidden = true;
    slots.title.textContent = current.title ?? '';
    subscribeStore();
  };

  const onEditorChange = async (source: string): Promise<void> => {
    if (preview) preview.source = source;
    if (!current) await ensureCurrent(source);
    else {
      current.source = source;
      current.dirty = source !== current.savedSource;
    }
    if (!current) return;
    editor.setDirty(current.dirty);
    updateToolbar();
    // optimize-render #4: pause live re-render for large sources; require a
    // manual Render. Cached output + unchanged source make repeats cheap.
    const paused = isLiveRenderPaused(current.source, lastView?.elements.size);
    editor.setLiveRenderPaused(paused);
    if (paused) return;
    await renderCurrent('editor');
  };

  /** Consume a pending-open record left by a chat block or `d2_open`. */
  const consumePendingOpen = async (opts: { service?: boolean } = {}): Promise<void> => {
    if (deps.surface === 'block' || consumingPendingOpen) return;
    consumingPendingOpen = true;
    try {
      let raw: unknown;
      try { raw = await host.storage.get(PENDING_OPEN_KEY); } catch { raw = undefined; }
      if (raw !== undefined && raw !== null) {
        try { await host.storage.delete(PENDING_OPEN_KEY); } catch { /* read + clear best-effort; still apply */ }
      } else if (opts.service !== false) {
        // `d2_open` (OpenCode plugin) cannot reach extension storage: it leaves a short-lived record in the OS
        // temp dir that the guest service hands over (and deletes). Nothing is ever written into the project.
        const dirs = [directory, deps.files.projectDir].filter((d, i, a): d is string => typeof d === 'string' && d !== '' && a.indexOf(d) === i);
        if (dirs.length === 0) return;
        try {
          const res = await host.serviceRequest({ method: 'POST', path: '/pending-open', body: JSON.stringify({ directories: dirs }) });
          if (res.status === 200) raw = (JSON.parse(res.body) as { pending?: unknown }).pending;
        } catch { raw = undefined; }
      }
      if (raw === undefined || raw === null) return;
      const pending = parsePendingOpen(raw);
      if (pending === null || !isPendingOpenFresh(pending)) return;   // stale (> ~60 s) records are dropped
      if (pending.kind === 'file') await open(pending.file);
      else await openSource(pending.source, pending.title ?? 'Pasted D2');
    } finally { consumingPendingOpen = false; }
  };

  const nextAvailableD2Path = async (): Promise<string> => {
    for (let i = 1; i <= 100; i++) {
      const candidate = i === 1 ? 'diagram.d2' : `diagram-${i}.d2`;
      try {
        const st = await deps.files.stat(candidate);
        if (st.kind === 'missing') return candidate;
      } catch { return candidate; }   // stat failure: let write/re-read verification report any conflict
    }
    return `diagram-${Date.now()}.d2`;
  };

  const save = async (): Promise<void> => {
    if (!current) return;
    if (preview) {
      toast('info', 'Finish or dismiss the proposal preview before saving.');
      return;
    }
    let file = current.file;
    try {
      if (file === undefined) {
        // Inline-source diagrams are saved to an unused project `.d2` only when
        // the user explicitly picks Save; nothing was written on open.
        file = await nextAvailableD2Path();
        await deps.files.writeText(file, current.source);
        current.file = file;
        current.diagramId = diagramIdForFile(file);
        current.title = file;
        current.savedSource = current.source;
        current.dirty = false;
        slots.title.textContent = file;
        picker.setActive(file);
        watchDisk(file);
        subscribeStore();
      } else {
        await deps.files.writeText(file, current.source);
        current.savedSource = current.source;
        current.dirty = false;
      }
      editor.markSaved();
      updateToolbar();
      const sourceHash = await hashSource(current.source);
      savingSelf = true;            // our own save: the `source:saved` listener below must not reload from disk
      try { deps.bus.emit('source:saved', { diagramId: current.diagramId, sourceHash }); } finally { savingSelf = false; }
      toast('success', `Saved ${file}`);
      if (file !== undefined) await renderCurrent('disk', true);   // file/source diagram id + render request updated
    } catch (err) {
      toast('error', `Could not save ${file ?? 'diagram'}: ${messageOf(err)}`);
    }
  };

  const previewSource = (source: string | null): void => {
    if (!current) return;
    if (source === null) {
      if (!preview) return;
      const restore = preview.previous;
      preview = null;
      current.source = restore;
      editor.setReadOnly(false);
      editor.setSource(restore, { dirty: current.source !== current.savedSource });
      void renderCurrent('disk');
      return;
    }
    if (!preview) preview = { previous: current.source, source };
    else preview.source = source;
    current.source = source;
    editor.setReadOnly(true);
    editor.setSource(source, { dirty: false });
    void renderCurrent('proposal-preview');
  };

  const openExportModal = (kind: 'svg' | 'png', reason: string, text: string, png?: { blob: Blob; filename: string }): void => {
    const opener = doc.activeElement as HTMLElement | null;
    let pngUrl: string | null = null;
    const backdrop = doc.createElement('div');
    backdrop.className = 'd2-modal-backdrop';
    const panel = doc.createElement('div');
    panel.className = 'd2-modal';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', `Export ${kind.toUpperCase()}`);
    const heading = doc.createElement('h2');
    heading.className = 'd2-modal-title';
    heading.textContent = `Export ${kind.toUpperCase()}`;
    const note = doc.createElement('p');
    note.className = 'd2-modal-note';
    note.textContent = reason;
    const actions = doc.createElement('div');
    actions.className = 'd2-modal-actions';
    const close = doc.createElement('button');
    close.type = 'button';
    close.className = 'd2-btn d2-btn-quiet';
    close.textContent = 'Close';
    const dismiss = (): void => {
      backdrop.remove();
      if (pngUrl !== null) { try { URL.revokeObjectURL(pngUrl); } catch { /* ignore */ } pngUrl = null; }
      if (opener && typeof opener.focus === 'function' && opener.isConnected) { try { opener.focus(); } catch { /* ignore */ } }
    };
    close.addEventListener('click', dismiss);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) dismiss(); });
    panel.setAttribute('tabindex', '-1');
    panel.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent;
      if (ke.key === 'Escape') { ke.preventDefault(); dismiss(); return; }
      trapTab(panel, ke);
    });
    actions.appendChild(close);
    panel.append(heading, note);
    if (png) {
      // PNG is binary: no text to copy. Show the image itself so it can be saved with the browser's own
      // image menu (right-click / long-press), plus a download link where downloads are allowed.
      pngUrl = URL.createObjectURL(png.blob);
      const img = doc.createElement('img');
      img.className = 'd2-export-png';
      img.alt = 'Exported diagram (PNG)';
      img.src = pngUrl;
      img.style.maxWidth = '100%';
      const hint = doc.createElement('p');
      hint.className = 'd2-muted';
      hint.textContent = 'Right-click (or press and hold) the image and choose "Save image as…".';
      const link = doc.createElement('a');
      link.href = pngUrl;
      link.download = png.filename;
      link.textContent = `Download ${png.filename}`;
      link.className = 'd2-btn';
      panel.append(img, hint);
      actions.prepend(link);
    }
    let area: HTMLTextAreaElement | null = null;
    if (text !== '') {
      area = doc.createElement('textarea');      area.className = 'd2-input d2-export-text';
      area.readOnly = true;
      area.rows = 10;
      area.value = text;
      area.setAttribute('aria-label', 'Export content');
      const copy = doc.createElement('button');
      copy.type = 'button';
      copy.className = 'd2-btn';
      copy.textContent = 'Copy';
      copy.addEventListener('click', () => {
        void (async () => {
          try {
            await host.writeClipboard(text);
            toast('success', 'Copied to the clipboard');
          } catch {
            if (area) area.select();
            toast('info', 'Select and copy the text manually');
          }
        })();
      });
      actions.prepend(copy);
      panel.append(area);
    }
    panel.append(actions);
    backdrop.appendChild(panel);
    slots.modalHost.appendChild(backdrop);
    if (area) {
      area.focus();
      area.select();
    } else {
      close.focus();
    }
  };

  const exportCurrent = async (kind: 'svg' | 'png'): Promise<void> => {
    if (!lastView) {
      toast('info', 'Nothing to export yet.');
      return;
    }
    const settings = getSettings();
    const opts: ExportOptions = {
      includeAnnotations: false,
      pngScale: settings.pngScale,
      transparent: settings.exportTransparent,
    };
    const outcome = kind === 'svg' ? await exportSvg(lastView, opts) : await exportPng(lastView, opts);
    if (outcome.ok) {
      toast('success', `Exported ${outcome.path ?? kind.toUpperCase()} (${outcome.method})`);
    } else if (outcome.method === 'modal' && kind === 'png') {
      if (outcome.blob) openExportModal('png', outcome.reason ?? 'Save the exported PNG.', '', { blob: outcome.blob, filename: `${(lastView.file ?? 'diagram').split('/').pop()?.replace(/\.d2$/, '') || 'diagram'}.svg.png` });
      else toast('error', `PNG export failed: ${outcome.reason ?? 'unknown reason'}`);
    } else if (outcome.method === 'modal') {
      // Only ever show text that itself passed the sanitiser (fail closed, never the raw serialisation).
      const text = sanitizedSvgText(lastView, false);
      if (text === null) toast('error', 'SVG export failed: the diagram was rejected by the SVG sanitiser, so it was not exported');
      else openExportModal('svg', outcome.reason ?? 'Choose where to save the export.', text);
    } else {
      toast('error', `Export failed: ${outcome.reason ?? 'unknown reason'}`);
    }
  };

  const scheduleSettingsRender = (): void => {
    if (settingsTimer !== undefined) clearTimeout(settingsTimer);
    settingsTimer = setTimeout(() => {
      settingsTimer = undefined;
      if (current) void renderCurrent('disk');
    }, 200);
  };

  const applyDirectory = (next: string | null): void => {
    if (directory !== undefined && directory !== next && current?.file !== undefined) {
      closeCurrent();
    }
    directory = next;
    void picker.refresh();
  };

  unsubs.push(host.onReady((ctx) => {
    const nextMode: 'light' | 'dark' = ctx.theme?.mode === 'dark' ? 'dark' : 'light';
    const modeChanged = appliedMode !== nextMode;
    mode = nextMode;
    try { applyHostReady(ctx, doc.documentElement); } catch (err) { announce(`Theme unavailable: ${messageOf(err)}`); }
    slots.root.dataset.surface = ctx.surface;
    slots.root.dataset.theme = mode;
    deps.bus.emit('theme:changed', { mode });
    applyDirectory(ctx.directory ?? null);
    if (deps.surface !== 'block') openEvent();
    if (modeChanged) {
      appliedMode = mode;
      if (lastView) {
        const seq = renderSeq;
        void deps.renderer.rerenderTheme(mode).then((outcome) => {
          if (outcome && seq === renderSeq) handleOutcome(outcome);
        });
      }
    }
  }));
  unsubs.push(host.onDirectory((next) => { applyDirectory(next); }));

  // Panel reads + clears pending-open on open + focus (+ ready + directory).
  if (deps.surface !== 'block') {
    const onFocus = (): void => { openEvent(); };
    const onVisibility = (): void => { if (doc.visibilityState !== 'hidden') openEvent(); };
    const win = doc.defaultView;
    win?.addEventListener('focus', onFocus);
    if (win) unsubs.push(() => { win.removeEventListener('focus', onFocus); });
    doc.addEventListener('visibilitychange', onVisibility);
    unsubs.push(() => { doc.removeEventListener('visibilitychange', onVisibility); });
    // Clicking "Open in panel" in a chat block (another iframe) does not focus this panel, so an already-open
    // panel gets no focus/visibility event. Poll extension storage while visible (it is not the service). The
    // service is only asked inside the bounded window armed by open/focus/visible: an idle open panel makes zero
    // service requests, so the service can idle-stop.
    const timing = deps.pendingOpenTiming ?? {};
    const pollMs = timing.pollMs ?? PENDING_OPEN_POLL_MS;
    const serviceEvery = timing.serviceEvery ?? PENDING_OPEN_SERVICE_EVERY;
    if (win?.setInterval) {
      let tick = 0;
      const timer = win.setInterval(() => {
        if (doc.visibilityState === 'hidden') return;
        tick++;
        const inWindow = Date.now() < pendingServiceUntil;
        void consumePendingOpen({ service: inWindow && tick % serviceEvery === 0 });
      }, pollMs);
      unsubs.push(() => { win.clearInterval(timer); });
    }
    openEvent();
  }

  // An accepted proposal wrote the .d2 file (ProposalService emits `source:changed` + `source:saved`):
  // pick the new source up so the editor, dirty state and render never show the stale text. Our own
  // saves are skipped, and our own render emissions (origin 'editor'/'proposal-preview', or a
  // `source` already current) never trigger a reload.
  unsubs.push(deps.bus.on('source:saved', (e) => {
    if (savingSelf || !current || e.diagramId !== current.diagramId) return;
    void reloadFromDisk();
  }));
  unsubs.push(deps.bus.on('source:changed', (e) => {
    if (savingSelf || !current || e.diagramId !== current.diagramId) return;
    if (e.origin === 'editor' || e.origin === 'proposal-preview') return;   // our own render / preview emissions
    if (e.source === current.source) return;                                // already current (incl. our own renderCurrent('disk'))
    void reloadFromDisk();
  }));

  // Agent sidecar writes: the service watcher (when it runs) tells us right away; polling is the fallback.
  unsubs.push(host.onServiceEvent((e) => {
    if (e.topic !== 'd2.sidecar-changed' || !current?.file) return;
    const data = e.data as { file?: unknown } | null;
    if (data && typeof data.file === 'string' && data.file !== current.file) return;
    const refresh = deps.store.refreshFile;
    if (refresh) {
      refresh.call(deps.store, current.file).catch((err: unknown) => announce(`Could not refresh annotations: ${messageOf(err)}`));
    }
  }));

  try { unsubs.push(deps.settings.subscribe(() => { scheduleSettingsRender(); })); } catch { /* optional */ }

  try {
    interaction = deps.createInteraction({
      host,
      store: deps.store,
      proposals: deps.proposals,
      bus: deps.bus,
      doc,
      surface: deps.surface,
      slots: { popoverHost: slots.popoverHost, inspector: slots.inspector, liveRegion: slots.liveRegion },
      getSettings,
      getEditorState: () => ({ dirty: current?.dirty === true }),
      focusSource: (range: SourceRange) => { setSourceOpen(true); editor.focusRange(range); },
      previewSource,
      agentToolsAvailable: () => true,
      onInspectorOpen: () => { setAnnotationsOpen(true); },
      onAnnotationCountChanged: (count) => { toolbar.setAnnotationCount(count); },
    } satisfies InteractionDeps);
  } catch (err) {
    announce(`Interaction layer unavailable: ${messageOf(err)}`);
  }

  void picker.refresh();
  updateToolbar();

  const handle: AppHandle = {
    open,
    openSource,
    destroy: (): void => {
      renderSeq++;
      if (settingsTimer !== undefined) clearTimeout(settingsTimer);
      storeUnsub?.();
      unwatchDisk();
      for (const unsub of unsubs) {
        try { unsub(); } catch { /* ignore */ }
      }
      unsubs.length = 0;
      try { interaction?.destroy(); } catch { /* optional */ }
      viewport.destroy();
      void deps.renderer.dispose();
      slots.root.remove();
    },
  };
  return handle;
}

/** Convenience for tests: a Diagnostic list rendered as plain text lines. */
export function diagnosticsText(diagnostics: Diagnostic[]): string {
  return diagnostics
    .map((d) => `${d.severity}${d.line !== undefined ? ` ${d.line}${d.column !== undefined ? `:${d.column}` : ''}` : ''}: ${d.message}`)
    .join('\n');
}
