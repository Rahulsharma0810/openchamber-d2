// Task C (DESIGN.md §3.1 interaction module, §4.3 StateOps, §8.2, §10 Task C) — public surface.
// createInteraction(deps): InteractionController. 
//
// Wires: click + keyboard selection of nodes/edges/containers; actions popover (Ask about this + Annotate);
// annotation inspector; overlays/badges for annotations + agent highlights; proposal diff view to accept/reject;
// live region announcements; NOTHING uses innerHTML.
//
// Store mutations go through AnnotationStore.mutate (shared applyOp, actor 'user'). Proposal accept/reject goes
// through ProposalService. Ask goes through host.compose/host.prompt (DESIGN §4.2) or host.answerBlock (block).

import type {
  InteractionController,
  InteractionDeps,
  DiagramRef,
  DiagramView,
  SourceRange,
  AnnotationStore,
} from '@shared/contracts';
import type { DiagramState } from '@shared/types';
import type { AppBus } from '@shared/protocol';
import type { Actor } from '@shared/types';
import { nowIso } from '@shared/ids';
import { Selection } from './selection';
import { createPopover, type Popover, button } from './popover';
import { el, clear, announce, ensureLiveRegion, ariaText } from './a11y';
import { configureAskEnv } from './ask';
import { askAboutElement } from './ask';
import { addAnnotation, updateAnnotation, configureMutationErrors } from './annotation-panel';
import { renderAnnotationPanel } from './annotation-panel';
import { renderThread } from './thread-view';
import { renderProposal } from './proposal-view';
import { configureProposalPreview, applyProposalPreview } from './proposal-view';
import { applyHighlights, clearHighlights, applyAnnotationBadges, clearAnnotationBadges, HIGHLIGHT_DISMISS_EVENT, ANNOTATION_OPEN_EVENT } from './highlights';
import { makeTarget, infoFor } from './selection';
import { STATUS_TAGS, NAMED_COLORS } from '@shared/constants';
import { sanitizeAnnotationColor } from '@shared/merge';
import type { Annotation, AnnotationColor, StatusTag } from '@shared/types';

export function createInteraction(deps: InteractionDeps): InteractionController {
  const doc = deps.doc;
  const bus: AppBus = deps.bus;
  const actor: Actor = { kind: 'user' };
  const refHolder: { current: DiagramRef | null } = { current: null };
  const selection = new Selection(doc, {
    onSelect: (key, info) => { announce(deps.slots.liveRegion, key ? `${info?.kind ?? 'element'} ${info?.label ?? key} selected` : 'Selection cleared'); renderInspector(); },
    onOpen: (info) => openActionsPopover(info.key),
    onClose: () => closePopover(),
    onKey: (action, info) => onSelectionKey(action, info?.key ?? null),
  }, bus);

  let view: DiagramView | null = null;
  let popover: Popover | null = null;
  let unsubStore: (() => void) | null = null;
  let unsubView: (() => void) | null = null;
  let unsubBusState: (() => void) | null = null;
  let unsubBusAgent: (() => void) | null = null;

  // ---- ambient env for standalone ask + proposal preview ----
  configureAskEnv({
    host: deps.host,
    surface: deps.surface,
    store: deps.store,
    getSettings: deps.getSettings,
    agentToolsAvailable: deps.agentToolsAvailable,
  });
  configureProposalPreview(deps.previewSource);

  // live region
  ensureLiveRegion(deps.slots.liveRegion);

  // Persist/sync failures must reach the user, not vanish: toast + live region.
  const reportFailure = (message: string): void => {
    announce(deps.slots.liveRegion, message);
    try { deps.host.toast({ kind: 'error', message }); } catch { /* toast is best-effort */ }
  };
  const errText = (err: unknown): string => (err instanceof Error ? err.message : 'unknown error');
  configureMutationErrors(reportFailure);

  // ---- bus wiring ----
  unsubBusState = bus.on('state:changed', () => { renderOverlays(); renderInspector(); });
  unsubBusAgent = bus.on('agent:attention', (e) => {
    announce(deps.slots.liveRegion, `Agent attention: ${e.pendingProposals} pending proposal${e.pendingProposals === 1 ? '' : 's'}, ${e.newHighlights} new highlight${e.newHighlights === 1 ? '' : 's'}, ${e.newMessages} new message${e.newMessages === 1 ? '' : 's'}`);
  });

  // ---- overlay dismiss / annotation open events from SVG ----
  const onHighlightDismiss = (ev: Event): void => {
    const key = (ev as CustomEvent<{ highlightId: string }>).detail?.highlightId;
    if (key && refHolder.current) void deps.store.mutate(refHolder.current, { op: 'highlight.dismiss', highlightId: key, at: nowIso() }).catch((err: unknown) => reportFailure(`Could not dismiss the highlight: ${errText(err)}`));
  };
  const onAnnotationOpen = (ev: Event): void => {
    const key = (ev as CustomEvent<{ key: string }>).detail?.key;
    if (key) {
      deps.onInspectorOpen?.();
      selection.select(key, { focus: true });
      openActionsPopover(key, 'annotate');
    }
  };

  // ===========================================================================
  // controller
  // ===========================================================================

  function attach(v: DiagramView, ref: DiagramRef): void {
    detach();
    view = v;
    refHolder.current = ref;
    selection.attach(v);
    v.svg.addEventListener(HIGHLIGHT_DISMISS_EVENT, onHighlightDismiss as EventListener);
    v.svg.addEventListener(ANNOTATION_OPEN_EVENT, onAnnotationOpen as EventListener);
    void deps.store.load(ref).then(() => { renderOverlays(); renderInspector(); }).catch((err: unknown) => { reportFailure(`Could not load annotations: ${errText(err)}`); renderOverlays(); renderInspector(); });
    unsubStore = deps.store.subscribe(ref, () => { renderOverlays(); renderInspector(); });
    unsubView = v.onViewChange(() => { renderOverlays(); });
    announce(deps.slots.liveRegion, `Diagram rendered${ref.file ? ' ' + ariaText(ref.file, 200) : ''}. ${v.elements.size} elements.`);
    renderOverlays();
    renderInspector();
  }

  function detach(): void {
    if (unsubStore) { try { unsubStore(); } catch { /* ignore */ } }
    if (unsubView) { try { unsubView(); } catch { /* ignore */ } }
    unsubStore = null; unsubView = null;
    if (view) {
      view.svg.removeEventListener(HIGHLIGHT_DISMISS_EVENT, onHighlightDismiss as EventListener);
      view.svg.removeEventListener(ANNOTATION_OPEN_EVENT, onAnnotationOpen as EventListener);
      try { clearHighlights(view); clearAnnotationBadges(view); } catch { /* ignore */ }
    }
    closePopover();
    selection.detach();
    view = null;
    refHolder.current = null;
    try { deps.onAnnotationCountChanged?.(0); } catch { /* ignore */ }
  }

  function select(key: string | null): void { selection.select(key, { focus: true }); }

  function destroy(): void {
    detach();
    if (unsubBusState) { try { unsubBusState(); } catch { /* ignore */ } }
    if (unsubBusAgent) { try { unsubBusAgent(); } catch { /* ignore */ } }
    unsubBusState = null; unsubBusAgent = null;
    configureAskEnv(null);
    configureProposalPreview(null);
    configureMutationErrors(null);
    clear(deps.slots.popoverHost);
    clear(deps.slots.inspector);
  }

  // ===========================================================================
  // overlays + inspector
  // ===========================================================================

  function renderOverlays(): void {
    if (!view || !refHolder.current) return;
    let state;
    try { state = deps.store.get(refHolder.current); } catch { return; }
    const annotations = state.annotations.filter((a) => !a.deleted);
    applyAnnotationBadges(view, annotations);
    applyHighlights(view, state.highlights);
    // pending proposals indicator on svg
    view.svg.setAttribute('data-d2-pending-proposals', String(state.proposals.filter((p) => p.status === 'pending').length));
    // re-apply selection marks after overlay rebuild
    selection.reapply();
  }

  function renderInspector(): void {
    if (!view || !refHolder.current) return;
    let state;
    try { state = deps.store.get(refHolder.current); } catch { return; }
    renderAnnotationPanel(deps.slots.inspector, view, state, {
      store: deps.store,
      ref: refHolder.current,
      actor,
      doc,
      selectedKey: selection.selected(),
      onFocusElement: (key) => { selection.select(key, { focus: true }); },
      onChange: () => { renderOverlays(); renderInspector(); },
    });
    const annotationCount = state.annotations.filter((a) => !a.deleted).length;
    try { deps.onAnnotationCountChanged?.(annotationCount); } catch { /* host chrome is optional */ }
    renderPendingProposals(state);
  }

  function renderPendingProposals(state: DiagramState): void {
    if (!view || !refHolder.current) return;
    // proposals are rendered into inspector as a section appended after panel rebuild
    const host = deps.slots.inspector;
    const pending = state.proposals.filter((p) => p.status === 'pending');
    if (pending.length === 0) return;
    const sec = el(doc, 'section', 'd2-panel-section d2-proposals');
    sec.setAttribute('aria-label', 'Proposed edits');
    const t = el(doc, 'h3', 'd2-panel-title', `Proposed edits (${pending.length})`);
    sec.appendChild(t);
    for (const p of pending) {
      const ph = el(doc, 'div');
      renderProposal(ph, p, {
        proposals: deps.proposals,
        ref: refHolder.current,
        doc,
        view,
        previewSource: deps.previewSource,
        onChange: () => { renderOverlays(); renderInspector(); },
      });
      sec.appendChild(ph);
    }
    host.appendChild(sec);
  }

  // ===========================================================================
  // actions popover
  // ===========================================================================

  function openActionsPopover(key: string, focusSection?: 'ask' | 'annotate'): void {
    if (!view || !refHolder.current) return;
    const info = infoFor(view, key);
    if (!info) return;
    closePopover();

    const pop = createPopover({
      host: deps.slots.popoverHost,
      doc,
      label: `Actions for ${info.kind} ${ariaText(info.label || info.key, 120)}`,
      returnFocus: info.element,
      anchor: info.element,
      onClose: () => { popover = null; },
    });
    popover = pop;
    const body = pop.body;
    clear(body);

    // summary
    const summary = el(doc, 'p', 'd2-muted');
    summary.textContent = `${info.kind} · ${info.label || info.key} · ${key}`;
    body.appendChild(summary);

    // ---- menu: Ask about this / Annotate / Edit source ----
    const menu = el(doc, 'div', 'd2-pop-menu');

    const askBtn = button(doc, 'Ask about this', { className: 'd2-pop-ask', ariaLabel: 'Ask about this element' });
    const annotateBtn = button(doc, 'Annotate', { className: 'd2-pop-annotate', ariaLabel: 'Annotate this element' });
    const editBtn = button(doc, 'Edit source', { className: 'd2-pop-edit', ariaLabel: 'Edit D2 source for this element' });

    menu.appendChild(askBtn);
    menu.appendChild(annotateBtn);
    if (info.sourceRange) menu.appendChild(editBtn);
    body.appendChild(menu);

    // sections
    const askSection = el(doc, 'section', 'd2-pop-section d2-pop-section--ask');
    askSection.hidden = true;
    const annotateSection = el(doc, 'section', 'd2-pop-section d2-pop-section--annotate');
    annotateSection.hidden = true;
    body.appendChild(askSection);
    body.appendChild(annotateSection);

    askBtn.addEventListener('click', () => { annotateSection.hidden = true; askSection.hidden = !askSection.hidden; if (!askSection.hidden) buildAskSection(askSection, key, pop); });
    annotateBtn.addEventListener('click', () => {
      askSection.hidden = true;
      annotateSection.hidden = !annotateSection.hidden;
      if (!annotateSection.hidden) { deps.onInspectorOpen?.(); buildAnnotateSection(annotateSection, key, pop); }
    });
    editBtn.addEventListener('click', () => { if (info.sourceRange) deps.focusSource(info.sourceRange); pop.close('edit-source'); });

    // keyboard shortcut keys (A ask / N annotate) trigger same sections
    if (focusSection === 'ask') { askSection.hidden = false; buildAskSection(askSection, key, pop); }
    if (focusSection === 'annotate') { deps.onInspectorOpen?.(); annotateSection.hidden = false; buildAnnotateSection(annotateSection, key, pop); }

    pop.focusFirst();
  }

  function buildAskSection(section: HTMLElement, key: string, pop: Popover): void {
    if (section.dataset.built === '1') return;
    section.dataset.built = '1';
    clear(section);
    const q = el(doc, 'textarea', 'd2-input');
    q.rows = 3; q.maxLength = 4000; q.placeholder = 'What would you like to know?';
    q.setAttribute('aria-label', 'Question about this element');
    const label = el(doc, 'label', 'd2-label', 'Ask about this');
    label.setAttribute('for', `d2-pop-ask-${safeId(key)}`);
    q.id = `d2-pop-ask-${safeId(key)}`;
    section.appendChild(label); section.appendChild(q);

    const sendLabel = el(doc, 'label', 'd2-label', 'Send mode');
    const modeSel = el(doc, 'select', 'd2-input');
    modeSel.setAttribute('aria-label', 'Send mode');
    for (const [v, l] of [['compose', 'Add to composer'], ['send', 'Send to session']] as const) {
      const o = el(doc, 'option'); o.value = v; o.textContent = l; if (v === deps.getSettings().askMode) o.selected = true; modeSel.appendChild(o);
    }
    section.appendChild(sendLabel); section.appendChild(modeSel);

    const row = el(doc, 'div', 'd2-row');
    const askBtn = button(doc, 'Ask', { primary: true, ariaLabel: 'Ask about this element' });
    row.appendChild(askBtn); section.appendChild(row);
    const status = el(doc, 'p', 'd2-muted'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); section.appendChild(status);

    askBtn.addEventListener('click', () => {
      void (async () => {
        if (!view) return;
        askBtn.disabled = true; status.textContent = 'Working…';
        const outcome = await askAboutElement(view, key, q.value.trim() || 'Explain this element and how it fits in the diagram.', { mode: modeSel.value === 'send' ? 'send' : 'compose' });
        askBtn.disabled = false;
        if (outcome.ok) { status.textContent = outcome.delivered === 'session' ? 'Sent to session.' : outcome.delivered === 'block' ? 'Answered.' : 'Added to composer.'; pop.close('asked'); }
        else status.textContent = `Could not ask: ${outcome.reason}`;
      })();
    });
  }

  function buildAnnotateSection(section: HTMLElement, key: string, pop: Popover): void {
    if (!view || !refHolder.current) return;
    const ref = refHolder.current;
    clear(section);
    const info = infoFor(view, key);
    if (!info) return;

    // find existing annotation on this target
    let state; try { state = deps.store.get(ref); } catch { state = null; }
    const existing = state?.annotations.find((a: Annotation) => !a.deleted && a.target.path === key) ?? null;

    if (existing) {
      // edit existing
      const noteLabel = el(doc, 'label', 'd2-label', 'Note'); noteLabel.setAttribute('for', `d2-pop-note-${safeId(key)}`);
      const note = el(doc, 'textarea', 'd2-input'); note.id = `d2-pop-note-${safeId(key)}`; note.rows = 2; note.maxLength = 2000; note.value = existing.note ?? '';
      section.appendChild(noteLabel); section.appendChild(note);

      const statusSel = makeStatusSelect(doc, existing.status);
      section.appendChild(statusSel.wrap);
      const colorSel = makeColourSelect(doc, existing.color);
      section.appendChild(colorSel);

      const row = el(doc, 'div', 'd2-row');
      const saveBtn = button(doc, 'Save', { primary: true, ariaLabel: 'Save annotation' });
      saveBtn.addEventListener('click', () => {
        void updateAnnotation(deps.store, ref, existing.id, actor, {
          note: note.value === '' ? undefined : note.value.slice(0, 2000),
          status: statusSel.select.value === '' ? undefined : (statusSel.select.value as StatusTag),
          color: colorSel.read(),
        }, () => { renderOverlays(); renderInspector(); });
      });
      row.appendChild(saveBtn);
      section.appendChild(row);

      // thread with replies
      const threadHost = el(doc, 'div', 'd2-ann-thread');
      renderThread(threadHost, existing, { store: deps.store, ref, actor, doc, onChange: () => { renderOverlays(); renderInspector(); rebuildThread(threadHost, key); } });
      section.appendChild(threadHost);
    } else {
      // create
      const noteLabel = el(doc, 'label', 'd2-label', 'Note'); noteLabel.setAttribute('for', `d2-pop-note-${safeId(key)}`);
      const note = el(doc, 'textarea', 'd2-input'); note.id = `d2-pop-note-${safeId(key)}`; note.rows = 2; note.maxLength = 2000; note.placeholder = 'Add a note…';
      section.appendChild(noteLabel); section.appendChild(note);

      const statusSel = makeStatusSelect(doc, undefined);
      section.appendChild(statusSel.wrap);
      const colorSel = makeColourSelect(doc, undefined);
      section.appendChild(colorSel);

      const row = el(doc, 'div', 'd2-row');
      const addBtn = button(doc, 'Add annotation', { primary: true, ariaLabel: 'Add annotation on this element' });
      addBtn.addEventListener('click', () => {
        void addAnnotation(deps.store, ref, makeTarget(info), actor, {
          note: note.value === '' ? undefined : note.value.slice(0, 2000),
          status: statusSel.select.value === '' ? undefined : (statusSel.select.value as StatusTag),
          color: colorSel.read(),
        }, () => { renderOverlays(); renderInspector(); pop.close('annotated'); });
      });
      row.appendChild(addBtn);
      section.appendChild(row);
    }
  }

  function rebuildThread(threadHost: HTMLElement, key: string): void {
    if (!view || !refHolder.current) return;
    let state; try { state = deps.store.get(refHolder.current); } catch { return; }
    const existing = state.annotations.find((a) => !a.deleted && a.target.path === key);
    if (existing) renderThread(threadHost, existing, { store: deps.store, ref: refHolder.current, actor, doc, onChange: () => rebuildThread(threadHost, key) });
  }

  function closePopover(): void { if (popover) { try { popover.close('closed'); } catch { /* ignore */ } } popover = null; }

  // ---- keyboard actions routed from Selection ----

  function onSelectionKey(action: string, key: string | null): void {
    if (!view) return;
    const info = infoFor(view, key);
    switch (action) {
      case 'ask':
        if (key) { selection.select(key); openActionsPopover(key, 'ask'); }
        break;
      case 'annotate':
        if (key) { selection.select(key); openActionsPopover(key, 'annotate'); }
        break;
      case 'reply':
        if (key) { selection.select(key); openActionsPopover(key, 'annotate'); }
        break;
      case 'colour':
        if (key) { selection.select(key); openActionsPopover(key, 'annotate'); }
        break;
      case 'status':
        if (key) { selection.select(key); openActionsPopover(key, 'annotate'); }
        break;
      case 'resolve':
        if (key && refHolder.current) {
          const ref = refHolder.current;
          let state; try { state = deps.store.get(ref); } catch { state = null; }
          const ann = state?.annotations.find((a) => !a.deleted && a.target.path === key);
          if (ann) void updateAnnotation(deps.store, ref, ann.id, actor, { resolved: !ann.resolved }, () => { renderOverlays(); renderInspector(); announce(deps.slots.liveRegion, ann.resolved ? 'Reopened' : 'Resolved'); });
        }
        break;
      case 'edit-source':
        if (info?.sourceRange) deps.focusSource(info.sourceRange);
        break;
      default: break;
    }
  }

  return {
    attach,
    detach,
    select,
    selected: () => selection.selected(),
    destroy,
  };
}

// ===========================================================================
// small DOM helpers for popover sections
// ===========================================================================

function safeId(s: string): string { return s.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60); }

function makeStatusSelect(doc: Document, current: StatusTag | undefined): { wrap: HTMLElement; select: HTMLSelectElement } {
  const wrap = el(doc, 'div', 'd2-field');
  const label = el(doc, 'label', 'd2-label', 'Status');
  const select = el(doc, 'select', 'd2-input');
  label.setAttribute('for', `d2-pop-status-${Math.random().toString(36).slice(2, 8)}`);
  select.id = label.getAttribute('for') ?? '';
  const none = el(doc, 'option'); none.value = ''; none.textContent = 'No status'; if (current === undefined) none.selected = true; select.appendChild(none);
  for (const t of STATUS_TAGS) { const o = el(doc, 'option'); o.value = t; o.textContent = t; if (current === t) o.selected = true; select.appendChild(o); }
  wrap.appendChild(label); wrap.appendChild(select);
  return { wrap, select };
}

function makeColourSelect(doc: Document, current: AnnotationColor | undefined): { read(): AnnotationColor | undefined; } & HTMLElement {
  const fieldset = el(doc, 'fieldset', 'd2-color-picker');
  const legend = el(doc, 'legend', 'd2-label', 'Colour'); fieldset.appendChild(legend);
  const swatches = el(doc, 'div', 'd2-swatches');
  let value: AnnotationColor | undefined = current;
  const setPressed = (sel: AnnotationColor | undefined): void => {
    for (const b of Array.from(swatches.children)) b.setAttribute('aria-pressed', b.getAttribute('data-color') === sel ? 'true' : 'false');
  };
  for (const name of NAMED_COLORS) {
    const b = el(doc, 'button', `d2-swatch d2-swatch--${name}`); b.setAttribute('type', 'button'); b.setAttribute('aria-label', name); b.setAttribute('data-color', name); b.style.setProperty('--d2-ann-color', name);
    b.addEventListener('click', () => { value = name; setPressed(name); });
    swatches.appendChild(b);
  }
  fieldset.appendChild(swatches);
  // hex
  const hexRow = el(doc, 'div', 'd2-row');
  const hexLabel = el(doc, 'label', 'd2-label', 'Hex'); const hex = el(doc, 'input', 'd2-input d2-input--hex'); hex.type = 'text'; hex.maxLength = 7; hex.placeholder = '#rrggbb';
  hexLabel.setAttribute('for', `d2-pop-hex-${Math.random().toString(36).slice(2, 8)}`); hex.id = hexLabel.getAttribute('for') ?? '';
  if (typeof current === 'string' && current.startsWith('#')) hex.value = current;
  const apply = el(doc, 'button', 'd2-btn d2-btn--small', 'Apply'); apply.setAttribute('type', 'button'); apply.setAttribute('aria-label', 'Apply hex colour');
  apply.addEventListener('click', () => { const c = sanitizeAnnotationColor(hex.value.trim()); if (c !== undefined) { value = c; } });
  hexRow.appendChild(hexLabel); hexRow.appendChild(hex); hexRow.appendChild(apply); fieldset.appendChild(hexRow);
  const clearBtn = el(doc, 'button', 'd2-btn d2-btn--small d2-btn--ghost', 'Clear colour'); clearBtn.setAttribute('type', 'button');
  clearBtn.addEventListener('click', () => { value = undefined; setPressed(undefined); });
  fieldset.appendChild(clearBtn);
  setPressed(value);
  const out = fieldset as unknown as { read(): AnnotationColor | undefined } & HTMLElement;
  out.read = () => value;
  return out;
}

// ---------------------------------------------------------------------------
// Re-exported contract types (single source: src/shared).
// ---------------------------------------------------------------------------

export type {
  DiagramRef,
  DiagramView,
  ElementInfo,
  InteractionController,
  InteractionDeps,
  Settings,
  SourceRange,
  SurfaceKind,
  Unsub,
} from '@shared/contracts';
export type { AnnotateInput, AppBus, AppEvents, AskContext, AskOutcome, StateOp } from '@shared/protocol';
export type { Annotation, AnnotationColor, ProposedEdit, StatusTag, Target, ThreadMessage } from '@shared/types';

// Re-export task-C building blocks.
export { buildAskPrompt } from './prompt';
export { askAboutElement, openAskPopover, askFromKeyboard, type AskOptions, configureAskEnv } from './ask';
export { applyHighlights, clearHighlights, applyAnnotationBadges, clearAnnotationBadges } from './highlights';
export { applyProposalPreview } from './proposal-view';
export { renderAnnotationPanel, type AnnotationPanelDeps } from './annotation-panel';
export { renderThread, type ThreadViewDeps } from './thread-view';
export { renderProposal, type ProposalViewDeps } from './proposal-view';

