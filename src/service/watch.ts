// Best-effort sidecar watcher emitting `d2.sidecar-changed` (DESIGN.md §3.3, §4.4).
//
// The page re-reads the sidecar itself (polling + `store.refresh`); this watcher only makes it faster.
// It discovers the project folders that contain `*.d2` files, keeps a baseline of their
// `*.d2.annotations.json` sidecars, and then listens for `fs.watch` change events instead of rescanning
// the whole project on a timer. Only the root, those folders and the ancestor folders on the path to
// them are watched; every dot-directory and `node_modules`/`.git` is skipped. Events are debounced
// (200 ms) per watched folder. A slow periodic full rescan is used only when `fs.watch` is unavailable
// or fails. At idle there are no timers and no reads.
//
// Containment (DESIGN.md §7.2): `root` must be an absolute directory (the project directory the host
// passed to `/instructions/refresh`), resolved with `realpath`; the scan never follows symlinks, skips
// every dot-directory, `node_modules` and the other forbidden segments, is bounded in depth/entries and
// only reads files whose name passes `validateProjectPath(..., {ext: '.d2.annotations.json'})`.
// It only reads: nothing is ever written. Payloads are summaries (`file`, `sidecar`, writeSeq, mtime,
// updatedAt, updatedBy); the page re-reads the file.

import { watch as nodeWatch } from 'node:fs';
import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { FORBIDDEN_PATH_SEGMENTS, PICKER_MAX_DEPTH, PICKER_MAX_FILES, SIDECAR_MAX_BYTES } from '@shared/constants';
import { fromSidecarPath, validateProjectPath } from '@shared/paths';
import type { Actor } from '@shared/types';

export interface SidecarChangedEvent {
  file: string;
  sidecar: string;
  writeSeq?: number;
  mtime?: number;
  updatedAt?: string;
  updatedBy?: Actor;
}

export interface DirWatcher {
  close(): void;
}

export interface WatchFs {
  readdir(dir: string): Promise<Array<{ name: string; isDirectory: boolean; isFile: boolean }>>;
  stat(p: string): Promise<{ mtimeMs: number; size: number }>;
  readFile(p: string): Promise<string>;
  realpath(p: string): Promise<string>;
  /** Watch one directory. Omitted or throwing means `fs.watch` is unsupported here (slow rescan fallback). */
  watch?(dir: string, onEvent: () => void): DirWatcher;
}

export interface WatchOptions {
  /** Absolute project directory. */
  root: string;
  /** Called with ('d2.sidecar-changed', SidecarChangedEvent). Errors are swallowed. */
  emit: (topic: string, data: SidecarChangedEvent) => void | Promise<unknown>;
  /** Fallback full-rescan interval used only when `fs.watch` is unsupported; default 30000, min 500. */
  intervalMs?: number;
  /** Change-event debounce; default 200, min 50. */
  debounceMs?: number;
  maxDepth?: number;              // default PICKER_MAX_DEPTH
  maxEntries?: number;            // directory entries visited per scan; default 20000
  maxEventsPerMinute?: number;    // default 20 (the host rate-limits `emit`)
  fs?: WatchFs;
  onError?: (message: string) => void;
}

export type SidecarWatcher = (() => void) & { scan(): Promise<void> };

export const SIDECAR_CHANGED_TOPIC = 'd2.sidecar-changed';

const realFs: WatchFs = {
  async readdir(dir) {
    const ents = await readdir(dir, { withFileTypes: true });
    // Symlinks are neither directory nor file here: they are skipped entirely.
    return ents.map((e) => ({ name: e.name, isDirectory: e.isDirectory() && !e.isSymbolicLink(), isFile: e.isFile() && !e.isSymbolicLink() }));
  },
  async stat(p) {
    const l = await lstat(p);
    if (l.isSymbolicLink()) throw new Error('symlink');
    const s = await stat(p);
    return { mtimeMs: s.mtimeMs, size: s.size };
  },
  readFile: (p) => readFile(p, 'utf8'),
  realpath: (p) => realpath(p),
  watch(dir, onEvent) {
    const w = nodeWatch(dir, { persistent: false }, () => onEvent());
    w.on('error', () => {
      try {
        w.close();
      } catch {
        /* already closed */
      }
    });
    return {
      close() {
        try {
          w.close();
        } catch {
          /* already closed */
        }
      },
    };
  },
};

function summarize(text: string): Pick<SidecarChangedEvent, 'writeSeq' | 'updatedAt' | 'updatedBy'> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const r = raw as Record<string, unknown>;
  const out: Pick<SidecarChangedEvent, 'writeSeq' | 'updatedAt' | 'updatedBy'> = {};
  if (typeof r.writeSeq === 'number' && Number.isInteger(r.writeSeq) && r.writeSeq >= 0) out.writeSeq = r.writeSeq;
  if (typeof r.updatedAt === 'string' && r.updatedAt.length <= 64) out.updatedAt = r.updatedAt;
  const ub = r.updatedBy;
  if (typeof ub === 'object' && ub !== null && !Array.isArray(ub)) {
    const u = ub as Record<string, unknown>;
    if (u.kind === 'user' || u.kind === 'agent') {
      const a: Actor = { kind: u.kind };
      if (typeof u.name === 'string') a.name = u.name.slice(0, 80);
      out.updatedBy = a;
    }
  }
  return out;
}

interface SidecarInfo {
  abs: string;
  sig: string;
  size: number;
  mtimeMs: number;
}

interface ChangedSidecar {
  rel: string;
  info: SidecarInfo;
}

interface ScanBudget {
  visited: number;
  sidecars: number;
  truncated: boolean;
}

interface DirScan {
  ok: boolean;
  subdirs: string[];
  hasD2: boolean;
}

/** Skip every dot-directory (`.git`, `.openchamber`, …) and the named forbidden folders. */
function skipDir(name: string): boolean {
  return name.startsWith('.') || FORBIDDEN_PATH_SEGMENTS.includes(name);
}

const parentOf = (rel: string): string => {
  const i = rel.lastIndexOf('/');
  return i < 0 ? '' : rel.slice(0, i);
};

const depthOf = (rel: string): number => (rel === '' ? 0 : rel.split('/').length);

export function watchSidecars(opts: WatchOptions): SidecarWatcher {
  const fs = opts.fs ?? realFs;
  const interval = Math.max(500, opts.intervalMs ?? 30_000);
  const debounce = Math.max(50, opts.debounceMs ?? 200);
  const maxDepth = Math.min(opts.maxDepth ?? PICKER_MAX_DEPTH, PICKER_MAX_DEPTH);
  const maxEntries = opts.maxEntries ?? 20_000;
  const maxPerMinute = opts.maxEventsPerMinute ?? 20;

  let rootReal: string | null = null;
  let baseline = false;
  let stopped = false;
  let watchUnsupported = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let chain: Promise<unknown> = Promise.resolve();

  const seen = new Map<string, string>();                  // project-relative sidecar path -> "mtimeMs:size"
  const sidecarsByDir = new Map<string, Map<string, SidecarInfo>>();
  const d2Dirs = new Set<string>();                        // folders that contain at least one .d2 file
  const knownDirs = new Set<string>();                     // folders whose entries have been scanned
  const watched = new Map<string, DirWatcher>();
  const pendingDirs = new Set<string>();
  const sent: number[] = [];                               // timestamps of recent emits

  const report = (m: string): void => {
    try {
      opts.onError?.(m);
    } catch {
      /* ignore */
    }
  };

  const absOf = (rel: string): string => (rel === '' ? (rootReal as string) : path.join(rootReal as string, rel));

  async function readDirSafe(dir: string): Promise<Array<{ name: string; isDirectory: boolean; isFile: boolean }> | null> {
    try {
      return await fs.readdir(dir);
    } catch {
      return null;                                         // unreadable directory: skip
    }
  }

  /** Apply one directory's sidecars to the global baseline. Returns the changed entries (post-baseline only). */
  function applyDir(relDir: string, next: Map<string, SidecarInfo>, out: ChangedSidecar[]): void {
    const prev = sidecarsByDir.get(relDir);
    if (next.size === 0) {
      if (prev !== undefined) {
        for (const rel of prev.keys()) seen.delete(rel);
        sidecarsByDir.delete(relDir);
      }
      return;
    }
    for (const [rel, info] of next) {
      if (seen.get(rel) !== info.sig) {
        seen.set(rel, info.sig);
        if (baseline) out.push({ rel, info });
      }
    }
    if (prev !== undefined) {
      for (const rel of prev.keys()) if (!next.has(rel)) seen.delete(rel);
    }
    sidecarsByDir.set(relDir, next);
  }

  /** Scan the direct entries of one folder; does not recurse. */
  async function scanOneDir(relDir: string, budget: ScanBudget, out: ChangedSidecar[]): Promise<DirScan> {
    const ents = await readDirSafe(absOf(relDir));
    if (ents === null) return { ok: false, subdirs: [], hasD2: false };

    const depth = depthOf(relDir);
    const subdirs: string[] = [];
    const sidecars = new Map<string, SidecarInfo>();
    let hasD2 = false;
    for (const e of ents) {
      if (budget.visited >= maxEntries) {
        budget.truncated = true;
        break;
      }
      budget.visited += 1;
      if (FORBIDDEN_PATH_SEGMENTS.includes(e.name)) continue;
      const childRel = relDir === '' ? e.name : `${relDir}/${e.name}`;
      if (e.isDirectory) {
        if (!skipDir(e.name) && depth < maxDepth) subdirs.push(childRel);
      } else if (e.isFile) {
        if (validateProjectPath(childRel, { ext: '.d2' }).ok) {
          hasD2 = true;
        } else if (budget.sidecars < PICKER_MAX_FILES && validateProjectPath(childRel, { ext: '.d2.annotations.json' }).ok) {
          const abs = path.join(rootReal as string, childRel);
          try {
            const s = await fs.stat(abs);
            sidecars.set(childRel, { abs, sig: `${s.mtimeMs}:${s.size}`, size: s.size, mtimeMs: s.mtimeMs });
            budget.sidecars += 1;
          } catch {
            /* vanished or a symlink: skip */
          }
        }
      }
    }

    knownDirs.add(relDir);
    if (hasD2) d2Dirs.add(relDir);
    else d2Dirs.delete(relDir);
    applyDir(relDir, sidecars, out);
    return { ok: true, subdirs, hasD2 };
  }

  function closeWatch(relDir: string): void {
    const w = watched.get(relDir);
    if (w === undefined) return;
    watched.delete(relDir);
    try {
      w.close();
    } catch {
      /* already closed */
    }
  }

  /** Forget a folder and everything below it (removed while watching). */
  function removeSubtree(relDir: string, out: ChangedSidecar[]): void {
    const prefix = `${relDir}/`;
    for (const rel of [...knownDirs]) {
      if (rel !== relDir && !rel.startsWith(prefix)) continue;
      knownDirs.delete(rel);
      d2Dirs.delete(rel);
      closeWatch(rel);
      if (sidecarsByDir.has(rel)) applyDir(rel, new Map(), out);
    }
  }

  function markUnsupported(e: unknown): void {
    if (watchUnsupported) return;
    watchUnsupported = true;
    report(`fs.watch unavailable (${e instanceof Error ? e.message : String(e)}); falling back to a slow rescan`);
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    pendingDirs.clear();
    for (const rel of [...watched.keys()]) closeWatch(rel);
    scheduleFallback();
  }

  function ensureWatch(relDir: string): void {
    if (stopped || watchUnsupported || watched.has(relDir)) return;
    if (typeof fs.watch !== 'function') {
      markUnsupported(new Error('no watch implementation'));
      return;
    }
    try {
      const w = fs.watch(absOf(relDir), () => scheduleScan(relDir));
      watched.set(relDir, w);
    } catch (e) {
      markUnsupported(e);
    }
  }

  /** Watch the root and only the folders on the path to a folder with .d2 files (plus those folders). */
  function ensureWatches(): void {
    if (stopped || watchUnsupported) return;
    const desired = new Set<string>(['']);
    for (const rel of d2Dirs) {
      let cur = rel;
      for (;;) {
        desired.add(cur);
        if (cur === '') break;
        cur = parentOf(cur);
      }
    }
    for (const rel of desired) ensureWatch(rel);
  }

  function scheduleScan(relDir: string): void {
    if (stopped || watchUnsupported) return;
    pendingDirs.add(relDir);
    if (debounceTimer !== null) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      const dirs = [...pendingDirs];
      pendingDirs.clear();
      void enqueue(async () => {
        for (const dir of dirs) await scanEventDir(dir);
      });
    }, debounce);
    (debounceTimer as { unref?: () => void }).unref?.();   // never keep the process alive
  }

  async function emitChanged(changed: ChangedSidecar[]): Promise<void> {
    if (changed.length === 0) return;
    changed.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    for (const { rel, info } of changed) {
      const file = fromSidecarPath(rel);
      if (file === null) continue;
      const t = Date.now();
      while (sent.length > 0 && t - (sent[0] as number) > 60_000) sent.shift();
      if (sent.length >= maxPerMinute) break;             // the page's polling still picks the change up
      let summary: ReturnType<typeof summarize> = {};
      if (info.size <= SIDECAR_MAX_BYTES) {
        try {
          summary = summarize(await fs.readFile(info.abs));
        } catch {
          /* the event still goes out without the summary */
        }
      }
      const data: SidecarChangedEvent = { file, sidecar: rel, mtime: info.mtimeMs, ...summary };
      sent.push(t);
      try {
        await opts.emit(SIDECAR_CHANGED_TOPIC, data);
      } catch (e) {
        report(`emit failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  async function fullScan(): Promise<void> {
    if (rootReal === null) {
      if (!path.isAbsolute(opts.root)) throw new Error('watch root must be an absolute path');
      rootReal = await fs.realpath(opts.root);
    }
    const budget: ScanBudget = { visited: 0, sidecars: 0, truncated: false };
    const changed: ChangedSidecar[] = [];
    const visited = new Set<string>();

    const walk = async (relDir: string): Promise<void> => {
      if (budget.truncated) return;
      visited.add(relDir);
      const res = await scanOneDir(relDir, budget, changed);
      if (!res.ok) return;
      for (const sub of res.subdirs) await walk(sub);
    };

    await walk('');
    if (!budget.truncated) {
      for (const rel of [...knownDirs]) if (!visited.has(rel)) knownDirs.delete(rel);
      for (const rel of [...d2Dirs]) if (!visited.has(rel)) d2Dirs.delete(rel);
      for (const rel of [...sidecarsByDir.keys()]) if (!visited.has(rel)) applyDir(rel, new Map(), changed);
      for (const rel of [...watched.keys()]) if (!visited.has(rel)) closeWatch(rel);
    }
    ensureWatches();
    baseline = true;
    await emitChanged(changed);
  }

  /** One folder changed: rescan it and any newly appeared subtree; never walk known children. */
  async function scanEventDir(relDir: string): Promise<void> {
    if (stopped) return;
    if (relDir !== '' && !knownDirs.has(relDir)) {
      // The folder appeared after the last scan: it is handled by its parent's event, or vanished.
      return;
    }
    const budget: ScanBudget = { visited: 0, sidecars: 0, truncated: false };
    const changed: ChangedSidecar[] = [];
    const res = await scanOneDir(relDir, budget, changed);
    if (!res.ok) {
      if (relDir !== '') removeSubtree(relDir, changed);
      await emitChanged(changed);
      return;
    }
    const present = new Set(res.subdirs);
    for (const rel of [...knownDirs]) {
      if (parentOf(rel) === relDir && rel !== relDir && !present.has(rel)) removeSubtree(rel, changed);
    }
    const walkNew = async (rel: string, depth: number): Promise<void> => {
      if (budget.truncated || depth > maxDepth) return;
      const sub = await scanOneDir(rel, budget, changed);
      if (!sub.ok) return;
      for (const child of sub.subdirs) await walkNew(child, depth + 1);
    };
    for (const sub of res.subdirs) {
      if (!knownDirs.has(sub)) await walkNew(sub, depthOf(relDir) + 1);
    }
    ensureWatches();
    await emitChanged(changed);
  }

  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn, fn);
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function scheduleFallback(): void {
    if (stopped || !watchUnsupported || fallbackTimer !== null) return;
    fallbackTimer = setTimeout(() => {
      fallbackTimer = null;
      void enqueue(fullScan)
        .catch((e: unknown) => report(`scan failed: ${e instanceof Error ? e.message : String(e)}`))
        .finally(() => scheduleFallback());
    }, interval);
    (fallbackTimer as { unref?: () => void }).unref?.();
  }

  /** Run a full scan; calls made while one runs are queued behind it. */
  function scan(): Promise<void> {
    if (stopped) return Promise.resolve();
    return enqueue(async () => {
      if (stopped) return;
      await fullScan();
    }).catch((e: unknown) => {
      report(`scan failed: ${e instanceof Error ? e.message : String(e)}`);
    });
  }

  void scan().then(() => {
    if (watchUnsupported) scheduleFallback();
  });

  const stop = (() => {
    stopped = true;
    if (fallbackTimer !== null) clearTimeout(fallbackTimer);
    fallbackTimer = null;
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    debounceTimer = null;
    pendingDirs.clear();
    for (const rel of [...watched.keys()]) closeWatch(rel);
  }) as SidecarWatcher;
  stop.scan = scan;
  return stop;
}
