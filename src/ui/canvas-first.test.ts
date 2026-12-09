import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RenderOutcome, RenderRequest, Renderer } from '@shared/contracts';
import { createProposalService } from '../store/proposals';
import { createHarness, userActor } from '../store/test-support';
import { createApp } from './app';
import { createBus } from './app';

const SVG_NS = 'http://www.w3.org/2000/svg';

function okRenderer(): Renderer {
  return {
    async render(req: RenderRequest): Promise<RenderOutcome> {
      const svg = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
      svg.setAttribute('viewBox', '0 0 10 10');
      const overlay = document.createElementNS(SVG_NS, 'g') as SVGGElement;
      svg.appendChild(overlay);
      return {
        ok: true,
        view: {
          diagramId: req.diagramId,
          source: req.source,
          sourceHash: 'sha256:' + '0'.repeat(64),
          svg,
          overlay,
          elements: new Map(),
          engine: 'wasm-blob',
          resolveTarget: () => undefined,
          elementAt: () => undefined,
          scrollIntoView: () => undefined,
          neighbours: () => ({ in: [], out: [] }),
          onViewChange: () => () => undefined,
        },
        warnings: [],
      };
    },
    async rerenderTheme() { return null; },
    current: () => null,
    engineState: () => ({ engine: null, tried: [], failures: [] }),
    async dispose() {},
  };
}

function failingRenderer(message: string): Renderer {
  return {
    async render(): Promise<RenderOutcome> {
      return { ok: false, diagnostics: [{ severity: 'error', message, line: 2 }], lastGood: null };
    },
    async rerenderTheme() { return null; },
    current: () => null,
    engineState: () => ({ engine: null, tried: [], failures: [] }),
    async dispose() {},
  };
}

function mount(renderer: Renderer, surface: 'panel' | 'block' = 'panel') {
  const h = createHarness();
  const root = document.createElement('div');
  document.body.appendChild(root);
  const proposals = createProposalService({ files: h.files, store: h.store, bus: h.bus, actor: userActor });
  const app = createApp({
    host: h.host,
    bus: createBus(),
    renderer,
    files: h.files,
    store: h.store,
    settings: h.settings,
    proposals,
    createInteraction: () => ({ attach() {}, detach() {}, select() {}, selected: () => null, destroy() {} }),
    surface,
    doc: document,
    root,
  } as never);
  return { app, root };
}

function pressCtrlDot(target: EventTarget = document): void {
  const ev = new KeyboardEvent('keydown', { key: '.', ctrlKey: true, bubbles: true, cancelable: true });
  target.dispatchEvent(ev);
}

describe('canvas-first layout', () => {
  beforeEach(() => { window.localStorage.clear(); document.body.replaceChildren(); });
  afterEach(() => { document.body.replaceChildren(); });

  it('full-bleed canvas; no sidebar; floating toolbar + zoom; source hidden by default', () => {
    const { root } = mount(okRenderer());
    expect(root.querySelector('.d2-render-wrap')).not.toBeNull();
    expect(root.querySelector('.d2-sidebar')).toBeNull();
    expect(root.querySelector('.d2-canvas-first')).not.toBeNull();
    const source = root.querySelector('#d2-source-drawer') as HTMLElement;
    expect(source.hidden).toBe(true);

    const buttons = [...root.querySelectorAll('.d2-toolbar button')] as HTMLButtonElement[];
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) {
      expect(b.title.length).toBeGreaterThan(0);
      expect(b.getAttribute('aria-label')?.length).toBeGreaterThan(0);
    }
  });

  it('file actions + settings live in an overflow menu; engine badge removed from view', () => {
    const { root } = mount(okRenderer());
    expect(root.querySelector('.d2-engine-badge')).toBeNull();
    const menuBtn = root.querySelector('.d2-menu-btn') as HTMLButtonElement;
    menuBtn.click();
    const menu = root.querySelector('.d2-menu-slot') as HTMLElement;
    expect(menu.hidden).toBe(false);
    const labels = [...menu.querySelectorAll('.d2-menu-item')].map((b) => b.textContent ?? '');
    for (const wanted of ['Open', 'Paste', 'Save', 'SVG', 'PNG', 'Settings']) {
      expect(labels.some((l) => l.includes(wanted))).toBe(true);
    }
  });

  it('zoom controls (− % + Fit) float; label + title + aria-label', () => {
    const { root } = mount(okRenderer());
    const zoom = root.querySelector('.d2-zoom') as HTMLElement;
    const text = zoom.textContent ?? '';
    expect(text).toContain('−');
    expect(text).toContain('+');
    expect(text).toContain('Fit');
    expect(text).toContain('%');
    for (const b of zoom.querySelectorAll('button')) {
      expect(b.title.length).toBeGreaterThan(0);
      expect(b.getAttribute('aria-label')?.length).toBeGreaterThan(0);
    }
  });

  it('Ctrl+. toggles the source drawer; open/closed remembered', () => {
    const { root } = mount(okRenderer());
    const source = root.querySelector('#d2-source-drawer') as HTMLElement;
    pressCtrlDot(document);
    expect(source.hidden).toBe(false);
    expect(window.localStorage.getItem('openchamber-d2.source.open')).toBe('1');
    pressCtrlDot(document);
    expect(source.hidden).toBe(true);
    expect(window.localStorage.getItem('openchamber-d2.source.open')).toBe('0');
  });

  it('source drawer open/closed + size restored per user', () => {
    window.localStorage.setItem('openchamber-d2.source.open', '1');
    window.localStorage.setItem('openchamber-d2.source.size', '480');
    const { root } = mount(okRenderer());
    const source = root.querySelector('#d2-source-drawer') as HTMLElement;
    expect(source.hidden).toBe(false);
    expect(source.style.getPropertyValue('--d2-source-size')).toBe('480px');
    expect((root.querySelector('.d2-source-resize') as HTMLElement).getAttribute('role')).toBe('separator');
    expect(root.querySelector('.d2-source-close')).not.toBeNull();
  });

  it('source toggle button in toolbar; title + aria-label + aria-pressed', () => {
    const { root } = mount(okRenderer());
    const btn = root.querySelector('.d2-source-btn') as HTMLButtonElement;
    expect(btn.title).toContain('Ctrl+.');
    expect(btn.getAttribute('aria-label')).toContain('Ctrl+.');
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    btn.click();
    expect(btn.getAttribute('aria-pressed')).toBe('true');
  });

  it('render error auto-opens source drawer; error stays readable', async () => {
    const { app, root } = mount(failingRenderer('Parse error: unexpected end of input on line 2'));
    const source = root.querySelector('#d2-source-drawer') as HTMLElement;
    expect(source.hidden).toBe(true);
    await app.openSource('a ->');
    expect(source.hidden).toBe(false);
    const err = root.querySelector('.d2-errors') as HTMLElement;
    expect(err).not.toBeNull();
    expect(err.textContent).toContain('Parse error');
    expect(err.textContent).toContain('unexpected end of input');
    // source preserved for fixing
    expect((root.querySelector('.d2-source') as HTMLTextAreaElement).value).toBe('a ->');
  });

  it('block surface does not open the source drawer', async () => {
    const { app, root } = mount(failingRenderer('nope'), 'block');
    await app.openSource('a ->');
    const source = root.querySelector('#d2-source-drawer') as HTMLElement;
    expect(source.hidden).toBe(true);
  });
});
