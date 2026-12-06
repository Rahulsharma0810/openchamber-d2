// Sidecar `<file>.d2.annotations.json` read / write (DESIGN.md §5.3, §5.4, §10 Task D).
//
// Reading never throws: every failure becomes `{status:'error', reason}`. Validation, size cap, sanitising and
// unknown-field preservation are `parseSidecar` (shared). The sidecar path is ALWAYS derived from the `.d2`
// path with `toSidecarPath` and re-validated; callers never supply it (§7.2).
//
// Writing is read -> merge -> write -> re-read verify -> retry (§5.4 rule 7), up to WRITE_RETRY_MAX attempts:
//   1. read the sidecar currently on disk (another writer, e.g. the agent plugin, may have changed it);
//   2. merge it into the state being written (`mergeDiagramState`, per-entity LWW, threads unioned, tombstones);
//   3. write atomically (host `writeFile`), then re-read and compare `writeSeq` and the serialised text;
//   4. if another writer slipped in between (mismatch), go back to 1.
// A sidecar with an unknown newer `version` is read-only and is never overwritten.

import type { FileBackend, SidecarRead, SidecarWrite } from '@shared/contracts';
import { SIDECAR_MAX_BYTES, SIDECAR_VERSION, WRITE_RETRY_MAX } from '@shared/constants';
import { utf8ByteLength } from '@shared/hash';
import { mergeDiagramState, parseSidecar, serializeSidecar } from '@shared/merge';
import { diagramIdForFile, toSidecarPath, validateProjectPath } from '@shared/paths';
import type { DiagramState, SidecarFile } from '@shared/types';
import { FileBackendError } from './file-backend';

/** Sidecar path for a `.d2` file, validated; throws `FileBackendError('BAD_PATH')` for anything else. */
export function sidecarPathFor(file: string): { file: string; sidecar: string } {
  const d2 = validateProjectPath(file, { ext: '.d2' });
  if (!d2.ok || d2.path === undefined) throw new FileBackendError('BAD_PATH', `invalid diagram path: ${d2.reason ?? 'rejected'}`);
  const sidecar = validateProjectPath(toSidecarPath(d2.path), { ext: '.d2.annotations.json' });
  if (!sidecar.ok || sidecar.path === undefined) throw new FileBackendError('BAD_PATH', `invalid sidecar path: ${sidecar.reason ?? 'rejected'}`);
  return { file: d2.path, sidecar: sidecar.path };
}

/** Strip the sidecar-only wrapper fields, leaving a plain `DiagramState` (unknown fields stay). */
export function stateOfSidecar(s: SidecarFile): DiagramState {
  const { format: _format, version: _version, file: _file, sourceHash: _sourceHash, ...state } = s;
  void _format; void _version; void _file; void _sourceHash;
  return state as DiagramState;
}

function reasonOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function readSidecar(files: FileBackend, file: string): Promise<SidecarRead> {
  let paths: { file: string; sidecar: string };
  try {
    paths = sidecarPathFor(file);
  } catch (e) {
    return { status: 'error', reason: reasonOf(e) };
  }
  let st: { kind: string; size?: number; mtime?: number };
  try {
    st = await files.stat(paths.sidecar);
  } catch (e) {
    return { status: 'error', reason: reasonOf(e) };
  }
  if (st.kind === 'missing') return { status: 'absent' };
  if (st.kind !== 'file') return { status: 'error', reason: `${paths.sidecar} is not a regular file` };
  if (typeof st.size === 'number' && st.size > SIDECAR_MAX_BYTES) {
    return { status: 'error', reason: `${paths.sidecar} is larger than ${SIDECAR_MAX_BYTES} bytes` };
  }
  let text: string;
  try {
    text = await files.readText(paths.sidecar);
  } catch (e) {
    if (e instanceof FileBackendError && e.code === 'NOT_FOUND') return { status: 'absent' };   // raced with a delete
    return { status: 'error', reason: reasonOf(e) };
  }
  const parsed = parseSidecar(text);
  if (!parsed.ok) return { status: 'error', reason: `${paths.sidecar}: ${parsed.reason}` };
  const sidecar = parsed.value;
  const issues = [...parsed.issues];
  // §5.4 rule 8: `diagramId` is derived from the path and authoritative; `file` is only a hint and never re-targets.
  const id = diagramIdForFile(paths.file);
  if (sidecar.diagramId !== id) {
    issues.push({ path: 'diagramId', reason: `"${sidecar.diagramId.slice(0, 120)}" does not match this file; using "${id}"` });
    sidecar.diagramId = id;
  }
  if (sidecar.file !== '' && sidecar.file !== paths.file) {
    issues.push({ path: 'file', reason: `hint "${sidecar.file.slice(0, 120)}" differs from the actual path; ignored` });
  }
  const out: SidecarRead = { status: 'present', sidecar, issues, readOnly: parsed.readOnly };
  if (st.mtime !== undefined) out.mtime = st.mtime;
  if (st.size !== undefined) out.size = st.size;
  return out;
}

export interface MergedWrite {
  result: SidecarWrite;
  /** The state that was written (local state merged with what was on disk). Present when `result.ok`. */
  merged?: DiagramState;
}

/**
 * Like `writeSidecar` but also returns the merged state, so a caller can adopt changes another writer made.
 * `now` is injectable for tests.
 */
export async function writeSidecarMerged(
  files: FileBackend,
  file: string,
  state: DiagramState,
  meta: { sourceHash?: string },
  now?: () => string,
): Promise<MergedWrite> {
  let paths: { file: string; sidecar: string };
  try {
    paths = sidecarPathFor(file);
  } catch (e) {
    return { result: { ok: false, reason: reasonOf(e), retryable: false } };
  }
  const id = diagramIdForFile(paths.file);
  let local: DiagramState = state.diagramId === id ? state : { ...state, diagramId: id };
  let lastReason = 'sidecar changed while writing';

  for (let attempt = 0; attempt < Math.max(1, WRITE_RETRY_MAX); attempt++) {
    // 1. what is on disk now
    const disk = await readSidecar(files, paths.file);
    if (disk.status === 'error') {
      return { result: { ok: false, reason: disk.reason, retryable: true } };
    }
    let next = local;
    if (disk.status === 'present') {
      if (disk.readOnly) {
        return { result: { ok: false, reason: `${paths.sidecar} has version > ${SIDECAR_VERSION} (written by a newer tool); it is read-only`, retryable: false } };
      }
      // 2. merge (writeSeq becomes max+1, updatedBy is the later writer)
      next = mergeDiagramState(local, { ...stateOfSidecar(disk.sidecar), diagramId: id }, now?.());
    } else if (next.writeSeq < 1) {
      next = { ...next, writeSeq: 1 };
    }

    // 3. write
    const fileMeta: { file: string; sourceHash?: string } = { file: paths.file };
    if (meta.sourceHash !== undefined) fileMeta.sourceHash = meta.sourceHash;
    const text = serializeSidecar(next, fileMeta);
    if (utf8ByteLength(text) > SIDECAR_MAX_BYTES) {
      return { result: { ok: false, reason: `sidecar would exceed ${SIDECAR_MAX_BYTES} bytes; resolve or delete old annotations`, retryable: false } };
    }
    try {
      // FileBackend.writeText is atomic and itself re-reads to verify the bytes (unless disabled by the caller).
      await files.writeText(paths.sidecar, text);
    } catch (e) {
      if (e instanceof FileBackendError && e.code === 'VERIFY_FAILED') {
        lastReason = reasonOf(e);
        local = next;                                      // keep what we merged so far, then re-read the winner
        continue;
      }
      const retryable = !(e instanceof FileBackendError) || !['BAD_PATH', 'NOT_GRANTED', 'DENIED', 'UNSUPPORTED', 'FILE_TOO_LARGE', 'NO_DIRECTORY'].includes(e.code);
      return { result: { ok: false, reason: reasonOf(e), retryable } };
    }

    // 4. re-read and verify we are the last writer
    const back = await readSidecar(files, paths.file);
    if (back.status === 'present' && back.sidecar.writeSeq === next.writeSeq && !back.readOnly) {
      return { result: { ok: true, writeSeq: next.writeSeq, verified: true }, merged: next };
    }
    lastReason = back.status === 'present'
      ? `another writer replaced the sidecar (writeSeq ${back.sidecar.writeSeq}, expected ${next.writeSeq})`
      : back.status === 'error' ? back.reason : 'sidecar missing after write';
    local = next;
  }
  return { result: { ok: false, reason: `could not write ${paths.sidecar} after ${WRITE_RETRY_MAX} attempts: ${lastReason}`, retryable: true } };
}

export async function writeSidecar(
  files: FileBackend,
  file: string,
  state: DiagramState,
  meta: { sourceHash?: string },
): Promise<SidecarWrite> {
  return (await writeSidecarMerged(files, file, state, meta)).result;
}
