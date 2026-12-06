// HostPort adapter over the SDK host client (DESIGN.md §3.1, §10 Task D).
//
// `createHostPort(host)` takes the object returned by `connectHost()` from `@openchamber/sdk`
// (typed `unknown` on purpose: this module never imports the SDK, so it stays testable in Node and the
// page bundle keeps a single SDK import in `src/ui`). It narrows the SDK surface to the typed `HostPort`
// subset, never throws synchronously for a missing optional method, and turns every missing method into a
// rejected promise carrying a `HostRequestError`-like `code` so callers can use one error path.
//
// Documented SDK calls only. Optional SDK parameters we deliberately do not use in v1 (`storage` options /
// scope, `openSurface` options) are never passed (DESIGN.md §11 U7, U17).

import type {
  HostPort,
  JsonValue,
  ReadyContext,
  SessionSnapshot,
  SurfaceKind,
  Unsub,
} from '@shared/contracts';
import type { D2BlockArgs } from '@shared/protocol';

type Fn = (...args: never[]) => unknown;
type Rec = Record<string, unknown>;

const SURFACES: readonly SurfaceKind[] = ['panel', 'dialog', 'page', 'status', 'file', 'block', 'background', 'popover'];
const SERVICE_STATES = ['stopped', 'starting', 'ready', 'failed'] as const;

/** Error raised by the adapter itself; mirrors the SDK `HostRequestError` (`code` is a `HostRequestErrorCode`). */
export class HostPortError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'HostPortError';
    this.code = code;
  }
}

/** `code` of any thrown value (SDK `HostRequestError` or `HostPortError`), or `undefined`. */
export function errorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null) {
    const c = (err as Rec).code;
    if (typeof c === 'string') return c;
  }
  return undefined;
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return 'unknown error';
}

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null;
}

function isSurface(v: unknown): v is SurfaceKind {
  return typeof v === 'string' && (SURFACES as readonly string[]).includes(v);
}

function narrowSession(v: unknown): SessionSnapshot | null {
  if (!isRec(v) || typeof v.id !== 'string') return null;
  const s: SessionSnapshot = { id: v.id };
  if (typeof v.title === 'string') s.title = v.title;
  if (typeof v.busy === 'boolean') s.busy = v.busy;
  return s;
}

function narrowTokens(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (isRec(v)) for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out[k] = x;
  return out;
}

/** Narrow the SDK `HostReadyContext` to `ReadyContext`; the untouched context stays in `raw`. */
export function narrowReady(raw: unknown): ReadyContext {
  const c: Rec = isRec(raw) ? raw : {};
  const theme: Rec = isRec(c.theme) ? c.theme : {};
  const ctx: ReadyContext = {
    surface: isSurface(c.surface) ? c.surface : 'panel',
    theme: { mode: theme.mode === 'dark' ? 'dark' : 'light', tokens: narrowTokens(theme.tokens) },
    locale: typeof c.locale === 'string' ? c.locale : 'en',
    directory: typeof c.directory === 'string' ? c.directory : null,
    session: narrowSession(c.session),
    raw,
  };
  if (isRec(c.features)) {
    const f: { deviceStorage?: boolean; sessionLinks?: boolean } = {};
    if (c.features.deviceStorage === true) f.deviceStorage = true;
    // UNCONFIRMED name (§11 U17): the SDK groups session-link features under its own keys; map any truthy one.
    if (c.features.sessionLinks === true || c.features.sessionLink === true) f.sessionLinks = true;
    ctx.features = f;
  }
  if (isRec(c.device)) {
    const d = c.device;
    const form = d.formFactor === 'phone' || d.formFactor === 'tablet' || d.formFactor === 'desktop' ? d.formFactor : null;
    const pointer = d.pointer === 'coarse' || d.pointer === 'fine' ? d.pointer : null;
    if (form && pointer) ctx.device = { formFactor: form, pointer };
  }
  return ctx;
}

function narrowBlock(v: unknown): { args: D2BlockArgs; answered: boolean } {
  const c: Rec = isRec(v) ? v : {};
  const args: D2BlockArgs = {};
  if (isRec(c.args)) {
    // Block args are model-written (untrusted, §4.6): keep only the three known string fields.
    if (typeof c.args.file === 'string') args.file = c.args.file;
    if (typeof c.args.source === 'string') args.source = c.args.source;
    if (typeof c.args.title === 'string') args.title = c.args.title;
  }
  return { args, answered: typeof c.answered === 'string' };
}

export function createHostPort(host: unknown): HostPort {
  const h: Rec = isRec(host) ? host : {};

  function method(name: string): Fn | undefined {
    const f = h[name];
    return typeof f === 'function' ? (f as Fn).bind(host) : undefined;
  }

  /** Call an async host method; a missing method rejects with `UNSUPPORTED`. Passes arguments untouched. */
  async function call<T>(name: string, ...args: unknown[]): Promise<T> {
    const f = method(name);
    if (!f) throw new HostPortError('UNSUPPORTED', `host.${name} is not available`);
    return (await (f as (...a: unknown[]) => unknown)(...args)) as T;
  }

  function subscribe(name: string, listener: (v: unknown) => void): Unsub {
    const f = method(name);
    if (!f) return () => undefined;
    let r: unknown;
    try {
      r = (f as (l: (v: unknown) => void) => unknown)(listener);
    } catch {
      return () => undefined;
    }
    // `onBlock` etc. return an unsubscribe function directly; some SDK `on*` calls return a promise of one.
    if (typeof r === 'function') return r as Unsub;
    if (isRec(r) && typeof (r as { then?: unknown }).then === 'function') {
      let stopped = false;
      let off: Unsub | undefined;
      (r as unknown as Promise<unknown>).then(
        (u) => {
          if (typeof u === 'function') {
            if (stopped) (u as Unsub)();
            else off = u as Unsub;
          }
        },
        () => undefined,
      );
      return () => {
        stopped = true;
        off?.();
      };
    }
    return () => undefined;
  }

  // `host.storage` is an object with get/set/keys/delete; bind it explicitly (no `options`/`scope`, §11 U7).
  const rawStorage = isRec(h.storage) ? h.storage : null;
  const st = (name: 'get' | 'set' | 'keys' | 'delete'): ((...a: unknown[]) => Promise<unknown>) => {
    const f = rawStorage?.[name];
    if (typeof f !== 'function') {
      return async () => {
        throw new HostPortError('NOT_GRANTED', 'host.storage is not available');
      };
    }
    return async (...a: unknown[]) => (f as (...x: unknown[]) => unknown).apply(rawStorage, a);
  };
  const storage: HostPort['storage'] = {
    get: async (key) => (await st('get')(key)) as JsonValue | undefined,
    set: async (key, value) => {
      await st('set')(key, value);
    },
    keys: async () => {
      const r = await st('keys')();
      return Array.isArray(r) ? r.filter((k): k is string => typeof k === 'string') : [];
    },
    delete: async (key) => {
      await st('delete')(key);
    },
  };

  let disposed = false;

  const port: HostPort = {
    onReady: (fn) => subscribe('onReady', (ctx) => fn(narrowReady(ctx))),
    onDirectory: (fn) => subscribe('onDirectory', (d) => fn(typeof d === 'string' ? d : null)),
    onSession: (fn) => subscribe('onSession', (s) => fn(narrowSession(s))),

    readFile: async (path) => {
      const r = await call<Rec>('readFile', path);
      if (!isRec(r) || typeof r.content !== 'string') throw new HostPortError('HOST_REJECTED', 'readFile returned no content');
      return { content: r.content };
    },
    writeFile: async (path, content) => {
      await call('writeFile', path, content);
      return { written: true };
    },
    listDir: async (path) => {
      const r = await call<Rec>('listDir', path);
      const entries: Array<{ name: string; kind: 'file' | 'directory' | 'other' }> = [];
      if (isRec(r) && Array.isArray(r.entries)) {
        for (const e of r.entries as unknown[]) {
          if (!isRec(e) || typeof e.name !== 'string') continue;
          const kind = e.kind === 'file' || e.kind === 'directory' ? e.kind : 'other';
          entries.push({ name: e.name, kind });
        }
      }
      return { entries };
    },
    stat: async (path) => {
      const r = await call<Rec>('stat', path);
      const k = isRec(r) ? r.kind : undefined;
      const kind = k === 'file' || k === 'directory' || k === 'missing' ? k : 'other';
      const out: { kind: 'file' | 'directory' | 'other' | 'missing'; size?: number; mtime?: number } = { kind };
      if (isRec(r) && typeof r.size === 'number') out.size = r.size;
      if (isRec(r) && typeof r.mtime === 'number') out.mtime = r.mtime;
      return out;
    },
    storage,

    compose: async (a) => {
      await call('compose', a.mode === undefined ? { text: a.text } : { text: a.text, mode: a.mode });
    },
    prompt: async (a) => {
      const r = await call<Rec>('prompt', a.send === undefined ? { text: a.text } : { text: a.text, send: a.send });
      // SDK `PromptResult.sent` is 'sent' | 'no-model' | 'skipped' | 'failed'.
      return { sent: isRec(r) && r.sent === 'sent' };
    },

    serviceRequest: async (a) => {
      const req: Rec = { method: a.method, path: a.path };
      if (a.query !== undefined) req.query = a.query;
      if (a.body !== undefined) req.body = typeof a.body === 'string' ? a.body : JSON.stringify(a.body);
      const r = await call<Rec>('serviceRequest', req);
      return { status: isRec(r) && typeof r.status === 'number' ? r.status : 0, body: isRec(r) && typeof r.body === 'string' ? r.body : '' };
    },
    serviceStatus: async () => {
      const r = await call<Rec>('serviceStatus');
      const s = isRec(r) ? r.status : r;
      return (SERVICE_STATES as readonly unknown[]).includes(s) ? (s as (typeof SERVICE_STATES)[number]) : 'failed';
    },

    toast: (a) => {
      // Fire and forget: a failed toast must never break the calling flow.
      void call('toast', a).catch(() => undefined);
    },
    openUrl: (url) => {
      // Only explicit user actions call this, and only https (DESIGN.md §7.3).
      if (!/^https:\/\//i.test(url)) return;
      void call('openUrl', url).catch(() => undefined);
    },
    writeClipboard: async (text) => {
      await call('writeClipboard', text);
    },
    openSurface: async (id) => {
      await call('openSurface', id);
    },
    setBadge: (count) => {
      void call('setBadge', count).catch(() => undefined);
    },
    setHeight: (px) => {
      void call('setHeight', px).catch(() => undefined);
    },

    onBlock: (fn) => subscribe('onBlock', (b) => fn(narrowBlock(b))),
    answerBlock: async (text) => {
      await call('answerBlock', text);
    },
    onServiceEvent: (fn) =>
      subscribe('onServiceEvent', (e) => {
        if (isRec(e) && typeof e.topic === 'string') fn({ topic: e.topic, data: e.data });
      }),

    capabilities: () => ({
      // Adapter-local feature detection (§11 U17): a capability is "present" when the SDK method exists.
      // Grants are only known when a call is rejected with NOT_GRANTED, which callers handle.
      prompt: typeof h.prompt === 'function',
      files: typeof h.readFile === 'function' && typeof h.writeFile === 'function',
      service: typeof h.serviceRequest === 'function',
      blocks: typeof h.onBlock === 'function',
    }),

    dispose: () => {
      if (disposed) return;
      disposed = true;
      const f = method('dispose');
      try {
        f?.();
      } catch {
        /* disposing twice or while disconnected is not an error */
      }
    },
  };
  return port;
}
