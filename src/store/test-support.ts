// Shared test fixtures for the store tests (Task D). Test-only: imported by *.test.ts, never by shipped code.
//
// `createMemoryHost` is a faithful in-memory stand-in for the SDK host: it enforces the documented limits
// (path rules, 2 000 000-char files, storage key 1..128 chars, value <= 64 KiB, 2000 keys / 2 MiB) and
// throws `HostPortError` with the same `code`s, so the real adapters, file backend, storage, sync and
// proposal code run unchanged against it.

import type { DiagramRef, HostPort, JsonValue, ReadyContext, SessionSnapshot, Settings, SettingsStore } from '@shared/contracts';
import { HOST_WRITE_MAX_CHARS, STORAGE_KEY_MAX_CHARS, STORAGE_MAX_KEYS, STORAGE_NAMESPACE_MAX_BYTES, STORAGE_VALUE_MAX_BYTES } from '@shared/constants';
import { utf8ByteLength } from '@shared/hash';
import type { AppBus, AppEvents } from '@shared/protocol';
import type { Actor, Annotation, DiagramState, ISODate, ThreadMessage } from '@shared/types';
import { createChunkedStorage } from './storage';
import { createFileBackend } from './file-backend';
import { HostPortError } from './host-adapter';
import { DEFAULT_SETTINGS } from './settings';
import { createAnnotationStore } from './sync';

export const userActor: Actor = { kind: 'user' };
export const agentActor: Actor = { kind: 'agent', name: 'opencode' };

export interface MemoryHost extends HostPort {
  files: Map<string, string>;
  storageData: Map<string, JsonValue>;
  composed: Array<{ text: string; mode?: 'append' | 'replace' }>;
  /** Make every `writeFile` fail with this host error code. */
  failWrites: string | null;
  /** Make every `host.storage.*` call fail with this host error code. */
  failStorage: string | null;
  /** Number of `readFile` / `writeFile` / `stat` calls so far. */
  calls: { read: number; write: number; stat: number; list: number };
  /** Write a file the way another process would (bumps mtime, no host checks). */
  externalWrite(path: string, content: string): void;
  externalDelete(path: string): void;
  fireReady(ctx?: Partial<ReadyContext>): void;
  fireDirectory(d: string | null): void;
}

function badPath(p: string): boolean {
  return (
    typeof p !== 'string' ||
    p.length === 0 ||
    p.length > 1024 ||
    p.includes('\u0000') ||
    p.includes('\\') ||
    p.startsWith('/') ||
    p.startsWith('~') ||
    p.split('/').includes('..')
  );
}

export function createMemoryHost(initialFiles: Record<string, string> = {}): MemoryHost {
  const files = new Map<string, string>(Object.entries(initialFiles));
  const mtimes = new Map<string, number>();
  let clock = 1000;
  for (const k of files.keys()) mtimes.set(k, clock++);
  const storageData = new Map<string, JsonValue>();
  const readyFns = new Set<(c: ReadyContext) => void>();
  const dirFns = new Set<(d: string | null) => void>();
  const sessionFns = new Set<(s: SessionSnapshot | null) => void>();
  const h: MemoryHost = {
    files,
    storageData,
    composed: [],
    failWrites: null,
    failStorage: null,
    calls: { read: 0, write: 0, stat: 0, list: 0 },
    externalWrite(path, content) {
      files.set(path, content);
      mtimes.set(path, clock++);
    },
    externalDelete(path) {
      files.delete(path);
      mtimes.delete(path);
    },
    fireReady(ctx = {}) {
      const full: ReadyContext = { surface: 'panel', theme: { mode: 'light', tokens: {} }, locale: 'en', directory: '/proj', session: null, raw: {}, ...ctx };
      for (const f of [...readyFns]) f(full);
    },
    fireDirectory(d) {
      for (const f of [...dirFns]) f(d);
    },

    onReady: (fn) => (readyFns.add(fn), () => readyFns.delete(fn)),
    onDirectory: (fn) => (dirFns.add(fn), () => dirFns.delete(fn)),
    onSession: (fn) => (sessionFns.add(fn), () => sessionFns.delete(fn)),

    async readFile(path) {
      h.calls.read++;
      if (badPath(path)) throw new HostPortError('BAD_PATH', 'bad path');
      const c = files.get(path);
      if (c === undefined) throw new HostPortError('NOT_FOUND', 'not found');
      return { content: c };
    },
    async writeFile(path, content) {
      h.calls.write++;
      if (h.failWrites) throw new HostPortError(h.failWrites, 'write failed');
      if (badPath(path)) throw new HostPortError('BAD_PATH', 'bad path');
      if (content.length > HOST_WRITE_MAX_CHARS) throw new HostPortError('FILE_TOO_LARGE', 'too large');
      files.set(path, content);
      mtimes.set(path, clock++);
      return { written: true };
    },
    async listDir(path) {
      h.calls.list++;
      if (path !== '.' && badPath(path)) throw new HostPortError('BAD_PATH', 'bad path');
      const prefix = path === '.' ? '' : `${path}/`;
      const seen = new Map<string, 'file' | 'directory'>();
      for (const f of files.keys()) {
        if (!f.startsWith(prefix)) continue;
        const rest = f.slice(prefix.length);
        const i = rest.indexOf('/');
        if (i < 0) seen.set(rest, 'file');
        else seen.set(rest.slice(0, i), 'directory');
      }
      return { entries: [...seen].map(([name, kind]) => ({ name, kind })) };
    },
    async stat(path) {
      h.calls.stat++;
      if (badPath(path)) throw new HostPortError('BAD_PATH', 'bad path');
      const c = files.get(path);
      if (c === undefined) return { kind: 'missing' };
      return { kind: 'file', size: utf8ByteLength(c), mtime: mtimes.get(path) ?? 0 };
    },

    storage: {
      async get(key) {
        if (h.failStorage) throw new HostPortError(h.failStorage, 'storage failed');
        return storageData.get(key);
      },
      async set(key, value) {
        if (h.failStorage) throw new HostPortError(h.failStorage, 'storage failed');
        if (key.length < 1 || key.length > STORAGE_KEY_MAX_CHARS) throw new HostPortError('HOST_REJECTED', 'bad storage key');
        const bytes = utf8ByteLength(JSON.stringify(value));
        if (bytes > STORAGE_VALUE_MAX_BYTES) throw new HostPortError('HOST_REJECTED', `storage value too large (${bytes} bytes)`);
        const next = new Map(storageData).set(key, value);
        if (next.size > STORAGE_MAX_KEYS) throw new HostPortError('HOST_REJECTED', 'too many storage keys');
        let total = 0;
        for (const [k, v] of next) total += k.length + utf8ByteLength(JSON.stringify(v));
        if (total > STORAGE_NAMESPACE_MAX_BYTES) throw new HostPortError('HOST_REJECTED', 'storage namespace full');
        storageData.set(key, value);
      },
      async keys() {
        if (h.failStorage) throw new HostPortError(h.failStorage, 'storage failed');
        return [...storageData.keys()];
      },
      async delete(key) {
        if (h.failStorage) throw new HostPortError(h.failStorage, 'storage failed');
        storageData.delete(key);
      },
    },

    async compose(a) {
      h.composed.push(a);
    },
    async prompt() {
      return { sent: true };
    },
    async serviceRequest() {
      return { status: 404, body: '' };
    },
    async serviceStatus() {
      return 'stopped';
    },
    toast() {},
    openUrl() {},
    async writeClipboard() {},
    async openSurface() {},
    setBadge() {},
    setHeight() {},
    onBlock: () => () => undefined,
    async answerBlock() {},
    onServiceEvent: () => () => undefined,
    capabilities: () => ({ prompt: true, files: true, service: true, blocks: true }),
    dispose() {},
  };
  return h;
}

export interface RecordingBus extends AppBus {
  events: Array<{ type: keyof AppEvents; payload: unknown }>;
  of<K extends keyof AppEvents>(type: K): Array<AppEvents[K]>;
}

export function createBus(): RecordingBus {
  const handlers = new Map<string, Set<(e: never) => void>>();
  const events: RecordingBus['events'] = [];
  return {
    events,
    of<K extends keyof AppEvents>(type: K): Array<AppEvents[K]> {
      return events.filter((e) => e.type === type).map((e) => e.payload as AppEvents[K]);
    },
    on(type, fn) {
      let set = handlers.get(type);
      if (!set) handlers.set(type, (set = new Set()));
      set.add(fn as (e: never) => void);
      return () => set.delete(fn as (e: never) => void);
    },
    emit(type, payload) {
      events.push({ type, payload });
      for (const fn of [...(handlers.get(type) ?? [])]) fn(payload as never);
    },
  };
}

export function createFakeSettings(patch: Partial<Settings> = {}): SettingsStore & { value: Settings } {
  const listeners = new Set<(s: Settings) => void>();
  const store = {
    value: { ...DEFAULT_SETTINGS, ...patch } as Settings,
    get: () => ({ ...store.value }),
    async set(p: Partial<Settings>) {
      store.value = { ...store.value, ...p };
      for (const fn of [...listeners]) fn({ ...store.value });
      return { ...store.value };
    },
    subscribe(fn: (s: Settings) => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
  return store;
}

/** A deterministic clock: each call returns the next millisecond after 2026-12-06T00:00:00.000Z. */
export function createClock(startMs = Date.parse('2026-12-06T00:00:00.000Z')): () => ISODate {
  let t = startMs;
  return () => new Date(t++).toISOString();
}

export function msg(id: string, author: 'user' | 'agent', text: string, createdAt: ISODate): ThreadMessage {
  return { id, author, text, createdAt };
}

export function annotation(id: string, path: string, by: Actor = userActor, at: ISODate = '2026-12-06T00:00:00.000Z', extra: Partial<Annotation> = {}): Annotation {
  return {
    id,
    target: { path, kind: 'node' },
    thread: [],
    resolved: false,
    createdBy: by,
    createdAt: at,
    updatedBy: by,
    updatedAt: at,
    rev: 1,
    ...extra,
  };
}

export const SAMPLE_D2 = 'a: A\nb: B\na -> b\n';
export const DIAGRAM_FILE = 'diagrams/arch.d2';
export const DIAGRAM_REF: DiagramRef = { diagramId: 'file:diagrams/arch.d2', file: DIAGRAM_FILE };

export interface Harness {
  host: MemoryHost;
  files: ReturnType<typeof createFileBackend>;
  storage: ReturnType<typeof createChunkedStorage>;
  settings: ReturnType<typeof createFakeSettings>;
  bus: RecordingBus;
  now: () => ISODate;
  store: ReturnType<typeof createAnnotationStore>;
  /** Build another store over the SAME host (a second page / reload). */
  another(actor?: Actor): ReturnType<typeof createAnnotationStore>;
}

export function createHarness(o: { files?: Record<string, string>; settings?: Partial<Settings>; actor?: Actor; projectKey?: string | null } = {}): Harness {
  const host = createMemoryHost({ [DIAGRAM_FILE]: SAMPLE_D2, ...(o.files ?? {}) });
  const files = createFileBackend(host, { directory: '/proj' });
  const storage = createChunkedStorage(host);
  const settings = createFakeSettings(o.settings);
  const bus = createBus();
  const now = createClock();
  const projectKey = o.projectKey === undefined ? 'proj123456ab' : o.projectKey;
  const build = (actor: Actor): ReturnType<typeof createAnnotationStore> =>
    createAnnotationStore({ files, storage, settings, bus, actor, projectKey: async () => projectKey, now });
  return { host, files, storage, settings, bus, now, store: build(o.actor ?? userActor), another: (a = userActor) => build(a) };
}

export function stateOf(h: Harness, ref: DiagramRef = DIAGRAM_REF): DiagramState {
  return h.store.get(ref);
}
