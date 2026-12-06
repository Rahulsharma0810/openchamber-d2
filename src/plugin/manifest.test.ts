import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { requestedGuestCapabilities } from '@openchamber/sdk';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// #4: contributes.opencodePlugin must name a package-relative plugin folder OpenChamber actually
// loads — a directory with index.js/server.js at its root, or a package.json `name`+`exports`.
describe('opencodePlugin contribution', () => {
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as {
    openchamber: { contributes: Record<string, unknown> };
  };
  const contributes = pkg.openchamber.contributes;
  const value = contributes.opencodePlugin;

  it('is a package-relative plugin folder (no .. / absolute / URL), not a bare file', () => {
    expect(typeof value).toBe('string');
    const v = value as string;
    expect(v.length).toBeGreaterThan(0);
    expect(v.startsWith('/')).toBe(false);
    expect(v.split('/').includes('..')).toBe(false);
    expect(/^[a-z]+:/i.test(v)).toBe(false);
    expect(v.endsWith('.js')).toBe(false);            // OpenChamber loads a DIRECTORY
    expect(statSync(path.join(root, v)).isDirectory()).toBe(true);
  });

  it('names a folder OpenChamber can resolve an entry from (index.js + package.json name/exports)', () => {
    const dir = path.join(root, value as string);
    const hasRootEntry =
      statSync(path.join(dir, 'index.js')).isFile() || statSync(path.join(dir, 'server.js')).isFile();
    const manifestPath = path.join(dir, 'package.json');
    let hasManifestEntry = false;
    try {
      const man = JSON.parse(readFileSync(manifestPath, 'utf8')) as { name?: unknown; exports?: unknown };
      hasManifestEntry = typeof man.name === 'string' && man.exports !== undefined;
    } catch { hasManifestEntry = false; }
    expect(hasRootEntry || hasManifestEntry).toBe(true);
  });

  it('requests the opencodePlugin capability so approval + managed-config listing can occur', () => {
    expect(requestedGuestCapabilities(contributes as never)).toContain('opencodePlugin');
  });
});
