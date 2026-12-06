import { beforeEach, describe, expect, it, vi } from 'vitest';

// Count worker calls to prove cache hits skip re-render (optimize-render #3).
const calls = { compile: 0, render: 0 };

vi.mock('@terrastruct/d2', () => ({
  D2: class {
    async compile(): Promise<unknown> {
      calls.compile++;
      return { diagram: {}, renderOptions: {} };
    }
    async validate(): Promise<{ valid: boolean }> { return { valid: true }; }
    async render(): Promise<string> {
      calls.render++;
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g class="shape"><rect width="10" height="10"/></g></svg>';
    }
    async dispose(): Promise<void> { /* noop */ }
  },
}));

import { createRenderer } from './engine';
import { resetInlineWorkerState } from './inline-worker';

const host = {
  async serviceRequest() {
    return { status: 503, body: '{"ok":false,"code":"D2_NOT_FOUND","message":"no service","diagnostics":[]}' };
  },
};

function deps() {
  return {
    host: host as never,
    doc: document,
    bus: { emit: () => undefined, on: () => () => undefined } as never,
  };
}

const SETTINGS = { layout: 'dagre', sketch: false, pad: 100, themeLight: 0, themeDark: 200 } as never;

function req(over: Record<string, unknown> = {}) {
  return { diagramId: 'file:a.d2', file: 'a.d2', source: 'a -> b', mode: 'light' as const, settings: SETTINGS, ...over };
}

describe('render engine: rendered-SVG cache', () => {
  beforeEach(() => {
    calls.compile = 0;
    calls.render = 0;
    resetInlineWorkerState();
  });

  it('identical source + theme + layout reuses cached SVG and skips worker render', async () => {
    const renderer = createRenderer(deps());
    const first = await renderer.render(req());
    expect(first.ok).toBe(true);
    const compileAfterFirst = calls.compile;
    const renderAfterFirst = calls.render;
    expect(renderAfterFirst).toBeGreaterThanOrEqual(1);

    const second = await renderer.render(req());
    expect(second.ok).toBe(true);
    // no new worker compile/render on cache hit
    expect(calls.compile).toBe(compileAfterFirst);
    expect(calls.render).toBe(renderAfterFirst);
    await renderer.dispose();
  });

  it('still returns a fresh, renderable view on cache hit', async () => {
    const renderer = createRenderer(deps());
    await renderer.render(req());
    const second = await renderer.render(req());
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.view.svg.tagName.toLowerCase()).toBe('svg');
      expect(second.view.elements.size).toBeGreaterThanOrEqual(0);
    }
    await renderer.dispose();
  });

  it('changed source re-renders (different cache key)', async () => {
    const renderer = createRenderer(deps());
    await renderer.render(req());
    const before = calls.render;
    const changed = await renderer.render(req({ source: 'a -> b -> c' }));
    expect(changed.ok).toBe(true);
    expect(calls.render).toBeGreaterThan(before);
    await renderer.dispose();
  });

  it('changed layout options re-render (different cache key)', async () => {
    const renderer = createRenderer(deps());
    await renderer.render(req());
    const before = calls.render;
    const changed = await renderer.render(req({ settings: { ...(SETTINGS as object), sketch: true } as never }));
    expect(changed.ok).toBe(true);
    expect(calls.render).toBeGreaterThan(before);
    await renderer.dispose();
  });

  it('changed theme re-renders (different cache key)', async () => {
    const renderer = createRenderer(deps());
    await renderer.render(req());
    const before = calls.render;
    const changed = await renderer.render(req({ mode: 'dark' }));
    expect(changed.ok).toBe(true);
    expect(calls.render).toBeGreaterThan(before);
    await renderer.dispose();
  });

  it('unchanged source is skipped at the app-render level when combined with cache', async () => {
    // engine-level: repeated identical render never re-invokes worker
    const renderer = createRenderer(deps());
    await renderer.render(req());
    const afterFirst = calls.render;
    await renderer.render(req());
    await renderer.render(req());
    expect(calls.render).toBe(afterFirst);
    await renderer.dispose();
  });
});
