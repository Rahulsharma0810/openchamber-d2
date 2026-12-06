import { describe, expect, it } from 'vitest';
import {
  stripEsmExports,
  wrapWorkerSource,
  installMainThreadWorker,
  resetInlineWorkerState,
  constructWithMainThreadWorker,
  isOpaqueOrigin,
  isWorkerStartFailure,
} from './inline-worker';

describe('opaque-origin detection + worker start failures (engine stayed on `service` before this)', () => {
  it('detects the opaque origin of a sandbox="allow-scripts" guest frame', () => {
    expect(isOpaqueOrigin({ origin: 'null' })).toBe(true);
    expect(isOpaqueOrigin({ origin: 'http://127.0.0.1:3031' })).toBe(false);
    expect(isOpaqueOrigin({})).toBe(false);
  });

  it('recognises the errors @terrastruct/d2 raises when its worker cannot start', () => {
    expect(isWorkerStartFailure(new Error('D2 worker encountered an error'))).toBe(true);
    expect(isWorkerStartFailure(new Error('D2 WASM failed to initialize: boom'))).toBe(true);
    expect(isWorkerStartFailure(new Error("Failed to construct 'Worker': Script at 'blob:null/x' cannot be accessed"))).toBe(true);
    expect(isWorkerStartFailure(new Error('[{"errmsg":"index:1:1: connection missing destination"}]'))).toBe(false);
    expect(isWorkerStartFailure('D2 compile timed out')).toBe(false);
  });

  it('constructWithMainThreadWorker installs the shim only while constructing, then restores', () => {
    resetInlineWorkerState();
    const g = globalThis as Record<string, unknown>;
    const OrigBlob = globalThis.Blob;
    const seen: Array<{ worker: unknown; blob: unknown }> = [];
    const out = constructWithMainThreadWorker(() => {
      seen.push({ worker: g.Worker, blob: g.Blob });
      return 'made';
    });
    expect(out).toBe('made');
    expect(typeof seen[0]?.worker).toBe('function');
    expect(seen[0]?.blob).not.toBe(OrigBlob);
    expect(g.Blob).toBe(OrigBlob);
    expect(() => constructWithMainThreadWorker(() => { throw new Error('ctor failed'); })).toThrow('ctor failed');
    expect(g.Blob).toBe(OrigBlob);
  });

  it('a failure to start the in-page worker reaches onerror even when onerror is assigned late', async () => {
    resetInlineWorkerState();
    const { worker, restore } = installMainThreadWorker();
    try {
      const w = new worker('blob:none', { type: 'module' }); // no captured source -> start() fails
      const errors: unknown[] = [];
      await Promise.resolve();
      w.onerror = (e) => { errors.push(e); }; // @terrastruct/d2 assigns this after its first await
      await new Promise((r) => setTimeout(r, 10));
      expect(errors).toHaveLength(1);
      expect(String((errors[0] as Error).message)).toMatch(/worker source unavailable/);
    } finally {
      restore();
    }
  });
});

describe('inline-worker source handling (fix-render #1)', () => {
  it('strips ESM exports so bundled worker source can run in `new Function`', () => {
    const src = 'function bw(){};\nbw(false,self,init);\nexport { bw as setupMessageHandler };\n';
    const out = stripEsmExports(src);
    expect(out).not.toContain('export');
    expect(out).toContain('bw(false,self,init)');
  });

  it('strips `export const`, `export default`, and `export async`', () => {
    expect(stripEsmExports('export const x=1;')).not.toMatch(/export/);
    expect(stripEsmExports('export default foo;')).not.toMatch(/export/);
    expect(stripEsmExports('export async function f(){}')).not.toMatch(/export/);
  });

  it('wrapWorkerSource is a strict `new Function` body binding `self`', () => {
    const w = wrapWorkerSource('export { x as y };\nconst a=1;');
    expect(w.startsWith('"use strict";')).toBe(true);
    expect(w).not.toContain('export');
  });

  it('installMainThreadWorker patches Blob/Worker and restores them', () => {
    resetInlineWorkerState();
    const g = globalThis as Record<string, unknown>;
    const OrigBlob = globalThis.Blob;
    const OrigWorker = (g.Worker as unknown) ?? undefined;
    const hadWorker = 'Worker' in g;
    const { restore } = installMainThreadWorker();
    expect(g.Blob).not.toBe(OrigBlob);
    expect(typeof g.Worker).toBe('function');
    restore();
    expect(g.Blob).toBe(OrigBlob);
    if (hadWorker) expect(g.Worker).toBe(OrigWorker);
    else expect('Worker' in g).toBe(false);
  });

  it('restore is idempotent', () => {
    resetInlineWorkerState();
    const { restore } = installMainThreadWorker();
    restore();
    expect(() => restore()).not.toThrow();
  });

  it('main-thread worker shim runs bundled source with `self` bound and routes postMessage', async () => {
    resetInlineWorkerState();
    const { worker, restore } = installMainThreadWorker();
    try {
      // `@terrastruct/d2` would build a Blob with its inlined worker source; emulate it.
      new Blob(['self.onmessage=function(ev){ self.postMessage({echo:ev.data}); };'], { type: 'text/javascript' });
      const W = worker;
      const received: unknown[] = [];
      const w = new W('blob:ignored', { type: 'module' });
      w.onmessage = (ev) => { received.push(ev.data); };
      w.postMessage({ hello: 1 });
      await new Promise((r) => setTimeout(r, 0));
      expect(received).toEqual([{ echo: { hello: 1 } }]);
      w.terminate();
    } finally {
      restore();
    }
  });
});
