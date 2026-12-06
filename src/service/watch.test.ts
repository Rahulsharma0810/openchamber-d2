// @vitest-environment node
import { watch as fsWatch } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SIDECAR_CHANGED_TOPIC, watchSidecars, type DirWatcher, type SidecarChangedEvent, type WatchFs } from './watch';

// Scratch tree inside the repository's gitignored .scratch/ (never outside the project).
const SCRATCH = path.resolve(__dirname, '../../.scratch');
let root = '';

beforeEach(async () => {
  await mkdir(SCRATCH, { recursive: true });
  root = await mkdtemp(path.join(SCRATCH, 'watch-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const sidecar = (writeSeq: number, by: 'user' | 'agent' = 'agent'): string =>
  JSON.stringify({ format: 'openchamber-d2.annotations', version: 1, diagramId: 'file:a.d2', writeSeq, updatedAt: '2026-12-06T00:00:00.000Z', updatedBy: { kind: by, name: 'opencode' }, annotations: [] });

function collect(): { events: Array<{ topic: string; data: SidecarChangedEvent }>; emit: (t: string, d: SidecarChangedEvent) => void } {
  const events: Array<{ topic: string; data: SidecarChangedEvent }> = [];
  return { events, emit: (topic, data) => void events.push({ topic, data }) };
}

/** Real fs plus optional counters and watch recording; `watch: false` simulates an unsupported platform. */
function probe(opts: { watch?: boolean } = {}): { fs: WatchFs; reads: () => number; watched: string[] } {
  const c = { readdir: 0, stat: 0, readFile: 0, realpath: 0 };
  const watched: string[] = [];
  const fs: WatchFs = {
    async readdir(dir) {
      c.readdir += 1;
      const ents = await readdir(dir, { withFileTypes: true });
      return ents.map((e) => ({ name: e.name, isDirectory: e.isDirectory() && !e.isSymbolicLink(), isFile: e.isFile() && !e.isSymbolicLink() }));
    },
    async stat(p) {
      c.stat += 1;
      const l = await lstat(p);
      if (l.isSymbolicLink()) throw new Error('symlink');
      const s = await stat(p);
      return { mtimeMs: s.mtimeMs, size: s.size };
    },
    async readFile(p) {
      c.readFile += 1;
      return readFile(p, 'utf8');
    },
    async realpath(p) {
      c.realpath += 1;
      return realpath(p);
    },
  };
  if (opts.watch !== false) {
    fs.watch = (dir, onEvent) => {
      watched.push(dir);
      const w = fsWatch(dir, { persistent: false }, () => onEvent());
      w.on('error', () => undefined);
      return { close: () => w.close() } satisfies DirWatcher;
    };
  }
  return { fs, reads: () => c.readdir + c.stat + c.readFile + c.realpath, watched };
}

describe('watchSidecars', () => {
  it('the first scan is a baseline (no events); a changed sidecar emits file, sidecar path, writeSeq, updatedBy', async () => {
    await mkdir(path.join(root, 'diagrams'));
    await writeFile(path.join(root, 'diagrams/arch.d2'), 'a -> b');
    await writeFile(path.join(root, 'diagrams/arch.d2.annotations.json'), sidecar(1));
    const c = collect();
    const stop = watchSidecars({ root, emit: c.emit, intervalMs: 600_000 });
    await stop.scan();
    expect(c.events).toEqual([]);
    await new Promise((r) => setTimeout(r, 15));
    await writeFile(path.join(root, 'diagrams/arch.d2.annotations.json'), sidecar(2, 'agent') + '\n');
    await stop.scan();
    expect(c.events).toHaveLength(1);
    expect(c.events[0]?.topic).toBe(SIDECAR_CHANGED_TOPIC);
    expect(c.events[0]?.data).toMatchObject({ file: 'diagrams/arch.d2', sidecar: 'diagrams/arch.d2.annotations.json', writeSeq: 2, updatedAt: '2026-12-06T00:00:00.000Z', updatedBy: { kind: 'agent', name: 'opencode' } });
    expect(typeof c.events[0]?.data.mtime).toBe('number');
    await stop.scan();
    expect(c.events).toHaveLength(1);                     // unchanged: no repeat
    stop();
  });

  it('a sidecar created after the baseline emits; an unchanged tree does not', async () => {
    await writeFile(path.join(root, 'new.d2'), 'a -> b');
    const c = collect();
    const stop = watchSidecars({ root, emit: c.emit, intervalMs: 600_000 });
    await stop.scan();
    await writeFile(path.join(root, 'new.d2.annotations.json'), sidecar(1));
    await stop.scan();
    expect(c.events.map((e) => e.data.file)).toEqual(['new.d2']);
    stop();
  });

  it('ignores non-sidecar files, forbidden directories, dot-directories and symlinks', async () => {
    await mkdir(path.join(root, 'node_modules/pkg'), { recursive: true });
    await mkdir(path.join(root, '.git'));
    await mkdir(path.join(root, '.cache'));
    await mkdir(path.join(root, 'outside'));
    await writeFile(path.join(root, 'a.d2'), 'a');
    await writeFile(path.join(root, 'outside/target.d2'), 't');
    const c = collect();
    const stop = watchSidecars({ root, emit: c.emit, intervalMs: 600_000 });
    await stop.scan();
    await writeFile(path.join(root, 'notes.json'), '{}');
    await writeFile(path.join(root, 'node_modules/pkg/x.d2'), 'x');
    await writeFile(path.join(root, 'node_modules/pkg/x.d2.annotations.json'), sidecar(1));
    await writeFile(path.join(root, '.git/y.d2'), 'y');
    await writeFile(path.join(root, '.git/y.d2.annotations.json'), sidecar(1));
    await writeFile(path.join(root, '.cache/z.d2'), 'z');
    await writeFile(path.join(root, '.cache/z.d2.annotations.json'), sidecar(1));
    await writeFile(path.join(root, 'outside/target.d2.annotations.json'), sidecar(1));
    await symlink(path.join(root, 'outside/target.d2.annotations.json'), path.join(root, 'link.d2.annotations.json'));
    await stop.scan();
    expect(c.events.map((e) => e.data.sidecar)).toEqual(['outside/target.d2.annotations.json']);
    stop();
  });

  it('survives garbage sidecar content (event without summary) and a throwing emit', async () => {
    await writeFile(path.join(root, 'a.d2'), 'a');
    await writeFile(path.join(root, 'b.d2'), 'b');
    const c = collect();
    let throwing = true;
    const errors: string[] = [];
    const stop = watchSidecars({
      root,
      emit: (t, d) => {
        if (throwing) {
          throwing = false;
          throw new Error('host down');
        }
        c.emit(t, d);
      },
      intervalMs: 600_000,
      onError: (m) => errors.push(m),
    });
    await stop.scan();
    await writeFile(path.join(root, 'a.d2.annotations.json'), '{not json');
    await writeFile(path.join(root, 'b.d2.annotations.json'), '{"writeSeq": "x", "updatedBy": {"kind": "root"}}');
    await stop.scan();
    expect(errors.some((e) => e.includes('host down'))).toBe(true);
    expect(c.events).toHaveLength(1);
    expect(c.events[0]?.data).toEqual({ file: 'b.d2', sidecar: 'b.d2.annotations.json', mtime: expect.any(Number) });
    stop();
  });

  it('caps events per minute (the page polling picks up the rest)', async () => {
    const c = collect();
    const stop = watchSidecars({ root, emit: c.emit, intervalMs: 600_000, maxEventsPerMinute: 3 });
    await stop.scan();
    for (let i = 0; i < 8; i++) await writeFile(path.join(root, `f${i}.d2`), 'a');
    for (let i = 0; i < 8; i++) await writeFile(path.join(root, `f${i}.d2.annotations.json`), sidecar(1));
    await stop.scan();
    expect(c.events).toHaveLength(3);
    stop();
  });

  it('refuses a relative root and never scans', async () => {
    const c = collect();
    const errors: string[] = [];
    const stop = watchSidecars({ root: 'relative/dir', emit: c.emit, intervalMs: 600_000, onError: (m) => errors.push(m) });
    await stop.scan();
    expect(errors.join()).toContain('absolute');
    expect(c.events).toEqual([]);
    stop();
  });

  it('stop() ends scanning', async () => {
    await writeFile(path.join(root, 'a.d2'), 'a');
    const c = collect();
    const stop = watchSidecars({ root, emit: c.emit, intervalMs: 600_000 });
    await stop.scan();
    stop();
    await writeFile(path.join(root, 'late.d2.annotations.json'), sidecar(1));
    await stop.scan();
    expect(c.events).toEqual([]);
  });

  it('respects the depth bound', async () => {
    const c = collect();
    const stop = watchSidecars({ root, emit: c.emit, intervalMs: 600_000, maxDepth: 1 });
    await stop.scan();
    await mkdir(path.join(root, 'a/b/c'), { recursive: true });
    await writeFile(path.join(root, 'a/ok.d2'), 'a');
    await writeFile(path.join(root, 'a/ok.d2.annotations.json'), sidecar(1));
    await writeFile(path.join(root, 'a/b/c/deep.d2'), 'd');
    await writeFile(path.join(root, 'a/b/c/deep.d2.annotations.json'), sidecar(1));
    await stop.scan();
    expect(c.events.map((e) => e.data.file)).toEqual(['a/ok.d2']);
    stop();
  });

  it('watches the root, diagram folders and their ancestors, not unrelated folders', async () => {
    await mkdir(path.join(root, 'diagrams'));
    await mkdir(path.join(root, 'empty'));
    await mkdir(path.join(root, 'deep/other'), { recursive: true });
    await writeFile(path.join(root, 'diagrams/a.d2'), 'a');
    await writeFile(path.join(root, 'empty/notes.txt'), 'x');
    await writeFile(path.join(root, 'deep/other/b.d2'), 'b');
    const p = probe();
    const c = collect();
    const stop = watchSidecars({ root, emit: c.emit, fs: p.fs, intervalMs: 600_000 });
    await stop.scan();
    await vi.waitFor(() => expect(p.watched.length).toBeGreaterThanOrEqual(4));
    expect(p.watched).toContain(root);
    expect(p.watched).toContain(path.join(root, 'diagrams'));
    expect(p.watched).toContain(path.join(root, 'deep'));
    expect(p.watched).toContain(path.join(root, 'deep/other'));
    expect(p.watched).not.toContain(path.join(root, 'empty'));
    stop();
  });

  it('a fs.watch change emits after the debounce without a manual scan', async () => {
    await mkdir(path.join(root, 'diagrams'));
    await writeFile(path.join(root, 'diagrams/a.d2'), 'a');
    const c = collect();
    const stop = watchSidecars({ root, emit: c.emit, intervalMs: 600_000, debounceMs: 50 });
    await stop.scan();
    expect(c.events).toEqual([]);
    await writeFile(path.join(root, 'diagrams/a.d2.annotations.json'), sidecar(1));
    await vi.waitFor(() => expect(c.events.map((e) => e.data.file)).toEqual(['diagrams/a.d2']), { timeout: 3000 });
    stop();
  });

  it('does no periodic rescans while idle when fs.watch works', async () => {
    await writeFile(path.join(root, 'a.d2'), 'a');
    const p = probe();
    p.fs.watch = () => ({ close: () => undefined });      // supported but silent: only the fallback timer could read
    const c = collect();
    const stop = watchSidecars({ root, emit: c.emit, fs: p.fs, intervalMs: 500 });
    await stop.scan();
    const idleStart = p.reads();
    await new Promise((r) => setTimeout(r, 900));
    expect(p.reads()).toBe(idleStart);                    // no fallback timer is running
    expect(c.events).toEqual([]);
    stop();
  });

  it('falls back to a slow rescan only when fs.watch is unsupported', async () => {
    await writeFile(path.join(root, 'a.d2'), 'a');
    const p = probe({ watch: false });
    const c = collect();
    const stop = watchSidecars({ root, emit: c.emit, fs: p.fs, intervalMs: 500 });
    await stop.scan();
    expect(c.events).toEqual([]);
    await writeFile(path.join(root, 'a.d2.annotations.json'), sidecar(1));
    await vi.waitFor(() => expect(c.events.map((e) => e.data.file)).toEqual(['a.d2']), { timeout: 4000 });
    stop();
  });
});
