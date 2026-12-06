import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFileBackend, FileBackendError } from './file-backend';
import { createMemoryHost, DIAGRAM_FILE, SAMPLE_D2 } from './test-support';

describe('file backend: project-relative path validation', () => {
  const rejected: Array<[string, string]> = [
    ['/etc/passwd.d2', 'absolute'],
    ['/home/x/a.d2', 'absolute'],
    ['../outside.d2', '..'],
    ['a/../../outside.d2', '..'],
    ['a/../b.d2', '..'],
    ['~/a.d2', '~'],
    ['C:\\proj\\a.d2', 'backslash / drive'],
    ['C:a.d2', 'drive letter'],
    ['a\\b.d2', 'backslash'],
    ['a\u0000b.d2', 'NUL'],
    ['notes.txt', 'not .d2'],
    ['package.json', 'not .d2'],
    ['a.d2.bak', 'not .d2'],
    ['.d2', 'bare extension'],
    ['dir/', 'empty segment'],
    ['a//b.d2', 'empty segment'],
    ['.git/x.d2', 'forbidden segment'],
    ['node_modules/pkg/x.d2', 'forbidden segment'],
    ['.openchamber/x.d2', 'forbidden segment'],
    ['', 'empty'],
    ['x'.repeat(1030) + '.d2', 'too long'],
  ];

  it.each(rejected)('rejects %j (%s) before touching the host', async (path) => {
    const host = createMemoryHost();
    const fb = createFileBackend(host);
    await expect(fb.readText(path)).rejects.toMatchObject({ code: 'BAD_PATH' });
    await expect(fb.writeText(path, 'a -> b')).rejects.toMatchObject({ code: 'BAD_PATH' });
    await expect(fb.stat(path)).rejects.toMatchObject({ code: 'BAD_PATH' });
    expect(host.calls).toEqual({ read: 0, write: 0, stat: 0, list: 0 });
    expect(host.files.size).toBe(0);
  });

  it('accepts project-relative .d2 and sidecar names (and normalises ./)', async () => {
    const host = createMemoryHost({ 'a.d2': 'x', 'deep/er/b.d2': 'y', 'a.d2.annotations.json': '{}' });
    const fb = createFileBackend(host);
    expect(await fb.readText('a.d2')).toBe('x');
    expect(await fb.readText('./deep/er/b.d2')).toBe('y');
    expect(await fb.readText('a.d2.annotations.json')).toBe('{}');
  });

  it('only writes .d2 and sidecar files, never other names', async () => {
    const host = createMemoryHost();
    const fb = createFileBackend(host);
    await expect(fb.writeText('package.json', '{}')).rejects.toBeInstanceOf(FileBackendError);
    await fb.writeText('new.d2', 'a -> b');
    await fb.writeText('new.d2.annotations.json', '{}');
    expect([...host.files.keys()].sort()).toEqual(['new.d2', 'new.d2.annotations.json']);
  });

  it('refuses oversized content before writing', async () => {
    const host = createMemoryHost();
    const fb = createFileBackend(host);
    await expect(fb.writeText('big.d2', 'x'.repeat(500_001))).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
    expect(host.calls.write).toBe(0);
  });

  it('reports a missing file as NOT_FOUND', async () => {
    const host = createMemoryHost({ 'd/x.d2': 'x' });
    const fb = createFileBackend(host);
    await expect(fb.readText('nope.d2')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses to read a .d2 larger than the source cap', async () => {
    const host = createMemoryHost({ 'huge.d2': 'x'.repeat(500_001) });
    const fb = createFileBackend(host);
    await expect(fb.readText('huge.d2')).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
  });

  it('maps host errors to readable FileBackendErrors', async () => {
    const host = createMemoryHost();
    host.failWrites = 'NOT_GRANTED';
    const fb = createFileBackend(host);
    const err = await fb.writeText('a.d2', 'x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FileBackendError);
    expect((err as FileBackendError).code).toBe('NOT_GRANTED');
    expect((err as Error).message).toContain('files');
  });

  it('verifies writes by re-reading and fails when the file on disk differs', async () => {
    const host = createMemoryHost();
    const real = host.writeFile.bind(host);
    host.writeFile = async (p, c) => real(p, c + ' tampered');
    const fb = createFileBackend(host);
    await expect(fb.writeText('a.d2', 'a -> b')).rejects.toMatchObject({ code: 'VERIFY_FAILED' });
  });

  it('tracks the project directory from onReady / onDirectory', () => {
    const host = createMemoryHost();
    const fb = createFileBackend(host);
    expect(fb.projectDir).toBeNull();
    host.fireReady({ directory: '/one' });
    expect(fb.projectDir).toBe('/one');
    host.fireDirectory('/two');
    expect(fb.projectDir).toBe('/two');
    host.fireDirectory(null);
    expect(fb.projectDir).toBeNull();
  });
});

describe('file backend: listD2Files', () => {
  it('lists only .d2 files, recursively, skipping forbidden directories and sidecars', async () => {
    const host = createMemoryHost({
      'a.d2': '',
      'docs/b.d2': '',
      'docs/deep/c.d2': '',
      'docs/b.d2.annotations.json': '{}',
      'README.md': '',
      'node_modules/pkg/x.d2': '',
      '.git/y.d2': '',
      '.openchamber/z.d2': '',
    });
    const fb = createFileBackend(host);
    const r = await fb.listD2Files();
    expect(r.files).toEqual(['a.d2', 'docs/b.d2', 'docs/deep/c.d2']);
    expect(r.truncated).toBe(false);
  });

  it('excludes dot-directories (e.g. .scratch) and node_modules by default', async () => {
    const host = createMemoryHost({
      'a.d2': '',
      '.scratch/hidden.d2': '',
      '.scratch/nested/deep.d2': '',
      '.hidden/secret.d2': '',
      'node_modules/pkg/x.d2': '',
      'docs/.git/y.d2': '',
      'docs/keep.d2': '',
      'docs/.draft.d2': '', // hidden file in a visible directory is still listed
    });
    const fb = createFileBackend(host);
    const r = await fb.listD2Files();
    expect(r.files).toEqual(['a.d2', 'docs/.draft.d2', 'docs/keep.d2']);
  });

  it('honours maxFiles and maxDepth and flags truncation', async () => {
    const host = createMemoryHost({ 'a.d2': '', 'b.d2': '', 'c.d2': '', 'x/y/deep.d2': '' });
    const fb = createFileBackend(host);
    const limited = await fb.listD2Files({ maxFiles: 2 });
    expect(limited.files).toHaveLength(2);
    expect(limited.truncated).toBe(true);
    const shallow = await fb.listD2Files({ maxDepth: 0 });
    expect(shallow.files).toEqual(['a.d2', 'b.d2', 'c.d2']);
    expect(shallow.truncated).toBe(true);
  });

  it('surfaces a failing project root as a readable error', async () => {
    const host = createMemoryHost();
    host.listDir = async () => {
      throw Object.assign(new Error('x'), { code: 'NO_DIRECTORY' });
    };
    const fb = createFileBackend(host);
    await expect(fb.listD2Files()).rejects.toMatchObject({ code: 'NO_DIRECTORY' });
  });
});

describe('file backend: watch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('fires on change after the baseline, not on first poll, and stops after unsubscribe', async () => {
    const host = createMemoryHost({ [DIAGRAM_FILE]: SAMPLE_D2, 'diagrams/arch.d2.annotations.json': '{}' });
    const fb = createFileBackend(host, { pollMs: () => 1000 });
    const seen: string[] = [];
    const off = fb.watch(['diagrams/arch.d2.annotations.json', '../evil.d2', 'notes.txt'], (p) => seen.push(p));
    await vi.advanceTimersByTimeAsync(1100);
    expect(seen).toEqual([]);
    host.externalWrite('diagrams/arch.d2.annotations.json', '{"a":1}');
    await vi.advanceTimersByTimeAsync(1100);
    expect(seen).toEqual(['diagrams/arch.d2.annotations.json']);
    await vi.advanceTimersByTimeAsync(3100);
    expect(seen).toHaveLength(1);          // unchanged file: no repeat
    off();
    host.externalWrite('diagrams/arch.d2.annotations.json', '{"a":2}');
    await vi.advanceTimersByTimeAsync(3100);
    expect(seen).toHaveLength(1);
  });

  it('never polls invalid paths on the host', async () => {
    const host = createMemoryHost();
    const fb = createFileBackend(host, { pollMs: () => 1000 });
    const off = fb.watch(['../evil.d2', '/abs/x.d2'], () => undefined);
    await vi.advanceTimersByTimeAsync(2500);
    expect(host.calls.stat).toBe(0);
    off();
  });

  it('a throwing listener does not stop the others', async () => {
    const host = createMemoryHost({ 'a.d2': 'x' });
    const fb = createFileBackend(host, { pollMs: () => 1000 });
    const seen: string[] = [];
    const o1 = fb.watch(['a.d2'], () => {
      throw new Error('boom');
    });
    const o2 = fb.watch(['a.d2'], (p) => seen.push(p));
    await vi.advanceTimersByTimeAsync(1100);
    host.externalWrite('a.d2', 'y');
    await vi.advanceTimersByTimeAsync(1100);
    expect(seen).toEqual(['a.d2']);
    o1();
    o2();
  });
});
