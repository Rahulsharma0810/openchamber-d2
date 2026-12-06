import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiagramRef } from '@shared/contracts';
import { applyOp, emptyState, parseSidecar, serializeSidecar } from '@shared/merge';
import type { StateOp } from '@shared/protocol';
import type { DiagramState } from '@shared/types';
import { createFileBackend } from './file-backend';
import { createChunkedStorage, diagKey } from './storage';
import { createAnnotationStore } from './sync';
import { agentActor, annotation, createBus, createClock, createFakeSettings, createHarness, createMemoryHost, DIAGRAM_FILE, DIAGRAM_REF, msg, SAMPLE_D2, userActor } from './test-support';

const SIDECAR = 'diagrams/arch.d2.annotations.json';
const T1 = '2026-12-06T00:05:00.000Z';
const up = (id: string, path: string, note?: string): StateOp => ({
  op: 'annotation.upsert',
  annotation: annotation(id, path, userActor, '2026-12-06T00:00:00.000Z', note === undefined ? {} : { note }),
});

function sidecarOnDisk(h: { host: { files: Map<string, string> } }): DiagramState | null {
  const t = h.host.files.get(SIDECAR);
  if (t === undefined) return null;
  const p = parseSidecar(t);
  if (!p.ok) throw new Error(p.reason);
  const { format: _a, version: _b, file: _c, sourceHash: _d, ...state } = p.value;
  void _a; void _b; void _c; void _d;
  return state as DiagramState;
}

describe('annotation store: persistence', () => {
  it('starts empty and mutates through the shared applyOp, persisting to storage and the sidecar (auto)', async () => {
    const h = createHarness({ settings: { sidecar: 'auto' } });
    const s0 = await h.store.load(DIAGRAM_REF);
    expect(s0.annotations).toEqual([]);
    const s1 = await h.store.mutate(DIAGRAM_REF, up('a_1', 'a', 'first'));
    expect(s1.annotations.map((a) => a.id)).toEqual(['a_1']);
    expect(h.store.get(DIAGRAM_REF)).toBe(s1);
    // storage mirror
    const dk = await diagKey(DIAGRAM_REF.diagramId);
    expect((await h.storage.readDiagram('proj123456ab', dk))?.annotations[0]?.note).toBe('first');
    // sidecar export
    const side = sidecarOnDisk(h);
    expect(side?.annotations[0]?.id).toBe('a_1');
    const parsed = parseSidecar(h.host.files.get(SIDECAR) as string);
    expect(parsed.ok && parsed.value.sourceHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    // the index lists the diagram, flagged as in the sidecar
    const idx = await h.storage.readIndex();
    expect(idx.entries).toEqual([expect.objectContaining({ diagramId: DIAGRAM_REF.diagramId, file: DIAGRAM_FILE, inSidecar: true })]);
    expect(h.store.status(DIAGRAM_REF)).toMatchObject({ sidecar: 'present', dirty: false });
  });

  it('reload (new store over the same host) restores threads, highlights and proposals from storage when the sidecar is off', async () => {
    const h = createHarness({ settings: { sidecar: 'off' } });
    await h.store.mutate(DIAGRAM_REF, up('a_1', 'a'));
    await h.store.mutate(DIAGRAM_REF, { op: 'annotation.reply', annotationId: 'a_1', message: msg('m_1', 'user', 'question?', '2026-12-06T00:01:00.000Z') });
    await h.store.mutate(DIAGRAM_REF, { op: 'highlight.add', highlight: { id: 'h_1', targets: [{ path: 'a' }], style: 'warning', createdBy: agentActor, createdAt: new Date().toISOString() } });
    await h.store.mutate(DIAGRAM_REF, { op: 'proposal.add', proposal: { id: 'p_1', title: 't', diff: '--- a\n+++ b\n', baseHash: 'sha256:' + '0'.repeat(64), status: 'pending', createdBy: agentActor, createdAt: T1 } });
    expect(h.host.files.has(SIDECAR)).toBe(false);          // 'off' never touches the file
    expect(h.store.status(DIAGRAM_REF).sidecar).toBe('off');

    const second = h.another();
    const s = await second.load(DIAGRAM_REF);
    expect(s.annotations[0]?.thread.map((m) => m.text)).toEqual(['question?']);
    expect(s.highlights.map((x) => x.id)).toEqual(['h_1']);
    expect(s.proposals.map((p) => p.id)).toEqual(['p_1']);
  });

  it("'ask' mode: no sidecar until confirmed; status ask-pending; confirm writes it; decline is remembered", async () => {
    const h = createHarness({ settings: { sidecar: 'ask' } });
    await h.store.mutate(DIAGRAM_REF, up('a_1', 'a'));
    expect(h.host.files.has(SIDECAR)).toBe(false);
    expect(h.store.status(DIAGRAM_REF).sidecar).toBe('ask-pending');
    await h.store.confirmSidecar(DIAGRAM_REF, true);
    expect(sidecarOnDisk(h)?.annotations[0]?.id).toBe('a_1');
    expect(h.store.status(DIAGRAM_REF).sidecar).toBe('present');
    // later mutations keep exporting
    await h.store.mutate(DIAGRAM_REF, up('a_2', 'b'));
    expect(sidecarOnDisk(h)?.annotations.map((a) => a.id)).toEqual(['a_1', 'a_2']);

    const ref2: DiagramRef = { diagramId: 'file:other.d2', file: 'other.d2' };
    h.host.files.set('other.d2', 'x');
    await h.store.mutate(ref2, up('a_9', 'x'));
    expect(h.store.status(ref2).sidecar).toBe('ask-pending');
    await h.store.confirmSidecar(ref2, false);
    expect(h.store.status(ref2).sidecar).toBe('absent');
    await h.store.mutate(ref2, up('a_10', 'y'));
    expect(h.host.files.has('other.d2.annotations.json')).toBe(false);
  });

  it("'ask' mode exports without asking when a sidecar already exists", async () => {
    const existing = serializeSidecar(applyOp(emptyState(DIAGRAM_REF.diagramId, agentActor, T1), { op: 'annotation.upsert', annotation: annotation('a_agent', 'b', agentActor, T1) }, T1), { file: DIAGRAM_FILE });
    const h = createHarness({ settings: { sidecar: 'ask' }, files: { [SIDECAR]: existing } });
    const s = await h.store.load(DIAGRAM_REF);
    expect(s.annotations.map((a) => a.id)).toEqual(['a_agent']);
    await h.store.mutate(DIAGRAM_REF, up('a_user', 'a'));
    expect(sidecarOnDisk(h)?.annotations.map((a) => a.id)).toEqual(['a_agent', 'a_user']);
  });

  it('a diagram without a file (block) is stored in host.storage only', async () => {
    const h = createHarness({ settings: { sidecar: 'auto' } });
    const ref: DiagramRef = { diagramId: 'block:abc' };
    await h.store.mutate(ref, up('a_1', 'a'));
    expect([...h.host.files.keys()]).toEqual([DIAGRAM_FILE]);
    expect(h.store.status(ref).sidecar).toBe('off');
    const again = await h.another().load(ref);
    expect(again.annotations).toHaveLength(1);
  });

  it('the sidecar is the source of truth on load and is merged with the storage mirror', async () => {
    const h = createHarness({ settings: { sidecar: 'auto' } });
    await h.store.mutate(DIAGRAM_REF, up('a_user', 'a', 'mine'));
    // the agent then adds an annotation to the sidecar behind the page's back
    const side = sidecarOnDisk(h) as DiagramState;
    const withAgent = applyOp(side, { op: 'annotation.upsert', annotation: annotation('a_agent', 'b', agentActor, T1, { note: 'agent' }) }, T1);
    h.host.externalWrite(SIDECAR, serializeSidecar(withAgent, { file: DIAGRAM_FILE }));
    const s = await h.another().load(DIAGRAM_REF);
    expect(s.annotations.map((a) => a.id).sort()).toEqual(['a_agent', 'a_user']);
    // the storage mirror caught up too
    const dk = await diagKey(DIAGRAM_REF.diagramId);
    expect((await h.storage.readDiagram('proj123456ab', dk))?.annotations).toHaveLength(2);
  });

  it('storage content missing from the sidecar is written back (storage-only annotation survives)', async () => {
    const h = createHarness({ settings: { sidecar: 'off' } });
    await h.store.mutate(DIAGRAM_REF, up('a_local', 'a'));
    h.settings.value = { ...h.settings.value, sidecar: 'auto' };
    h.host.externalWrite(SIDECAR, serializeSidecar(emptyState(DIAGRAM_REF.diagramId, agentActor, T1), { file: DIAGRAM_FILE }));
    const s = await h.another().load(DIAGRAM_REF);
    expect(s.annotations.map((a) => a.id)).toEqual(['a_local']);
    expect(sidecarOnDisk(h)?.annotations.map((a) => a.id)).toEqual(['a_local']);
  });

  it('mutate merges what the agent wrote to the sidecar meanwhile instead of overwriting it', async () => {
    const h = createHarness({ settings: { sidecar: 'auto' } });
    await h.store.mutate(DIAGRAM_REF, up('a_1', 'a'));
    const side = sidecarOnDisk(h) as DiagramState;
    const withAgent = applyOp(side, { op: 'highlight.add', highlight: { id: 'h_a', targets: [{ path: 'a' }], style: 'focus', createdBy: agentActor, createdAt: new Date().toISOString() } }, T1);
    h.host.externalWrite(SIDECAR, serializeSidecar({ ...withAgent, writeSeq: 99 }, { file: DIAGRAM_FILE }));
    const seen: string[] = [];
    h.store.subscribe(DIAGRAM_REF, (_s, origin) => seen.push(origin));
    await h.store.mutate(DIAGRAM_REF, up('a_2', 'b'));
    const disk = sidecarOnDisk(h) as DiagramState;
    expect(disk.annotations.map((a) => a.id)).toEqual(['a_1', 'a_2']);
    expect(disk.highlights.map((x) => x.id)).toEqual(['h_a']);
    expect(disk.writeSeq).toBeGreaterThan(99);
    expect(h.store.get(DIAGRAM_REF).highlights.map((x) => x.id)).toEqual(['h_a']);
    expect(seen).toEqual(['local', 'sidecar']);
  });

  it('serialises concurrent mutations: none is lost', async () => {
    const h = createHarness({ settings: { sidecar: 'auto' } });
    await Promise.all(Array.from({ length: 12 }, (_, i) => h.store.mutate(DIAGRAM_REF, up(`a_${i}`, `n${i}`))));
    expect(h.store.get(DIAGRAM_REF).annotations).toHaveLength(12);
    expect(sidecarOnDisk(h)?.annotations).toHaveLength(12);
  });

  it('an agent actor can never delete (annotation.delete is user-only)', async () => {
    const h = createHarness({ actor: agentActor });
    await h.store.mutate(DIAGRAM_REF, up('a_1', 'a'));
    await expect(h.store.mutate(DIAGRAM_REF, { op: 'annotation.delete', annotationId: 'a_1', at: T1, by: agentActor })).rejects.toThrow(/user/);
    expect(h.store.get(DIAGRAM_REF).annotations[0]?.deleted).toBeUndefined();
  });

  it('delete leaves a tombstone that survives a reload', async () => {
    const h = createHarness({ settings: { sidecar: 'auto' } });
    await h.store.mutate(DIAGRAM_REF, up('a_1', 'a'));
    await h.store.mutate(DIAGRAM_REF, { op: 'annotation.delete', annotationId: 'a_1', at: T1, by: userActor });
    const s = await h.another().load(DIAGRAM_REF);
    expect(s.annotations[0]?.deleted).toBe(true);
  });
});

describe('annotation store: failure handling', () => {
  it('host.storage failing (NOT_GRANTED) -> sidecar still written, not dirty, issue reported', async () => {
    const h = createHarness({ settings: { sidecar: 'auto' } });
    h.host.failStorage = 'NOT_GRANTED';
    await h.store.mutate(DIAGRAM_REF, up('a_1', 'a'));
    expect(sidecarOnDisk(h)?.annotations).toHaveLength(1);
    const st = h.store.status(DIAGRAM_REF);
    expect(st.dirty).toBe(false);
    expect(st.issues.some((i) => i.path === 'storage')).toBe(true);
  });

  it('sidecar write failing -> state kept, dirty, readable issue; flush retries once it works', async () => {
    const h = createHarness({ settings: { sidecar: 'auto' } });
    h.host.failWrites = 'DENIED';
    const s = await h.store.mutate(DIAGRAM_REF, up('a_1', 'a'));
    expect(s.annotations).toHaveLength(1);
    let st = h.store.status(DIAGRAM_REF);
    expect(st.dirty).toBe(true);
    expect(st.sidecar).toBe('error');
    expect(st.issues.find((i) => i.path === 'sidecar')?.reason).toContain('arch.d2.annotations.json');
    h.host.failWrites = null;
    await h.store.flush();
    st = h.store.status(DIAGRAM_REF);
    expect(st.dirty).toBe(false);
    expect(sidecarOnDisk(h)?.annotations).toHaveLength(1);
  });

  it('no host.storage at all and no sidecar -> in-memory only, mutate still works', async () => {
    const h = createHarness({ settings: { sidecar: 'off' } });
    h.host.failStorage = 'NOT_GRANTED';
    const s = await h.store.mutate(DIAGRAM_REF, up('a_1', 'a'));
    expect(s.annotations).toHaveLength(1);
    expect(h.store.status(DIAGRAM_REF).dirty).toBe(true);
  });

  it('a corrupt sidecar is not overwritten: status error, state still usable from storage', async () => {
    const h = createHarness({ settings: { sidecar: 'auto' }, files: { [SIDECAR]: '{broken' } });
    const s = await h.store.mutate(DIAGRAM_REF, up('a_1', 'a'));
    expect(s.annotations).toHaveLength(1);
    expect(h.host.files.get(SIDECAR)).toBe('{broken');
    expect(h.store.status(DIAGRAM_REF).sidecar).toBe('error');
  });

  it('a read-only (newer version) sidecar is loaded but never written', async () => {
    const raw = JSON.parse(serializeSidecar(applyOp(emptyState(DIAGRAM_REF.diagramId, agentActor, T1), { op: 'annotation.upsert', annotation: annotation('a_n', 'z', agentActor, T1) }, T1), { file: DIAGRAM_FILE })) as Record<string, unknown>;
    raw.version = 5;
    const text = JSON.stringify(raw);
    const h = createHarness({ settings: { sidecar: 'auto' }, files: { [SIDECAR]: text } });
    const s = await h.store.mutate(DIAGRAM_REF, up('a_1', 'a'));
    expect(s.annotations.map((a) => a.id).sort()).toEqual(['a_1', 'a_n']);
    expect(h.host.files.get(SIDECAR)).toBe(text);
    expect(h.store.status(DIAGRAM_REF).sidecar).toBe('read-only');
  });

  it('no project key (no directory) -> sidecar only, nothing in host.storage', async () => {
    const h = createHarness({ settings: { sidecar: 'auto' }, projectKey: null });
    await h.store.mutate(DIAGRAM_REF, up('a_1', 'a'));
    expect(h.host.storageData.size).toBe(0);
    expect(sidecarOnDisk(h)?.annotations).toHaveLength(1);
  });
});

describe('annotation store: agent changes (refresh + polling)', () => {
  function agentWrites(h: ReturnType<typeof createHarness>, build: (s: DiagramState) => DiagramState): void {
    const side = (sidecarOnDisk(h) ?? emptyState(DIAGRAM_REF.diagramId, agentActor, T1)) as DiagramState;
    h.host.externalWrite(SIDECAR, serializeSidecar(build({ ...side, writeSeq: side.writeSeq + 1 }), { file: DIAGRAM_FILE }));
  }

  it('refresh merges agent annotations / replies / highlights / proposals, emits sidecar origin and agent:attention', async () => {
    const h = createHarness({ settings: { sidecar: 'auto' } });
    await h.store.mutate(DIAGRAM_REF, up('a_1', 'a'));
    const origins: string[] = [];
    h.store.subscribe(DIAGRAM_REF, (_s, o) => origins.push(o));
    agentWrites(h, (s) => {
      let n = applyOp(s, { op: 'annotation.reply', annotationId: 'a_1', message: msg('m_ag', 'agent', 'looks off', T1) }, T1);
      n = applyOp(n, { op: 'highlight.add', highlight: { id: 'h_1', targets: [{ path: 'a' }], style: 'error', createdBy: agentActor, createdAt: new Date().toISOString() } }, T1);
      n = applyOp(n, { op: 'proposal.add', proposal: { id: 'p_1', title: 'fix', diff: '--- a\n+++ b\n', baseHash: 'sha256:' + '1'.repeat(64), status: 'pending', createdBy: agentActor, createdAt: T1 } }, T1);
      return applyOp(n, { op: 'annotation.upsert', annotation: annotation('a_ag', 'b', agentActor, T1, { note: 'new' }) }, T1);
    });
    expect(await h.store.refresh(DIAGRAM_REF)).toBe(true);
    const s = h.store.get(DIAGRAM_REF);
    expect(s.annotations.find((a) => a.id === 'a_1')?.thread.map((m) => m.id)).toEqual(['m_ag']);
    expect(s.annotations.map((a) => a.id).sort()).toEqual(['a_1', 'a_ag']);
    expect(origins).toEqual(['sidecar']);
    expect(h.bus.of('state:changed').pop()).toEqual({ diagramId: DIAGRAM_REF.diagramId, origin: 'sidecar' });
    const att = h.bus.of('agent:attention');
    expect(att).toEqual([{ diagramId: DIAGRAM_REF.diagramId, pendingProposals: 1, newHighlights: 1, newMessages: 2 }]);
    // storage mirror caught up
    const dk = await diagKey(DIAGRAM_REF.diagramId);
    expect((await h.storage.readDiagram('proj123456ab', dk))?.proposals).toHaveLength(1);
  });

  it('refresh of our own write is a no-op (no events, no attention)', async () => {
    const h = createHarness({ settings: { sidecar: 'auto' } });
    await h.store.mutate(DIAGRAM_REF, up('a_1', 'a'));
    const before = h.bus.events.length;
    expect(await h.store.refresh(DIAGRAM_REF)).toBe(false);
    expect(h.bus.events.length).toBe(before);
  });

  it('refresh tolerates a missing / corrupt sidecar without losing state', async () => {
    const h = createHarness({ settings: { sidecar: 'auto' } });
    await h.store.mutate(DIAGRAM_REF, up('a_1', 'a'));
    h.host.externalWrite(SIDECAR, '{broken');
    expect(await h.store.refresh(DIAGRAM_REF)).toBe(false);
    expect(h.store.status(DIAGRAM_REF).sidecar).toBe('error');
    expect(h.store.get(DIAGRAM_REF).annotations).toHaveLength(1);
    h.host.externalDelete(SIDECAR);
    expect(await h.store.refresh(DIAGRAM_REF)).toBe(false);
    expect(h.store.get(DIAGRAM_REF).annotations).toHaveLength(1);
    await h.store.mutate(DIAGRAM_REF, up('a_2', 'b'));                 // recreates the sidecar
    expect(sidecarOnDisk(h)?.annotations).toHaveLength(2);
  });

  it('a local op the agent overwrote is written back on refresh', async () => {
    const h = createHarness({ settings: { sidecar: 'auto' } });
    await h.store.mutate(DIAGRAM_REF, up('a_1', 'a'));
    // the agent rewrites the sidecar from an older base: only its own annotation
    h.host.externalWrite(SIDECAR, serializeSidecar({ ...applyOp(emptyState(DIAGRAM_REF.diagramId, agentActor, T1), { op: 'annotation.upsert', annotation: annotation('a_ag', 'b', agentActor, T1) }, T1), writeSeq: 500 }, { file: DIAGRAM_FILE }));
    await h.store.refresh(DIAGRAM_REF);
    expect(sidecarOnDisk(h)?.annotations.map((a) => a.id).sort()).toEqual(['a_1', 'a_ag']);
  });

  describe('polling through FileBackend.watch', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('a subscriber gets agent changes within a poll period; unsubscribing stops the watcher', async () => {
      const host = createMemoryHost({ [DIAGRAM_FILE]: SAMPLE_D2 });
      const files = createFileBackend(host, { pollMs: () => 1000 });
      const settings = createFakeSettings({ sidecar: 'auto' });
      const bus = createBus();
      const store = createAnnotationStore({ files, storage: createChunkedStorage(host), settings, bus, actor: userActor, projectKey: async () => 'pk0123456789', now: createClock() });
      await store.mutate(DIAGRAM_REF, up('a_1', 'a'));
      const seen: string[] = [];
      const off = store.subscribe(DIAGRAM_REF, (s, o) => seen.push(`${o}:${s.annotations.length}`));
      await vi.advanceTimersByTimeAsync(1200);                         // baseline
      const side = parseSidecar(host.files.get(SIDECAR) as string);
      if (!side.ok) throw new Error('bad sidecar');
      const { format: _a, version: _b, file: _c, sourceHash: _d, ...state } = side.value;
      void _a; void _b; void _c; void _d;
      host.externalWrite(SIDECAR, serializeSidecar(applyOp({ ...(state as DiagramState), writeSeq: 40 }, { op: 'annotation.upsert', annotation: annotation('a_ag', 'b', agentActor, T1) }, T1), { file: DIAGRAM_FILE }));
      await vi.advanceTimersByTimeAsync(1200);
      await store.flush();                                             // let the polled refresh (crypto.subtle is a task in some runtimes) finish
      expect(seen).toEqual(['sidecar:2']);
      off();
      host.externalWrite(SIDECAR, serializeSidecar(applyOp({ ...(state as DiagramState), writeSeq: 80 }, { op: 'annotation.upsert', annotation: annotation('a_ag2', 'c', agentActor, T1) }, T1), { file: DIAGRAM_FILE }));
      await vi.advanceTimersByTimeAsync(5000);
      expect(seen).toEqual(['sidecar:2']);
      store.dispose();
    });
  });

  it('refreshFile finds entries by file path', async () => {
    const h = createHarness({ settings: { sidecar: 'auto' } });
    await h.store.mutate(DIAGRAM_REF, up('a_1', 'a'));
    agentWrites(h, (s) => applyOp(s, { op: 'annotation.upsert', annotation: annotation('a_ag', 'b', agentActor, T1) }, T1));
    expect(await h.store.refreshFile(DIAGRAM_FILE)).toBe(1);
    expect(await h.store.refreshFile('nope.d2')).toBe(0);
  });
});
