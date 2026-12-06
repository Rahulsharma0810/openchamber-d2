// Task C (DESIGN.md §5.1 annotation model, §4.3 StateOps, §8.2, §10 Task C annotation-panel.ts).
// Annotation inspector panel. Note, status tag, colour, threads with replies; resolve; delete (user-only).
// Plain text only; never innerHTML. All ops go through AnnotationStore.mutate (shared applyOp); actor 'user'.

import type { AnnotationStore, DiagramRef, DiagramView } from '@shared/contracts';
import type { Annotation, AnnotationColor, Actor, StatusTag, Target } from '@shared/types';
import type { DiagramState } from '@shared/types';
import type { Highlight } from '@shared/types';
import { MAX_NOTE_CHARS } from '@shared/constants';
import { NAMED_COLORS, STATUS_TAGS } from '@shared/constants';
import { sanitizeAnnotationColor } from '@shared/merge';
import { newId, nowIso } from '@shared/ids';
import { el, clear, ariaText } from './a11y';
import { button, labeledTextarea, labeledSelect } from './popover';
import { renderThread } from './thread-view';
import { makeTarget } from './selection';
import { infoFor } from './selection';

export interface AnnotationPanelDeps {
  store: AnnotationStore;
  ref?: DiagramRef;
  actor?: Actor;
  doc?: Document;
  onChange?: () => void;
  onFocusElement?: (key: string) => void;
  selectedKey?: string | null;     // when set + not yet annotated, offer "add annotation"
  readonly?: boolean;
}

// ===========================================================================
// renderAnnotationPanel
// ===========================================================================

export function renderAnnotationPanel(
  host: HTMLElement,
  view: DiagramView,
  state: DiagramState,
  deps: AnnotationPanelDeps,
): void {
  const doc = deps.doc ?? host.ownerDocument ?? document;
  const actor = deps.actor ?? { kind: 'user' as const };
  const ref = deps.ref ?? { diagramId: view.diagramId, file: view.file };
  clear(host);

  host.classList.add('d2-inspector');
  if (!host.hasAttribute('aria-label')) host.setAttribute('aria-label', 'Annotations');
  if (!host.hasAttribute('role')) host.setAttribute('role', 'region');

  const title = el(doc, 'h2', 'd2-panel-title', 'Annotations');
  host.appendChild(title);

  const sub = el(doc, 'p', 'd2-panel-sub');
  sub.textContent = `${view.file ?? view.diagramId}${view.elements.size ? ` · ${view.elements.size} elements` : ''}`;
  host.appendChild(sub);

  const annotations = state.annotations.filter((a) => !a.deleted);
  const pendingProposals = state.proposals.filter((p) => p.status === 'pending').length;
  const activeHighlights = state.highlights.filter((h) => isActiveHighlight(h)).length;

  const summary = el(doc, 'p', 'd2-muted');
  summary.textContent =
    `${annotations.length} annotation${annotations.length === 1 ? '' : 's'}` +
    ` · ${activeHighlights} highlight${activeHighlights === 1 ? '' : 's'}` +
    (pendingProposals ? ` · ${pendingProposals} proposal${pendingProposals === 1 ? '' : 's'} pending` : '');
  host.appendChild(summary);

  // ---- add annotation for selected element ----
  if (!deps.readonly && deps.selectedKey != null) {
    const selectedKey = deps.selectedKey;
    const already = annotations.some((a) => a.target.path === selectedKey);
    if (!already) {
      const addBtn = button(doc, `Annotate ${truncate(selectedKey, 40)}`, { primary: true, ariaLabel: `Add annotation on ${selectedKey}` });
      addBtn.addEventListener('click', () => {
        const info = infoFor(view, selectedKey);
        if (!info) return;
        void addAnnotation(deps.store, ref, makeTarget(info), actor, {}, deps.onChange);
      });
      const row = el(doc, 'div', 'd2-row');
      row.appendChild(addBtn);
      host.appendChild(row);
    }
  }

  // ---- annotation list ----
  if (annotations.length === 0) {
    const empty = el(doc, 'p', 'd2-muted', 'No annotations yet.');
    host.appendChild(empty);
  } else {
    // annotations targeting elements first, then unplaced; stable order by createdAt
    const ordered = [...annotations].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const ann of ordered) {
      host.appendChild(renderAnnotationItem(doc, ann, deps, ref, actor, view));
    }
  }

  // ---- highlights list (agent + user) ----
  const highlights = state.highlights.filter((h) => isActiveHighlight(h));
  if (highlights.length > 0) {
    const hsec = el(doc, 'section', 'd2-panel-section');
    const htitle = el(doc, 'h3', 'd2-panel-title', 'Highlights');
    hsec.appendChild(htitle);
    const ul = el(doc, 'ul', 'd2-hl-list');
    for (const h of highlights) ul.appendChild(renderHighlightItem(doc, h, view, deps));
    hsec.appendChild(ul);
    host.appendChild(hsec);
  }
}

// ===========================================================================
// annotation item
// ===========================================================================

function renderAnnotationItem(
  doc: Document,
  ann: Annotation,
  deps: AnnotationPanelDeps,
  ref: DiagramRef,
  actor: Actor,
  view: DiagramView,
): HTMLElement {
  const item = el(doc, 'article', `d2-annotation${ann.orphaned ? ' d2-annotation--orphaned' : ''}${ann.resolved ? ' d2-annotation--resolved' : ''}`);
  item.setAttribute('aria-label', `Annotation on ${ann.target.kind ?? 'node'} ${ann.target.path}`);
  if (ann.color !== undefined) item.style.setProperty('--d2-ann-color', safeColor(ann.color));

  // header: target + status + orphaned
  const head = el(doc, 'header', 'd2-ann-head');
  const targetBtn = el(doc, 'button', 'd2-ann-target');
  targetBtn.setAttribute('type', 'button');
  targetBtn.textContent = `${ann.target.kind ?? 'node'} · ${ann.target.path}`;
  targetBtn.setAttribute('aria-label', `Focus ${ann.target.kind ?? 'node'} ${ann.target.path}`);
  targetBtn.addEventListener('click', () => deps.onFocusElement?.(ann.target.path));
  head.appendChild(targetBtn);

  if (ann.status !== undefined) {
    const badge = el(doc, 'span', `d2-status d2-status--${ann.status}`, ann.status);
    head.appendChild(badge);
  }
  if (ann.orphaned) head.appendChild(el(doc, 'span', 'd2-badge d2-badge--orphaned', 'orphaned'));
  if (ann.resolved) head.appendChild(el(doc, 'span', 'd2-badge d2-badge--resolved', 'resolved'));
  // colour swatch
  if (ann.color !== undefined) {
    const sw = el(doc, 'span', 'd2-color-dot');
    sw.style.setProperty('--d2-ann-color', safeColor(ann.color));
    sw.setAttribute('aria-label', `Colour ${ann.color}`);
    sw.setAttribute('role', 'img');
    head.appendChild(sw);
  }
  item.appendChild(head);

  if (!deps.readonly) item.appendChild(renderAnnotationEditor(doc, ann, deps, ref, actor));

  // note (read-only display is redundant when editor shown; keep a static copy for readonly mode)
  if (deps.readonly) {
    if (ann.note) { const n = el(doc, 'p', 'd2-unplaced-note'); n.textContent = ann.note; item.appendChild(n); }
  }

  // thread
  const threadHost = el(doc, 'div', 'd2-ann-thread');
  renderThread(threadHost, ann, {
    store: deps.store,
    ref,
    actor,
    doc,
    readonly: deps.readonly,
    onChange: deps.onChange,
  });
  item.appendChild(threadHost);

  return item;
}

// ===========================================================================
// annotation editor (note / status / colour / resolve / delete)
// ===========================================================================

function renderAnnotationEditor(doc: Document, ann: Annotation, deps: AnnotationPanelDeps, ref: DiagramRef, actor: Actor): HTMLElement {
  const wrap = el(doc, 'div', 'd2-ann-editor');

  // note
  const note = labeledTextarea(doc, {
    label: 'Note',
    id: `d2-note-${ann.id}`,
    value: ann.note ?? '',
    maxLength: MAX_NOTE_CHARS,
    rows: 2,
    placeholder: 'Add a note…',
  });
  wrap.appendChild(note.wrap);

  // status
  const status = labeledSelect(doc, {
    label: 'Status',
    id: `d2-status-${ann.id}`,
    value: ann.status ?? '',
    options: [{ value: '', label: 'No status' }, ...STATUS_TAGS.map((t) => ({ value: t, label: t }))],
  });
  wrap.appendChild(status.wrap);

  // colour
  const colour = renderColourPicker(doc, `d2-color-${ann.id}`, ann.color, (c) => {
    void updateAnnotation(deps.store, ref, ann.id, actor, { color: c }, deps.onChange);
  });
  wrap.appendChild(colour);

  // actions row
  const row = el(doc, 'div', 'd2-row');

  const saveBtn = button(doc, 'Save', { primary: true, ariaLabel: 'Save note and status' });
  saveBtn.addEventListener('click', () => {
    const noteVal = note.input.value.slice(0, MAX_NOTE_CHARS);
    const statusVal = status.select.value;
    const patch: Partial<Annotation> = {};
    if (noteVal === '') patch.note = undefined; else patch.note = noteVal;
    patch.status = statusVal === '' ? undefined : (statusVal as StatusTag);
    void updateAnnotation(deps.store, ref, ann.id, actor, patch, deps.onChange);
  });
  row.appendChild(saveBtn);

  const resolveBtn = button(doc, ann.resolved ? 'Reopen' : 'Resolve', { ariaLabel: ann.resolved ? 'Reopen annotation' : 'Resolve annotation' });
  resolveBtn.addEventListener('click', () => { void updateAnnotation(deps.store, ref, ann.id, actor, { resolved: !ann.resolved }, deps.onChange); });
  row.appendChild(resolveBtn);

  const delBtn = button(doc, 'Delete', { danger: true, ariaLabel: 'Delete annotation' });
  delBtn.addEventListener('click', () => { void deleteAnnotation(deps.store, ref, ann.id, actor, deps.onChange); });
  row.appendChild(delBtn);

  wrap.appendChild(row);
  return wrap;
}

// ===========================================================================
// colour picker (named palette + hex + clear); sanitised
// ===========================================================================

export function renderColourPicker(doc: Document, id: string, current: AnnotationColor | undefined, onPick: (c: AnnotationColor | undefined) => void): HTMLElement {
  const wrap = el(doc, 'fieldset', 'd2-color-picker');
  const legend = el(doc, 'legend', 'd2-label', 'Colour');
  wrap.appendChild(legend);

  const swatches = el(doc, 'div', 'd2-swatches');
  for (const name of NAMED_COLORS) {
    const b = el(doc, 'button', `d2-swatch d2-swatch--${name}`);
    b.setAttribute('type', 'button');
    b.setAttribute('aria-label', name);
    b.setAttribute('aria-pressed', current === name ? 'true' : 'false');
    b.setAttribute('data-color', name);
    const hex = NAMED_COLOR_HEX[name] ?? '#6b7280';
    b.style.setProperty('--d2-ann-color', hex);
    // Inline fallbacks so swatches are visible colours even if interaction.css isn't loaded.
    b.style.setProperty('background-color', hex);
    b.style.setProperty('background', hex);
    b.style.setProperty('width', '24px');
    b.style.setProperty('height', '24px');
    b.style.setProperty('min-width', '24px');
    b.style.setProperty('min-height', '24px');
    b.style.setProperty('padding', '0');
    b.style.setProperty('border', '2px solid transparent');
    b.style.setProperty('border-radius', '50%');
    b.style.setProperty('box-sizing', 'border-box');
    b.style.setProperty('appearance', 'none');
    b.addEventListener('click', () => onPick(name));
    swatches.appendChild(b);
  }
  wrap.appendChild(swatches);
  ensureSwatchStyles(doc);

  // hex
  const hexRow = el(doc, 'div', 'd2-row');
  const hexLabel = el(doc, 'label', 'd2-label', 'Hex');
  hexLabel.setAttribute('for', id);
  const hex = el(doc, 'input', 'd2-input d2-input--hex');
  hex.id = id;
  hex.type = 'text';
  hex.placeholder = '#rrggbb';
  hex.maxLength = 7;
  hex.setAttribute('aria-label', 'Hex colour');
  if (typeof current === 'string' && current.startsWith('#')) hex.value = current;
  const hexBtn = button(doc, 'Apply', { className: 'd2-btn--small', ariaLabel: 'Apply hex colour' });
  hexBtn.addEventListener('click', () => {
    const c = sanitizeAnnotationColor(hex.value.trim());
    if (c !== undefined) onPick(c);
  });
  hexRow.appendChild(hexLabel);
  hexRow.appendChild(hex);
  hexRow.appendChild(hexBtn);
  wrap.appendChild(hexRow);

  // clear
  const clearBtn = button(doc, 'Clear colour', { className: 'd2-btn--small d2-btn--ghost', ariaLabel: 'Clear colour' });
  clearBtn.addEventListener('click', () => onPick(undefined));
  wrap.appendChild(clearBtn);

  return wrap;
}

// ===========================================================================
// mutation helpers (shared with popover)
// ===========================================================================

let errorSink: ((message: string) => void) | null = null;
/** Route mutation failures (persist/sync errors) to the user: createInteraction wires toast + live region. */
export function configureMutationErrors(fn: ((message: string) => void) | null): void { errorSink = fn; }
function reportError(what: string, err: unknown): void {
  errorSink?.(`${what}: ${err instanceof Error ? err.message : 'unknown error'}`);
}

export async function addAnnotation(
  store: AnnotationStore,
  ref: DiagramRef,
  target: Target,
  actor: Actor,
  fields: { note?: string; status?: StatusTag; color?: AnnotationColor },
  onChange?: () => void,
): Promise<Annotation | null> {
  const now = nowIso();
  const ann: Annotation = {
    id: newId('a'),
    target,
    thread: [],
    resolved: false,
    createdBy: actor,
    createdAt: now,
    updatedBy: actor,
    updatedAt: now,
    rev: 1,
  };
  const note = typeof fields.note === 'string' ? fields.note.slice(0, MAX_NOTE_CHARS) : undefined;
  if (note !== undefined && note !== '') ann.note = note;
  if (fields.status !== undefined) ann.status = fields.status;
  const color = sanitizeAnnotationColor(fields.color);
  if (color !== undefined) ann.color = color;
  try {
    await store.mutate(ref, { op: 'annotation.upsert', annotation: ann });
    onChange?.();
    return ann;
  } catch (err) { reportError('Could not save the annotation', err); return null; }
}

export async function updateAnnotation(
  store: AnnotationStore,
  ref: DiagramRef,
  annotationId: string,
  actor: Actor,
  patch: Partial<Annotation>,
  onChange?: () => void,
): Promise<void> {
  const state = store.get(ref);
  const cur = state.annotations.find((a) => a.id === annotationId && !a.deleted);
  if (!cur) return;
  // sanitise fields we set
  const clean: Partial<Annotation> = {};
  if ('note' in patch) clean.note = patch.note === undefined ? undefined : String(patch.note).slice(0, MAX_NOTE_CHARS);
  if ('status' in patch) clean.status = patch.status === undefined ? undefined : (patch.status as StatusTag);
  if ('color' in patch) clean.color = patch.color === undefined ? undefined : sanitizeAnnotationColor(patch.color);
  if ('resolved' in patch) clean.resolved = patch.resolved === true;
  const next: Annotation = { ...cur, ...clean, updatedBy: actor, updatedAt: nowIso(), rev: cur.rev + 1 };
  try { await store.mutate(ref, { op: 'annotation.upsert', annotation: next }); onChange?.(); } catch (err) { reportError('Could not update the annotation', err); }
}

export async function deleteAnnotation(store: AnnotationStore, ref: DiagramRef, annotationId: string, actor: Actor, onChange?: () => void): Promise<void> {
  try { await store.mutate(ref, { op: 'annotation.delete', annotationId, at: nowIso(), by: actor }); onChange?.(); } catch (err) { reportError('Could not delete the annotation', err); }
}

// ===========================================================================
// highlights list item
// ===========================================================================

function renderHighlightItem(doc: Document, h: Highlight, view: DiagramView, deps: AnnotationPanelDeps): HTMLElement {
  const li = el(doc, 'li', `d2-hl-item d2-hl-item--${h.style}`);
  const style = el(doc, 'span', 'd2-hl-style', h.style);
  li.appendChild(style);
  const targets = el(doc, 'span', 'd2-hl-msg');
  const tPaths = h.targets.map((t) => t.path).join(', ');
  const label = (h.message ? h.message + ' — ' : '') + tPaths;
  targets.textContent = ariaText(label, 500);
  li.appendChild(targets);
  // dismiss
  const dismiss = button(doc, 'Dismiss', { className: 'd2-btn--small d2-btn--ghost', ariaLabel: `Dismiss highlight ${h.id}` });
  dismiss.addEventListener('click', () => {
    void deps.store.mutate(deps.ref ?? { diagramId: view.diagramId, file: view.file }, { op: 'highlight.dismiss', highlightId: h.id, at: nowIso() }).then(() => deps.onChange?.()).catch(() => undefined);
  });
  li.appendChild(dismiss);
  return li;
}

// ===========================================================================

function isActiveHighlight(h: Highlight): boolean {
  if (h.dismissedAt !== undefined && h.dismissedAt !== '') return false;
  if (h.expiresAt !== undefined && h.expiresAt !== '') {
    const t = new Date(h.expiresAt).getTime();
    if (!Number.isNaN(t) && t <= Date.now()) return false;
  }
  return true;
}

function safeColor(c: AnnotationColor): string {
  return sanitizeAnnotationColor(c) ?? 'gray';
}

/** Hex values matching interaction.css `.d2-swatch--*` rules. */
export const NAMED_COLOR_HEX: Record<string, string> = {
  red: '#dc2626',
  orange: '#ea580c',
  yellow: '#ca8a04',
  green: '#16a34a',
  blue: '#2563eb',
  purple: '#9333ea',
  pink: '#db2777',
  gray: '#6b7280',
};

const SWATCH_STYLE_ID = 'd2-swatch-styles';

/** Inject minimal swatch CSS once (CSP allows inline styles; works if interaction.css isn't served). */
function ensureSwatchStyles(doc: Document): void {
  try {
    if (doc.getElementById(SWATCH_STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = SWATCH_STYLE_ID;
    const perColor = Object.entries(NAMED_COLOR_HEX)
      .map(([name, hex]) => `.d2-swatch--${name}{background:${hex}!important;background-color:${hex}!important;}`)
      .join('\n');
    style.textContent = `
.d2-swatches{display:flex;flex-wrap:wrap;gap:6px;margin-top:4px;}
.d2-swatch{width:24px;height:24px;min-width:24px;min-height:24px;padding:0;border:2px solid transparent;border-radius:50%;cursor:pointer;background:transparent;box-sizing:border-box;appearance:none;}
.d2-swatch[aria-pressed="true"]{border-color:var(--d2-fg,#111827);}
${perColor}
`.trim();
    (doc.head ?? doc.documentElement).appendChild(style);
  } catch { /* ignore */ }
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}
