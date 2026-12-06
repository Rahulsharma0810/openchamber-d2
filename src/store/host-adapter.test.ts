import { describe, expect, it, vi } from 'vitest';
import { createHostPort, errorCode, HostPortError, narrowReady } from './host-adapter';

describe('narrowReady', () => {
  it('narrows the SDK context and keeps the raw object', () => {
    const raw = {
      theme: { mode: 'dark', tokens: { background: '#000', fontSize: 14, mono: 'x' } },
      locale: 'de',
      directory: '/p',
      session: { id: 's1', title: 'T', busy: true, extra: 1 },
      surface: 'page',
      connection: { connected: false, account: '' },
      settings: {},
      item: null,
      features: { deviceStorage: true },
      device: { formFactor: 'phone', pointer: 'coarse', insets: { top: 0, right: 0, bottom: 0, left: 0 }, keyboard: 0 },
    };
    const c = narrowReady(raw);
    expect(c).toMatchObject({ surface: 'page', locale: 'de', directory: '/p', session: { id: 's1', title: 'T', busy: true }, features: { deviceStorage: true }, device: { formFactor: 'phone', pointer: 'coarse' } });
    expect(c.theme).toEqual({ mode: 'dark', tokens: { background: '#000', mono: 'x' } });   // non-string tokens dropped
    expect(c.raw).toBe(raw);
  });

  it('tolerates junk', () => {
    const c = narrowReady(null);
    expect(c).toMatchObject({ surface: 'panel', locale: 'en', directory: null, session: null, theme: { mode: 'light' } });
  });
});

describe('createHostPort', () => {
  it('missing optional methods reject with UNSUPPORTED instead of throwing synchronously', async () => {
    const port = createHostPort({});
    await expect(port.readFile('a.d2')).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    await expect(port.compose({ text: 'x' })).rejects.toBeInstanceOf(HostPortError);
    expect(() => port.toast({ kind: 'info', message: 'x' })).not.toThrow();
    expect(port.capabilities()).toEqual({ prompt: false, files: false, service: false, blocks: false });
    const off = port.onReady(() => undefined);
    expect(typeof off).toBe('function');
    off();
  });

  it('missing host.storage -> NOT_GRANTED', async () => {
    const port = createHostPort({});
    await expect(port.storage.get('k')).rejects.toMatchObject({ code: 'NOT_GRANTED' });
  });

  it('passes files / storage calls through untouched (no options argument)', async () => {
    const storage = { get: vi.fn(async () => 5), set: vi.fn(async () => undefined), keys: vi.fn(async () => ['a', 7]), delete: vi.fn(async () => undefined) };
    const host = {
      storage,
      readFile: vi.fn(async () => ({ content: 'c' })),
      writeFile: vi.fn(async () => ({ written: true })),
      listDir: vi.fn(async () => ({ entries: [{ name: 'a.d2', kind: 'file' }, { name: 'x', kind: 'weird' }, { nope: 1 }] })),
      stat: vi.fn(async () => ({ kind: 'file', size: 3, mtime: 9 })),
    };
    const port = createHostPort(host);
    expect(await port.storage.get('k')).toBe(5);
    expect(storage.get).toHaveBeenCalledWith('k');
    await port.storage.set('k', { a: 1 });
    expect(storage.set).toHaveBeenCalledWith('k', { a: 1 });
    expect(await port.storage.keys()).toEqual(['a']);
    expect(await port.readFile('a.d2')).toEqual({ content: 'c' });
    expect(await port.writeFile('a.d2', 'x')).toEqual({ written: true });
    expect(await port.listDir('.')).toEqual({ entries: [{ name: 'a.d2', kind: 'file' }, { name: 'x', kind: 'other' }] });
    expect(await port.stat('a.d2')).toEqual({ kind: 'file', size: 3, mtime: 9 });
    expect(port.capabilities()).toMatchObject({ files: true });
  });

  it('propagates SDK error codes unchanged', async () => {
    const err = Object.assign(new Error('nope'), { code: 'NOT_FOUND' });
    const port = createHostPort({ readFile: async () => Promise.reject(err) });
    const e = await port.readFile('x.d2').catch((x: unknown) => x);
    expect(errorCode(e)).toBe('NOT_FOUND');
  });

  it('maps prompt / compose / serviceRequest / serviceStatus', async () => {
    const calls: unknown[] = [];
    const host = {
      compose: async (a: unknown) => void calls.push(['compose', a]),
      prompt: async (a: unknown) => (calls.push(['prompt', a]), { sent: 'no-model' }),
      serviceRequest: async (a: unknown) => (calls.push(['svc', a]), { status: 200, body: '{"ok":true}' }),
      serviceStatus: async () => ({ status: 'ready' }),
    };
    const port = createHostPort(host);
    await port.compose({ text: 'hi', mode: 'append' });
    await port.compose({ text: 'plain' });
    expect(await port.prompt({ text: 'go', send: true })).toEqual({ sent: false });
    expect(await port.serviceRequest({ method: 'POST', path: '/render', body: { a: 1 } })).toEqual({ status: 200, body: '{"ok":true}' });
    expect(await port.serviceStatus()).toBe('ready');
    expect(calls).toEqual([
      ['compose', { text: 'hi', mode: 'append' }],
      ['compose', { text: 'plain' }],
      ['prompt', { text: 'go', send: true }],
      ['svc', { method: 'POST', path: '/render', body: '{"a":1}' }],
    ]);
  });

  it('subscribes: direct unsubscribe fns and promise-returning subscriptions; block args are narrowed', async () => {
    let blockListener: ((b: unknown) => void) | undefined;
    const off = vi.fn();
    const host = {
      onBlock: (l: (b: unknown) => void) => ((blockListener = l), off),
      onDirectory: () => Promise.resolve(off),
    };
    const port = createHostPort(host);
    const seen: unknown[] = [];
    const un = port.onBlock((b) => seen.push(b));
    blockListener?.({ name: 'D2Diagram', args: { file: 'a.d2', source: 's', title: 't', evil: 'x' }, answered: 'yes' });
    blockListener?.({ args: 'junk' });
    expect(seen).toEqual([{ args: { file: 'a.d2', source: 's', title: 't' }, answered: true }, { args: {}, answered: false }]);
    un();
    expect(off).toHaveBeenCalledTimes(1);
    const un2 = port.onDirectory(() => undefined);
    await Promise.resolve();
    un2();
    await Promise.resolve();
    expect(off).toHaveBeenCalledTimes(2);
  });

  it('openUrl only forwards https URLs', () => {
    const openUrl = vi.fn(async () => undefined);
    const port = createHostPort({ openUrl });
    port.openUrl('http://example.invalid/x'); // offline-ok: test input, never requested
    port.openUrl('javascript:alert(1)');
    port.openUrl('data:text/html,x');
    port.openUrl('https://example.invalid/ok'); // offline-ok: test input, never requested
    expect(openUrl).toHaveBeenCalledTimes(1);
  });

  it('dispose is idempotent', () => {
    const dispose = vi.fn();
    const port = createHostPort({ dispose });
    port.dispose();
    port.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});
