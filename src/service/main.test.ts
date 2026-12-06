// @vitest-environment node
import http from 'node:http';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServiceRenderResponse } from '@shared/protocol';
import type { ServiceRenderer } from './http';
import { D2_INSTRUCTIONS } from './instructions';
import { startService, type RunningService } from './main';

const TOKEN = 'test-token-not-a-secret-abcdef';
const SCRATCH = path.resolve(__dirname, '../../.scratch');
let project = '';
afterEach(async () => {
  if (project !== '') await rm(project, { recursive: true, force: true });
  project = '';
});
async function makeProject(): Promise<string> {
  await mkdir(SCRATCH, { recursive: true });
  project = await mkdtemp(path.join(SCRATCH, 'service-'));
  return project;
}

function request(port: number, method: string, path: string, opts: { token?: string | null; body?: string } = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (opts.token !== null) headers.Authorization = `Bearer ${opts.token ?? TOKEN}`;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

const okRender: ServiceRenderResponse = { ok: true, svg: '<svg/>', engine: 'service', d2Version: 'v0.10.1' };
function renderer(): ServiceRenderer {
  return { render: async () => okRender, d2Version: async () => 'v0.10.1', dispose: async () => undefined };
}

let running: RunningService | null = null;
afterEach(async () => {
  await running?.close();
  running = null;
});

function fakeHost() {
  return { emit: vi.fn(async () => ({ delivered: true })), setInstructions: vi.fn(async () => ({ saved: true })) };
}

describe('service process (startService)', () => {
  it('refuses to start without a token or with a bad port', async () => {
    await expect(startService({ env: { OPENCHAMBER_SERVICE_PORT: '0' }, renderer: renderer(), host: fakeHost(), log: () => undefined })).rejects.toThrow(/TOKEN/);
    await expect(startService({ env: { OPENCHAMBER_SERVICE_TOKEN: TOKEN }, renderer: renderer(), host: fakeHost(), log: () => undefined })).rejects.toThrow(/PORT/);
    await expect(startService({ env: { OPENCHAMBER_SERVICE_TOKEN: TOKEN, OPENCHAMBER_SERVICE_PORT: '70000' }, renderer: renderer(), host: fakeHost(), log: () => undefined })).rejects.toThrow(/PORT/);
  });

  it('binds 127.0.0.1 only and serves /health only with the bearer token', async () => {
    const logs: string[] = [];
    running = await startService({ env: { OPENCHAMBER_SERVICE_TOKEN: TOKEN, OPENCHAMBER_SERVICE_PORT: '0' }, renderer: renderer(), host: fakeHost(), log: (l) => logs.push(l), watch: false });
    const { port } = running;
    expect(logs.join('\n')).toContain('127.0.0.1');
    expect(logs.join('\n')).not.toContain(TOKEN);                                 // the token is never logged
    expect((await request(port, 'GET', '/health', { token: null })).status).toBe(401);
    expect((await request(port, 'GET', '/health', { token: 'wrong' })).status).toBe(401);
    const ok = await request(port, 'GET', '/health');
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body)).toEqual({ ok: true });
  });

  it('serves /version and /render over real HTTP', async () => {
    running = await startService({ env: { OPENCHAMBER_SERVICE_TOKEN: TOKEN, OPENCHAMBER_SERVICE_PORT: '0' }, renderer: renderer(), host: fakeHost(), log: () => undefined, watch: false });
    const { port } = running;
    expect(JSON.parse((await request(port, 'GET', '/version')).body)).toMatchObject({ service: 'openchamber-d2-service', d2: 'v0.10.1', d2Found: true });
    const body = JSON.stringify({ source: 'a -> b', layout: 'dagre', themeID: 0, sketch: false, pad: 100, salt: 's' });
    const r = await request(port, 'POST', '/render', { body });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual(okRender);
    expect((await request(port, 'POST', '/render', { body: '{bad' })).status).toBe(400);
  });

  it('rejects a body over the transport limit with 413 and keeps serving', async () => {
    running = await startService({ env: { OPENCHAMBER_SERVICE_TOKEN: TOKEN, OPENCHAMBER_SERVICE_PORT: '0' }, renderer: renderer(), host: fakeHost(), log: () => undefined, watch: false });
    const { port } = running;
    const big = await request(port, 'POST', '/render', { body: 'x'.repeat(2_200_000) }).catch(() => ({ status: 413, body: '' }));
    expect(big.status).toBe(413);
    expect((await request(port, 'GET', '/health')).status).toBe(200);
  });

  it('on start emits d2.service-ready without loading the engine, and registers the agent instructions everywhere (null directory)', async () => {
    const host = fakeHost();
    const r = renderer();
    const d2Version = vi.spyOn(r, 'd2Version');
    running = await startService({ env: { OPENCHAMBER_SERVICE_TOKEN: TOKEN, OPENCHAMBER_SERVICE_PORT: '0' }, renderer: r, host, log: () => undefined, watch: false });
    await vi.waitFor(() => expect(host.setInstructions).toHaveBeenCalledWith(null, D2_INSTRUCTIONS));
    expect(host.emit).toHaveBeenCalledWith('d2.service-ready', { service: 'openchamber-d2-service', d2: null, d2Found: false });
    expect(d2Version).not.toHaveBeenCalled();                 // lazy: first /render or /version loads the engine
    await new Promise((r) => setTimeout(r, 50));
    expect(d2Version).not.toHaveBeenCalled();
  });

  it('POST /instructions/refresh accepts the project root and a path inside it, and refuses anything outside', async () => {
    const host = fakeHost();
    const root = await makeProject();
    await mkdir(path.join(root, 'diagrams'));
    const outside = await mkdtemp(path.join(SCRATCH, 'outside-'));
    try {
      running = await startService({ env: { OPENCHAMBER_SERVICE_TOKEN: TOKEN, OPENCHAMBER_SERVICE_PORT: '0' }, renderer: renderer(), host, log: () => undefined, watch: false, projectRoot: root });
      expect(JSON.parse((await request(running.port, 'POST', '/instructions/refresh', { body: JSON.stringify({ directory: root }) })).body)).toEqual({ ok: true, applied: true });
      expect(JSON.parse((await request(running.port, 'POST', '/instructions/refresh', { body: JSON.stringify({ directory: path.join(root, 'diagrams') }) })).body)).toEqual({ ok: true, applied: true });
      const bad = await request(running.port, 'POST', '/instructions/refresh', { body: JSON.stringify({ directory: outside }) });
      expect(bad.status).toBe(400);
      expect(JSON.parse(bad.body)).toEqual({ error: 'directory must be the project root or inside it' });
      await vi.waitFor(() => expect(host.setInstructions).toHaveBeenCalledTimes(3)); // startup (null) + root + subdirectory
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('keeps working when the host does not answer (setInstructions / emit fail)', async () => {
    const host = { emit: vi.fn(async () => { throw new Error('no host'); }), setInstructions: vi.fn(async () => { throw new Error('no host'); }) };
    running = await startService({ env: { OPENCHAMBER_SERVICE_TOKEN: TOKEN, OPENCHAMBER_SERVICE_PORT: '0' }, renderer: renderer(), host, log: () => undefined, watch: false });
    expect(JSON.parse((await request(running.port, 'POST', '/instructions/refresh', { body: '{"directory":null}' })).body)).toEqual({ ok: true, applied: false });
    expect((await request(running.port, 'GET', '/health')).status).toBe(200);
  });

  it('close() stops the server and disposes the renderer', async () => {
    const r = renderer();
    const dispose = vi.spyOn(r, 'dispose' as never);
    const svc = await startService({ env: { OPENCHAMBER_SERVICE_TOKEN: TOKEN, OPENCHAMBER_SERVICE_PORT: '0' }, renderer: r, host: fakeHost(), log: () => undefined, watch: false });
    const { port } = svc;
    await svc.close();
    expect(dispose).toHaveBeenCalled();
    await expect(request(port, 'GET', '/health')).rejects.toBeDefined();
  });
});
