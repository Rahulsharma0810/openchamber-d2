// Plugin -> panel pending-open hand-off file (Node side only: OpenCode plugin + guest service).
//
// The `d2_open` tool runs inside OpenCode and cannot reach the panel's extension storage, so it leaves a small
// JSON record in the OS temp dir, keyed by a hash of the project path. It is NEVER written inside the project
// (it would show up in `git status`). The guest service reads + deletes it when the panel asks; records older
// than PENDING_OPEN_TTL_MS are dropped. Uses `process.getBuiltinModule` so the plugin bundle needs no imports.

import { PENDING_OPEN_TTL_MS } from './pending-open';

export const PENDING_OPEN_TMP_SUBDIR = 'openchamber-d2';

interface FsLike {
  promises: {
    mkdir(path: string, options: { recursive: true; mode?: number }): Promise<unknown>;
    writeFile(path: string, data: string, options: { encoding: 'utf8'; mode?: number }): Promise<void>;
    readFile(path: string, encoding: 'utf8'): Promise<string>;
    unlink(path: string): Promise<void>;
  };
}
interface PathLike { join(...parts: string[]): string }
interface OsLike { tmpdir(): string }
interface CryptoLike { createHash(alg: string): { update(s: string, enc: string): { digest(enc: 'hex'): string } } }

function builtin<T>(name: string): T | undefined {
  try {
    return typeof process?.getBuiltinModule === 'function' ? process.getBuiltinModule(name as 'node:fs') as unknown as T : undefined;
  } catch { return undefined; }
}

/** Canonical key text for a project directory: forward slashes, no trailing slash. */
export function normalizeProjectKey(directory: string): string {
  const s = directory.replace(/\\/g, '/').replace(/\/+$/, '');
  return s === '' ? '/' : s;
}

/** Absolute temp-file path for a project directory; null when node builtins are unavailable. */
export function pendingOpenTempPath(directory: string, tmpdirOverride?: string): string | null {
  const crypto = builtin<CryptoLike>('node:crypto');
  const path = builtin<PathLike>('node:path');
  const os = builtin<OsLike>('node:os');
  if (!crypto || !path || (!os && tmpdirOverride === undefined)) return null;
  const hash = crypto.createHash('sha256').update(normalizeProjectKey(directory), 'utf8').digest('hex').slice(0, 24);
  return path.join(tmpdirOverride ?? os!.tmpdir(), PENDING_OPEN_TMP_SUBDIR, `pending-${hash}.json`);
}

/** Write the record for `directory`. Returns false if it cannot be written (callers fall back to instructions). */
export async function writePendingOpenTemp(directory: string, record: unknown, tmpdirOverride?: string): Promise<boolean> {
  const fs = builtin<FsLike>('node:fs');
  const path = builtin<PathLike>('node:path');
  const target = pendingOpenTempPath(directory, tmpdirOverride);
  if (!fs || !path || target === null) return false;
  const dir = target.slice(0, Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\')));
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.promises.writeFile(target, JSON.stringify(record), { encoding: 'utf8', mode: 0o600 });
  return true;
}

/**
 * Read + delete the record for the first of `directories` that has one. Stale (> TTL) or unreadable records are
 * deleted and ignored. Returns the parsed JSON (unvalidated) or null.
 */
export async function takePendingOpenTemp(
  directories: ReadonlyArray<string>,
  opts: { now?: number; tmpdir?: string } = {},
): Promise<unknown> {
  const fs = builtin<FsLike>('node:fs');
  if (!fs) return null;
  const now = opts.now ?? Date.now();
  const seen = new Set<string>();
  for (const directory of directories) {
    const target = pendingOpenTempPath(directory, opts.tmpdir);
    if (target === null || seen.has(target)) continue;
    seen.add(target);
    let text: string;
    try { text = await fs.promises.readFile(target, 'utf8'); } catch { continue; }
    try { await fs.promises.unlink(target); } catch { /* already gone */ }
    try {
      const parsed = JSON.parse(text) as unknown;
      const createdAt = typeof parsed === 'object' && parsed !== null ? (parsed as { createdAt?: unknown }).createdAt : undefined;
      if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) continue;
      if (now - createdAt > PENDING_OPEN_TTL_MS || createdAt - now > PENDING_OPEN_TTL_MS) continue;
      return parsed;
    } catch { continue; }
  }
  return null;
}
