// @vitest-environment node
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServiceHandler } from '../service/http';
import { pendingOpenForFile, PENDING_OPEN_TTL_MS } from './pending-open';
import { normalizeProjectKey, pendingOpenTempPath, takePendingOpenTemp, writePendingOpenTemp } from './pending-open-file';

let tmp: string;
let project: string;
beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'd2-pending-tmp-'));
  project = mkdtempSync(path.join(tmpdir(), 'd2-pending-proj-'));
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

describe('pending-open temp hand-off', () => {
  it('keys by project path hash under the temp dir, never inside the project', () => {
    const a = pendingOpenTempPath(project, tmp)!;
    expect(a.startsWith(tmp)).toBe(true);
    expect(a.startsWith(project)).toBe(false);
    expect(pendingOpenTempPath(project + '/', tmp)).toBe(a);           // trailing slash is the same project
    expect(pendingOpenTempPath(project + '-other', tmp)).not.toBe(a);
    expect(a).not.toContain(path.basename(project));                    // the path itself never appears in the name
    expect(normalizeProjectKey('C:\\x\\y\\')).toBe('C:/x/y');
  });

  it('write then take returns the record once and deletes it; project dir stays empty', async () => {
    const rec = pendingOpenForFile('examples/a.d2', 'a')!;
    expect(await writePendingOpenTemp(project, rec, tmp)).toBe(true);
    expect(readdirSync(project)).toEqual([]);                           // nothing in the project root
    expect(await takePendingOpenTemp([project], { tmpdir: tmp })).toEqual(rec);
    expect(await takePendingOpenTemp([project], { tmpdir: tmp })).toBeNull();
    expect(readdirSync(path.join(tmp, 'openchamber-d2'))).toEqual([]);
  });

  it('stale records (> 60 s) are deleted and ignored', async () => {
    const rec = { ...pendingOpenForFile('a.d2')!, createdAt: Date.now() - PENDING_OPEN_TTL_MS - 5_000 };
    await writePendingOpenTemp(project, rec, tmp);
    expect(await takePendingOpenTemp([project], { tmpdir: tmp })).toBeNull();
    expect(readdirSync(path.join(tmp, 'openchamber-d2'))).toEqual([]);
  });

  it('service POST /pending-open hands the record over (auth required, validates body)', async () => {
    const rec = pendingOpenForFile('examples/a.d2')!;
    await writePendingOpenTemp(project, rec, tmp);
    const handle = createServiceHandler({
      token: 't',
      renderer: { render: async () => { throw new Error('x'); }, d2Version: async () => null },
      version: { service: 's' },
      pendingOpenTmpDir: tmp,
    });
    const call = (body: string, auth = 'Bearer t') => handle({ method: 'POST', path: '/pending-open', headers: { authorization: auth }, body });
    expect((await call('{}', 'Bearer nope')).status).toBe(401);
    expect((await call('{}')).status).toBe(400);
    const ok = await call(JSON.stringify({ directories: ['/other', project] }));
    expect(JSON.parse(ok.body)).toEqual({ pending: rec });
    expect(JSON.parse((await call(JSON.stringify({ directories: [project] }))).body)).toEqual({ pending: null });
  });
});
