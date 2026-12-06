// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { ServiceRenderRequest, ServiceRenderResponse } from '@shared/protocol';
import { bearerMatches, createServiceHandler, MAX_BODY_CHARS, parseRenderRequest, type ServiceRenderer } from './http';
import { OutsideProjectError } from './project-root';

const TOKEN = 'test-token-not-a-secret-0123456789';
const auth = { authorization: `Bearer ${TOKEN}` };
const goodReq: ServiceRenderRequest = { source: 'a -> b', layout: 'dagre', themeID: 0, sketch: false, pad: 100, salt: 'abc-1' };

function fakeRenderer(over: Partial<ServiceRenderer> = {}): ServiceRenderer & { render: ReturnType<typeof vi.fn> } {
  return {
    render: vi.fn(async (): Promise<ServiceRenderResponse> => ({ ok: true, svg: '<svg/>', engine: 'service', d2Version: 'v0.10.1' })),
    d2Version: async () => 'v0.10.1',
    ...over,
  } as ServiceRenderer & { render: ReturnType<typeof vi.fn> };
}

function handler(over: { renderer?: ServiceRenderer; refresh?: (d: string | null) => Promise<boolean> } = {}) {
  const renderer = over.renderer ?? fakeRenderer();
  const h = createServiceHandler({ token: TOKEN, renderer, version: { service: 'svc' }, ...(over.refresh ? { refreshInstructions: over.refresh } : {}) });
  return { h, renderer };
}

describe('bearerMatches', () => {
  it('accepts exactly Bearer <token>', () => {
    expect(bearerMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`Bearer   ${TOKEN}  `, TOKEN)).toBe(true);
  });
  it.each([
    [undefined],
    [''],
    ['Bearer'],
    ['Bearer '],
    [TOKEN],
    ['Basic ' + TOKEN],
    ['Bearer ' + TOKEN + 'x'],
    ['Bearer ' + TOKEN.slice(1)],
    ['Bearer a b'],
    ['Bearer ' + TOKEN + ' extra'],
  ])('rejects %j', (header) => {
    expect(bearerMatches(header, TOKEN)).toBe(false);
  });
  it('never matches an empty configured token', () => {
    expect(bearerMatches('Bearer ', '')).toBe(false);
    expect(bearerMatches('Bearer x', '')).toBe(false);
  });
});

describe('service handler: auth', () => {
  it('every route needs the bearer token', async () => {
    const { h, renderer } = handler();
    for (const [method, path] of [['GET', '/health'], ['GET', '/version'], ['POST', '/render'], ['POST', '/instructions/refresh'], ['GET', '/nope']] as const) {
      const noAuth = await h({ method, path, headers: {}, body: '{}' });
      expect(noAuth.status).toBe(401);
      const wrong = await h({ method, path, headers: { authorization: 'Bearer wrong' }, body: '{}' });
      expect(wrong.status).toBe(401);
      expect(JSON.parse(wrong.body)).toEqual({ error: 'unauthorized' });
    }
    expect(renderer.render).not.toHaveBeenCalled();
  });
});

describe('service handler: routes', () => {
  it('GET /health -> {ok:true}', async () => {
    const { h } = handler();
    const r = await h({ method: 'GET', path: '/health', headers: auth, body: '' });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: true });
  });

  it('GET /version -> ServiceVersion with d2 from the renderer; d2Found false when it cannot load', async () => {
    const { h } = handler();
    expect(JSON.parse((await h({ method: 'GET', path: '/version', headers: auth, body: '' })).body)).toEqual({ service: 'svc', d2: 'v0.10.1', d2Found: true });
    const { h: h2 } = handler({ renderer: fakeRenderer({ d2Version: async () => { throw new Error('x'); } }) });
    expect(JSON.parse((await h2({ method: 'GET', path: '/version', headers: auth, body: '' })).body)).toEqual({ service: 'svc', d2: null, d2Found: false });
  });

  it('POST /render passes a validated request through and returns the renderer response as-is', async () => {
    const { h, renderer } = handler();
    const r = await h({ method: 'POST', path: '/render', headers: auth, body: JSON.stringify(goodReq) });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: true, svg: '<svg/>', engine: 'service', d2Version: 'v0.10.1' });
    expect(renderer.render).toHaveBeenCalledWith(goodReq);
  });

  it('POST /render returns D2 errors as 200 with ok:false', async () => {
    const err: ServiceRenderResponse = { ok: false, code: 'D2_INVALID', message: 'bad (line 1)', diagnostics: [{ severity: 'error', message: 'bad', line: 1 }] };
    const { h } = handler({ renderer: fakeRenderer({ render: async () => err }) });
    const r = await h({ method: 'POST', path: '/render', headers: auth, body: JSON.stringify(goodReq) });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual(err);
  });

  it('POST /render: TOO_LARGE for a source over the cap, renderer never called', async () => {
    const { h, renderer } = handler();
    const r = await h({ method: 'POST', path: '/render', headers: auth, body: JSON.stringify({ ...goodReq, source: 'x'.repeat(512_001) }) });
    expect(JSON.parse(r.body)).toMatchObject({ ok: false, code: 'TOO_LARGE' });
    expect(renderer.render).not.toHaveBeenCalled();
  });

  it.each([
    ['not json', '{nope'],
    ['array', '[]'],
    ['empty source', JSON.stringify({ ...goodReq, source: '' })],
    ['source number', JSON.stringify({ ...goodReq, source: 5 })],
    ['bad layout', JSON.stringify({ ...goodReq, layout: 'tala' })],
    ['themeID too big', JSON.stringify({ ...goodReq, themeID: 1000 })],
    ['themeID float', JSON.stringify({ ...goodReq, themeID: 1.5 })],
    ['pad negative', JSON.stringify({ ...goodReq, pad: -1 })],
    ['pad too big', JSON.stringify({ ...goodReq, pad: 501 })],
    ['sketch string', JSON.stringify({ ...goodReq, sketch: 'no' })],
    ['salt uppercase', JSON.stringify({ ...goodReq, salt: 'ABC' })],
    ['salt injection', JSON.stringify({ ...goodReq, salt: '"><script>' })],
    ['salt too long', JSON.stringify({ ...goodReq, salt: 'a'.repeat(41) })],
    ['themeMode bad', JSON.stringify({ ...goodReq, themeMode: 'neon' })],
    ['darkThemeID bad', JSON.stringify({ ...goodReq, darkThemeID: -2 })],
  ])('POST /render rejects %s with 400 and never renders', async (_n, body) => {
    const { h, renderer } = handler();
    const r = await h({ method: 'POST', path: '/render', headers: auth, body });
    expect(r.status).toBe(400);
    expect(JSON.parse(r.body)).toHaveProperty('error');
    expect(renderer.render).not.toHaveBeenCalled();
  });

  it('parseRenderRequest accepts the optional fields and nulls', () => {
    expect(parseRenderRequest({ ...goodReq, themeMode: 'dark', darkThemeID: 200 })).toMatchObject({ ok: true, req: { themeMode: 'dark', darkThemeID: 200 } });
    expect(parseRenderRequest({ ...goodReq, darkThemeID: null })).toMatchObject({ ok: true, req: { darkThemeID: null } });
    expect(parseRenderRequest({ ...goodReq, salt: '' })).toMatchObject({ ok: true });
  });

  it('POST /instructions/refresh calls back with the directory and reports applied', async () => {
    const refresh = vi.fn(async () => true);
    const { h } = handler({ refresh });
    const r = await h({ method: 'POST', path: '/instructions/refresh', headers: auth, body: JSON.stringify({ directory: '/proj' }) });
    expect(JSON.parse(r.body)).toEqual({ ok: true, applied: true });
    expect(refresh).toHaveBeenCalledWith('/proj');
    await h({ method: 'POST', path: '/instructions/refresh', headers: auth, body: JSON.stringify({ directory: null }) });
    expect(refresh).toHaveBeenLastCalledWith(null);
  });

  it('POST /instructions/refresh without a callback -> applied:false; bad bodies -> 400', async () => {
    const { h } = handler();
    expect(JSON.parse((await h({ method: 'POST', path: '/instructions/refresh', headers: auth, body: '{"directory":null}' })).body)).toEqual({ ok: true, applied: false });
    for (const body of ['{}', '{"directory":5}', '[]', 'x', JSON.stringify({ directory: 'x'.repeat(5000) })]) {
      expect((await h({ method: 'POST', path: '/instructions/refresh', headers: auth, body })).status).toBe(400);
    }
  });

  it('POST /instructions/refresh maps a directory outside the project to 400', async () => {
    const { h } = handler({ refresh: async () => { throw new OutsideProjectError(); } });
    const r = await h({ method: 'POST', path: '/instructions/refresh', headers: auth, body: JSON.stringify({ directory: '/elsewhere' }) });
    expect(r.status).toBe(400);
    expect(JSON.parse(r.body)).toEqual({ error: 'directory must be the project root or inside it' });
  });

  it('unknown route 404, wrong method 405, query string ignored, oversize body 413', async () => {
    const { h } = handler();
    expect((await h({ method: 'GET', path: '/unknown', headers: auth, body: '' })).status).toBe(404);
    expect((await h({ method: 'POST', path: '/health', headers: auth, body: '' })).status).toBe(405);
    expect((await h({ method: 'GET', path: '/render', headers: auth, body: '' })).status).toBe(405);
    expect((await h({ method: 'GET', path: '/health?x=1', headers: auth, body: '' })).status).toBe(200);
    expect((await h({ method: 'POST', path: '/render', headers: auth, body: 'x'.repeat(MAX_BODY_CHARS + 1) })).status).toBe(413);
  });

  it('a throwing renderer yields a generic 500 with no internals', async () => {
    const { h } = handler({ renderer: fakeRenderer({ render: async () => { throw new Error('secret internal path /x/y'); } }) });
    const r = await h({ method: 'POST', path: '/render', headers: auth, body: JSON.stringify(goodReq) });
    expect(r.status).toBe(500);
    expect(r.body).toBe('{"error":"internal error"}');
  });
});
