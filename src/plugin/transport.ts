// Task E: filesystem transport detection for the OpenCode plugin.
// DESIGN.md §4.5: level T-fs when a Node/Bun fs API is reachable without importing anything,
// level T-text otherwise. The plugin bundle must contain no import statements, so nothing here
// imports node:fs: the module is obtained at runtime through process.getBuiltinModule,
// globalThis.require, or Bun.
//
// UNCONFIRMED (§11 U5): the plugin runtime is not documented. Every probe is wrapped in
// try/catch and the transport degrades to 'text' when nothing works.

import { validateProjectPath } from '@shared/paths';

export interface Transport {
  readonly level: 'fs' | 'text';
  projectDir(ctx: unknown): string | null;
  readText(path: string): Promise<string | null>;
  writeText(path: string, content: string): Promise<void>;     // level 'fs' only
}

// ---------------------------------------------------------------------------
// minimal structural types for the runtime APIs (no imports, no `any`)
// ---------------------------------------------------------------------------

interface FsPromises {
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  writeFile(path: string, data: string, options: { encoding: 'utf8'; flag: string }): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  mkdir(path: string, options: { recursive: true }): Promise<unknown>;
  realpath(path: string): Promise<string>;
  unlink(path: string): Promise<void>;
  lstat(path: string): Promise<{ isSymbolicLink(): boolean }>;
}

interface NodeFs {
  promises: FsPromises;
}

interface NodePath {
  join(...parts: string[]): string;
  dirname(p: string): string;
  resolve(...parts: string[]): string;
  sep: string;
}

interface ProcLike {
  getBuiltinModule?(id: string): unknown;
  cwd?(): string;
}

interface GlobalLike {
  process?: ProcLike;
  require?: (id: string) => unknown;
}

/** The fs surface the transport uses, normalised across Node and Bun. */
interface FsApi {
  readFile(path: string): Promise<string>;
  /** Create-only write (`wx`): fails when the path already exists, never follows a symlink at the path. */
  writeNew(path: string, data: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  mkdir(path: string): Promise<unknown>;
  realpath(path: string): Promise<string>;
  unlink(path: string): Promise<void>;
  /** True when the path exists and is itself a symlink (false when it does not exist). */
  isSymlink(path: string): Promise<boolean>;
  join(...parts: string[]): string;
  dirname(p: string): string;
  resolve(...parts: string[]): string;
  sep: string;
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
}

/** Project directory carried by a tool context: `directory`, `location.directory`, or a string. */
function dirFromCtx(ctx: unknown): string | null {
  if (typeof ctx === 'string' && ctx.length > 0) return ctx;
  const o = asRecord(ctx);
  const direct = o['directory'];
  if (typeof direct === 'string' && direct.length > 0) return direct;
  const nested = asRecord(o['location'])['directory'];
  if (typeof nested === 'string' && nested.length > 0) return nested;
  return null;
}

async function safeRealpath(api: FsApi, path: string): Promise<string> {
  try {
    return await api.realpath(path);
  } catch {
    return api.resolve(path);
  }
}

// ---------------------------------------------------------------------------
// probes
// ---------------------------------------------------------------------------

function probeNode(g: GlobalLike): FsApi | null {
  const builtin = (id: string): unknown => {
    try {
      return g.process?.getBuiltinModule?.(id);
    } catch {
      return undefined;
    }
  };
  const requireModule = (id: string): unknown => {
    try {
      return typeof g.require === 'function' ? g.require(id) : undefined;
    } catch {
      return undefined;
    }
  };

  const rawFs = builtin('node:fs') ?? requireModule('node:fs');
  const rawPath = builtin('node:path') ?? requireModule('node:path');
  if (rawFs === undefined || rawPath === undefined) return null;

  const fs = rawFs as NodeFs;
  const path = rawPath as NodePath;
  if (
    typeof fs.promises?.readFile !== 'function' ||
    typeof fs.promises.lstat !== 'function' ||
    typeof fs.promises.realpath !== 'function' ||
    typeof path.join !== 'function'
  ) {
    return null;
  }
  const p = fs.promises;

  return {
    readFile: (file) => p.readFile(file, 'utf8'),
    writeNew: (file, data) => p.writeFile(file, data, { encoding: 'utf8', flag: 'wx' }),
    rename: (from, to) => p.rename(from, to),
    mkdir: (dir) => p.mkdir(dir, { recursive: true }),
    realpath: (file) => p.realpath(file),
    unlink: (file) => p.unlink(file),
    isSymlink: async (file) => {
      try {
        return (await p.lstat(file)).isSymbolicLink();
      } catch (e) {
        if ((e as { code?: string } | null)?.code === 'ENOENT') return false;
        throw e;
      }
    },
    join: (...parts) => path.join(...parts),
    dirname: (file) => path.dirname(file),
    resolve: (...parts) => path.resolve(...parts),
    sep: path.sep,
  };
}

// There is deliberately no Bun-only probe: `Bun.file` / `Bun.write` follow symlinks and the Bun global has
// no realpath/lstat, so realpath containment (§7.2) could not be enforced. Bun also exposes `node:fs` through
// `process.getBuiltinModule` / `require`, which `probeNode` uses; if neither works the transport is T-text.

// ---------------------------------------------------------------------------
// transports
// ---------------------------------------------------------------------------

function createFsTransport(api: FsApi, cwd: string | null): Transport {
  let currentDir: string | null = null;
  const root = (): string | null => currentDir ?? cwd;

  const checked = (path: string): string => {
    const c = validateProjectPath(path);
    if (!c.ok || c.path === undefined) throw new Error(c.reason ?? 'invalid path');
    return c.path;
  };

  const absolute = (rel: string): string => {
    const dir = root();
    if (dir === null) throw new Error('no project directory is known; run the tool from a project session');
    return api.resolve(dir, rel);
  };

  /** realpath containment inside the project directory (§7.2, §10.1 Task E). */
  const contained = async (abs: string, forWrite: boolean): Promise<void> => {
    const dir = root();
    if (dir === null) return;
    // The final component is never allowed to be a symlink (read or write): a repo-committed link could
    // otherwise point the sidecar anywhere, including at a dangling target realpath cannot resolve.
    if (await api.isSymlink(abs)) throw new Error(`refusing to follow a symlink at ${abs}`);
    const probe = forWrite ? api.dirname(abs) : abs;
    const real = await safeRealpath(api, probe);
    // Compare against both the lexical root and its realpath: the project directory itself may
    // be a symlink (e.g. macOS /var -> /private/var), and a not-yet-existing file resolves
    // lexically while an existing symlink resolves to its target.
    const roots = [api.resolve(dir), await safeRealpath(api, dir)];
    const inside = (r: string): boolean => {
      const prefix = r.endsWith(api.sep) ? r : r + api.sep;
      return real === r || real.startsWith(prefix);
    };
    if (!roots.some(inside)) {
      throw new Error(`path resolves outside the project directory: ${abs}`);
    }
  };

  return {
    level: 'fs',
    projectDir(ctx) {
      const d = dirFromCtx(ctx);
      if (d !== null) currentDir = d;
      return root();
    },
    async readText(path) {
      const rel = checked(path);
      const abs = absolute(rel);
      await contained(abs, false);
      try {
        return await api.readFile(abs);
      } catch {
        return null;
      }
    },
    async writeText(path, content) {
      const rel = checked(path);
      const abs = absolute(rel);
      // Check before creating anything, then again after mkdir so a symlinked parent cannot
      // redirect the write outside the project (§7.2 realpath containment).
      await contained(abs, true);
      await api.mkdir(api.dirname(abs));
      await contained(abs, true);
      // Atomic: create-only temp file (never follows a link), then rename over the target. `rename` replaces
      // a symlink at the target itself rather than writing through it. There is no direct-write fallback:
      // a failed rename is an error, not a reason to open the final path.
      const tmp = `${abs}.tmp-${Math.random().toString(36).slice(2, 12)}`;
      try {
        await api.writeNew(tmp, content);
        await contained(abs, true);
        await api.rename(tmp, abs);
      } catch (e) {
        try {
          await api.unlink(tmp);
        } catch {
          // ignore
        }
        throw e;
      }
    },
  };
}

function createTextTransport(): Transport {
  return {
    level: 'text',
    projectDir(ctx) {
      return dirFromCtx(ctx);
    },
    async readText() {
      return null;
    },
    async writeText() {
      throw new Error('the plugin runtime has no filesystem access');
    },
  };
}

// ---------------------------------------------------------------------------
// entry
// ---------------------------------------------------------------------------

/** Pick the strongest available transport at setup (§4.5: T-fs, else T-text). */
export function detectTransport(globals: unknown): Transport {
  const g = asRecord(globals) as unknown as GlobalLike;
  let cwd: string | null = null;
  try {
    if (typeof g.process?.cwd === 'function') cwd = g.process.cwd();
  } catch {
    cwd = null;
  }
  const node = probeNode(g);
  if (node) return createFsTransport(node, cwd);
  return createTextTransport();
}
