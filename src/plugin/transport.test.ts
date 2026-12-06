// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { detectTransport } from './transport';

let base = '';
let project = '';
let outside = '';

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'd2-transport-'));
  project = join(base, 'project');
  outside = join(base, 'outside');
  mkdirSync(project);
  mkdirSync(outside);
  mkdirSync(join(project, 'diagrams'));
  writeFileSync(join(outside, 'secret.d2.annotations.json'), 'SECRET');
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

const transport = () => {
  const t = detectTransport(globalThis);
  t.projectDir({ directory: project });
  return t;
};

describe('fs transport containment', () => {
  it('is the fs level under Node and writes atomically without leaving temp files', async () => {
    const t = transport();
    expect(t.level).toBe('fs');
    await t.writeText('diagrams/a.d2.annotations.json', '{"ok":1}');
    expect(readFileSync(join(project, 'diagrams/a.d2.annotations.json'), 'utf8')).toBe('{"ok":1}');
    expect(readdirSync(join(project, 'diagrams')).filter((n) => n.includes('.tmp-'))).toEqual([]);
    expect(await t.readText('diagrams/a.d2.annotations.json')).toBe('{"ok":1}');
    expect(await t.readText('diagrams/missing.d2.annotations.json')).toBeNull();
  });

  it('refuses to write through a symlink at the final path', async () => {
    symlinkSync(join(outside, 'secret.d2.annotations.json'), join(project, 'diagrams/link.d2.annotations.json'));
    const t = transport();
    await expect(t.writeText('diagrams/link.d2.annotations.json', 'PWNED')).rejects.toThrow(/symlink/);
    expect(readFileSync(join(outside, 'secret.d2.annotations.json'), 'utf8')).toBe('SECRET');
    await expect(t.readText('diagrams/link.d2.annotations.json')).rejects.toThrow(/symlink/);
  });

  it('refuses a dangling symlink at the final path', async () => {
    symlinkSync(join(outside, 'new.d2.annotations.json'), join(project, 'diagrams/dangling.d2.annotations.json'));
    const t = transport();
    await expect(t.writeText('diagrams/dangling.d2.annotations.json', 'PWNED')).rejects.toThrow(/symlink/);
    expect(existsSync(join(outside, 'new.d2.annotations.json'))).toBe(false);
  });

  it('refuses a symlinked parent directory that leaves the project', async () => {
    symlinkSync(outside, join(project, 'escape'));
    const t = transport();
    await expect(t.writeText('escape/x.d2.annotations.json', 'PWNED')).rejects.toThrow(/outside the project/);
    expect(existsSync(join(outside, 'x.d2.annotations.json'))).toBe(false);
    await expect(t.readText('escape/secret.d2.annotations.json')).rejects.toThrow(/outside the project/);
  });

  it('degrades to the text transport when no node:fs is reachable (no Bun-only fs path)', () => {
    const t = detectTransport({ Bun: { file() {}, write() {} }, process: {} });
    expect(t.level).toBe('text');
  });
});
