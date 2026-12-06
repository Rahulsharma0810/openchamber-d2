// Proposal preview / accept / reject (DESIGN.md §4.3, §5.4, §8.5, §10 Task D).
//
// A proposal is a unified diff the agent filed (`proposal.add`) against a file at `baseHash`
// ("sha256:<hex>" of the file with CRLF->LF). The user decides:
//   preview  applies the diff in memory only; never writes. `baseHashMatches` says whether the file is still
//            byte-for-byte (after CRLF->LF) what the agent saw.
//   accept   re-reads the file NOW, requires the hash to equal `baseHash` AND the diff to apply, writes the new
//            source through the host's atomic writeFile (re-read verified by FileBackend), then records
//            `proposal.decide accepted` with `appliedHash`. A changed file is a conflict: nothing is written.
//   reject   records `proposal.decide rejected` (+ reason); the file is never touched.
// Only the diagram's own `.d2` file is ever written here; the sidecar is written by the annotation store.
// If the host cannot write (NOT_GRANTED / UNSUPPORTED / DENIED), accept fails with a readable reason and the
// proposal stays pending; `preview` still returns `newSource` so the UI can offer copy/export (§11 U9).

import type { AnnotationStore, DiagramRef, FileBackend, ProposalService } from '@shared/contracts';
import { MAX_PROPOSAL_REASON_CHARS, MAX_SOURCE_CHARS } from '@shared/constants';
import { applyUnifiedDiff } from '@shared/diff';
import { hashSource } from '@shared/hash';
import { nowIso } from '@shared/ids';
import { validateProjectPath } from '@shared/paths';
import type { AppBus } from '@shared/protocol';
import type { Actor, ISODate, ProposedEdit } from '@shared/types';
import { FileBackendError } from './file-backend';

function reasonOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function createProposalService(deps: {
  files: FileBackend;
  store: AnnotationStore;
  bus: AppBus;
  actor: Actor;
  now?: () => ISODate;
}): ProposalService {
  const now = (): ISODate => (deps.now ? deps.now() : nowIso());
  const chains = new Map<string, Promise<unknown>>();

  /** One decision at a time per diagram: a double click cannot apply a diff twice. */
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

  async function find(ref: DiagramRef, id: string): Promise<{ file: string; proposal: ProposedEdit } | { error: string }> {
    if (ref.file === undefined) return { error: 'this diagram has no file; proposals apply to .d2 files only' };
    const c = validateProjectPath(ref.file, { ext: '.d2' });
    if (!c.ok || c.path === undefined) return { error: `invalid diagram path: ${c.reason ?? 'rejected'}` };
    const state = await deps.store.load(ref);
    const proposal = state.proposals.find((p) => p.id === id);
    if (!proposal) return { error: `proposal ${id} not found` };
    return { file: c.path, proposal };
  }

  interface Computed {
    source: string;
    hash: string;
    newSource: string;
    hunks: number;
    baseHashMatches: boolean;
  }

  async function compute(file: string, proposal: ProposedEdit): Promise<Computed | { error: string; conflict: boolean }> {
    let source: string;
    try {
      source = await deps.files.readText(file);
    } catch (e) {
      return { error: reasonOf(e), conflict: false };
    }
    const hash = await hashSource(source);
    const baseHashMatches = hash === proposal.baseHash;
    // CRLF files: applyUnifiedDiff applies on LF and restores CRLF itself.
    const applied = applyUnifiedDiff(source, proposal.diff);
    if (!applied.ok) {
      return { error: `the diff does not apply to the current file: ${applied.reason}`, conflict: !baseHashMatches };
    }
    if (applied.text.length > MAX_SOURCE_CHARS) {
      return { error: `the result would exceed ${MAX_SOURCE_CHARS} characters`, conflict: false };
    }
    return { source, hash, newSource: applied.text, hunks: applied.hunks, baseHashMatches };
  }

  return {
    async preview(ref, proposalId) {
      const f = await find(ref, proposalId);
      if ('error' in f) return { ok: false, reason: f.error };
      if (f.proposal.status !== 'pending') return { ok: false, reason: `proposal is already ${f.proposal.status}` };
      const c = await compute(f.file, f.proposal);
      if ('error' in c) return { ok: false, reason: c.error };
      return { ok: true, newSource: c.newSource, hunks: c.hunks, baseHashMatches: c.baseHashMatches };
    },

    accept(ref, proposalId) {
      return serial(ref.diagramId, async () => {
        const f = await find(ref, proposalId);
        if ('error' in f) return { ok: false as const, reason: f.error, conflict: false };
        if (f.proposal.status !== 'pending') {
          return { ok: false as const, reason: `proposal is already ${f.proposal.status}`, conflict: false };
        }
        // Fresh read at accept time (not the preview's copy): the file may have changed since the user looked.
        const c = await compute(f.file, f.proposal);
        if ('error' in c) return { ok: false as const, reason: c.error, conflict: c.conflict };
        if (!c.baseHashMatches) {
          return {
            ok: false as const,
            reason: 'the file changed since the agent made this proposal (base hash differs); ask the agent to propose again',
            conflict: true,
          };
        }
        if (c.newSource === c.source) return { ok: false as const, reason: 'the proposal changes nothing', conflict: false };

        try {
          await deps.files.writeText(f.file, c.newSource);       // atomic host write + re-read verify
        } catch (e) {
          const code = e instanceof FileBackendError ? e.code : undefined;
          if (code === 'NOT_GRANTED' || code === 'UNSUPPORTED' || code === 'DENIED') {
            return {
              ok: false as const,
              reason: `${reasonOf(e)}. The project file cannot be written from here; use preview to copy the new source. The proposal stays pending.`,
              conflict: false,
            };
          }
          return { ok: false as const, reason: reasonOf(e), conflict: code === 'VERIFY_FAILED' };
        }

        const appliedHash = await hashSource(c.newSource);
        try {
          await deps.store.mutate(ref, {
            op: 'proposal.decide',
            proposalId,
            status: 'accepted',
            at: now(),
            by: deps.actor,
            appliedHash,
          });
        } catch {
          // The file is written and is the source of truth; the decision record can be retried by the store's flush.
        }
        try {
          deps.bus.emit('source:changed', { diagramId: ref.diagramId, source: c.newSource, origin: 'disk' });
          deps.bus.emit('source:saved', { diagramId: ref.diagramId, sourceHash: appliedHash });
        } catch {
          /* bus consumers are not our concern */
        }
        return { ok: true as const, sourceHash: appliedHash };
      });
    },

    reject(ref, proposalId, reason) {
      return serial(ref.diagramId, async () => {
        const f = await find(ref, proposalId);
        if ('error' in f) throw new Error(f.error);
        if (f.proposal.status !== 'pending') return;              // already decided: nothing to do
        const text = reason === undefined ? undefined : reason.slice(0, MAX_PROPOSAL_REASON_CHARS);
        await deps.store.mutate(ref, {
          op: 'proposal.decide',
          proposalId,
          status: 'rejected',
          at: now(),
          by: deps.actor,
          ...(text !== undefined && text !== '' ? { reason: text } : {}),
        });
      });
    },
  };
}
