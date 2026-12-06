// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ServiceRenderRequest } from '@shared/protocol';
import { createWasmRenderer, diagnosticsFromError, type D2Constructor, type D2Instance } from './render';

const req: ServiceRenderRequest = { source: 'a -> b', layout: 'dagre', themeID: 0, sketch: false, pad: 100, salt: 'x1' };

function fakeD2(over: Partial<D2Instance> = {}): { D2: D2Constructor; created: D2Instance[]; disposed: number[] } {
  const created: D2Instance[] = [];
  const disposed: number[] = [];
  class Fake implements D2Instance {
    renderSVG = over.renderSVG ?? (async () => '<svg id="ok"/>');
    validate = over.validate ?? (async () => ({ valid: true, diagnostics: [] }));
    version = over.version ?? (async () => 'v0.10.1');
    dispose = over.dispose ?? (async () => void disposed.push(created.indexOf(this)));
    constructor() {
      created.push(this);
    }
  }
  return { D2: Fake, created, disposed };
}

describe('diagnosticsFromError', () => {
  it('parses D2 JSON error messages into 1-based diagnostics', () => {
    const e = new Error(JSON.stringify([{ range: 'index,1:36:43-1:38:45', errmsg: 'index:2:37: invalid text beginning unquoted key' }, { range: 'index,0:3:3-2:0:9', errmsg: 'index:1:4: maps must be terminated with }' }]));
    expect(diagnosticsFromError(e)).toEqual([
      { severity: 'error', message: 'invalid text beginning unquoted key', line: 2, column: 37, endLine: 2 },
      { severity: 'error', message: 'maps must be terminated with }', line: 1, column: 4, endLine: 3 },
    ]);
  });
  it('null for non-D2 messages', () => {
    expect(diagnosticsFromError(new Error('D2 worker encountered an error'))).toBeNull();
    expect(diagnosticsFromError(new Error('[]'))).toBeNull();
    expect(diagnosticsFromError('x')).toBeNull();
  });
});

describe('createWasmRenderer (fake engine)', () => {
  it('renders with the validated options and noXMLTag, reports the engine version', async () => {
    let seen: { source?: string; options?: Record<string, unknown> } = {};
    const { D2 } = fakeD2({ renderSVG: async (source, options) => ((seen = { source, ...(options ? { options } : {}) }), '<svg/>') });
    const r = createWasmRenderer({ loadD2: async () => D2 });
    const res = await r.render({ ...req, darkThemeID: 200 });
    expect(res).toEqual({ ok: true, svg: '<svg/>', engine: 'service', d2Version: 'v0.10.1' });
    expect(seen.source).toBe('a -> b');
    expect(seen.options).toEqual({ layout: 'dagre', themeID: 0, sketch: false, pad: 100, salt: 'x1', noXMLTag: true, darkThemeID: 200 });
    await r.dispose?.();
  });

  it('omits darkThemeID when null / undefined', async () => {
    let options: Record<string, unknown> | undefined;
    const { D2 } = fakeD2({ renderSVG: async (_s, o) => ((options = o), '<svg/>') });
    const r = createWasmRenderer({ loadD2: async () => D2 });
    await r.render({ ...req, darkThemeID: null });
    expect(options).not.toHaveProperty('darkThemeID');
  });

  it('invalid D2 -> D2_INVALID with structured diagnostics from validate()', async () => {
    const { D2 } = fakeD2({
      renderSVG: async () => {
        throw new Error(JSON.stringify([{ range: 'index,0:0:0-0:4:4', errmsg: 'index:1:1: connection missing destination' }]));
      },
      validate: async () => ({ valid: false, diagnostics: [{ severity: 'error', file: 'index', line: 1, column: 1, end_line: 1, end_column: 5, message: 'connection missing destination' }] }),
    });
    const r = createWasmRenderer({ loadD2: async () => D2 });
    const res = await r.render({ ...req, source: 'a -> ' });
    expect(res).toEqual({
      ok: false,
      code: 'D2_INVALID',
      message: 'connection missing destination (line 1)',
      diagnostics: [{ severity: 'error', message: 'connection missing destination', line: 1, column: 1, endLine: 1, endColumn: 5 }],
    });
  });

  it('falls back to the rejected message when validate() adds nothing', async () => {
    const { D2 } = fakeD2({
      renderSVG: async () => {
        throw new Error(JSON.stringify([{ range: 'index,1:0:5-1:2:7', errmsg: 'index:2:1: oops' }]));
      },
      validate: async () => {
        throw new Error('validate broke');
      },
    });
    const res = await createWasmRenderer({ loadD2: async () => D2 }).render(req);
    expect(res).toMatchObject({ ok: false, code: 'D2_INVALID', diagnostics: [{ line: 2, column: 1, message: 'oops' }] });
  });

  it('engine cannot be loaded -> D2_NOT_FOUND with a readable message (no throw)', async () => {
    const r = createWasmRenderer({ loadD2: async () => { throw new Error('Cannot find package'); } });
    const res = await r.render(req);
    expect(res).toMatchObject({ ok: false, code: 'D2_NOT_FOUND', diagnostics: [] });
    if (!res.ok) expect(res.message).toContain('Cannot find package');
    expect(await r.d2Version()).toBeNull();
  });

  it('worker failure -> D2_NOT_FOUND and the instance is recreated next time', async () => {
    let n = 0;
    const { D2, created } = fakeD2({
      renderSVG: async () => {
        if (n++ === 0) throw new Error('D2 worker encountered an error');
        return '<svg/>';
      },
    });
    const r = createWasmRenderer({ loadD2: async () => D2 });
    expect(await r.render(req)).toMatchObject({ ok: false, code: 'D2_NOT_FOUND' });
    expect(await r.render(req)).toMatchObject({ ok: true });
    expect(created).toHaveLength(2);
  });

  it('a disposed instance is recreated and the render retried once', async () => {
    let n = 0;
    const { D2, created } = fakeD2({
      renderSVG: async () => {
        if (n++ === 0) throw new Error('D2 instance has been disposed');
        return '<svg/>';
      },
    });
    const res = await createWasmRenderer({ loadD2: async () => D2 }).render(req);
    expect(res).toMatchObject({ ok: true });
    expect(created).toHaveLength(2);
  });

  it('timeout -> D2_TIMEOUT, instance disposed and recreated for the next render', async () => {
    let n = 0;
    const { D2, created, disposed } = fakeD2({
      renderSVG: () => (n++ === 0 ? new Promise<string>(() => undefined) : Promise.resolve('<svg/>')),
    });
    const r = createWasmRenderer({ loadD2: async () => D2, timeoutMs: 30 });
    expect(await r.render(req)).toMatchObject({ ok: false, code: 'D2_TIMEOUT' });
    expect(disposed).toEqual([0]);
    expect(await r.render(req)).toMatchObject({ ok: true });
    expect(created).toHaveLength(2);
  });

  it('source over the cap -> TOO_LARGE without loading the engine', async () => {
    let loaded = false;
    const r = createWasmRenderer({ loadD2: async () => { loaded = true; throw new Error('x'); } });
    const res = await r.render({ ...req, source: 'x'.repeat(512_001) });
    expect(res).toMatchObject({ ok: false, code: 'TOO_LARGE' });
    expect(loaded).toBe(false);
  });

  it('renders one at a time, in order', async () => {
    const order: string[] = [];
    let active = 0;
    let maxActive = 0;
    const { D2 } = fakeD2({
      renderSVG: async (s) => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((res) => setTimeout(res, 10));
        order.push(s);
        active--;
        return '<svg/>';
      },
    });
    const r = createWasmRenderer({ loadD2: async () => D2 });
    await Promise.all(['one', 'two', 'three'].map((source) => r.render({ ...req, source })));
    expect(order).toEqual(['one', 'two', 'three']);
    expect(maxActive).toBe(1);
  });
});

// Real engine: @terrastruct/d2@0.3.0 WASM in a Node worker thread, offline. Skipped when the package is not installed.
async function engineInstalled(): Promise<boolean> {
  try {
    await import(/* @vite-ignore */ ['@terrastruct', 'd2'].join('/'));
    return true;
  } catch {
    return false;
  }
}

describe('createWasmRenderer (real @terrastruct/d2 WASM)', async () => {
  const installed = await engineInstalled();
  const it2 = installed ? it : it.skip;

  it2('renders a valid diagram offline and reports v0.10.x', async () => {
    const r = createWasmRenderer({ timeoutMs: 60_000 });
    try {
      const res = await r.render({ ...req, source: 'network: {\n  a -> b\n}\n' });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.svg).toContain('<svg');
        expect(res.svg).not.toContain('<?xml');
        expect(res.d2Version).toMatch(/^v0\.10\./);
      }
      expect(await r.d2Version()).toMatch(/^v0\.10\./);
    } finally {
      await r.dispose?.();
    }
  }, 120_000);

  it2('reports invalid D2 with line and column', async () => {
    const r = createWasmRenderer({ timeoutMs: 60_000 });
    try {
      const res = await r.render({ ...req, source: 'a -> ' });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('D2_INVALID');
        expect(res.diagnostics[0]).toMatchObject({ severity: 'error', line: 1, column: 1 });
        expect(res.message).toContain('connection missing destination');
      }
    } finally {
      await r.dispose?.();
    }
  }, 120_000);
});
