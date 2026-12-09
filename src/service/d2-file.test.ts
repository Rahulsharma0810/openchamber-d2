// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findProjectRoot, listD2FilesResolved, readD2FileResolved } from './d2-file';

let base = '';
let project = '';
let session = '';

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), 'd2-file-'));
  project = path.join(base, 'project');
  session = path.join(project, 'sub', 'session');
  await mkdir(session, { recursive: true });
  await mkdir(path.join(project, 'examples'), { recursive: true });
  await mkdir(path.join(project, '.git'), { recursive: true });
  await writeFile(path.join(project, 'examples', 'architecture.d2'), 'a -> b\n', 'utf8');
  await writeFile(path.join(session, 'local.d2'), 'x -> y\n', 'utf8');
});
afterEach(async () => { await rm(base, { recursive: true, force: true }); });

describe('listD2FilesResolved', () => {
  it('lists session + project `.d2`, skipping hidden/node_modules/.git', async () => {
    await mkdir(path.join(session, 'node_modules', 'x'), { recursive: true });
    await writeFile(path.join(session, 'node_modules', 'x', 'bad.d2'), 'x', 'utf8');
    await mkdir(path.join(session, '.hidden'), { recursive: true });
    await writeFile(path.join(session, '.hidden', 'bad.d2'), 'x', 'utf8');
    const r = await listD2FilesResolved({ directory: session });
    expect(r.files).toContain('local.d2');
    expect(r.files).toContain('examples/architecture.d2');   // project root discovered
    expect(r.files.some((f) => f.includes('node_modules'))).toBe(false);
    expect(r.files.some((f) => f.includes('.hidden'))).toBe(false);
  });
});

describe('readD2FileResolved', () => {
  it('reads files inside the session directory first', async () => {
    const r = await readD2FileResolved('local.d2', { directory: session });
    expect(r?.content).toBe('x -> y\n');
  });

  it('falls back to the discovered project directory when not in session directory', async () => {
    const r = await readD2FileResolved('examples/architecture.d2', { directory: session });
    expect(r?.content).toBe('a -> b\n');
    expect(r?.root).toBe(await (await import('node:fs/promises')).realpath(project));
  });

  it('explicit projectDirectory wins discovery', async () => {
    const r = await readD2FileResolved('examples/architecture.d2', { directory: session, projectDirectory: project });
    expect(r?.content).toBe('a -> b\n');
  });

  it('findProjectRoot finds markers at or above', () => {
    expect(findProjectRoot(session)).toBe(project);
    expect(findProjectRoot(project)).toBe(project);
  });

  it('returns null when missing', async () => {
    expect(await readD2FileResolved('nope.d2', { directory: session })).toBeNull();
  });

  it('rejects absolute / .. / forbidden / non-.d2', async () => {
    for (const bad of ['/etc/passwd', '../x.d2', 'a.txt', '.git/x.d2', 'a\\b.d2']) {
      await expect(readD2FileResolved(bad, { directory: session })).rejects.toThrow(/invalid path/);
    }
  });

  it('refuses symlinks escaping a root', async () => {
    const outside = path.join(base, 'outside.d2');
    await writeFile(outside, 'secret', 'utf8');
    const link = path.join(session, 'link.d2');
    await (await import('node:fs/promises')).symlink(outside, link);
    expect(await readD2FileResolved('link.d2', { directory: session, projectDirectory: project })).toBeNull();
  });
});
