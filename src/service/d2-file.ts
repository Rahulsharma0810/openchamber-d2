// D2 source reading with session-directory / project-directory resolution.
// Paths handed to us are project-relative `.d2` paths (validateProjectPath); we
// look for them inside the session directory first, then inside the discovered
// project directory. Nothing is read outside those roots; symlinks are checked.

import { realpath, readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { MAX_SOURCE_CHARS } from '@shared/constants';
import { validateProjectPath } from '@shared/paths';

const PROJECT_MARKERS = ['.git', 'package.json', 'opencode.json', 'opencode.jsonc', '.opencode', 'AGENTS.md', 'CLAUDE.md'];

function checkedRelative(file: string): string {
  const c = validateProjectPath(file, { ext: '.d2' });
  if (!c.ok || c.path === undefined) throw new Error(`invalid path: ${c.reason ?? 'rejected'}`);
  return c.path;
}

function isInside(root: string, abs: string): boolean {
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return abs === root || abs.startsWith(prefix);
}

async function safeRealpath(p: string): Promise<string> {
  try { return await realpath(p); } catch { return path.resolve(p); }
}

async function realpathInside(rootReal: string, candidate: string): Promise<string | null> {
  let absResolved: string;
  try { absResolved = await realpath(candidate); } catch { return null; }
  if (!isInside(rootReal, absResolved)) return null;
  return absResolved;
}

/** Find the project root at or above `startDir` by looking for well-known markers. */
export function findProjectRoot(startDir: string): string | null {
  let dir = path.resolve(startDir);
  for (let i = 0; i < 24; i++) {
    for (const marker of PROJECT_MARKERS) {
      try { if (existsSync(path.join(dir, marker))) return dir; } catch { /* ignore */ }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

export async function listD2FilesResolved(opts: ReadD2FileOptions & { maxDepth?: number; maxFiles?: number } = {}): Promise<{ files: string[]; truncated: boolean }> {
  const sessionDir = typeof opts.directory === 'string' && opts.directory.length > 0 ? path.resolve(opts.directory) : null;
  const projectDir = typeof opts.projectDirectory === 'string' && opts.projectDirectory.length > 0
    ? path.resolve(opts.projectDirectory)
    : (sessionDir ? findProjectRoot(sessionDir) : null);

  const roots: string[] = [];
  const addRoot = (dir: string | null): void => { if (dir && !roots.includes(dir)) roots.push(dir); };
  addRoot(sessionDir);
  addRoot(projectDir);

  const maxDepth = Math.max(0, Math.min(opts.maxDepth ?? 4, 8));
  const maxFiles = Math.max(1, Math.min(opts.maxFiles ?? 500, 5000));
  const files = new Set<string>();
  let truncated = false;
  const excluded = new Set(['node_modules', '.git', '.opencode', '.scratch']);

  async function walk(root: string, relDir: string, depth: number): Promise<void> {
    if (files.size >= maxFiles) { truncated = true; return; }
    let entries;
    try { entries = await (await import('node:fs/promises')).readdir(path.join(root, relDir), { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (files.size >= maxFiles) { truncated = true; return; }
      const rel = relDir === '' ? e.name : `${relDir}/${e.name}`;
      if (e.name.startsWith('.') || excluded.has(e.name)) continue;
      if (e.isDirectory()) {
        if (depth < maxDepth) await walk(root, rel, depth + 1);
        else truncated = true;
      } else if (e.isFile() && e.name.endsWith('.d2')) {
        // validate + insert
        if (validateProjectPath(rel, { ext: '.d2' }).ok) files.add(rel);
      }
    }
  }

  for (const root of roots) await walk(root, '', 0);
  const sorted = [...files].sort();
  return { files: sorted.slice(0, maxFiles), truncated: truncated || sorted.length > maxFiles };
}

export interface ReadD2FileOptions {
  /** Session directory (the directory named by the host); relative paths try here first. */
  directory?: string | null;
  /** Explicit project directory; `null`/omitted → discovered from `directory`. */
  projectDirectory?: string | null;
}

/**
 * Read a project-relative `.d2` file, resolving `file` against the session
 * directory or the project directory. Returns `null` when it cannot be found.
 */
export async function readD2FileResolved(file: string, opts: ReadD2FileOptions = {}): Promise<{ content: string; absPath: string; root: string } | null> {
  const rel = checkedRelative(file);
  const sessionDir = typeof opts.directory === 'string' && opts.directory.length > 0 ? path.resolve(opts.directory) : null;
  const projectDir = typeof opts.projectDirectory === 'string' && opts.projectDirectory.length > 0
    ? path.resolve(opts.projectDirectory)
    : (sessionDir ? findProjectRoot(sessionDir) : null);

  const roots: string[] = [];
  const addRoot = (dir: string | null): void => { if (dir && !roots.includes(dir)) roots.push(dir); };
  addRoot(sessionDir);
  addRoot(projectDir);

  for (const root of roots) {
    const rootReal = await safeRealpath(root);
    const candidate = path.resolve(root, rel);
    if (!isInside(path.resolve(root), candidate)) continue;   // lexical containment
    // candidate must not escape root through symlinks
    let absReal: string | null = null;
    try { absReal = await realpathInside(rootReal, candidate); } catch { absReal = null; }
    if (absReal === null) continue;
    let content: string;
    try {
      const st = await stat(candidate);   // stat the lexical path (realpath checked containment above)
      if (!st.isFile()) continue;
      content = await readFile(candidate, 'utf8');
    } catch { continue; }
    if (content.length > MAX_SOURCE_CHARS) throw new Error(`file is ${content.length} characters; the limit is ${MAX_SOURCE_CHARS}`);
    return { content, absPath: absReal, root: rootReal };
  }
  return null;
}
