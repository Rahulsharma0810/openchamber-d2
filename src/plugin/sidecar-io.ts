// Task E: sidecar transport for the plugin (DESIGN.md §4.3, §5.3, §5.4 rule 7).
// The sidecar is the only channel shared by the page and the plugin: the plugin reads
// `<file>.d2.annotations.json`, merges its op into what it just read, writes, and re-reads
// to verify. No network, no storage API.

import { applyOp, emptyState, parseSidecar, serializeSidecar } from '@shared/merge';
import { hashSource, utf8ByteLength } from '@shared/hash';
import { nowIso } from '@shared/ids';
import { diagramIdForFile, toSidecarPath, validateProjectPath } from '@shared/paths';
import { SIDECAR_MAX_BYTES, WRITE_RETRY_MAX } from '@shared/constants';
import type { StateOp } from '@shared/protocol';
import type { Actor, DiagramState } from '@shared/types';
import type { Transport } from './transport';

const AGENT_ACTOR: Actor = { kind: 'agent', name: 'opencode' };

function checkedD2Path(file: string): string {
  const c = validateProjectPath(file, { ext: '.d2' });
  if (!c.ok || c.path === undefined) throw new Error(`invalid file path: ${c.reason ?? 'unknown reason'}`);
  return c.path;
}

/**
 * Read the diagram source hash and the sidecar state for `file`.
 * - 'absent': no sidecar yet (an empty state is returned).
 * - 'present': a parsed sidecar.
 * - 'disabled': the runtime has no filesystem access (T-text), so nothing could be read.
 * Throws for a missing .d2 file or an unreadable sidecar; the tools turn that into an error text result.
 */
export async function readState(
  t: Transport,
  file: string,
): Promise<{ state: DiagramState; sourceHash: string | null; sidecar: 'present' | 'absent' | 'disabled' }> {
  const path = checkedD2Path(file);
  const diagramId = diagramIdForFile(path);
  if (t.level === 'text') {
    return { state: emptyState(diagramId, AGENT_ACTOR), sourceHash: null, sidecar: 'disabled' };
  }

  const source = await t.readText(path);
  if (source === null) throw new Error(`file not found or unreadable: ${path}`);
  const sourceHash = await hashSource(source);

  const sidecarPath = toSidecarPath(path);
  const text = await t.readText(sidecarPath);
  if (text === null) {
    return { state: emptyState(diagramId, AGENT_ACTOR), sourceHash, sidecar: 'absent' };
  }
  const parsed = parseSidecar(text);
  if (!parsed.ok) throw new Error(`sidecar ${sidecarPath} is not readable: ${parsed.reason}`);
  // The sidecar path is derived from `file`, so the diagram id is authoritative here: a copied
  // sidecar must not re-target another diagram.
  return { state: { ...parsed.value, diagramId }, sourceHash, sidecar: 'present' };
}

/**
 * Apply one StateOp to the sidecar with a read-merge-write-verify loop (§5.4 rule 7).
 * `annotation.delete` is rejected: only the user can delete (§4.3).
 */
export async function applyOpToSidecar(
  t: Transport,
  file: string,
  op: StateOp,
  actor: Actor,
): Promise<{ state: DiagramState; attempts: number }> {
  if (op.op === 'annotation.delete') throw new Error('the plugin never deletes annotations; only the user can');
  if (t.level === 'text') throw new Error('the plugin runtime has no filesystem access');

  const path = checkedD2Path(file);
  const sidecarPath = toSidecarPath(path);
  const diagramId = diagramIdForFile(path);
  let lastReason = 'no attempt was made';

  for (let attempt = 1; attempt <= WRITE_RETRY_MAX + 1; attempt++) {
    const source = await t.readText(path);
    if (source === null) throw new Error(`file not found or unreadable: ${path}`);
    const sourceHash = await hashSource(source);

    const text = await t.readText(sidecarPath);
    let state: DiagramState;
    if (text === null) {
      state = emptyState(diagramId, actor);
    } else {
      const parsed = parseSidecar(text);
      if (!parsed.ok) throw new Error(`sidecar ${sidecarPath} is not readable: ${parsed.reason}`);
      if (parsed.readOnly) throw new Error(`sidecar ${sidecarPath} has a newer version and is read-only`);
      state = { ...parsed.value, diagramId };
    }

    const next = applyOp(state, op, nowIso());
    if (next.writeSeq === state.writeSeq) {
      throw new Error('the change had no effect: the annotation or highlight may no longer exist');
    }

    const serialized = serializeSidecar(next, { file: path, sourceHash });
    if (utf8ByteLength(serialized) > SIDECAR_MAX_BYTES) {
      throw new Error(`the sidecar would exceed ${SIDECAR_MAX_BYTES} bytes; ask the user to prune annotations`);
    }
    await t.writeText(sidecarPath, serialized);

    const verifyText = await t.readText(sidecarPath);
    if (verifyText === null) {
      lastReason = 'the sidecar could not be re-read after writing';
      continue;
    }
    const verified = parseSidecar(verifyText);
    if (verified.ok && verified.value.writeSeq === next.writeSeq) {
      return { state: { ...verified.value, diagramId }, attempts: attempt };
    }
    lastReason = 'another writer changed the sidecar first';
  }

  throw new Error(`could not write ${sidecarPath} after ${WRITE_RETRY_MAX + 1} attempts: ${lastReason}`);
}
