import { describe, expect, it } from 'vitest';
import type { FileBackend } from '@shared/contracts';
import { SIDECAR_MAX_BYTES, WRITE_RETRY_MAX } from '@shared/constants';
import { applyOp, emptyState, mergeDiagramState, parseSidecar, serializeSidecar } from '@shared/merge';
import type { DiagramState } from '@shared/types';
import { createFileBackend } from './file-backend';
import { readSidecar, sidecarPathFor, writeSidecar, writeSidecarMerged } from './sidecar';
import { agentActor, annotation, createMemoryHost, DIAGRAM_FILE, msg, SAMPLE_D2, userActor } from './test-support';

const SIDECAR = 'diagrams/arch.d2.annotations.json';
const ID = 'file:diagrams/arch.d2';
const T0 = '2026-12-06T00:00:00.000Z';
const T1 = '2026-12-06T00:00:10.000Z';

function setup(files: Record<string, string> = {}) {
  const host = createMemoryHost({ [DIAGRAM_FILE]: SAMPLE_D2, ...files });
  return { host, fb: createFileBackend(host) };
}

function stateWith(...anns: ReturnType<typeof annotation>[]): DiagramState {
  let s = emptyState(ID, userActor, T0);
  for (const a of anns) s = applyOp(s, { op: 'annotation.upsert', annotation: a }, T0);
  return s;
}

describe('sidecarPathFor', () => {
  it('derives <file>.d2.annotations.json next to the diagram', () => {
    expect(sidecarPathFor('diagrams/arch.d2')).toEqual({ file: 'diagrams/arch.d2', sidecar: 'diagrams/arch.d2.annotations.json' });
    expect(sidecarPathFor('./a.d2').sidecar).toBe('a.d2.annotations.json');
  });
  it.each(['/abs/a.d2', '../a.d2', 'a.txt', 'a.d2.annotations.json', 'node_modules/a.d2', 'a\\b.d2'])('rejects %j', (p) => {
    expect(() => sidecarPathFor(p)).toThrow();
  });
});

describe('readSidecar: validation', () => {
  it('absent -> {status:absent}', async () => {
    const { fb } = setup();
    expect(await readSidecar(fb, DIAGRAM_FILE)).toEqual({ status: 'absent' });
  });

  it('rejects invalid diagram paths without reading', async () => {
    const { host, fb } = setup();
    for (const p of ['/abs.d2', '../x.d2', 'x.txt']) {
      const r = await readSidecar(fb, p);
      expect(r.status).toBe('error');
    }
    expect(host.calls.read).toBe(0);
  });

  it('parses a valid sidecar and preserves unknown fields', async () => {
    const text = serializeSidecar({ ...stateWith(annotation('a_1', 'a', userActor, T0, { note: 'hi' })), extraTop: { keep: 1 } } as DiagramState, { file: DIAGRAM_FILE, sourceHash: 'sha256:' + 'a'.repeat(64) });
    const { fb } = setup({ [SIDECAR]: text });
    const r = await readSidecar(fb, DIAGRAM_FILE);
    expect(r.status).toBe('present');
    if (r.status !== 'present') return;
    expect(r.readOnly).toBe(false);
    expect(r.sidecar.annotations.map((a) => a.id)).toEqual(['a_1']);
    expect(r.sidecar.sourceHash).toBe('sha256:' + 'a'.repeat(64));
    expect((r.sidecar as unknown as { extraTop: unknown }).extraTop).toEqual({ keep: 1 });
    expect(r.size).toBeGreaterThan(0);
  });

  it.each([
    ['not json', '{nope'],
    ['not an object', '[1,2]'],
    ['wrong format', JSON.stringify({ format: 'other', version: 1, diagramId: ID })],
    ['missing version', JSON.stringify({ format: 'openchamber-d2.annotations', diagramId: ID })],
    ['missing diagramId', JSON.stringify({ format: 'openchamber-d2.annotations', version: 1 })],
  ])('bad sidecar (%s) -> error status, never throws', async (_n, text) => {
    const { fb } = setup({ [SIDECAR]: text });
    const r = await readSidecar(fb, DIAGRAM_FILE);
    expect(r.status).toBe('error');
    if (r.status === 'error') expect(r.reason).toContain(SIDECAR);
  });

  it('refuses a sidecar over the size cap', async () => {
    const { fb } = setup({ [SIDECAR]: ' '.repeat(SIDECAR_MAX_BYTES + 1) });
    const r = await readSidecar(fb, DIAGRAM_FILE);
    expect(r.status).toBe('error');
  });

  it('drops invalid fields, keeps the entity, and reports issues', async () => {
    const raw = JSON.parse(serializeSidecar(stateWith(annotation('a_1', 'a')), { file: DIAGRAM_FILE })) as Record<string, unknown>;
    const anns = raw.annotations as Array<Record<string, unknown>>;
    anns[0] = { ...anns[0], color: 'javascript:alert(1)' };    // bad colour: the field is dropped, the entity kept
    anns.push({ id: 'a_2' });                                  // not an annotation at all
    anns.push({ ...anns[0], id: 'a_3', note: 5 });             // wrong-typed note: entity dropped and reported, never half-parsed
    anns.push({ ...anns[0], id: 'a_4', status: 'bogus' });     // unknown status: entity dropped and reported
    const { fb } = setup({ [SIDECAR]: JSON.stringify(raw) });
    const r = await readSidecar(fb, DIAGRAM_FILE);
    expect(r.status).toBe('present');
    if (r.status !== 'present') return;
    const a = r.sidecar.annotations.find((x) => x.id === 'a_1');
    expect(a).toBeDefined();
    expect(a?.color).toBeUndefined();
    expect(r.sidecar.annotations.map((x) => x.id)).toEqual(['a_1']);
    expect(r.issues.filter((i) => i.reason.startsWith('dropped')).map((i) => i.path).sort()).toEqual(['annotations[1]', 'annotations[2]', 'annotations[3]']);
    expect(r.issues.length).toBeGreaterThan(0);
  });

  it('ignores prototype-pollution keys', async () => {
    const text = '{"format":"openchamber-d2.annotations","version":1,"diagramId":"' + ID + '","file":"' + DIAGRAM_FILE + '","__proto__":{"polluted":true},"constructor":{"x":1},"annotations":[],"highlights":[],"proposals":[],"writeSeq":1,"updatedAt":"' + T0 + '","updatedBy":{"kind":"agent"}}';
    const { fb } = setup({ [SIDECAR]: text });
    const r = await readSidecar(fb, DIAGRAM_FILE);
    expect(r.status).toBe('present');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('newer version -> readOnly with an issue', async () => {
    const raw = JSON.parse(serializeSidecar(stateWith(), { file: DIAGRAM_FILE })) as Record<string, unknown>;
    raw.version = 2;
    const { fb } = setup({ [SIDECAR]: JSON.stringify(raw) });
    const r = await readSidecar(fb, DIAGRAM_FILE);
    expect(r.status === 'present' && r.readOnly).toBe(true);
  });

  it('diagramId is derived from the path: a mismatching id does not re-target', async () => {
    const other = emptyState('file:other/place.d2', agentActor, T0);
    const { fb } = setup({ [SIDECAR]: serializeSidecar(other, { file: 'other/place.d2' }) });
    const r = await readSidecar(fb, DIAGRAM_FILE);
    expect(r.status).toBe('present');
    if (r.status !== 'present') return;
    expect(r.sidecar.diagramId).toBe(ID);
    expect(r.issues.map((i) => i.path)).toEqual(expect.arrayContaining(['diagramId', 'file']));
  });
});

describe('writeSidecar: read-merge-write-verify', () => {
  it('creates the sidecar with writeSeq >= 1, sourceHash, LF + trailing newline, valid per parseSidecar', async () => {
    const { host, fb } = setup();
    const r = await writeSidecar(fb, DIAGRAM_FILE, stateWith(annotation('a_1', 'a', userActor, T0, { note: 'n' })), { sourceHash: 'sha256:' + 'b'.repeat(64) });
    expect(r).toMatchObject({ ok: true, verified: true });
    const text = host.files.get(SIDECAR) as string;
    expect(text.endsWith('\n')).toBe(true);
    expect(text).not.toContain('\r');
    const p = parseSidecar(text);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.value.file).toBe(DIAGRAM_FILE);
    expect(p.value.sourceHash).toBe('sha256:' + 'b'.repeat(64));
    expect(p.value.writeSeq).toBeGreaterThanOrEqual(1);
    expect(p.value.annotations[0]?.note).toBe('n');
  });

  it('writeSeq increases on every write', async () => {
    const { fb } = setup();
    const s = stateWith(annotation('a_1', 'a'));
    const r1 = await writeSidecar(fb, DIAGRAM_FILE, s, {});
    const r2 = await writeSidecar(fb, DIAGRAM_FILE, s, {});
    expect(r1.ok && r2.ok).toBe(true);
    if (r1.ok && r2.ok) expect(r2.writeSeq).toBeGreaterThan(r1.writeSeq);
  });

  it('merges what is on disk (agent annotation + reply) instead of overwriting it', async () => {
    const agentSide = applyOp(
      applyOp(stateWith(annotation('a_agent', 'b', agentActor, T0, { note: 'agent note' })), { op: 'annotation.reply', annotationId: 'a_agent', message: msg('m_agent1', 'agent', 'hello', T1) }, T1),
      { op: 'highlight.add', highlight: { id: 'h_1', targets: [{ path: 'a' }], style: 'focus', createdBy: agentActor, createdAt: T1 } },
      T1,
    );
    const { host, fb } = setup({ [SIDECAR]: serializeSidecar(agentSide, { file: DIAGRAM_FILE }) });
    const local = stateWith(annotation('a_user', 'a', userActor, T0, { note: 'user note' }));
    const w = await writeSidecarMerged(fb, DIAGRAM_FILE, local, {});
    expect(w.result.ok).toBe(true);
    const p = parseSidecar(host.files.get(SIDECAR) as string);
    expect(p.ok && p.value.annotations.map((a) => a.id).sort()).toEqual(['a_agent', 'a_user']);
    expect(p.ok && p.value.annotations.find((a) => a.id === 'a_agent')?.thread.map((m) => m.id)).toEqual(['m_agent1']);
    expect(p.ok && p.value.highlights.map((h) => h.id)).toEqual(['h_1']);
    expect(w.merged?.annotations).toHaveLength(2);
  });

  it('a user tombstone beats an older live copy on disk', async () => {
    const live = stateWith(annotation('a_1', 'a'));
    const deleted = applyOp(live, { op: 'annotation.delete', annotationId: 'a_1', at: T1, by: userActor }, T1);
    const { host, fb } = setup({ [SIDECAR]: serializeSidecar(live, { file: DIAGRAM_FILE }) });
    const w = await writeSidecarMerged(fb, DIAGRAM_FILE, deleted, {});
    expect(w.result.ok).toBe(true);
    const p = parseSidecar(host.files.get(SIDECAR) as string);
    expect(p.ok && p.value.annotations[0]?.deleted).toBe(true);
  });

  it('retries when another writer replaces the sidecar between our write and the verify read, then merges it', async () => {
    const { host, fb } = setup();
    let injected = 0;
    const racing: FileBackend = {
      ...fb,
      get projectDir() {
        return fb.projectDir;
      },
      listD2Files: fb.listD2Files,
      readText: fb.readText,
      stat: fb.stat,
      watch: fb.watch,
      async writeText(p, c) {
        await fb.writeText(p, c);
        if (injected === 0) {
          injected++;
          const other = mergeDiagramState(emptyState(ID, agentActor, T1), stateWith(annotation('a_race', 'z', agentActor, T1)), T1);
          host.externalWrite(p, serializeSidecar({ ...other, writeSeq: 50 }, { file: DIAGRAM_FILE }));
        }
      },
    };
    const w = await writeSidecarMerged(racing, DIAGRAM_FILE, stateWith(annotation('a_user', 'a')), {});
    expect(w.result.ok).toBe(true);
    expect(injected).toBe(1);
    const p = parseSidecar(host.files.get(SIDECAR) as string);
    expect(p.ok && p.value.annotations.map((a) => a.id).sort()).toEqual(['a_race', 'a_user']);
    expect(p.ok && p.value.writeSeq).toBeGreaterThan(50);
  });

  it('gives up after WRITE_RETRY_MAX attempts with a retryable, readable failure', async () => {
    const { host, fb } = setup();
    let n = 0;
    const racing: FileBackend = {
      ...fb,
      get projectDir() {
        return fb.projectDir;
      },
      listD2Files: fb.listD2Files,
      readText: fb.readText,
      stat: fb.stat,
      watch: fb.watch,
      async writeText(p, c) {
        await fb.writeText(p, c);
        n++;
        host.externalWrite(p, serializeSidecar({ ...stateWith(annotation(`a_r${n}`, 'z', agentActor, T1)), writeSeq: 5000 * n }, { file: DIAGRAM_FILE }));
      },
    };
    const w = await writeSidecarMerged(racing, DIAGRAM_FILE, stateWith(annotation('a_user', 'a')), {});
    expect(w.result.ok).toBe(false);
    if (!w.result.ok) {
      expect(w.result.retryable).toBe(true);
      expect(w.result.reason).toContain(String(WRITE_RETRY_MAX));
    }
    expect(n).toBe(WRITE_RETRY_MAX);
  });

  it('never overwrites a sidecar written by a newer version (read-only)', async () => {
    const raw = JSON.parse(serializeSidecar(stateWith(), { file: DIAGRAM_FILE })) as Record<string, unknown>;
    raw.version = 9;
    const before = JSON.stringify(raw);
    const { host, fb } = setup({ [SIDECAR]: before });
    const r = await writeSidecar(fb, DIAGRAM_FILE, stateWith(annotation('a_1', 'a')), {});
    expect(r).toMatchObject({ ok: false, retryable: false });
    expect(host.files.get(SIDECAR)).toBe(before);
  });

  it('refuses to overwrite an unparseable sidecar (reports the error instead of destroying it)', async () => {
    const { host, fb } = setup({ [SIDECAR]: '{broken' });
    const r = await writeSidecar(fb, DIAGRAM_FILE, stateWith(annotation('a_1', 'a')), {});
    expect(r.ok).toBe(false);
    expect(host.files.get(SIDECAR)).toBe('{broken');
  });

  it('refuses a result larger than the sidecar cap', async () => {
    const { host, fb } = setup();
    let s = emptyState(ID, userActor, T0);
    for (let i = 0; i < 40; i++) s = applyOp(s, { op: 'annotation.upsert', annotation: annotation(`a_${i}`, `n${i}`, userActor, T0, { note: 'x'.repeat(2000), thread: [msg(`m_${i}`, 'user', 'y'.repeat(4000), T0)] }) }, T0);
    s = { ...s, annotations: s.annotations.flatMap((a) => Array.from({ length: 6 }, (_, k) => ({ ...a, id: `${a.id}_${k}` }))) };
    const r = await writeSidecar(fb, DIAGRAM_FILE, s, {});
    expect(r).toMatchObject({ ok: false, retryable: false });
    expect(host.files.has(SIDECAR)).toBe(false);
  });

  it('reports host write denial without retrying forever', async () => {
    const { host, fb } = setup();
    host.failWrites = 'DENIED';
    const r = await writeSidecar(fb, DIAGRAM_FILE, stateWith(annotation('a_1', 'a')), {});
    expect(r).toMatchObject({ ok: false, retryable: false });
    expect(host.calls.write).toBe(1);
  });

  it('rejects invalid diagram paths and writes nothing', async () => {
    const { host, fb } = setup();
    for (const p of ['/abs/a.d2', '../a.d2', 'a.txt', '.git/a.d2']) {
      const r = await writeSidecar(fb, p, stateWith(), {});
      expect(r.ok).toBe(false);
    }
    expect(host.calls.write).toBe(0);
  });
});
