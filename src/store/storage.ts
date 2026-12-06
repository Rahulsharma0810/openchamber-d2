// Chunked host.storage (DESIGN.md §4.1, §5.5, §10 Task D).
//
// Keys (no capability needed; 1..128 chars; value <= 64 KiB; namespace <= 2 MiB / 2000 keys):
//   d2.v1.settings                               (owned by settings.ts)
//   d2.v1.index                                  StorageIndex
//   d2.v1.p.<projKey>                            ProjectUiState
//   d2.v1.p.<projKey>.d.<diagKey>.m              ChunkMeta
//   d2.v1.p.<projKey>.d.<diagKey>.<part>         string chunk of the JSON text of one DiagramState
//
// Write order is parts first, `.m` last, so a reader that sees a fresh `.m` always finds its parts; a reader
// that sees mismatching parts (interrupted write) gets null and the sidecar / next write repairs it.
// Chunks are split by UTF-16 code units but never inside a surrogate pair. The reassembled text is
// verified with the SHA-256 recorded in `.m` and then re-parsed through the sidecar parser, so anything read
// back is validated and sanitised exactly like a sidecar.

import type {
  ChunkMeta,
  ChunkedStorage,
  HostPort,
  JsonValue,
  ProjectUiState,
  StorageIndex,
  StorageIndexEntry,
} from '@shared/contracts';
import {
  CHUNK_PART_MAX_CHARS,
  DIAG_KEY_HEX_CHARS,
  INDEX_MAX_ENTRIES,
  PROJECT_UI_MAX_VIEWS,
  PROJ_KEY_HEX_CHARS,
  SIDECAR_FORMAT,
  SIDECAR_VERSION,
  STORAGE_KEY_INDEX,
  STORAGE_KEY_MAX_CHARS,
  STORAGE_KEY_PROJECT_PREFIX,
  STORAGE_VALUE_MAX_BYTES,
} from '@shared/constants';
import { sha256Hex, utf8ByteLength } from '@shared/hash';
import { parseSidecar } from '@shared/merge';
import type { DiagramId, DiagramState } from '@shared/types';

const KEY_ROOT = 'd2.v1.';

export async function projKey(directory: string | null): Promise<string> {
  return (await sha256Hex(directory ?? 'nodir')).slice(0, PROJ_KEY_HEX_CHARS);
}

export async function diagKey(diagramId: DiagramId): Promise<string> {
  return (await sha256Hex(diagramId)).slice(0, DIAG_KEY_HEX_CHARS);
}

const metaKey = (pk: string, dk: string): string => `${STORAGE_KEY_PROJECT_PREFIX}${pk}.d.${dk}.m`;
const partKey = (pk: string, dk: string, i: number): string => `${STORAGE_KEY_PROJECT_PREFIX}${pk}.d.${dk}.${i}`;
const uiKey = (pk: string): string => `${STORAGE_KEY_PROJECT_PREFIX}${pk}`;

function isRec(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isHigh(c: number): boolean {
  return c >= 0xd800 && c <= 0xdbff;
}

/** Split `text` into parts of at most `maxChars` UTF-16 units, never between a surrogate pair. */
export function splitChunks(text: string, maxChars: number): string[] {
  if (maxChars < 2) throw new Error('maxChars must be >= 2');
  if (text.length === 0) return [''];
  const parts: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(i + maxChars, text.length);
    if (end < text.length && isHigh(text.charCodeAt(end - 1))) end -= 1;   // keep the pair together
    parts.push(text.slice(i, end));
    i = end;
  }
  return parts;
}

/** Size a value would take in host.storage (the JSON text of the value, UTF-8). */
function valueBytes(v: JsonValue): number {
  return utf8ByteLength(JSON.stringify(v));
}

/** Split so that every stored part (a JSON string) fits the 64 KiB value cap, shrinking the part size if needed. */
export function chunkForStorage(text: string): string[] {
  let size = CHUNK_PART_MAX_CHARS;
  for (;;) {
    const parts = splitChunks(text, size);
    if (parts.every((p) => valueBytes(p) <= STORAGE_VALUE_MAX_BYTES) || size <= 64) return parts;
    size = Math.max(64, Math.floor(size / 2));
  }
}

function toMeta(v: unknown): ChunkMeta | null {
  if (!isRec(v)) return null;
  const { parts, bytes, sha256, updatedAt, seenSeq } = v;
  if (typeof parts !== 'number' || !Number.isInteger(parts) || parts < 1 || parts > 2000) return null;
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return null;
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  if (typeof updatedAt !== 'string') return null;
  if (typeof seenSeq !== 'number' || !Number.isInteger(seenSeq) || seenSeq < 0) return null;
  return { parts, bytes, sha256, updatedAt, seenSeq };
}

function toEntry(v: unknown): StorageIndexEntry | null {
  if (!isRec(v)) return null;
  if (typeof v.diagramId !== 'string' || typeof v.projKey !== 'string' || typeof v.diagKey !== 'string') return null;
  if (typeof v.updatedAt !== 'string' || typeof v.bytes !== 'number' || typeof v.inSidecar !== 'boolean') return null;
  const e: StorageIndexEntry = { diagramId: v.diagramId, projKey: v.projKey, diagKey: v.diagKey, updatedAt: v.updatedAt, bytes: v.bytes, inSidecar: v.inSidecar };
  if (typeof v.file === 'string') e.file = v.file;
  return e;
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function createChunkedStorage(host: HostPort): ChunkedStorage {
  // One writer per diagram / index at a time, so interleaved part writes cannot produce a torn mirror.
  const chains = new Map<string, Promise<unknown>>();
  function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = chains.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(() => undefined, () => undefined);
    chains.set(key, tail);
    void tail.then(() => {
      if (chains.get(key) === tail) chains.delete(key);
    });
    return run;
  }

  async function readMeta(pk: string, dk: string): Promise<ChunkMeta | null> {
    return toMeta(await host.storage.get(metaKey(pk, dk)));
  }

  async function deleteParts(pk: string, dk: string, from: number, to: number): Promise<void> {
    for (let i = from; i < to; i++) await host.storage.delete(partKey(pk, dk, i));
  }

  const storage: ChunkedStorage = {
    async readDiagram(pk, dk) {
      const meta = await readMeta(pk, dk);
      if (!meta) return null;
      let text = '';
      for (let i = 0; i < meta.parts; i++) {
        const part = await host.storage.get(partKey(pk, dk, i));
        if (typeof part !== 'string') return null;       // parts-mismatch -> null (§4.1)
        text += part;
      }
      if ((await sha256Hex(text)) !== meta.sha256) return null;
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        return null;
      }
      if (!isRec(raw) || typeof raw.diagramId !== 'string') return null;
      // Re-validate and sanitise through the sidecar parser; format/version/file are wrapper fields only.
      const parsed = parseSidecar(JSON.stringify({ ...raw, format: SIDECAR_FORMAT, version: SIDECAR_VERSION, file: '' }));
      if (!parsed.ok) return null;
      const { format: _f, version: _v, file: _file, sourceHash: _h, ...state } = parsed.value;
      void _f; void _v; void _file; void _h;
      return state as DiagramState;
    },

    writeDiagram(pk, dk, state) {
      return serial(metaKey(pk, dk), async () => {
        const text = JSON.stringify(state);
        const parts = chunkForStorage(text);
        const previous = await readMeta(pk, dk).catch(() => null);
        for (let i = 0; i < parts.length; i++) {
          const key = partKey(pk, dk, i);
          if (key.length > STORAGE_KEY_MAX_CHARS) throw new Error('storage key too long');
          await host.storage.set(key, parts[i] as string);
        }
        const meta: ChunkMeta = {
          parts: parts.length,
          bytes: utf8ByteLength(text),
          sha256: await sha256Hex(text),
          updatedAt: state.updatedAt,
          seenSeq: state.writeSeq,
        };
        await host.storage.set(metaKey(pk, dk), meta as unknown as JsonValue);
        if (previous && previous.parts > parts.length) await deleteParts(pk, dk, parts.length, previous.parts);
      });
    },

    deleteDiagram(pk, dk) {
      return serial(metaKey(pk, dk), async () => {
        const meta = await readMeta(pk, dk);
        await host.storage.delete(metaKey(pk, dk));
        if (meta) await deleteParts(pk, dk, 0, meta.parts);
      });
    },

    async readIndex() {
      const raw = await host.storage.get(STORAGE_KEY_INDEX);
      const entries: StorageIndexEntry[] = [];
      if (isRec(raw) && raw.version === 1 && Array.isArray(raw.entries)) {
        for (const e of raw.entries) {
          const entry = toEntry(e);
          if (entry) entries.push(entry);
        }
      }
      return { version: 1, entries };
    },

    writeIndex(index) {
      return serial(STORAGE_KEY_INDEX, async () => {
        // Newest first, capped; the 64 KiB value cap is enforced by dropping the oldest entries.
        const sorted = [...index.entries].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
        let entries = sorted.slice(0, INDEX_MAX_ENTRIES);
        let value: StorageIndex = { version: 1, entries };
        while (entries.length > 0 && valueBytes(value as unknown as JsonValue) > STORAGE_VALUE_MAX_BYTES) {
          entries = entries.slice(0, Math.floor(entries.length * 0.8));
          value = { version: 1, entries };
        }
        await host.storage.set(STORAGE_KEY_INDEX, value as unknown as JsonValue);
      });
    },

    async readProjectUi(pk) {
      const raw = await host.storage.get(uiKey(pk));
      const ui: ProjectUiState = { version: 1, views: {} };
      if (!isRec(raw)) return ui;
      if (typeof raw.lastFile === 'string') ui.lastFile = raw.lastFile;
      if (isRec(raw.views)) {
        for (const [id, v] of Object.entries(raw.views)) {
          if (id === '__proto__' || !isRec(v)) continue;
          ui.views[id] = { zoom: num(v.zoom, 1), x: num(v.x, 0), y: num(v.y, 0) };
        }
      }
      return ui;
    },

    writeProjectUi(pk, ui) {
      return serial(uiKey(pk), async () => {
        const ids = Object.keys(ui.views);
        const keep = ids.slice(Math.max(0, ids.length - PROJECT_UI_MAX_VIEWS));   // newest views are the last inserted
        const views: ProjectUiState['views'] = {};
        for (const id of keep) {
          const v = ui.views[id];
          if (v) views[id] = { zoom: v.zoom, x: v.x, y: v.y };
        }
        const out: ProjectUiState = { version: 1, views };
        if (ui.lastFile !== undefined) out.lastFile = ui.lastFile;
        await host.storage.set(uiKey(pk), out as unknown as JsonValue);
      });
    },

    async usage() {
      const keys = (await host.storage.keys()).filter((k) => k.startsWith(KEY_ROOT));
      let approxBytes = 0;
      for (const k of keys) {
        const v = await host.storage.get(k);
        if (v !== undefined) approxBytes += valueBytes(v) + k.length;
      }
      return { keys: keys.length, approxBytes };
    },

    async evict(pk, keep) {
      const index = await storage.readIndex();
      const remove = index.entries.filter((e) => e.projKey === pk && !keep(e));
      if (remove.length === 0) return 0;
      for (const e of remove) await storage.deleteDiagram(e.projKey, e.diagKey);
      const gone = new Set(remove.map((e) => `${e.projKey}/${e.diagKey}`));
      await storage.writeIndex({ version: 1, entries: index.entries.filter((e) => !gone.has(`${e.projKey}/${e.diagKey}`)) });
      return remove.length;
    },
  };
  return storage;
}
