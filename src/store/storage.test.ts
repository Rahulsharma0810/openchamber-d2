import { describe, expect, it } from 'vitest';
import type { JsonValue, StorageIndexEntry } from '@shared/contracts';
import { CHUNK_PART_MAX_CHARS, INDEX_MAX_ENTRIES, PROJECT_UI_MAX_VIEWS, STORAGE_VALUE_MAX_BYTES } from '@shared/constants';
import { sha256Hex, utf8ByteLength } from '@shared/hash';
import { applyOp, emptyState } from '@shared/merge';
import type { DiagramState } from '@shared/types';
import { chunkForStorage, createChunkedStorage, diagKey, projKey, splitChunks } from './storage';
import { annotation, createMemoryHost, msg, userActor } from './test-support';

const ID = 'file:a.d2';
const T0 = '2026-12-06T00:00:00.000Z';

function bigState(n: number, noteChars = 1500, note = 'x'): DiagramState {
  let s = emptyState(ID, userActor, T0);
  for (let i = 0; i < n; i++) {
    s = applyOp(s, { op: 'annotation.upsert', annotation: annotation(`a_${i}`, `n${i}`, userActor, T0, { note: note.repeat(noteChars), thread: [msg(`m_${i}`, 'user', note.repeat(200), T0)] }) }, T0);
  }
  return s;
}

describe('keys', () => {
  it('projKey is 12 hex of sha256(dir) and nodir for null; diagKey is 16 hex of sha256(id)', async () => {
    expect(await projKey('/home/x/proj')).toBe((await sha256Hex('/home/x/proj')).slice(0, 12));
    expect(await projKey(null)).toBe((await sha256Hex('nodir')).slice(0, 12));
    expect(await diagKey(ID)).toBe((await sha256Hex(ID)).slice(0, 16));
    expect(await projKey('/a')).toMatch(/^[0-9a-f]{12}$/);
    expect(await diagKey('file:a.d2')).toMatch(/^[0-9a-f]{16}$/);
    expect(await projKey('/a')).not.toBe(await projKey('/b'));
  });
});

describe('splitChunks', () => {
  it('reassembles exactly and never splits a surrogate pair', () => {
    const text = '😀'.repeat(50) + 'x' + '😀'.repeat(7);
    for (const size of [2, 3, 5, 7, 11, 100]) {
      const parts = splitChunks(text, size);
      expect(parts.join('')).toBe(text);
      for (const p of parts) {
        expect(p.length).toBeLessThanOrEqual(size);
        const first = p.charCodeAt(0);
        const last = p.charCodeAt(p.length - 1);
        expect(first >= 0xdc00 && first <= 0xdfff).toBe(false);   // starts with a low surrogate
        expect(last >= 0xd800 && last <= 0xdbff).toBe(false);     // ends with a high surrogate
      }
    }
  });

  it('empty text is one empty part', () => {
    expect(splitChunks('', 10)).toEqual(['']);
  });

  it('chunkForStorage keeps every stored part under the 64 KiB value cap, even for worst-case text', () => {
    const worst = ['"', '\\', '\u0001', '€', '😀'];
    for (const ch of worst) {
      const text = ch.repeat(40_000);
      const parts = chunkForStorage(text);
      expect(parts.join('')).toBe(text);
      for (const p of parts) expect(utf8ByteLength(JSON.stringify(p))).toBeLessThanOrEqual(STORAGE_VALUE_MAX_BYTES);
    }
  });
});

describe('ChunkedStorage diagrams', () => {
  it('round-trips a small state', async () => {
    const host = createMemoryHost();
    const st = createChunkedStorage(host);
    const s = bigState(2, 10);
    await st.writeDiagram('pk', 'dk', s);
    expect(await st.readDiagram('pk', 'dk')).toEqual(s);
    expect(await st.readDiagram('pk', 'other')).toBeNull();
  });

  it('chunks a state larger than one value (each value <= 64 KiB, parts first, meta last)', async () => {
    const host = createMemoryHost();
    const st = createChunkedStorage(host);
    const s = bigState(60);                                  // ~ 60 * 1.7 KB, over several parts
    const order: string[] = [];
    const set = host.storage.set.bind(host.storage);
    host.storage.set = async (k, v) => {
      order.push(k);
      return set(k, v);
    };
    await st.writeDiagram('pk', 'dk', s);
    const metaIdx = order.findIndex((k) => k.endsWith('.m'));
    expect(metaIdx).toBe(order.length - 1);                 // meta written last
    expect(order.length).toBeGreaterThan(2);
    for (const v of host.storageData.values()) expect(utf8ByteLength(JSON.stringify(v))).toBeLessThanOrEqual(STORAGE_VALUE_MAX_BYTES);
    for (const [k, v] of host.storageData) if (!k.endsWith('.m')) expect((v as string).length).toBeLessThanOrEqual(CHUNK_PART_MAX_CHARS);
    expect(await st.readDiagram('pk', 'dk')).toEqual(s);
  });

  it('round-trips emoji / CJK / escaped text split across chunk boundaries', async () => {
    const host = createMemoryHost();
    const st = createChunkedStorage(host);
    const text = '😀日本語"\\\n'.repeat(900);
    const s = bigState(6, 1, 'x');
    s.annotations[0] = { ...(s.annotations[0] as DiagramState['annotations'][number]), note: text.slice(0, 2000) };
    await st.writeDiagram('pk', 'dk', s);
    const back = await st.readDiagram('pk', 'dk');
    expect(back?.annotations[0]?.note).toBe(text.slice(0, 2000));
  });

  it('a missing part -> null (parts mismatch)', async () => {
    const host = createMemoryHost();
    const st = createChunkedStorage(host);
    await st.writeDiagram('pk', 'dk', bigState(60));
    const part1 = [...host.storageData.keys()].find((k) => k.endsWith('.1')) as string;
    host.storageData.delete(part1);
    expect(await st.readDiagram('pk', 'dk')).toBeNull();
  });

  it('a corrupted part (sha mismatch) -> null', async () => {
    const host = createMemoryHost();
    const st = createChunkedStorage(host);
    await st.writeDiagram('pk', 'dk', bigState(3, 10));
    const part0 = [...host.storageData.keys()].find((k) => k.endsWith('.0')) as string;
    host.storageData.set(part0, (host.storageData.get(part0) as string).replace('n0', 'nX'));
    expect(await st.readDiagram('pk', 'dk')).toBeNull();
  });

  it('garbage meta -> null; wrong-typed part -> null', async () => {
    const host = createMemoryHost();
    const st = createChunkedStorage(host);
    host.storageData.set('d2.v1.p.pk.d.dk.m', { parts: 'x' });
    expect(await st.readDiagram('pk', 'dk')).toBeNull();
    host.storageData.set('d2.v1.p.pk.d.dk.m', { parts: 1, bytes: 1, sha256: 'a'.repeat(64), updatedAt: T0, seenSeq: 0 });
    host.storageData.set('d2.v1.p.pk.d.dk.0', 42);
    expect(await st.readDiagram('pk', 'dk')).toBeNull();
  });

  it('sanitises on read like a sidecar (bad colour dropped)', async () => {
    const host = createMemoryHost();
    const st = createChunkedStorage(host);
    const s = bigState(1, 5);
    await st.writeDiagram('pk', 'dk', s);
    // hand-edit the stored JSON, keep sha consistent
    const part0 = host.storageData.get('d2.v1.p.pk.d.dk.0') as string;
    const edited = part0.replace('"thread"', '"color":"url(javascript:1)","thread"');
    host.storageData.set('d2.v1.p.pk.d.dk.0', edited);
    const meta = host.storageData.get('d2.v1.p.pk.d.dk.m') as Record<string, unknown>;
    host.storageData.set('d2.v1.p.pk.d.dk.m', { ...meta, sha256: await sha256Hex(edited) });
    const back = await st.readDiagram('pk', 'dk');
    expect(back?.annotations[0]?.color).toBeUndefined();
    expect(back?.annotations[0]?.id).toBe('a_0');
  });

  it('shrinking a diagram deletes the stale parts', async () => {
    const host = createMemoryHost();
    const st = createChunkedStorage(host);
    await st.writeDiagram('pk', 'dk', bigState(60));
    const before = host.storageData.size;
    await st.writeDiagram('pk', 'dk', bigState(1, 5));
    expect(host.storageData.size).toBeLessThan(before);
    expect([...host.storageData.keys()].sort()).toEqual(['d2.v1.p.pk.d.dk.0', 'd2.v1.p.pk.d.dk.m']);
  });

  it('deleteDiagram removes meta and all parts', async () => {
    const host = createMemoryHost();
    const st = createChunkedStorage(host);
    await st.writeDiagram('pk', 'dk', bigState(60));
    await st.deleteDiagram('pk', 'dk');
    expect(host.storageData.size).toBe(0);
    await st.deleteDiagram('pk', 'dk');                      // idempotent
  });

  it('serialises concurrent writes of the same diagram (no torn mirror)', async () => {
    const host = createMemoryHost();
    const st = createChunkedStorage(host);
    const a = bigState(60);
    const b = bigState(3, 10);
    await Promise.all([st.writeDiagram('pk', 'dk', a), st.writeDiagram('pk', 'dk', b)]);
    expect(await st.readDiagram('pk', 'dk')).toEqual(b);
  });

  it('propagates storage failures (the store layer handles them)', async () => {
    const host = createMemoryHost();
    host.failStorage = 'NOT_GRANTED';
    const st = createChunkedStorage(host);
    await expect(st.writeDiagram('pk', 'dk', bigState(1, 5))).rejects.toMatchObject({ code: 'NOT_GRANTED' });
  });
});

describe('ChunkedStorage index / project UI / usage / evict', () => {
  const entry = (i: number, over: Partial<StorageIndexEntry> = {}): StorageIndexEntry => ({
    diagramId: `file:${i}.d2`, projKey: 'pk', diagKey: `dk${i}`, updatedAt: new Date(Date.parse(T0) + i * 1000).toISOString(), bytes: 100, inSidecar: false, ...over,
  });

  it('index round-trips, drops malformed entries, defaults when absent', async () => {
    const host = createMemoryHost();
    const st = createChunkedStorage(host);
    expect(await st.readIndex()).toEqual({ version: 1, entries: [] });
    await st.writeIndex({ version: 1, entries: [entry(1), entry(2)] });
    expect((await st.readIndex()).entries.map((e) => e.diagKey).sort()).toEqual(['dk1', 'dk2']);
    host.storageData.set('d2.v1.index', { version: 1, entries: [entry(1), { diagramId: 5 }, null, 'x'] } as unknown as JsonValue);
    expect((await st.readIndex()).entries).toHaveLength(1);
    host.storageData.set('d2.v1.index', { version: 7, entries: [entry(1)] } as unknown as JsonValue);
    expect((await st.readIndex()).entries).toHaveLength(0);
  });

  it('index is capped (newest kept) and always fits one storage value', async () => {
    const host = createMemoryHost();
    const st = createChunkedStorage(host);
    const many = Array.from({ length: INDEX_MAX_ENTRIES + 80 }, (_, i) => entry(i, { file: 'f'.repeat(120) + i }));
    await st.writeIndex({ version: 1, entries: many });
    const back = await st.readIndex();
    expect(back.entries.length).toBeLessThanOrEqual(INDEX_MAX_ENTRIES);
    expect(back.entries.some((e) => e.diagKey === `dk${INDEX_MAX_ENTRIES + 79}`)).toBe(true);   // newest survives
    expect(back.entries.some((e) => e.diagKey === 'dk0')).toBe(false);                          // oldest dropped
    expect(utf8ByteLength(JSON.stringify(host.storageData.get('d2.v1.index')))).toBeLessThanOrEqual(STORAGE_VALUE_MAX_BYTES);
  });

  it('project UI state: defaults, sanitises numbers, caps the number of views', async () => {
    const host = createMemoryHost();
    const st = createChunkedStorage(host);
    expect(await st.readProjectUi('pk')).toEqual({ version: 1, views: {} });
    const views: Record<string, { zoom: number; x: number; y: number }> = {};
    for (let i = 0; i < PROJECT_UI_MAX_VIEWS + 10; i++) views[`file:${i}.d2`] = { zoom: 1 + i, x: i, y: -i };
    await st.writeProjectUi('pk', { version: 1, lastFile: 'a.d2', views });
    const back = await st.readProjectUi('pk');
    expect(back.lastFile).toBe('a.d2');
    expect(Object.keys(back.views)).toHaveLength(PROJECT_UI_MAX_VIEWS);
    expect(back.views[`file:${PROJECT_UI_MAX_VIEWS + 9}.d2`]).toEqual({ zoom: PROJECT_UI_MAX_VIEWS + 10, x: PROJECT_UI_MAX_VIEWS + 9, y: -(PROJECT_UI_MAX_VIEWS + 9) });
    host.storageData.set('d2.v1.p.pk', { version: 1, views: { 'file:x.d2': { zoom: 'bad', x: null } }, lastFile: 5 });
    expect(await st.readProjectUi('pk')).toEqual({ version: 1, views: { 'file:x.d2': { zoom: 1, x: 0, y: 0 } } });
  });

  it('usage counts our keys only; evict removes entries the predicate drops and updates the index', async () => {
    const host = createMemoryHost();
    const st = createChunkedStorage(host);
    host.storageData.set('someone.else', 'x');
    await st.writeDiagram('pk', 'dk1', bigState(1, 5));
    await st.writeDiagram('pk', 'dk2', bigState(1, 5));
    await st.writeIndex({ version: 1, entries: [entry(1, { diagKey: 'dk1', inSidecar: true }), entry(2, { diagKey: 'dk2', inSidecar: false }), entry(3, { projKey: 'other', diagKey: 'dk3' })] });
    const u = await st.usage();
    expect(u.keys).toBe(5);                                   // 2 x (part + meta) + index
    expect(u.approxBytes).toBeGreaterThan(0);
    const n = await st.evict('pk', (e) => !e.inSidecar);
    expect(n).toBe(1);
    expect(await st.readDiagram('pk', 'dk1')).toBeNull();
    expect(await st.readDiagram('pk', 'dk2')).not.toBeNull();
    expect((await st.readIndex()).entries.map((e) => e.diagKey).sort()).toEqual(['dk2', 'dk3']);
  });
});
