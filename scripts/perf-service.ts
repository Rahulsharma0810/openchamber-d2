// Service performance probe for docs/perf.md (section "Service").
//
// Run with Bun (node is not on PATH):
//   ~/.bun/bin/bun scripts/perf-service.ts
//
// Prints:
//   scan   - fs calls and directories walked for one full baseline scan of this repo
//   idle   - fs calls + directories walked while the watcher sits idle for IDLE_MS
//            (converted to a per-minute figure; the watcher must do no periodic work)
//   memory - process RSS/heap before and after startService(), with a lazy renderer
//
// Everything is read-only and stays inside the repository.

import { watch as fsWatch } from 'node:fs';
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startService, type ServiceHostLike } from '../src/service/main.ts';
import { watchSidecars, type WatchFs } from '../src/service/watch.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IDLE_MS = Number(process.env.IDLE_MS ?? 6000);

interface Counters {
  readdir: number;
  stat: number;
  readFile: number;
  realpath: number;
  watch: number;
}

function zero(): Counters {
  return { readdir: 0, stat: 0, readFile: 0, realpath: 0, watch: 0 };
}

function countedFs(c: Counters): WatchFs {
  return {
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
    watch(dir, onEvent) {
      c.watch += 1;
      const w = fsWatch(dir, { persistent: false }, () => onEvent());
      w.on('error', () => undefined);
      return { close: () => w.close() };
    },
  };
}

function total(c: Counters): number {
  return c.readdir + c.stat + c.readFile + c.realpath + c.watch;
}

function fmt(c: Counters): string {
  return `fs calls=${total(c)} (readdir=${c.readdir} stat=${c.stat} readFile=${c.readFile} realpath=${c.realpath} watch=${c.watch}) directories walked=${c.readdir}`;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function measureScan(): Promise<void> {
  const c = zero();
  const stop = watchSidecars({ root: ROOT, emit: async () => undefined, fs: countedFs(c), intervalMs: 600_000 });
  try {
    await stop.scan();                    // watcher's own initial scan + this one
    await new Promise((r) => setTimeout(r, 50));
    const before = { ...c };
    await stop.scan();                    // one measured full scan
    const delta: Counters = {
      readdir: c.readdir - before.readdir,
      stat: c.stat - before.stat,
      readFile: c.readFile - before.readFile,
      realpath: c.realpath - before.realpath,
      watch: c.watch - before.watch,
    };
    console.log(`scan   : ${fmt(delta)}`);
  } finally {
    stop();
  }
}

async function measureIdle(): Promise<void> {
  const c = zero();
  const stop = watchSidecars({ root: ROOT, emit: async () => undefined, fs: countedFs(c), intervalMs: 3000 });
  try {
    await stop.scan();
    await sleep(300);
    const before = { ...c };
    await sleep(IDLE_MS);
    const delta: Counters = {
      readdir: c.readdir - before.readdir,
      stat: c.stat - before.stat,
      readFile: c.readFile - before.readFile,
      realpath: c.realpath - before.realpath,
      watch: c.watch - before.watch,
    };
    const perMinute = Math.round((total(delta) * 60_000) / IDLE_MS);
    const dirsPerMinute = Math.round((delta.readdir * 60_000) / IDLE_MS);
    console.log(`idle   : ${fmt(delta)} over ${IDLE_MS} ms -> ${perMinute} fs calls/min, ${dirsPerMinute} directories/min`);
  } finally {
    stop();
  }
}

async function measureMemory(): Promise<void> {
  const env = { OPENCHAMBER_SERVICE_TOKEN: 'perf-probe-not-a-secret', OPENCHAMBER_SERVICE_PORT: '0' };
  const host: ServiceHostLike = {
    async emit() {
      return { delivered: true };
    },
    async setInstructions() {
      return { saved: true };
    },
  };
  if (globalThis.gc) globalThis.gc();
  const before = process.memoryUsage();
  const svc = await startService({ env, host, log: () => undefined, watch: false });
  await sleep(250); // let the fire-and-forget ready event settle
  const after = process.memoryUsage();
  await svc.close();
  const mb = (n: number) => (n / 1024 / 1024).toFixed(1);
  console.log(
    `memory : rss ${mb(before.rss)} -> ${mb(after.rss)} MB (+${mb(after.rss - before.rss)}), heapUsed ${mb(before.heapUsed)} -> ${mb(after.heapUsed)} MB (+${mb(after.heapUsed - before.heapUsed)})`,
  );
}

await measureScan();
await measureIdle();
await measureMemory();
