// @vitest-environment happy-dom
// UI boot smoke test: mounts the real app shell with a mock host and checks
// that opening a .d2 file produces an interactive SVG in the page. The D2 WASM
// worker cannot start in happy-dom, so the renderer falls back to the service
// tier, which the mock host answers with a small SVG (the engine itself is
// covered by tests/examples.test.ts in Node).

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const STUB_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80">' +
  '<g class="YQ=="><rect x="5" y="5" width="40" height="24" rx="3"/><text x="10" y="21" font-size="12">a</text></g>' +
  '<g class="Yg=="><ellipse cx="90" cy="50" rx="20" ry="14"/><text x="85" y="55" font-size="12">b</text></g>' +
  '<path d="M45 17 L70 40" stroke="#333" fill="none"/></svg>';

class NoWorker {
  constructor() {
    throw new Error('no Worker in happy-dom');
  }
}

describe('UI boot', () => {
  let app: { destroy(): void } | null = null;

  beforeAll(async () => {
    (globalThis as Record<string, unknown>).Worker = NoWorker;
    (window as unknown as Record<string, unknown>).Worker = NoWorker;
    if (typeof globalThis.ResizeObserver === 'undefined') {
      (globalThis as Record<string, unknown>).ResizeObserver = class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      };
    }

    const storageData = new Map<string, unknown>();
    const readyFns = new Set<(c: unknown) => void>();
    const host = {
      onReady(fn: (c: unknown) => void) { readyFns.add(fn); return () => readyFns.delete(fn); },
      onDirectory() { return () => undefined; },
      onSession() { return () => undefined; },
      async readFile(path: string) { return { content: readFileSync(path, 'utf8') }; },
      async writeFile() { return { written: true as const }; },
      async listDir() { return { entries: [{ name: 'architecture.d2', kind: 'file' as const }] }; },
      async stat(path: string) {
        try { return { kind: 'file' as const, size: readFileSync(path).length }; } catch { return { kind: 'missing' as const }; }
      },
      storage: {
        async get(k: string) { return storageData.get(k) as never; },
        async set(k: string, v: unknown) { storageData.set(k, v); },
        async keys() { return [...storageData.keys()]; },
        async delete(k: string) { storageData.delete(k); },
      },
      async compose() {},
      async prompt() { return { sent: true }; },
      async serviceRequest(req: { path: string }) {
        if (req.path === '/render') {
          return { status: 200, body: JSON.stringify({ ok: true, svg: STUB_SVG, engine: 'service', d2Version: '0.10.1' }) };
        }
        return { status: 404, body: '{}' };
      },
      async serviceStatus() { return 'ready' as const; },
      toast() {},
      openUrl() {},
      async writeClipboard() {},
      async openSurface() {},
      setBadge() {},
      setHeight() {},
      onBlock() { return () => undefined; },
      async answerBlock() {},
      onServiceEvent() { return () => undefined; },
    };

    const { createHostPort, createSettingsStore, createFileBackend, createChunkedStorage, createAnnotationStore, createProposalService, projKey } = await import('../src/store/index');
    const { createInteraction } = await import('../src/interaction/index');
    const { createRenderer } = await import('../src/render/index');
    const { createApp, createBus } = await import('../src/ui/app');

    const root = document.createElement('div');
    root.id = 'app';
    document.body.appendChild(root);
    const hostPort = createHostPort(host);
    const bus = createBus();
    const settings = createSettingsStore(hostPort);
    const files = createFileBackend(hostPort);
    const storage = createChunkedStorage(hostPort);
    const store = createAnnotationStore({ files, storage, settings, bus, actor: { kind: 'user' }, projectKey: async () => (files.projectDir ? projKey(files.projectDir) : null) });
    const proposals = createProposalService({ files, store, bus, actor: { kind: 'user' } });
    const renderer = createRenderer({ host: hostPort, doc: document, bus });
    const handle = createApp({
      host: hostPort, bus, renderer, files, store, settings, proposals, createInteraction,
      surface: 'panel', doc: document, root,
    } as never);

    for (const fn of [...readyFns]) {
      fn({ surface: 'panel', theme: { mode: 'light', tokens: {} }, locale: 'en', directory: process.cwd(), session: null, raw: {} });
    }
    await handle.open('examples/architecture.d2');
    app = handle;
  });

  afterAll(() => {
    app?.destroy();
  });

  it('mounts an SVG with the rendered shapes', () => {
    const svg = document.querySelector('#app .d2-render-host svg');
    expect(svg).not.toBeNull();
    expect(document.querySelectorAll('#app .d2-render-host svg rect, #app .d2-render-host svg ellipse').length).toBeGreaterThanOrEqual(2);
  });

  it('shows the D2 source beside the render', () => {
    expect(document.querySelector('#app textarea')).not.toBeNull();
  });
});
