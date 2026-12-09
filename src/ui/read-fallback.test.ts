import { afterEach, describe, expect, it } from 'vitest';
import type { RenderOutcome, RenderRequest, Renderer } from '@shared/contracts';
import { createProposalService } from '../store/proposals';
import { createHarness, userActor } from '../store/test-support';
import { createApp, createBus } from './app';

const SVG_NS = 'http://www.w3.org/2000/svg';

const okRenderer: Renderer = {
  async render(req: RenderRequest): Promise<RenderOutcome> {
    const svg = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
    const overlay = document.createElementNS(SVG_NS, 'g') as SVGGElement;
    svg.appendChild(overlay);
    return { ok: true, view: { diagramId: req.diagramId, source: req.source, sourceHash: 'x', svg, overlay, elements: new Map(), engine: 'wasm-blob', resolveTarget: () => undefined, elementAt: () => undefined, scrollIntoView: () => undefined, neighbours: () => ({ in: [], out: [] }), onViewChange: () => () => undefined }, warnings: [] };
  },
  async rerenderTheme() { return null; },
  current: () => null,
  engineState: () => ({ engine: null, tried: [], failures: [] }),
  async dispose() {},
};

afterEach(() => { document.body.replaceChildren(); });

describe('project-directory read fallback', () => {
  it('on NOT_FOUND retries through extension service with session directory; uses returned source', async () => {
    const h = createHarness();
    const root = document.createElement('div');
    document.body.appendChild(root);

    // simulate session-directory miss
    const originalReadText = h.files.readText;
    h.files.readText = async (p: string): Promise<string> => {
      void originalReadText;
      throw Object.assign(new Error(`read ${p}: file not found`), { code: 'NOT_FOUND' });
    };

    const serviceCalls: Array<{ method: string; path: string; body?: string }> = [];
    h.host.serviceRequest = async (req) => {
      serviceCalls.push(req as { method: string; path: string; body?: string });
      return { status: 200, body: JSON.stringify({ content: 'a -> b' }) };
    };

    const proposals = createProposalService({ files: h.files, store: h.store, bus: h.bus, actor: userActor });
    const app = createApp({
      host: h.host, bus: createBus(), renderer: okRenderer, files: h.files, store: h.store, settings: h.settings, proposals,
      createInteraction: () => ({ attach() {}, detach() {}, select() {}, selected: () => null, destroy() {} }),
      surface: 'block', doc: document, root,
    } as never);

    await app.open('examples/architecture.d2');

    expect(serviceCalls.length).toBeGreaterThan(0);
    const call = serviceCalls.find((c) => c.path === '/read-d2')!;
    expect(call.method).toBe('POST');
    const body = JSON.parse(call.body ?? '{}') as { file?: string; directory?: string | null };
    expect(body.file).toBe('examples/architecture.d2');
    expect(typeof body.directory === 'string' || body.directory === null).toBe(true);
    expect((root.querySelector('.d2-source') as HTMLTextAreaElement).value).toBe('a -> b');
  });

  it('non-NOT_FOUND errors are not retried', async () => {
    const h = createHarness();
    const root = document.createElement('div');
    document.body.appendChild(root);
    h.files.readText = async () => { throw Object.assign(new Error('access denied'), { code: 'DENIED' }); };
    let serviceCalled = false;
    h.host.serviceRequest = async () => { serviceCalled = true; return { status: 200, body: '{}' }; };
    const proposals = createProposalService({ files: h.files, store: h.store, bus: h.bus, actor: userActor });
    const app = createApp({
      host: h.host, bus: createBus(), renderer: okRenderer, files: h.files, store: h.store, settings: h.settings, proposals,
      createInteraction: () => ({ attach() {}, detach() {}, select() {}, selected: () => null, destroy() {} }),
      surface: 'block', doc: document, root,
    } as never);
    await app.open('examples/architecture.d2');
    expect(serviceCalled).toBe(false);
  });
});
