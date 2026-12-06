import { describe, expect, it } from 'vitest';
import type { DiagramRef } from '@shared/contracts';
import { applyUnifiedDiff, createUnifiedDiff } from '@shared/diff';
import { hashSource } from '@shared/hash';
import { parseSidecar } from '@shared/merge';
import type { ProposedEdit } from '@shared/types';
import { createProposalService } from './proposals';
import { agentActor, createHarness, DIAGRAM_FILE, DIAGRAM_REF, SAMPLE_D2, userActor, type Harness } from './test-support';

const SIDECAR = 'diagrams/arch.d2.annotations.json';
const T1 = '2026-12-06T00:05:00.000Z';
const NEW_SOURCE = 'a: A\nb: B\nc: C\na -> b\nb -> c\n';

async function proposal(source: string, newSource: string, over: Partial<ProposedEdit> = {}): Promise<ProposedEdit> {
  return {
    id: 'p_1',
    title: 'add c',
    diff: createUnifiedDiff(source, newSource, { name: DIAGRAM_FILE }),
    baseHash: await hashSource(source),
    status: 'pending',
    createdBy: agentActor,
    createdAt: T1,
    ...over,
  };
}

async function setup(source = SAMPLE_D2, newSource = NEW_SOURCE, over: Partial<ProposedEdit> = {}) {
  const h: Harness = createHarness({ settings: { sidecar: 'auto' }, files: { [DIAGRAM_FILE]: source } });
  await h.store.mutate(DIAGRAM_REF, { op: 'proposal.add', proposal: await proposal(source, newSource, over) });
  const svc = createProposalService({ files: h.files, store: h.store, bus: h.bus, actor: userActor, now: h.now });
  return { h, svc };
}

describe('proposal service: preview', () => {
  it('applies the diff in memory only and reports hunks + base hash match', async () => {
    const { h, svc } = await setup();
    const writesBefore = h.host.calls.write;
    const r = await svc.preview(DIAGRAM_REF, 'p_1');
    expect(r).toEqual({ ok: true, newSource: NEW_SOURCE, hunks: 1, baseHashMatches: true });
    expect(h.host.files.get(DIAGRAM_FILE)).toBe(SAMPLE_D2);
    expect(h.host.calls.write).toBe(writesBefore);
  });

  it('flags a changed base but still previews when the diff applies cleanly', async () => {
    const long = Array.from({ length: 30 }, (_, i) => `n${i}: N${i}`).join('\n') + '\n';
    const next = long.replace('n29: N29', 'n29: N29\nextra: E');
    const { h, svc } = await setup(long, next);
    h.host.externalWrite(DIAGRAM_FILE, long.replace('n0: N0', 'n0: Zero'));   // far from the hunk
    const r = await svc.preview(DIAGRAM_REF, 'p_1');
    expect(r).toMatchObject({ ok: true, baseHashMatches: false, hunks: 1 });
    if (r.ok) expect(r.newSource).toContain('n0: Zero');
  });

  it('reports a diff that does not apply', async () => {
    const { h, svc } = await setup();
    h.host.externalWrite(DIAGRAM_FILE, 'x: X\ny: Y\nz: Z\n');
    const r = await svc.preview(DIAGRAM_REF, 'p_1');
    expect(r.ok).toBe(false);
  });

  it('unknown proposal, undecidable ref, bad path', async () => {
    const { svc } = await setup();
    expect(await svc.preview(DIAGRAM_REF, 'p_nope')).toMatchObject({ ok: false });
    expect(await svc.preview({ diagramId: 'block:x' }, 'p_1')).toMatchObject({ ok: false });
    expect(await svc.preview({ diagramId: 'file:../x.d2', file: '../x.d2' }, 'p_1')).toMatchObject({ ok: false });
    expect(await svc.preview({ diagramId: 'file:/etc/x.d2', file: '/etc/x.d2' }, 'p_1')).toMatchObject({ ok: false });
  });
});

describe('proposal service: accept (base-hash conflict check + write)', () => {
  it('writes the new source, records accepted + appliedHash, updates the sidecar sourceHash, emits events', async () => {
    const { h, svc } = await setup();
    const r = await svc.accept(DIAGRAM_REF, 'p_1');
    const expected = await hashSource(NEW_SOURCE);
    expect(r).toEqual({ ok: true, sourceHash: expected });
    expect(h.host.files.get(DIAGRAM_FILE)).toBe(NEW_SOURCE);
    const p = h.store.get(DIAGRAM_REF).proposals[0];
    expect(p).toMatchObject({ status: 'accepted', appliedHash: expected, decidedBy: { kind: 'user' } });
    expect(p?.decidedAt).toBeDefined();
    const side = parseSidecar(h.host.files.get(SIDECAR) as string);
    expect(side.ok && side.value.sourceHash).toBe(expected);
    expect(side.ok && side.value.proposals[0]?.status).toBe('accepted');
    expect(h.bus.of('source:saved')).toEqual([{ diagramId: DIAGRAM_REF.diagramId, sourceHash: expected }]);
    expect(h.bus.of('source:changed')).toEqual([{ diagramId: DIAGRAM_REF.diagramId, source: NEW_SOURCE, origin: 'disk' }]);
  });

  it('CONFLICT: file changed since the proposal -> nothing written, proposal stays pending', async () => {
    const { h, svc } = await setup();
    const changed = SAMPLE_D2 + 'd: D\n';
    h.host.externalWrite(DIAGRAM_FILE, changed);
    const writesBefore = h.host.calls.write;
    const r = await svc.accept(DIAGRAM_REF, 'p_1');
    expect(r).toMatchObject({ ok: false, conflict: true });
    expect(h.host.files.get(DIAGRAM_FILE)).toBe(changed);
    expect(h.host.calls.write).toBe(writesBefore);
    expect(h.store.get(DIAGRAM_REF).proposals[0]?.status).toBe('pending');
    expect(h.bus.of('source:saved')).toEqual([]);
  });

  it('CONFLICT even when the diff would still apply: the base hash is the contract', async () => {
    // change only a line the hunk context does not touch (a comment far above, whitespace-only difference in hash)
    const long = Array.from({ length: 30 }, (_, i) => `n${i}: N${i}`).join('\n') + '\n';
    const next = long.replace('n29: N29', 'n29: N29\nextra: E');
    const { h, svc } = await setup(long, next);
    h.host.externalWrite(DIAGRAM_FILE, long.replace('n0: N0', 'n0: Zero'));
    const r = await svc.accept(DIAGRAM_REF, 'p_1');
    expect(r).toMatchObject({ ok: false, conflict: true });
    expect(h.host.files.get(DIAGRAM_FILE)).toContain('n0: Zero');
    expect(h.host.files.get(DIAGRAM_FILE)).not.toContain('extra');
  });

  it('a diff that does not apply fails without writing', async () => {
    const { h, svc } = await setup(SAMPLE_D2, NEW_SOURCE, { diff: '--- a\n+++ b\n@@ -1,2 +1,2 @@\n-nothing like it\n+x\n ' });
    const r = await svc.accept(DIAGRAM_REF, 'p_1');
    expect(r.ok).toBe(false);
    expect(h.host.files.get(DIAGRAM_FILE)).toBe(SAMPLE_D2);
  });

  it('a malformed diff fails without writing', async () => {
    const { h, svc } = await setup(SAMPLE_D2, NEW_SOURCE, { diff: 'this is not a diff' });
    const r = await svc.accept(DIAGRAM_REF, 'p_1');
    expect(r.ok).toBe(false);
    expect(h.host.files.get(DIAGRAM_FILE)).toBe(SAMPLE_D2);
  });

  it('host cannot write (NOT_GRANTED): readable failure, file untouched, proposal pending, preview still works', async () => {
    const { h, svc } = await setup();
    h.host.failWrites = 'NOT_GRANTED';
    const r = await svc.accept(DIAGRAM_REF, 'p_1');
    expect(r).toMatchObject({ ok: false, conflict: false });
    if (!r.ok) expect(r.reason).toMatch(/permission|copy/i);
    expect(h.host.files.get(DIAGRAM_FILE)).toBe(SAMPLE_D2);
    expect(h.store.get(DIAGRAM_REF).proposals[0]?.status).toBe('pending');
    expect((await svc.preview(DIAGRAM_REF, 'p_1')).ok).toBe(true);
  });

  it('write verification failure is reported as a conflict, proposal stays pending', async () => {
    const { h, svc } = await setup();
    const real = h.host.writeFile.bind(h.host);
    let n = 0;
    h.host.writeFile = async (p, c) => (p === DIAGRAM_FILE && n++ === 0 ? real(p, c + '#') : real(p, c));
    const r = await svc.accept(DIAGRAM_REF, 'p_1');
    expect(r).toMatchObject({ ok: false, conflict: true });
    expect(h.store.get(DIAGRAM_REF).proposals[0]?.status).toBe('pending');
  });

  it('cannot be accepted twice (second accept sees accepted status)', async () => {
    const { h, svc } = await setup();
    const [a, b] = await Promise.all([svc.accept(DIAGRAM_REF, 'p_1'), svc.accept(DIAGRAM_REF, 'p_1')]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(h.host.files.get(DIAGRAM_FILE)).toBe(NEW_SOURCE);
  });

  it('a proposal that changes nothing is refused', async () => {
    const { svc } = await setup(SAMPLE_D2, SAMPLE_D2);
    const r = await svc.accept(DIAGRAM_REF, 'p_1');
    expect(r.ok).toBe(false);
  });

  it('preserves CRLF line endings', async () => {
    const crlf = SAMPLE_D2.replace(/\n/g, '\r\n');
    const { h, svc } = await setup(crlf, NEW_SOURCE);
    const r = await svc.accept(DIAGRAM_REF, 'p_1');
    expect(r.ok).toBe(true);
    expect(h.host.files.get(DIAGRAM_FILE)).toBe(NEW_SOURCE.replace(/\n/g, '\r\n'));
  });

  it('only ever writes the diagram .d2 file (never other paths)', async () => {
    const { h, svc } = await setup();
    const written: string[] = [];
    const real = h.host.writeFile.bind(h.host);
    h.host.writeFile = async (p, c) => (written.push(p), real(p, c));
    await svc.accept(DIAGRAM_REF, 'p_1');
    expect(written.filter((p) => !p.endsWith('.d2') && !p.endsWith('.d2.annotations.json'))).toEqual([]);
    expect(written).toContain(DIAGRAM_FILE);
  });

  it('refuses refs with unsafe paths', async () => {
    const { svc } = await setup();
    for (const file of ['../escape.d2', '/etc/passwd.d2', 'notes.txt', 'a/../b.d2']) {
      const ref: DiagramRef = { diagramId: `file:${file}`, file };
      expect(await svc.accept(ref, 'p_1')).toMatchObject({ ok: false });
    }
  });
});

describe('proposal service: reject', () => {
  it('records rejected with decidedBy and a reason (capped), never touching the file', async () => {
    const { h, svc } = await setup();
    const writes = h.host.calls.write;
    await svc.reject(DIAGRAM_REF, 'p_1', 'x'.repeat(900));
    const p = h.store.get(DIAGRAM_REF).proposals[0];
    expect(p).toMatchObject({ status: 'rejected', decidedBy: { kind: 'user' } });
    expect(p?.reason?.length).toBe(500);
    expect(h.host.files.get(DIAGRAM_FILE)).toBe(SAMPLE_D2);
    // only the sidecar/storage writes happened, no .d2 write
    expect(h.host.calls.write).toBeGreaterThanOrEqual(writes);
    expect(h.host.files.get(DIAGRAM_FILE)).toBe(SAMPLE_D2);
  });

  it('is a no-op for an already decided proposal and throws for an unknown id', async () => {
    const { h, svc } = await setup();
    await svc.accept(DIAGRAM_REF, 'p_1');
    await svc.reject(DIAGRAM_REF, 'p_1', 'late');
    expect(h.store.get(DIAGRAM_REF).proposals[0]?.status).toBe('accepted');
    await expect(svc.reject(DIAGRAM_REF, 'p_missing')).rejects.toThrow(/not found/);
  });

  it('a rejected proposal cannot be accepted', async () => {
    const { svc } = await setup();
    await svc.reject(DIAGRAM_REF, 'p_1');
    expect(await svc.accept(DIAGRAM_REF, 'p_1')).toMatchObject({ ok: false });
  });
});

describe('diff apply (the engine the service relies on)', () => {
  it('applies a multi-hunk diff and rejects drift at fuzz 0', () => {
    const base = Array.from({ length: 40 }, (_, i) => `k${i}: v${i}`).join('\n') + '\n';
    const next = base.replace('k3: v3', 'k3: CHANGED').replace('k35: v35', 'k35: CHANGED');
    const diff = createUnifiedDiff(base, next);
    const ok = applyUnifiedDiff(base, diff);
    expect(ok).toMatchObject({ ok: true, hunks: 2, text: next });
    const drifted = 'inserted: line\n' + base;
    expect(applyUnifiedDiff(drifted, diff).ok).toBe(false);
  });
});
