// Annotation store: host.storage mirror + sidecar, merged (DESIGN.md §3.2, §4.1, §5.4, §5.5, §10 Task D).
//
// Per diagram (keyed by `diagramId`) the store keeps one in-memory `DiagramState`:
//   load     storage mirror  +  sidecar (source of truth when present)  ->  mergeDiagramState(sidecar, storage)
//   mutate   applyOp (shared, pure)  ->  notify subscribers  ->  write storage mirror  ->  write sidecar
//            (read-merge-write-verify, so agent writes made meanwhile are merged, never overwritten)
//   refresh  re-read the sidecar (poll via FileBackend.watch, or a service event) and merge agent changes in;
//            raises `agent:attention` when the agent added a proposal, highlight or message
// All work per diagram is serialised through one queue, so an op can never be lost to a concurrent refresh.
//
// Sidecar policy (Settings.sidecar): 'off' never touches the file; 'auto' writes it whenever there is content;
// 'ask' writes it only if one already exists on disk or the user confirmed (`confirmSidecar`) - until then
// `status().sidecar === 'ask-pending'`. A decline is remembered for the session only.

import type {
  AnnotationStore,
  AnnotationStoreDeps,
  DiagramRef,
  StorageIndexEntry,
  StoreStatus,
} from '@shared/contracts';
import { hashSource, utf8ByteLength } from '@shared/hash';
import { nowIso } from '@shared/ids';
import { applyOp, emptyState, mergeDiagramState, serializeSidecar } from '@shared/merge';
import type { StateOp } from '@shared/protocol';
import type { DiagramState, ISODate } from '@shared/types';
import { diagKey } from './storage';
import { readSidecar, sidecarPathFor, stateOfSidecar, writeSidecarMerged } from './sidecar';

type Origin = 'local' | 'sidecar' | 'storage';
type Listener = (s: DiagramState, origin: Origin) => void;
type SidecarStatus = 'unknown' | 'absent' | 'present' | 'read-only' | 'error';

interface Entry {
  ref: DiagramRef;
  state: DiagramState;
  loaded: boolean;
  loading: Promise<DiagramState> | null;
  dirty: boolean;
  sidecar: SidecarStatus;
  confirmed: boolean;
  declined: boolean;
  seenSeq: number;
  issues: Map<string, string>;
  lastSyncAt?: ISODate;
  listeners: Set<Listener>;
  unwatch: (() => void) | null;
  queue: Promise<unknown>;
  pk: string | null;
  dk: string | null;
}

const EPOCH = '1970-01-01T00:00:00.000Z';

/** Canonical text of the entity content only (not writeSeq/updatedAt/updatedBy): equal text <=> equal content. */
export function contentKey(s: DiagramState): string {
  return serializeSidecar(
    { ...s, writeSeq: 0, updatedAt: EPOCH, updatedBy: { kind: 'user' } },
    { file: '' },
  );
}

function hasContent(s: DiagramState): boolean {
  return s.annotations.length > 0 || s.highlights.length > 0 || s.proposals.length > 0;
}

function reasonOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function createAnnotationStore(deps: AnnotationStoreDeps): AnnotationStore & {
  refresh(ref: DiagramRef): Promise<boolean>;
  refreshFile(file: string): Promise<number>;
  dispose(): void;
} {
  const now = (): ISODate => (deps.now ? deps.now() : nowIso());
  const entries = new Map<string, Entry>();
  let indexQueue: Promise<unknown> = Promise.resolve();

  function entryFor(ref: DiagramRef): Entry {
    let e = entries.get(ref.diagramId);
    if (!e) {
      e = {
        ref,
        state: emptyState(ref.diagramId, deps.actor, now()),
        loaded: false,
        loading: null,
        dirty: false,
        sidecar: 'unknown',
        confirmed: false,
        declined: false,
        seenSeq: 0,
        issues: new Map(),
        listeners: new Set(),
        unwatch: null,
        queue: Promise.resolve(),
        pk: null,
        dk: null,
      };
      entries.set(ref.diagramId, e);
    } else if (ref.file !== undefined && e.ref.file === undefined) {
      e.ref = ref;
    }
    return e;
  }

  function enqueue<T>(e: Entry, fn: () => Promise<T>): Promise<T> {
    const run = e.queue.then(fn, fn);
    e.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  function issue(e: Entry, path: string, reason: string | null): void {
    if (reason === null) e.issues.delete(path);
    else e.issues.set(path, reason);
  }

  function emit(e: Entry, origin: Origin): void {
    for (const fn of [...e.listeners]) {
      try {
        fn(e.state, origin);
      } catch {
        /* a throwing subscriber must not break the others */
      }
    }
    try {
      deps.bus.emit('state:changed', { diagramId: e.state.diagramId, origin });
    } catch {
      /* bus consumers are not our concern */
    }
  }

  function sidecarEnabled(e: Entry): boolean {
    const mode = deps.settings.get().sidecar;
    if (mode === 'off' || !e.ref.file) return false;
    if (e.sidecar === 'read-only') return false;
    if (mode === 'auto') return true;
    return e.sidecar === 'present' || e.confirmed;       // 'ask'
  }

  async function sourceHashOf(file: string): Promise<string | undefined> {
    try {
      return await hashSource(await deps.files.readText(file));
    } catch {
      return undefined;
    }
  }

  async function touchIndex(e: Entry, inSidecar: boolean): Promise<void> {
    if (!e.pk || !e.dk) return;
    const pk = e.pk;
    const dk = e.dk;
    const entry: StorageIndexEntry = {
      diagramId: e.state.diagramId,
      projKey: pk,
      diagKey: dk,
      updatedAt: e.state.updatedAt,
      bytes: utf8ByteLength(JSON.stringify(e.state)),
      inSidecar,
    };
    if (e.ref.file !== undefined) entry.file = e.ref.file;
    indexQueue = indexQueue.then(async () => {
      const idx = await deps.storage.readIndex();
      const rest = idx.entries.filter((x) => !(x.projKey === pk && x.diagKey === dk));
      await deps.storage.writeIndex({ version: 1, entries: [...rest, entry] });
    });
    await indexQueue.catch(() => undefined);
  }

  /** Attention counts for what the agent added between two states. */
  function attention(before: DiagramState, after: DiagramState): { pendingProposals: number; newHighlights: number; newMessages: number } | null {
    const prevProposals = new Set(before.proposals.map((p) => p.id));
    const prevHighlights = new Set(before.highlights.map((h) => h.id));
    const prevAnnotations = new Map(before.annotations.map((a) => [a.id, a]));
    const newProposals = after.proposals.filter((p) => p.status === 'pending' && !prevProposals.has(p.id)).length;
    const newHighlights = after.highlights.filter((h) => h.createdBy.kind === 'agent' && h.dismissedAt === undefined && !prevHighlights.has(h.id)).length;
    let newMessages = 0;
    for (const a of after.annotations) {
      if (a.deleted) continue;
      const prev = prevAnnotations.get(a.id);
      if (!prev) {
        if (a.createdBy.kind === 'agent') newMessages += 1 + a.thread.filter((m) => m.author === 'agent').length;
        continue;
      }
      const seen = new Set(prev.thread.map((m) => m.id));
      newMessages += a.thread.filter((m) => m.author === 'agent' && !seen.has(m.id)).length;
    }
    if (newProposals === 0 && newHighlights === 0 && newMessages === 0) return null;
    return { pendingProposals: after.proposals.filter((p) => p.status === 'pending').length, newHighlights, newMessages };
  }

  /**
   * Write the storage mirror and (when enabled) the sidecar. Never throws; records issues; sets `dirty`.
   * Returns true when the sidecar write merged in changes that differ from the pre-write state.
   */
  async function persist(e: Entry, o: { storage: boolean; sidecar: boolean; force?: boolean }): Promise<boolean> {
    let storageOk = !o.storage || !e.pk;
    let sidecarOk = true;
    let sidecarExpected = false;
    let adopted = false;

    if (o.storage && e.pk && e.dk) {
      try {
        await deps.storage.writeDiagram(e.pk, e.dk, e.state);
        storageOk = true;
        issue(e, 'storage', null);
      } catch (err) {
        storageOk = false;
        issue(e, 'storage', `host.storage write failed: ${reasonOf(err)}`);
      }
    }

    const file = e.ref.file;
    const mode = deps.settings.get().sidecar;
    if (o.sidecar && file && mode !== 'off' && e.sidecar !== 'read-only' && (o.force || sidecarEnabled(e)) && (o.force || hasContent(e.state) || e.sidecar === 'present')) {
      sidecarExpected = true;
      const w = await writeSidecarMerged(deps.files, file, e.state, { sourceHash: await sourceHashOf(file) }, now);
      if (w.result.ok && w.merged) {
        issue(e, 'sidecar', null);
        e.sidecar = 'present';
        e.seenSeq = w.result.writeSeq;
        e.lastSyncAt = now();
        if (contentKey(w.merged) !== contentKey(e.state)) adopted = true;
        e.state = w.merged;
        if (storageOk && adopted && e.pk && e.dk) {
          // keep the mirror equal to what was merged in
          try {
            await deps.storage.writeDiagram(e.pk, e.dk, e.state);
          } catch (err) {
            issue(e, 'storage', `host.storage write failed: ${reasonOf(err)}`);
          }
        }
      } else if (!w.result.ok) {
        sidecarOk = false;
        const path = sidecarPathFor(file).sidecar;
        issue(e, 'sidecar', `${path}: ${w.result.reason}`);
        if (!w.result.retryable && /read-only/.test(w.result.reason)) e.sidecar = 'read-only';
        else if (e.sidecar !== 'present') e.sidecar = 'error';
      }
    }

    e.dirty = sidecarExpected ? !sidecarOk : !storageOk;
    if (e.pk) await touchIndex(e, e.sidecar === 'present' && sidecarOk);
    return adopted;
  }

  async function doLoad(e: Entry): Promise<DiagramState> {
    const ref = e.ref;
    e.pk = await deps.projectKey().catch(() => null);
    e.dk = await diagKey(ref.diagramId);
    const mode = deps.settings.get().sidecar;

    let stored: DiagramState | null = null;
    if (e.pk) {
      try {
        stored = await deps.storage.readDiagram(e.pk, e.dk);
        issue(e, 'storage', null);
      } catch (err) {
        issue(e, 'storage', `host.storage read failed: ${reasonOf(err)}`);
      }
      if (stored && stored.diagramId !== ref.diagramId) stored = null;
    }

    let side: DiagramState | null = null;
    if (ref.file && mode !== 'off') {
      const r = await readSidecar(deps.files, ref.file);
      if (r.status === 'present') {
        e.sidecar = r.readOnly ? 'read-only' : 'present';
        e.seenSeq = r.sidecar.writeSeq;
        side = { ...stateOfSidecar(r.sidecar), diagramId: ref.diagramId };
        for (const i of r.issues) issue(e, `sidecar:${i.path}`, i.reason);
        issue(e, 'sidecar', null);
      } else if (r.status === 'absent') {
        e.sidecar = 'absent';
        issue(e, 'sidecar', null);
      } else {
        e.sidecar = 'error';
        issue(e, 'sidecar', r.reason);
      }
    }

    let state: DiagramState;
    if (side && stored) state = mergeDiagramState(side, stored, now());
    else state = side ?? stored ?? emptyState(ref.diagramId, deps.actor, now());
    state = { ...state, diagramId: ref.diagramId };

    e.state = state;
    e.loaded = true;
    e.lastSyncAt = now();

    const storageStale = !stored || contentKey(stored) !== contentKey(state);
    const sidecarStale = side !== null && e.sidecar === 'present' && contentKey(side) !== contentKey(state);
    const autoCreate = mode === 'auto' && e.sidecar === 'absent' && hasContent(state);
    if (storageStale || sidecarStale || autoCreate) {
      e.dirty = true;
      await persist(e, { storage: storageStale && !!e.pk, sidecar: sidecarStale || autoCreate });
    }
    return e.state;
  }

  async function load(ref: DiagramRef): Promise<DiagramState> {
    const e = entryFor(ref);
    if (e.loaded) return e.state;
    if (!e.loading) {
      e.loading = enqueue(e, () => (e.loaded ? Promise.resolve(e.state) : doLoad(e))).finally(() => {
        e.loading = null;
      });
    }
    return e.loading;
  }

  async function refreshEntry(e: Entry): Promise<boolean> {
    if (!e.ref.file || deps.settings.get().sidecar === 'off') return false;
    if (!e.loaded) return false;
    const file = e.ref.file;
    const r = await readSidecar(deps.files, file);
    if (r.status === 'absent') {
      if (e.sidecar === 'present') e.sidecar = 'absent';      // deleted externally; the next write recreates it
      return false;
    }
    if (r.status === 'error') {
      e.sidecar = 'error';
      issue(e, 'sidecar', r.reason);
      return false;
    }
    e.sidecar = r.readOnly ? 'read-only' : 'present';
    issue(e, 'sidecar', null);
    for (const i of r.issues) issue(e, `sidecar:${i.path}`, i.reason);
    const disk: DiagramState = { ...stateOfSidecar(r.sidecar), diagramId: e.ref.diagramId };
    const before = e.state;
    const merged = mergeDiagramState(before, disk, now());
    e.seenSeq = r.sidecar.writeSeq;
    e.lastSyncAt = now();
    if (contentKey(merged) === contentKey(before)) return false;   // nothing new (e.g. our own write)
    e.state = merged;
    // If the merge holds something the disk lacks (local op the agent overwrote), write it back.
    const needWrite = !r.readOnly && contentKey(merged) !== contentKey(disk);
    e.dirty = true;
    await persist(e, { storage: true, sidecar: needWrite });
    emit(e, 'sidecar');
    const att = attention(before, e.state);
    if (att) {
      try {
        deps.bus.emit('agent:attention', { diagramId: e.ref.diagramId, ...att });
      } catch {
        /* ignore */
      }
    }
    return true;
  }

  function syncWatch(e: Entry): void {
    const want = e.listeners.size > 0 && !!e.ref.file && deps.settings.get().sidecar !== 'off';
    if (!want) {
      e.unwatch?.();
      e.unwatch = null;
      return;
    }
    if (e.unwatch) return;
    let sidecar: string;
    try {
      sidecar = sidecarPathFor(e.ref.file as string).sidecar;
    } catch {
      return;
    }
    // Watch both the sidecar and the .d2 file's sidecar name only; the page re-reads the .d2 itself.
    e.unwatch = deps.files.watch([sidecar], () => {
      void enqueue(e, () => refreshEntry(e)).catch((err) => issue(e, 'sidecar', reasonOf(err)));
    });
  }

  const offSettings = deps.settings.subscribe(() => {
    for (const e of entries.values()) syncWatch(e);
  });

  return {
    load,

    get(ref) {
      return entryFor(ref).state;
    },

    async mutate(ref, op: StateOp) {
      if (op.op === 'annotation.delete' && deps.actor.kind !== 'user') {
        throw new Error('annotation.delete is only allowed for the user');
      }
      const e = entryFor(ref);
      await load(ref);
      return enqueue(e, async () => {
        const before = e.state;
        const next = applyOp(before, op, now());
        if (next === before) return before;
        e.state = next;
        e.dirty = true;
        emit(e, 'local');
        const adopted = await persist(e, { storage: true, sidecar: true });
        if (adopted) emit(e, 'sidecar');
        return e.state;
      });
    },

    subscribe(ref, fn) {
      const e = entryFor(ref);
      e.listeners.add(fn);
      syncWatch(e);
      return () => {
        e.listeners.delete(fn);
        syncWatch(e);
      };
    },

    status(ref): StoreStatus {
      const mode = deps.settings.get().sidecar;
      const e = entries.get(ref.diagramId);
      let sidecar: StoreStatus['sidecar'];
      if (!ref.file || mode === 'off') sidecar = 'off';
      else if (!e || e.sidecar === 'unknown' || e.sidecar === 'absent') {
        sidecar = mode === 'ask' && e && !e.confirmed && !e.declined && hasContent(e.state) ? 'ask-pending' : 'absent';
      } else sidecar = e.sidecar;
      const out: StoreStatus = {
        sidecar,
        issues: e ? [...e.issues].map(([path, reason]) => ({ path, reason })) : [],
        dirty: e?.dirty ?? false,
      };
      if (e?.lastSyncAt) out.lastSyncAt = e.lastSyncAt;
      return out;
    },

    async confirmSidecar(ref, enable) {
      const e = entryFor(ref);
      await load(ref);
      await enqueue(e, async () => {
        if (!enable) {
          e.confirmed = false;
          e.declined = true;
          return;
        }
        if (deps.settings.get().sidecar === 'off' || !e.ref.file) return;
        e.confirmed = true;
        e.declined = false;
        await persist(e, { storage: false, sidecar: true, force: true });
        syncWatch(e);
      });
    },

    async flush() {
      for (const e of [...entries.values()]) {
        await enqueue(e, async () => {
          if (e.dirty) await persist(e, { storage: true, sidecar: true });
        });
      }
      await indexQueue.catch(() => undefined);
    },

    refresh(ref) {
      const e = entries.get(ref.diagramId);
      if (!e) return Promise.resolve(false);
      return enqueue(e, () => refreshEntry(e));
    },

    async refreshFile(file) {
      let n = 0;
      for (const e of [...entries.values()]) {
        if (e.ref.file === file && (await enqueue(e, () => refreshEntry(e)))) n++;
      }
      return n;
    },

    dispose() {
      offSettings();
      for (const e of entries.values()) {
        e.unwatch?.();
        e.unwatch = null;
      }
    },
  };
}
