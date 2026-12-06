// @vitest-environment node
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProjectRootGuard, OutsideProjectError } from './project-root';

const SCRATCH = path.resolve(__dirname, '../../.scratch');
let base = '';

beforeEach(async () => {
  await mkdir(SCRATCH, { recursive: true });
  base = await mkdtemp(path.join(SCRATCH, 'roots-'));
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe('createProjectRootGuard', () => {
  it('accepts the project root and paths inside it, refuses anything outside', async () => {
    const root = path.join(base, 'project');
    const sub = path.join(root, 'diagrams');
    const outside = path.join(base, 'other');
    await mkdir(sub, { recursive: true });
    await mkdir(outside);
    const guard = createProjectRootGuard({ projectRoot: root });
    expect(await guard.allow(root)).toBe(root);
    expect(await guard.allow(sub)).toBe(sub);
    await expect(guard.allow(outside)).rejects.toBeInstanceOf(OutsideProjectError);
    await expect(guard.allow(path.join(root, '..', 'other'))).rejects.toBeInstanceOf(OutsideProjectError);
    expect(guard.root()).toBe(root);
  });

  it('pins the first accepted directory when no root is configured', async () => {
    const first = path.join(base, 'first');
    const inside = path.join(first, 'nested');
    const second = path.join(base, 'second');
    await mkdir(inside, { recursive: true });
    await mkdir(second);
    const guard = createProjectRootGuard();
    expect(await guard.allow(first)).toBe(first);
    expect(await guard.allow(inside)).toBe(inside);
    await expect(guard.allow(second)).rejects.toBeInstanceOf(OutsideProjectError);
  });

  it('resolves symlinks before deciding, so a link inside the project cannot escape it', async () => {
    const root = path.join(base, 'project');
    const outside = path.join(base, 'outside');
    await mkdir(root);
    await mkdir(outside);
    await symlink(outside, path.join(root, 'link'));
    const guard = createProjectRootGuard({ projectRoot: root });
    await expect(guard.allow(path.join(root, 'link'))).rejects.toBeInstanceOf(OutsideProjectError);
  });

  it('refuses relative, missing, and file paths with the same error', async () => {
    const guard = createProjectRootGuard({ projectRoot: base });
    const file = path.join(base, 'file.txt');
    await writeFile(file, 'x');
    for (const p of ['relative/dir', path.join(base, 'missing'), file]) {
      await expect(guard.allow(p)).rejects.toBeInstanceOf(OutsideProjectError);
    }
  });
});
