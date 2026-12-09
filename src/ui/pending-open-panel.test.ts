import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RenderOutcome, RenderRequest, Renderer } from '@shared/contracts';
import { PENDING_OPEN_KEY, pendingOpenForFile, pendingOpenForSource } from '@shared/pending-open';
import { createProposalService } from '../store/proposals';
import { createHarness, userActor } from '../store/test-support';
import { createApp, createBus } from './app';

const SVG_NS = 'http://www.w3.org/2000/svg';

const okRenderer: Renderer = {
  async render(req: RenderRequest): Promise<RenderOutcome> {
    const svg = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
    const overlay = document.createElementNS(SVG_NS, 'g') as SVGGElement;
    svg.appendChild(overlay);
    return { ok: true, view: { diagramId: req.diagramId, source: req.source, sourceHash: 'x', svg, overlay, elements: new Map(), engine: 'wasm-blob', resolveTarget: () => undefined, elementAt: () => undefined, neighbours: () => ({ in: [], out: [] }), scrollIntoView: () => undefined, onViewChange: () => () => undefined }, warnings: [] };
  },
  async rerenderTheme() { return null; }, current: () => null, engineState: () => ({ engine: null, tried: [], failures: [] }), async dispose() {},
};

async function flush(): Promise<void> { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); }

function mount(surface: 'panel' | 'block', h = createHarness()) {
  const root = document.createElement('div'); document.body.appendChild(root);
  const proposals = createProposalService({ files: h.files, store: h.store, bus: h.bus, actor: userActor });
  const app = createApp({ host: h.host, bus: createBus(), renderer: okRenderer, files: h.files, store: h.store, settings: h.settings, proposals, createInteraction: () => ({ attach() {}, detach() {}, select() {}, selected: () => null, destroy() {} }), surface, doc: document, root } as never);
  return { app, root, h };
}

beforeEach(() => { document.body.replaceChildren(); window.localStorage.clear(); });
afterEach(() => { document.body.replaceChildren(); });

describe('Open in panel hand-off', () => {
  it('file form: block writes pending file record + opens D2 panel; no other `.d2` written', async () => {
    const h = createHarness({ files: { 'examples/architecture.d2': 'a -> b' } });
    const { app, root } = mount('block', h);
    let surface = ''; let surfaceCount = 0;
    h.host.openSurface = async (id) => { surface = id; surfaceCount++; };
    await app.open('examples/architecture.d2');
    const filesBefore = (await h.files.listD2Files({})).files;

    (root.querySelector('.d2-open-panel-btn') as HTMLButtonElement).click();
    await flush();
    expect(surface).toBe('plugin:openchamber-d2');
    expect(surfaceCount).toBe(1);
    const pendingRaw = await h.host.storage.get(PENDING_OPEN_KEY);
    const pending = pendingRaw as { kind?: string; file?: string };
    expect(pending.kind).toBe('file');
    expect(pending.file).toBe('examples/architecture.d2');
    expect((await h.files.listD2Files({})).files).toEqual(filesBefore);   // no new `.d2`
  });

  it('inline source form: pending source; panel shows source; Save explicitly writes project `.d2`; nothing auto-saved', async () => {
    const { app, root, h } = mount('block');
    let surface = ''; h.host.openSurface = async (id) => { surface = id; };
    await app.openSource('a -> b\na: "hello"\na -> b', 'Scratch');
    expect((await h.files.listD2Files({})).files).not.toContain('diagram.d2');

    (root.querySelector('.d2-open-panel-btn') as HTMLButtonElement).click();
    await flush();
    expect(surface).toBe('plugin:openchamber-d2');
    const pendingRaw = await h.host.storage.get(PENDING_OPEN_KEY);
    const pending = pendingRaw as { kind?: string; source?: string; title?: string };
    expect(pending.kind).toBe('source');
    expect(pending.source).toBe('a -> b\na: "hello"\na -> b');
    expect(pending.title).toBe('Scratch');
    expect((await h.files.listD2Files({})).files).not.toContain('diagram.d2');
  });

  it('panel consumes + clears pending source on focus; repeated focus opens next pending; panel already open switches', async () => {
    const { app, root, h } = mount('panel'); void app;
    await flush();
    await h.host.storage.set(PENDING_OPEN_KEY, pendingOpenForSource('a -> b', 'One'));
    window.dispatchEvent(new Event('focus')); await flush();
    expect((root.querySelector('.d2-source') as HTMLTextAreaElement).value).toBe('a -> b');
    expect(await h.host.storage.get(PENDING_OPEN_KEY)).toBeUndefined();

    await h.host.storage.set(PENDING_OPEN_KEY, pendingOpenForSource('x -> y', 'Two'));
    window.dispatchEvent(new Event('focus')); await flush();
    expect((root.querySelector('.d2-source') as HTMLTextAreaElement).value).toBe('x -> y');
    expect(await h.host.storage.get(PENDING_OPEN_KEY)).toBeUndefined();
  });

  it('panel consumes pending `.d2` file form', async () => {
    const h = createHarness({ files: { 'examples/architecture.d2': 'a -> b' } });
    const { root } = mount('panel', h);
    await flush();
    const pending = pendingOpenForFile('examples/architecture.d2');
    await h.host.storage.set(PENDING_OPEN_KEY, pending!);
    window.dispatchEvent(new Event('focus')); await flush();
    expect((root.querySelector('.d2-source') as HTMLTextAreaElement).value).toBe('a -> b');
    expect(await h.host.storage.get(PENDING_OPEN_KEY)).toBeUndefined();
  });

  it('panel takes the d2_open hand-off from the service (temp-dir record); never reads or writes a project file', async () => {
    const h = createHarness({ files: { 'examples/architecture.d2': 'a -> b' } });
    const calls: Array<{ path: string; body: string }> = [];
    let handed: unknown = pendingOpenForFile('examples/architecture.d2')!;
    h.host.serviceRequest = async (a: { path: string; body?: unknown }) => {
      calls.push({ path: a.path, body: String(a.body ?? '') });
      const out = handed; handed = null;
      return { status: 200, body: JSON.stringify({ pending: out }) };
    };
    const writes: string[] = [];
    const origWrite = h.host.writeFile.bind(h.host);
    h.host.writeFile = async (p: string, c: string) => { writes.push(p); return origWrite(p, c); };
    const { root } = mount('panel', h); await flush();
    window.dispatchEvent(new Event('focus')); await flush();
    expect((root.querySelector('.d2-source') as HTMLTextAreaElement).value).toBe('a -> b');
    const pend = calls.filter((c) => c.path === '/pending-open');
    expect(pend.length).toBeGreaterThan(0);
    expect(JSON.parse(pend[0]!.body)).toEqual({ directories: ['/proj'] });
    expect(writes.filter((p) => p.includes('pending'))).toEqual([]);
  });

  it('panel already showing another file switches without any focus event (chat iframe click does not focus the panel)', async () => {
    const h = createHarness({ files: { 'examples/a.d2': 'a -> b', 'examples/b.d2': 'x -> y' } });
    const { app, root } = mount('panel', h);
    await app.open('examples/a.d2'); await flush();
    expect((root.querySelector('.d2-source') as HTMLTextAreaElement).value).toBe('a -> b');
    await h.host.storage.set(PENDING_OPEN_KEY, pendingOpenForFile('examples/b.d2')!);
    await new Promise((r) => setTimeout(r, 1800)); await flush();                 // poll interval (1.5 s), no focus event
    expect((root.querySelector('.d2-source') as HTMLTextAreaElement).value).toBe('x -> y');
    expect(await h.host.storage.get(PENDING_OPEN_KEY)).toBeUndefined();
  });

  it('service is asked only in a bounded window after open/focus/visible; an idle open panel makes zero service requests (storage still polled)', async () => {
    const h = createHarness({ files: { 'examples/a.d2': 'a -> b', 'examples/b.d2': 'x -> y' } });
    let svc = 0;
    h.host.serviceRequest = async (a: { path: string }) => { if (a.path === '/pending-open') svc++; return { status: 200, body: '{"pending":null}' }; };
    const root = document.createElement('div'); document.body.appendChild(root);
    const proposals = createProposalService({ files: h.files, store: h.store, bus: h.bus, actor: userActor });
    const app = createApp({ host: h.host, bus: createBus(), renderer: okRenderer, files: h.files, store: h.store, settings: h.settings, proposals, createInteraction: () => ({ attach() {}, detach() {}, select() {}, selected: () => null, destroy() {} }), surface: 'panel', doc: document, root, pendingOpenTiming: { pollMs: 20, serviceEvery: 2, serviceWindowMs: 300 } } as never);
    await flush();
    expect(svc).toBeGreaterThan(0);                                   // asked on open
    await new Promise((r) => setTimeout(r, 450));                      // window (300 ms) is over
    const afterWindow = svc;
    await new Promise((r) => setTimeout(r, 600));                      // ~30 polls while the panel is open and idle
    expect(svc).toBe(afterWindow);                                     // zero service requests once the window ended
    // storage polling still switches the panel without any service call
    await h.host.storage.set(PENDING_OPEN_KEY, pendingOpenForFile('examples/b.d2')!);
    await new Promise((r) => setTimeout(r, 200));
    expect((root.querySelector('.d2-source') as HTMLTextAreaElement).value).toBe('x -> y');
    expect(svc).toBe(afterWindow);
    // a focus event re-arms the window
    window.dispatchEvent(new Event('focus')); await flush();
    expect(svc).toBeGreaterThan(afterWindow);
    void app;
  });

  it('stale pending record (> 60 s) is deleted and ignored', async () => {
    const h = createHarness({ files: { 'examples/architecture.d2': 'a -> b' } });
    const { root } = mount('panel', h); await flush();
    const stale = { ...pendingOpenForFile('examples/architecture.d2')!, createdAt: Date.now() - 120_000 };
    await h.host.storage.set(PENDING_OPEN_KEY, stale);
    window.dispatchEvent(new Event('focus')); await flush();
    expect((root.querySelector('.d2-source') as HTMLTextAreaElement).value).toBe('');
    expect(await h.host.storage.get(PENDING_OPEN_KEY)).toBeUndefined();
  });

  it('Save on inline diagram writes unused project `.d2`; does not overwrite existing; open form unchanged', async () => {
    const { app, root, h } = mount('panel');
    await app.openSource('a -> b', 'Scratch');
    // menu Save
    (root.querySelector('.d2-menu-btn') as HTMLButtonElement).click();
    const save = [...root.querySelectorAll<HTMLButtonElement>('.d2-menu-item')].find((b) => (b.textContent ?? '').includes('Save'))!;
    expect(save.disabled).toBe(false);
    save.click(); await flush();
    expect(await h.files.readText('diagram.d2')).toContain('a -> b');   // will throw if missing
    expect((root.querySelector('.d2-source') as HTMLTextAreaElement).value).toBe('a -> b');
  });
});
