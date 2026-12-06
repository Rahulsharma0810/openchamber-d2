import { describe, expect, it } from 'vitest';
import { validateProjectPath } from './paths';

describe('validateProjectPath forbidden segments', () => {
  it.each([
    '.git/x.d2',
    '.GIT/x.d2',
    '.Git/x.d2',
    '.git./x.d2',
    '.git /x.d2',
    '.opencode/x.d2',
    '.OpenCode/x.d2',
    '.openchamber/x.d2',
    'a/Node_Modules/x.d2',
    'a/node_modules/x.d2',
    'a/../x.d2',
    'a/.../x.d2',
  ])('rejects %s', (p) => {
    expect(validateProjectPath(p).ok).toBe(false);
  });

  it('accepts ordinary project paths and normalises ./', () => {
    expect(validateProjectPath('diagrams/arch.d2')).toEqual({ ok: true, path: 'diagrams/arch.d2' });
    expect(validateProjectPath('./a.d2')).toEqual({ ok: true, path: 'a.d2' });
    expect(validateProjectPath('docs/.hidden/a.d2').ok).toBe(true);
    expect(validateProjectPath('a/b.d2.annotations.json').ok).toBe(true);
  });
});
