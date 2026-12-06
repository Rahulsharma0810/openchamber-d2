import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Records what `globalThis.Worker` is at the moment `new D2()` runs: the real worker, or
// the main-thread shim that works inside the opaque-origin guest frame.
const constructions: Array<{ shim: boolean }> = [];
let compileError: Error = new Error('stop here');

vi.mock('@terrastruct/d2', () => ({
  D2: class {
    constructor() {
      const W = (globalThis as { Worker?: { name?: string } }).Worker;
      constructions.push({ shim: W?.name === 'MainThreadWorker' });
    }
    async compile(): Promise<never> { throw compileError; }
    async validate(): Promise<{ valid: boolean }> { return { valid: true }; }
    async render(): Promise<string> { return ''; }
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
  const emitted: string[] = [];
  return {
    emitted,
    value: {
      host: host as never,
      doc: document,
      bus: { emit: (n: string) => { emitted.push(n); }, on: () => () => undefined } as never,
    },
  };
}

const request = {
  diagramId: 'file:a.d2',
  file: 'a.d2',
  source: 'a -> b',
  mode: 'light' as const,
  settings: { layout: 'dagre', sketch: false, pad: 100, themeLight: 0, themeDark: 200 } as never,
};

describe('render engine: in-page WASM in the opaque-origin guest frame', () => {
  beforeEach(() => {
    constructions.length = 0;
    resetInlineWorkerState();
    compileError = new Error('stop here');
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('constructs D2 under the main-thread worker shim when origin is opaque (self.origin === "null")', async () => {
    vi.stubGlobal('origin', 'null');
    const g = globalThis as { Worker?: unknown };
    const before = g.Worker;
    const d = deps();
    const renderer = createRenderer(d.value);
    await renderer.render(request);
    expect(constructions[0]).toEqual({ shim: true });
    expect(g.Worker).toBe(before); // globals restored right after construction
    await renderer.dispose();
  });

  it('uses the real worker when the origin is not opaque', async () => {
    vi.stubGlobal('origin', 'http://127.0.0.1:3031');
    const renderer = createRenderer(deps().value);
    await renderer.render(request);
    expect(constructions[0]).toEqual({ shim: false });
    await renderer.dispose();
  });

  it('retries once on the main thread when the real worker cannot start, before falling back to the service', async () => {
    vi.stubGlobal('origin', 'http://127.0.0.1:3031');
    compileError = new Error('D2 worker encountered an error');
    const renderer = createRenderer(deps().value);
    const outcome = await renderer.render(request);
    expect(constructions.map((c) => c.shim)).toEqual([false, true]);
    // both WASM attempts failed in this fake, so the service tier was tried last
    expect(renderer.engineState().tried).toEqual(['wasm-blob', 'service']);
    expect(outcome.ok).toBe(false);
    await renderer.dispose();
  });
});
