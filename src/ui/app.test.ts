import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DiagramView, InteractionController, RenderOutcome, RenderRequest, Renderer } from '@shared/contracts';
import { createProposalService } from '../store/proposals';
import { annotation, createHarness, userActor, DIAGRAM_FILE, DIAGRAM_REF } from '../store/test-support';
import { createApp } from './app';

const SVG_NS = 'http://www.w3.org/2000/svg';

function fakeView(req: RenderRequest): DiagramView {
  const svg = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
  svg.setAttribute('viewBox', '0 0 10 10');
  svg.setAttribute('data-source', req.source);
  const overlay = document.createElementNS(SVG_NS, 'g') as SVGGElement;
  svg.appendChild(overlay);
  return {
    diagramId: req.diagramId,
    ...(req.file !== undefined ? { file: req.file } : {}),
    source: req.source,
    sourceHash: 'sha256:' + '0'.repeat(64),
    svg,
    overlay,
    elements: new Map(),
    engine: 'wasm-blob',
    resolveTarget: () => undefined,
    elementAt: () => undefined,
    neighbours: () => ({ in: [], out: [] }),
    scrollIntoView: () => undefined,
    onViewChange: () => () => undefined,
  };
}

function setup(settings: { sidecar: 'off' | 'ask' | 'auto' } = { sidecar: 'ask' }) {
  const h = createHarness({ settings });
  const rendered: string[] = [];
  const renderer: Renderer = {
    async render(req) {
      rendered.push(req.source);
      return { ok: true, view: fakeView(req), warnings: [] } as RenderOutcome;
    },
    async rerenderTheme() { return null; },
    current: () => null,
    engineState: () => ({ engine: 'wasm-blob', tried: [], failures: [] }),
    async dispose() {},
  };
  const controller: InteractionController = { attach() {}, detach() {}, select() {}, selected: () => null, destroy() {} };
  const serviceFns = new Set<(e: { topic: string; data: unknown }) => void>();
  h.host.onServiceEvent = (fn) => { serviceFns.add(fn); return () => { serviceFns.delete(fn); }; };
  const toasts: string[] = [];
  h.host.toast = (a) => { toasts.push(`${a.kind}: ${a.message}`); };
  const root = document.createElement('div');
  document.body.appendChild(root);
  const proposals = createProposalService({ files: h.files, store: h.store, bus: h.bus, actor: userActor });
  const app = createApp({
    host: h.host, bus: h.bus, renderer, files: h.files, store: h.store, settings: h.settings, proposals,
    createInteraction: () => controller, surface: 'panel', doc: document, root,
  } as never);
  const emitService = (topic: string, data: unknown): void => { for (const fn of [...serviceFns]) fn({ topic, data }); };
  return { h, app, root, rendered, toasts, emitService };
}

const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };

afterEach(() => { document.body.replaceChildren(); });

describe('app: accepted edits and external changes', () => {
  it('reloads the editor and re-renders when a proposal accept saves the file', async () => {
    const { h, app, root, rendered } = setup();
    await app.open(DIAGRAM_FILE);
    await flush();
    expect(rendered).toEqual(['a: A\nb: B\na -> b\n']);

    h.host.externalWrite(DIAGRAM_FILE, 'a: A\nb: B\nc: C\na -> c\n');
    h.bus.emit('source:saved', { diagramId: DIAGRAM_REF.diagramId, sourceHash: 'sha256:x' });
    await flush();

    expect(rendered.at(-1)).toBe('a: A\nb: B\nc: C\na -> c\n');
    expect((root.querySelector('textarea.d2-source') as HTMLTextAreaElement).value).toBe('a: A\nb: B\nc: C\na -> c\n');
    app.destroy();
  });

  it('reloads + re-renders when source:changed reports an external rewrite', async () => {
    const { h, app, root, rendered } = setup();
    await app.open(DIAGRAM_FILE);
    await flush();
    expect(rendered).toEqual(['a: A\nb: B\na -> b\n']);
    const next = 'a: A\nb: B\nc: C\na -> c\n';
    h.host.externalWrite(DIAGRAM_FILE, next);
    h.bus.emit('source:changed', { diagramId: DIAGRAM_REF.diagramId, source: next, origin: 'disk' });
    await flush();
    expect(rendered.at(-1)).toBe(next);
    expect((root.querySelector('textarea.d2-source') as HTMLTextAreaElement).value).toBe(next);
    app.destroy();
  });

  it('does not reload on its own render emissions (origin editor / proposal-preview)', async () => {
    const { h, app, rendered } = setup();
    await app.open(DIAGRAM_FILE);
    await flush();
    const before = rendered.length;
    const src = 'a: A\nb: B\na -> b\n';
    h.bus.emit('source:changed', { diagramId: DIAGRAM_REF.diagramId, source: src, origin: 'editor' });
    h.bus.emit('source:changed', { diagramId: DIAGRAM_REF.diagramId, source: src + 'x', origin: 'proposal-preview' });
    await flush();
    expect(rendered.length).toBe(before);   // no extra renders triggered by our own emissions
    app.destroy();
  });

  it('keeps unsaved edits and says so when the file changed on disk', async () => {
    const { h, app, root, rendered, toasts } = setup();
    await app.open(DIAGRAM_FILE);
    await flush();
    const area = root.querySelector('textarea.d2-source') as HTMLTextAreaElement;
    area.value = 'mine: only\n';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    h.host.externalWrite(DIAGRAM_FILE, 'theirs: other\n');
    h.bus.emit('source:saved', { diagramId: DIAGRAM_REF.diagramId, sourceHash: 'sha256:x' });
    await flush();

    expect(area.value).toBe('mine: only\n');
    expect(rendered).not.toContain('theirs: other\n');
    expect(toasts.some((t) => /changed on disk/.test(t))).toBe(true);
    app.destroy();
  });

  it("sidecar 'ask': first annotation save shows the export prompt and writes no sidecar yet", async () => {
    const { h, app, root } = setup({ sidecar: 'ask' });
    await app.open(DIAGRAM_FILE);
    await flush();
    expect(root.querySelector('.d2-sidecar-prompt')).toBeNull();
    await h.store.mutate(DIAGRAM_REF, { op: 'annotation.upsert', annotation: annotation('a_1', 'b') });
    await flush();
    expect(h.store.status(DIAGRAM_REF).sidecar).toBe('ask-pending');
    expect(root.querySelector('.d2-sidecar-prompt')).not.toBeNull();
    expect(h.host.files.has(`${DIAGRAM_FILE}.annotations.json`)).toBe(false);   // no sidecar until confirmed
    app.destroy();
  });

  it("sidecar 'ask': choosing Export writes the sidecar", async () => {
    const { h, app, root } = setup({ sidecar: 'ask' });
    await app.open(DIAGRAM_FILE);
    await flush();
    await h.store.mutate(DIAGRAM_REF, { op: 'annotation.upsert', annotation: annotation('a_1', 'b') });
    await flush();
    const exportBtn = root.querySelector('.d2-sidecar-prompt .d2-btn-primary') as HTMLButtonElement;
    exportBtn.click();
    await flush();
    expect(h.host.files.has(`${DIAGRAM_FILE}.annotations.json`)).toBe(true);
    expect(h.store.status(DIAGRAM_REF).sidecar).toBe('present');
    app.destroy();
  });

  it('refreshes annotations when the service reports a sidecar change for the open file', async () => {
    const { h, app, emitService } = setup({ sidecar: 'auto' });
    await app.open(DIAGRAM_FILE);
    await flush();
    const spy = vi.spyOn(h.store, 'refreshFile');
    emitService('d2.sidecar-changed', { file: 'other.d2' });
    expect(spy).not.toHaveBeenCalled();
    emitService('d2.sidecar-changed', { file: DIAGRAM_FILE });
    expect(spy).toHaveBeenCalledWith(DIAGRAM_FILE);
    app.destroy();
  });
});

describe('app: sidecar export prompt (R4, default mode "ask")', () => {
  it('offers to export when annotations exist, and Export writes the sidecar', async () => {
    const { h, app, root } = setup({ sidecar: 'ask' });
    await app.open(DIAGRAM_FILE);
    await flush();
    expect(root.querySelector('.d2-sidecar-prompt')).toBeNull();

    await h.store.mutate(DIAGRAM_REF, { op: 'annotation.upsert', annotation: annotation('a_1', 'a') });
    await flush();
    const banner = root.querySelector('.d2-sidecar-prompt');
    expect(banner).not.toBeNull();
    expect(h.host.files.has(`${DIAGRAM_FILE}.annotations.json`)).toBe(false);

    (Array.from(banner!.querySelectorAll('button')).find((b) => b.textContent === 'Export') as HTMLButtonElement).click();
    await flush();
    expect(h.host.files.has(`${DIAGRAM_FILE}.annotations.json`)).toBe(true);
    expect(root.querySelector('.d2-sidecar-prompt')).toBeNull();
    app.destroy();
  });

  it('"Not now" removes the prompt and nothing is written', async () => {
    const { h, app, root } = setup({ sidecar: 'ask' });
    await app.open(DIAGRAM_FILE);
    await h.store.mutate(DIAGRAM_REF, { op: 'annotation.upsert', annotation: annotation('a_1', 'a') });
    await flush();
    (Array.from(root.querySelectorAll('.d2-sidecar-prompt button')).find((b) => b.textContent === 'Not now') as HTMLButtonElement).click();
    await flush();
    expect(root.querySelector('.d2-sidecar-prompt')).toBeNull();
    expect(h.host.files.has(`${DIAGRAM_FILE}.annotations.json`)).toBe(false);
    app.destroy();
  });
});


describe('optimize-render: live re-render + skip unchanged', () => {
  it('pauses live render above the size threshold and requires a manual Render', async () => {
    vi.useFakeTimers();
    try {
      const { app, root, rendered } = setup();
      await app.openSource('a -> b');
      await vi.advanceTimersByTimeAsync(600);
      const baseline = rendered.length;

      const textarea = root.querySelector('.d2-source') as HTMLTextAreaElement;
      const huge = 'a -> b\n'.repeat(20000); // > LIVE_RENDER_MAX_SOURCE_CHARS
      textarea.value = huge;
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(600);

      // live render paused for the large source
      expect(rendered.filter((s) => s === huge).length).toBe(0);
      // a Render button is shown/highlighted
      const renderBtn = root.querySelector('.d2-editor-head button:last-child') as HTMLButtonElement;
      expect(renderBtn.textContent).toBe('Render');

      // manual render of the large source works
      renderBtn.click();
      await vi.advanceTimersByTimeAsync(600);
      expect(rendered.filter((s) => s === huge).length).toBeGreaterThanOrEqual(1);
      expect(rendered.length).toBeGreaterThan(baseline);
      app.destroy();
    } finally { vi.useRealTimers(); }
  });

  it('debounces live re-render ~500 ms while typing', async () => {
    vi.useFakeTimers();
    try {
      const { app, root, rendered } = setup();
      await app.openSource('a -> b');
      await vi.advanceTimersByTimeAsync(600);
      const baseline = rendered.length;
      const textarea = root.querySelector('.d2-source') as HTMLTextAreaElement;

      textarea.value = 'a -> c';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(400); // < 500 not yet
      expect(rendered.filter((s) => s === 'a -> c').length).toBe(0);
      await vi.advanceTimersByTimeAsync(200); // past 500
      expect(rendered.filter((s) => s === 'a -> c').length).toBe(1);
      expect(rendered.length).toBe(baseline + 1);
      app.destroy();
    } finally { vi.useRealTimers(); }
  });

  it('opens a file when stat reports kind "other" (sandboxed block frame); only directory is rejected', async () => {
    const { h, app, rendered } = setup();
    h.host.stat = async () => ({ kind: 'other', size: 0, mtime: 0 });
    await app.open(DIAGRAM_FILE);
    await flush();
    expect(rendered.at(-1)).toContain('a -> b');
    app.destroy();
  });

  it('still rejects a directory', async () => {
    const { h, app, toasts } = setup();
    h.host.stat = async () => ({ kind: 'directory', size: 0, mtime: 0 });
    await app.open(DIAGRAM_FILE);
    await flush();
    expect(toasts.some((t) => t.includes('not a file'))).toBe(true);
    app.destroy();
  });
});
