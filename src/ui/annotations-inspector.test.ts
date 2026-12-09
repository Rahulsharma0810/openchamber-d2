import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InteractionDeps, RenderOutcome, RenderRequest, Renderer } from '@shared/contracts';
import { createProposalService } from '../store/proposals';
import { createHarness, userActor } from '../store/test-support';
import { createApp, createBus } from './app';
import { ANNOTATION_OPEN_EVENT } from '../interaction/highlights';

const SVG_NS = 'http://www.w3.org/2000/svg';
const ANNOTATIONS_OPEN_KEY = 'openchamber-d2.annotations.open';

const okRenderer: Renderer = {
  async render(req: RenderRequest): Promise<RenderOutcome> {
    const svg = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
    const overlay = document.createElementNS(SVG_NS, 'g') as SVGGElement;
    svg.appendChild(overlay);
    return { ok: true, view: { diagramId: req.diagramId, source: req.source, sourceHash: 'x', svg, overlay, elements: new Map(), engine: 'wasm-blob', resolveTarget: () => undefined, elementAt: () => undefined, neighbours: () => ({ in: [], out: [] }), scrollIntoView: () => undefined, onViewChange: () => () => undefined }, warnings: [] };
  },
  async rerenderTheme() { return null; },
  current: () => null,
  engineState: () => ({ engine: null, tried: [], failures: [] }),
  async dispose() {},
};

function mount() {
  const h = createHarness();
  const root = document.createElement('div');
  document.body.appendChild(root);
  let interactionDeps: InteractionDeps | null = null;
  const proposals = createProposalService({ files: h.files, store: h.store, bus: h.bus, actor: userActor });
  const app = createApp({
    host: h.host, bus: createBus(), renderer: okRenderer, files: h.files, store: h.store, settings: h.settings, proposals,
    createInteraction: (deps: InteractionDeps) => { interactionDeps = deps; return { attach() {}, detach() {}, select() {}, selected: () => null, destroy() {} }; },
    surface: 'panel', doc: document, root,
  } as never);
  return { app, root, interaction: () => interactionDeps! };
}

beforeEach(() => { window.localStorage.clear(); document.body.replaceChildren(); });
afterEach(() => { document.body.replaceChildren(); });

describe('annotations inspector', () => {
  it('is collapsed by default; floating toggle has count badge; totals update; state remembered', () => {
    const { root, interaction } = mount();
    const inspector = root.querySelector('#d2-annotations-drawer') as HTMLElement;
    expect(inspector.hidden).toBe(true);

    const btn = root.querySelector('.d2-annotations-btn') as HTMLButtonElement;
    expect(btn.title).toContain('Annotations');
    expect(btn.getAttribute('aria-label')).toContain('Annotations');
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    const badge = btn.querySelector('.d2-count-badge') as HTMLElement;
    expect(badge.hidden).toBe(true);
    expect(badge.textContent).toBe('0');

    interaction().onAnnotationCountChanged?.(3);
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe('3');
    expect(btn.getAttribute('aria-label')).toContain('(3)');
    interaction().onAnnotationCountChanged?.(0);
    expect(badge.hidden).toBe(true);

    btn.click();
    expect(inspector.hidden).toBe(false);
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(window.localStorage.getItem(ANNOTATIONS_OPEN_KEY)).toBe('1');
    btn.click();
    expect(inspector.hidden).toBe(true);
    expect(window.localStorage.getItem(ANNOTATIONS_OPEN_KEY)).toBe('0');
  });

  it('restores remembered open state', () => {
    window.localStorage.setItem(ANNOTATIONS_OPEN_KEY, '1');
    const { root } = mount();
    expect((root.querySelector('#d2-annotations-drawer') as HTMLElement).hidden).toBe(false);
  });

  it('onInspectorOpen opens + persists; nothing else forces it open', () => {
    const { root, interaction } = mount();
    const inspector = root.querySelector('#d2-annotations-drawer') as HTMLElement;
    interaction().onAnnotationCountChanged?.(1);   // count alone must not open
    expect(inspector.hidden).toBe(true);
    interaction().onInspectorOpen?.();
    expect(inspector.hidden).toBe(false);
    expect(window.localStorage.getItem(ANNOTATIONS_OPEN_KEY)).toBe('1');
  });
});

describe('interaction triggers', () => {
  it('annotation marker event requests inspector open', async () => {
    const h = createHarness();
    let opened = 0;
    let count = -1;
    const svg = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
    const overlay = document.createElementNS(SVG_NS, 'g') as SVGGElement;
    svg.appendChild(overlay);
    document.body.appendChild(svg);
    const { createInteraction } = await import('../interaction');
    const interaction = createInteraction({
      host: h.host, store: h.store, proposals: createProposalService({ files: h.files, store: h.store, bus: h.bus, actor: userActor }), bus: h.bus, doc: document, surface: 'panel',
      slots: { popoverHost: document.createElement('div'), inspector: document.createElement('div'), liveRegion: document.createElement('div') },
      getSettings: () => h.settings.get(), getEditorState: () => ({ dirty: false }), focusSource: () => undefined, previewSource: () => undefined, agentToolsAvailable: () => true,
      onInspectorOpen: () => { opened++; }, onAnnotationCountChanged: (n) => { count = n; },
    });
    const view = { diagramId: 'x', source: '', sourceHash: 'x', svg, overlay, elements: new Map(), engine: 'wasm-blob', resolveTarget: () => undefined, elementAt: () => undefined, neighbours: () => ({ in: [], out: [] }), scrollIntoView: () => undefined, onViewChange: () => () => undefined } as never;
    interaction.attach(view, { diagramId: 'x' });
    svg.dispatchEvent(new CustomEvent(ANNOTATION_OPEN_EVENT, { bubbles: true, detail: { key: 'a' } }));
    expect(opened).toBe(1);
    expect(typeof count).toBe('number');
    interaction.destroy();
  });
});
