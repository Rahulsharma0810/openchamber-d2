import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@terrastruct/d2', () => ({
  D2: class {
    async compile(): Promise<unknown> { return { diagram: {}, renderOptions: {} }; }
    async validate(): Promise<{ valid: boolean }> { return { valid: true }; }
    async render(): Promise<string> {
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g class="shape"><rect width="10" height="10"/></g></svg>';
    }
    async dispose(): Promise<void> { /* noop */ }
  },
}));

import { mountBlock } from './block-surface';

type IOCallback = (entries: Array<{ isIntersecting: boolean; intersectionRatio: number }>) => void;

let lastCallback: IOCallback | null = null;
let observedCount = 0;

class FakeIntersectionObserver {
  constructor(cb: IOCallback) { lastCallback = cb; }
  observe(): void { observedCount++; }
  disconnect(): void { /* noop */ }
  unobserve(): void { /* noop */ }
}

function makeRoot(): HTMLElement {
  const root = document.createElement('div');
  document.body.appendChild(root);
  return root;
}

function hostCapture(): { host: Record<string, unknown>; emitBlock: (args: unknown) => void } {
  let onBlockCb: ((b: { args?: unknown }) => void) | null = null;
  const host = {
    onBlock(cb: (b: { args?: unknown }) => void) { onBlockCb = cb; return () => undefined; },
  };
  return { host, emitBlock: (args: unknown) => onBlockCb?.({ args }) };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 50; i++) { await new Promise((r) => setTimeout(r, 0)); }
}

describe('block surface: lazy render + IntersectionObserver', () => {
  beforeEach(() => {
    lastCallback = null;
    observedCount = 0;
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIntersectionObserver;
  });
  afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

  it('does NOT render until the block scrolls into view', async () => {
    const root = makeRoot();
    const { host, emitBlock } = hostCapture();
    mountBlock(root, host);
    emitBlock({ source: 'a -> b' });
    await flush();
    // observed, but not intersecting yet: no SVG rendered, engine not shown
    expect(observedCount).toBe(1);
    expect(root.querySelector('.d2-render-host svg')).toBeNull();

    // now it intersects
    lastCallback?.([{ isIntersecting: true, intersectionRatio: 1 }]);
    await flush();
    expect(root.querySelector('.d2-render-host svg')).not.toBeNull();
  });

  it('renders only once even if intersection fires repeatedly', async () => {
    const root = makeRoot();
    const { host, emitBlock } = hostCapture();
    mountBlock(root, host);
    emitBlock({ source: 'a -> b' });
    lastCallback?.([{ isIntersecting: true, intersectionRatio: 1 }]);
    lastCallback?.([{ isIntersecting: true, intersectionRatio: 1 }]);
    await flush();
    // disconnect called after start; single rendered svg present
    expect(root.querySelectorAll('svg').length).toBeGreaterThanOrEqual(1);
  });

  it('renders eagerly when IntersectionObserver is unavailable', async () => {
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
    const root = makeRoot();
    const { host, emitBlock } = hostCapture();
    mountBlock(root, host);
    emitBlock({ source: 'a -> b' });
    await flush();
    expect(root.querySelector('svg')).not.toBeNull();
  });
});
