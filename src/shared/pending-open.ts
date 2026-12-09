// Pending-open hand-off between chat blocks / agents and the D2 Diagrams panel.
// Stored in extension storage (host.storage); panel reads + clears on open/focus.

import { MAX_SOURCE_CHARS } from './constants';
import { validateProjectPath } from './paths';

export const PENDING_OPEN_KEY = 'openchamber-d2.pending-open';
/** Records older than this are stale: dropped on read (60 s). */
export const PENDING_OPEN_TTL_MS = 60_000;
export function isPendingOpenFresh(p: { createdAt: number }, now: number = Date.now()): boolean {
  return Math.abs(now - p.createdAt) <= PENDING_OPEN_TTL_MS;
}
export const D2_PANEL_SURFACE_ID = 'plugin:openchamber-d2';   // OpenChamber extension surface id (plugin:<extension-id>)
export const D2_EXTENSION_ID = 'openchamber-d2';

export type PendingOpen =
  | { id: string; kind: 'file'; file: string; title?: string; createdAt: number }
  | { id: string; kind: 'source'; source: string; title?: string; createdAt: number };

function newId(): string {
  return `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function checkedPendingD2File(file: string): string | null {
  const c = validateProjectPath(file, { ext: '.d2' });
  return c.ok && c.path !== undefined ? c.path : null;
}

export function pendingOpenForFile(file: string, title?: string): PendingOpen | null {
  const checked = checkedPendingD2File(file);
  if (checked === null) return null;
  return { id: newId(), kind: 'file', file: checked, ...(title !== undefined ? { title: title.slice(0, 200) } : {}), createdAt: Date.now() };
}

export function pendingOpenForSource(source: string, title?: string): PendingOpen {
  return {
    id: newId(),
    kind: 'source',
    source: source.slice(0, MAX_SOURCE_CHARS),
    ...(title !== undefined ? { title: title.slice(0, 200) } : {}),
    createdAt: Date.now(),
  };
}

export function parsePendingOpen(value: unknown): PendingOpen | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== 'string' || typeof v.createdAt !== 'number' || !Number.isFinite(v.createdAt)) return null;
  const title = typeof v.title === 'string' ? v.title.slice(0, 200) : undefined;
  if (v.kind === 'file') {
    const file = typeof v.file === 'string' ? checkedPendingD2File(v.file) : null;
    if (file === null) return null;
    return { id: v.id, kind: 'file', file, ...(title !== undefined ? { title } : {}), createdAt: v.createdAt };
  }
  if (v.kind === 'source') {
    if (typeof v.source !== 'string' || v.source.length === 0 || v.source.length > MAX_SOURCE_CHARS) return null;
    return { id: v.id, kind: 'source', source: v.source, ...(title !== undefined ? { title } : {}), createdAt: v.createdAt };
  }
  return null;
}

export function pendingOpenTitle(pending: PendingOpen): string {
  if (pending.title !== undefined && pending.title !== '') return pending.title;
  return pending.kind === 'file' ? pending.file : 'Pasted D2';
}
