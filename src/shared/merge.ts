// DESIGN.md §5.4 merge rules, §5.3 sidecar format, §10.1 merge.ts. Pure; the clock is injected via `now`.

import type {
  Actor,
  Annotation,
  AnnotationColor,
  DiagramId,
  DiagramState,
  Highlight,
  ISODate,
  ProposedEdit,
  SidecarFile,
  Target,
  ThreadMessage,
} from './types';
import type { StateOp } from './protocol';
import {
  HEX_COLOR_RE,
  HIGHLIGHT_DISMISSED_GRACE_DAYS,
  HIGHLIGHT_MAX_AGE_DAYS,
  HIGHLIGHT_STYLES,
  MAX_ACTOR_NAME_CHARS,
  MAX_ANNOTATIONS,
  MAX_DECIDED_PROPOSALS,
  MAX_HASH_CHARS,
  MAX_HIGHLIGHT_MESSAGE_CHARS,
  MAX_HIGHLIGHT_TARGETS,
  MAX_LIVE_HIGHLIGHTS,
  MAX_NOTE_CHARS,
  MAX_PROPOSALS,
  MAX_PROPOSAL_DIFF_CHARS,
  MAX_PROPOSAL_RATIONALE_CHARS,
  MAX_PROPOSAL_REASON_CHARS,
  MAX_PROPOSAL_TITLE_CHARS,
  MAX_SESSION_ID_CHARS,
  MAX_TARGET_LABEL_CHARS,
  MAX_TARGET_PATH_CHARS,
  MAX_THREAD_MESSAGES,
  MAX_THREAD_TEXT_CHARS,
  MS_PER_DAY,
  NAMED_COLORS,
  SIDECAR_FORMAT,
  SIDECAR_MAX_BYTES,
  SIDECAR_VERSION,
  STATUS_TAGS,
  TOMBSTONE_TTL_DAYS,
} from './constants';
import { utf8ByteLength } from './hash';
import { nowIso } from './ids';

export interface ParseIssue { path: string; reason: string }

type Rec = Record<string, unknown>;

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function dateMs(s: string | undefined): number {
  if (s === undefined) return Number.NEGATIVE_INFINITY;
  const t = Date.parse(s);
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

/** <0 when a is earlier than b; undefined/invalid dates sort first. */
function cmpDate(a: string | undefined, b: string | undefined): number {
  const x = dateMs(a);
  const y = dateMs(b);
  if (x === y) return 0;
  return x < y ? -1 : 1;
}

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isIsoDate(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 40 && !Number.isNaN(Date.parse(v));
}

/** Unknown (forward-compatible) fields of `o`, per §5.4 rule 8. */
function extras(o: Rec, known: ReadonlySet<string>): Rec {
  const out: Rec = {};
  for (const k of Object.keys(o)) {
    if (known.has(k) || UNSAFE_KEYS.has(k)) continue;
    Object.defineProperty(out, k, { value: o[k], enumerable: true, writable: true, configurable: true });
  }
  return out;
}

const KNOWN_ACTOR = new Set(['kind', 'name', 'sessionId']);
const KNOWN_TARGET = new Set(['path', 'kind', 'src', 'dst', 'label', 'board']);
const KNOWN_MESSAGE = new Set(['id', 'author', 'authorName', 'text', 'createdAt', 'editedAt', 'sessionId']);
const KNOWN_ANNOTATION = new Set(['id', 'target', 'note', 'status', 'color', 'thread', 'resolved', 'orphaned', 'createdBy', 'createdAt', 'updatedBy', 'updatedAt', 'rev', 'deleted', 'deletedAt']);
const KNOWN_HIGHLIGHT = new Set(['id', 'targets', 'style', 'message', 'createdBy', 'createdAt', 'expiresAt', 'dismissedAt']);
const KNOWN_PROPOSAL = new Set(['id', 'title', 'rationale', 'diff', 'baseHash', 'status', 'conflict', 'createdBy', 'createdAt', 'decidedAt', 'decidedBy', 'appliedHash', 'reason']);
const KNOWN_SIDECAR = new Set(['format', 'version', 'file', 'sourceHash', 'diagramId', 'writeSeq', 'updatedAt', 'updatedBy', 'annotations', 'highlights', 'proposals']);

function extrasOf(o: object, known: ReadonlySet<string>): Rec {
  return extras(o as Rec, known);
}

// ---------------------------------------------------------------------------
// colour
// ---------------------------------------------------------------------------

/** Named palette (case-insensitive) or `#rrggbb`; anything else is dropped (undefined). */
export function sanitizeAnnotationColor(c: unknown): AnnotationColor | undefined {
  if (typeof c !== 'string') return undefined;
  if (HEX_COLOR_RE.test(c)) return c as AnnotationColor;
  const lower = c.toLowerCase();
  return (NAMED_COLORS as readonly string[]).includes(lower) ? (lower as AnnotationColor) : undefined;
}

// ---------------------------------------------------------------------------
// state basics
// ---------------------------------------------------------------------------

export function emptyState(diagramId: DiagramId, actor: Actor, now?: ISODate): DiagramState {
  return { diagramId, writeSeq: 0, updatedAt: now ?? nowIso(), updatedBy: actor, annotations: [], highlights: [], proposals: [] };
}

const byId = <T extends { id: string }>(a: T, b: T): number => cmpStr(a.id, b.id);
const byCreatedThenId = (a: ThreadMessage, b: ThreadMessage): number => cmpDate(a.createdAt, b.createdAt) || cmpStr(a.id, b.id);

// ---------------------------------------------------------------------------
// merge (§5.4)
// ---------------------------------------------------------------------------

function sameThread(a: ThreadMessage[], b: ThreadMessage[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (!x || !y || x.id !== y.id || x.editedAt !== y.editedAt || x.text !== y.text) return false;
  }
  return true;
}

function mergeMessage(x: ThreadMessage, y: ThreadMessage): ThreadMessage {
  // Newer editedAt wins the mutable part (text/editedAt); ties keep x (the first argument).
  const edited = cmpDate(y.editedAt, x.editedAt) > 0 ? y : x;
  // Immutable provenance (id, author, createdAt, sessionId) comes from the earlier-created copy, so a later
  // rewrite cannot forge `author` (§5.4 rule 9). Ties keep x.
  const origin = cmpDate(y.createdAt, x.createdAt) < 0 ? y : x;
  const out: ThreadMessage = { ...extrasOf(y, KNOWN_MESSAGE), ...extrasOf(x, KNOWN_MESSAGE), ...edited, id: origin.id, author: origin.author, createdAt: origin.createdAt };
  if (origin.authorName !== undefined) out.authorName = origin.authorName; else delete out.authorName;
  if (origin.sessionId !== undefined) out.sessionId = origin.sessionId; else delete out.sessionId;
  return out;
}

function mergeThreads(a: ThreadMessage[], b: ThreadMessage[]): ThreadMessage[] {
  const map = new Map<string, ThreadMessage>();
  for (const m of a) map.set(m.id, m);
  for (const m of b) {
    const prev = map.get(m.id);
    map.set(m.id, prev ? mergeMessage(prev, m) : m);
  }
  const out = [...map.values()].sort(byCreatedThenId);
  return out.length > MAX_THREAD_MESSAGES ? out.slice(out.length - MAX_THREAD_MESSAGES) : out;
}

/** Returns [winner, loser] for scalar fields (§5.4 rule 2 and 3). */
function pickAnnotationWinner(a: Annotation, b: Annotation): [Annotation, Annotation] {
  if (a.rev !== b.rev) return a.rev > b.rev ? [a, b] : [b, a];
  // UNCONFIRMED: at equal rev a tombstone beats a live record (design only says a higher-rev live record resurrects).
  if (!!a.deleted !== !!b.deleted) return a.deleted ? [a, b] : [b, a];
  const c = cmpDate(a.updatedAt, b.updatedAt);
  if (c !== 0) return c > 0 ? [a, b] : [b, a];
  if (a.updatedBy.kind !== b.updatedBy.kind) return a.updatedBy.kind === 'user' ? [a, b] : [b, a];
  return [a, b];
}

function mergeAnnotation(a: Annotation, b: Annotation): Annotation {
  const [w, l] = pickAnnotationWinner(a, b);
  const thread = mergeThreads(a.thread, b.thread);
  const origin = cmpDate(b.createdAt, a.createdAt) < 0 ? b : a;   // provenance: earlier creation wins, ties keep a
  const out: Annotation = { ...extrasOf(l, KNOWN_ANNOTATION), ...w, thread, createdBy: origin.createdBy, createdAt: origin.createdAt };
  if (!sameThread(thread, w.thread)) out.rev = Math.max(a.rev, b.rev) + 1;   // §5.4 rule 2: merge changed the winner's side
  return out;
}

function mergeHighlight(a: Highlight, b: Highlight): Highlight {
  const base = cmpDate(b.createdAt, a.createdAt) < 0 ? b : a;
  const out: Highlight = { ...extrasOf(a === base ? b : a, KNOWN_HIGHLIGHT), ...base };
  const dismissed = cmpDate(a.dismissedAt, b.dismissedAt) >= 0 ? a.dismissedAt : b.dismissedAt;
  if (dismissed !== undefined) out.dismissedAt = dismissed;
  return out;
}

function mergeProposal(a: ProposedEdit, b: ProposedEdit): ProposedEdit | null {
  // Immutable: diff, baseHash, title, createdBy, createdAt. Differing diff under one id: keep the earlier createdAt (ties keep a).
  if (a.diff !== b.diff) return cmpDate(b.createdAt, a.createdAt) < 0 ? b : a;
  const aPending = a.status === 'pending';
  const bPending = b.status === 'pending';
  let decided: ProposedEdit | null = null;
  if (!aPending && bPending) decided = a;
  else if (aPending && !bPending) decided = b;
  else if (!aPending && !bPending) {
    if (a.status === b.status) {
      decided = cmpDate(b.decidedAt, a.decidedAt) > 0 ? b : a;
    } else {
      const c = cmpDate(a.decidedAt, b.decidedAt);
      // UNCONFIRMED tie-break: equal decidedAt with different outcomes resolves to 'rejected' (conservative).
      decided = c > 0 ? a : c < 0 ? b : a.status === 'rejected' ? a : b;
    }
  }
  const keep = cmpDate(b.createdAt, a.createdAt) < 0 ? b : a;
  const out: ProposedEdit = { ...extrasOf(a === keep ? b : a, KNOWN_PROPOSAL), ...keep };
  if (decided) {
    out.status = decided.status;
    for (const k of ['decidedAt', 'decidedBy', 'appliedHash', 'reason'] as const) {
      const v = decided[k];
      if (v !== undefined) (out as unknown as Rec)[k] = v; else delete out[k];
    }
    delete out.conflict;
  } else {
    out.status = 'pending';
    for (const k of ['decidedAt', 'decidedBy', 'appliedHash', 'reason'] as const) delete out[k];
    if (a.conflict || b.conflict) out.conflict = true; else delete out.conflict;
  }
  return out;
}

function mergeById<T extends { id: string }>(xs: T[], ys: T[], f: (a: T, b: T) => T | null): T[] {
  const map = new Map<string, T>();
  for (const x of xs) map.set(x.id, x);
  for (const y of ys) {
    const prev = map.get(y.id);
    if (!prev) { map.set(y.id, y); continue; }
    const m = f(prev, y);
    if (m) map.set(y.id, m); else map.delete(y.id);
  }
  return [...map.values()];
}

/** Merge two states of the same diagram (§5.4). `a` is preferred on exact ties. Result is pruned and sorted. */
export function mergeDiagramState(a: DiagramState, b: DiagramState, now?: ISODate): DiagramState {
  const stamp = now ?? nowIso();
  // UNCONFIRMED: the design does not say what to do for different diagramIds; the first argument's id is kept.
  const writer = cmpDate(b.updatedAt, a.updatedAt) > 0 ? b : a;
  const merged: DiagramState = {
    ...extrasOf(b, KNOWN_SIDECAR),
    ...extrasOf(a, KNOWN_SIDECAR),
    diagramId: a.diagramId,
    writeSeq: Math.max(a.writeSeq, b.writeSeq) + 1,
    updatedAt: stamp,
    updatedBy: writer.updatedBy,
    annotations: mergeById(a.annotations, b.annotations, mergeAnnotation),
    highlights: mergeById(a.highlights, b.highlights, mergeHighlight),
    proposals: mergeById(a.proposals, b.proposals, mergeProposal),
  };
  return pruneState(merged, stamp);
}

// ---------------------------------------------------------------------------
// prune (§5.1 limits, §5.4 rules 3 and 5)
// ---------------------------------------------------------------------------

export function pruneState(state: DiagramState, now?: ISODate): DiagramState {
  const stamp = now ?? nowIso();
  const nowMs = Date.parse(stamp);
  const timed = !Number.isNaN(nowMs);

  // Annotations: purge old tombstones, cap threads, enforce the per-diagram cap.
  let annotations = state.annotations.map((an): Annotation => {
    const thread = [...an.thread].sort(byCreatedThenId);
    return thread.length > MAX_THREAD_MESSAGES ? { ...an, thread: thread.slice(thread.length - MAX_THREAD_MESSAGES) } : { ...an, thread };
  });
  if (timed) {
    annotations = annotations.filter((an) => {
      if (!an.deleted) return true;
      const t = dateMs(an.deletedAt ?? an.updatedAt);
      return !(t !== Number.NEGATIVE_INFINITY && nowMs - t > TOMBSTONE_TTL_DAYS * MS_PER_DAY);
    });
  }
  if (annotations.length > MAX_ANNOTATIONS) {
    // UNCONFIRMED drop order (design names only the cap): tombstones, then resolved, then live; oldest updatedAt first.
    const rank = (an: Annotation): number => (an.deleted ? 0 : an.resolved ? 1 : 2);
    const order = [...annotations].sort((x, y) => rank(x) - rank(y) || cmpDate(x.updatedAt, y.updatedAt) || cmpStr(x.id, y.id));
    const drop = new Set(order.slice(0, annotations.length - MAX_ANNOTATIONS).map((an) => an.id));
    annotations = annotations.filter((an) => !drop.has(an.id));
  }

  // Highlights: expiry, age, dismissed grace, live cap.
  let highlights = state.highlights.filter((h) => {
    if (!timed) return true;
    if (h.expiresAt !== undefined && dateMs(h.expiresAt) <= nowMs) return false;
    if (nowMs - dateMs(h.createdAt) > HIGHLIGHT_MAX_AGE_DAYS * MS_PER_DAY) return false;
    if (h.dismissedAt !== undefined && nowMs - dateMs(h.dismissedAt) > HIGHLIGHT_DISMISSED_GRACE_DAYS * MS_PER_DAY) return false;
    return true;
  });
  const live = highlights.filter((h) => h.dismissedAt === undefined);
  if (live.length > MAX_LIVE_HIGHLIGHTS) {
    const drop = new Set([...live].sort((x, y) => cmpDate(x.createdAt, y.createdAt) || cmpStr(x.id, y.id)).slice(0, live.length - MAX_LIVE_HIGHLIGHTS).map((h) => h.id));
    highlights = highlights.filter((h) => !drop.has(h.id));
  }

  // Proposals: keep the newest decided ones, then cap the total.
  let proposals = [...state.proposals];
  const decided = proposals.filter((p) => p.status !== 'pending');
  if (decided.length > MAX_DECIDED_PROPOSALS) {
    const ordered = [...decided].sort((x, y) => cmpDate(y.decidedAt ?? y.createdAt, x.decidedAt ?? x.createdAt) || cmpStr(x.id, y.id));
    const drop = new Set(ordered.slice(MAX_DECIDED_PROPOSALS).map((p) => p.id));
    proposals = proposals.filter((p) => !drop.has(p.id));
  }
  if (proposals.length > MAX_PROPOSALS) {
    const pend = proposals.filter((p) => p.status === 'pending').sort((x, y) => cmpDate(x.createdAt, y.createdAt) || cmpStr(x.id, y.id));
    const drop = new Set(pend.slice(0, proposals.length - MAX_PROPOSALS).map((p) => p.id));
    proposals = proposals.filter((p) => !drop.has(p.id));
  }

  return {
    ...state,
    annotations: annotations.sort(byId),
    highlights: highlights.sort(byId),
    proposals: proposals.sort(byId),
  };
}

// ---------------------------------------------------------------------------
// ops (§4.3)
// ---------------------------------------------------------------------------

function clip(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) : s;
}

function stripDeleted(an: Annotation): Annotation {
  const out = { ...an };
  delete out.deleted;
  delete out.deletedAt;
  return out;
}

function finishOp(state: DiagramState, next: Partial<DiagramState>, by: Actor | undefined, now: ISODate): DiagramState {
  return pruneState({
    ...state,
    ...next,
    writeSeq: state.writeSeq + 1,
    updatedAt: now,
    updatedBy: by ?? state.updatedBy,
  }, now);
}

/** Apply one op to a state (pure). Invalid or no-op ops return the state unchanged. */
export function applyOp(state: DiagramState, op: StateOp, now?: ISODate): DiagramState {
  const stamp = now ?? nowIso();
  switch (op.op) {
    case 'annotation.upsert': {
      const inc = stripDeleted(op.annotation);
      const existing = state.annotations.find((x) => x.id === inc.id);
      if (!existing) {
        const thread = [...inc.thread].sort(byCreatedThenId).slice(-MAX_THREAD_MESSAGES);
        return finishOp(state, { annotations: [...state.annotations, { ...inc, thread }] }, inc.updatedBy, stamp);
      }
      if (existing.deleted) return state;   // tombstones are not resurrected by an upsert
      const merged: Annotation = {
        ...extrasOf(existing, KNOWN_ANNOTATION),
        ...inc,
        id: existing.id,
        createdBy: existing.createdBy,      // provenance is immutable
        createdAt: existing.createdAt,
        thread: mergeThreads(existing.thread, inc.thread),   // a reply is never lost
        rev: Math.max(inc.rev, existing.rev + 1),
      };
      return finishOp(state, { annotations: state.annotations.map((x) => (x.id === merged.id ? merged : x)) }, inc.updatedBy, stamp);
    }
    case 'annotation.reply': {
      const existing = state.annotations.find((x) => x.id === op.annotationId);
      if (!existing || existing.deleted) return state;
      if (existing.thread.some((m) => m.id === op.message.id)) return state;   // never rewrites an existing message (no forged author)
      const msg: ThreadMessage = { ...op.message, text: clip(op.message.text, MAX_THREAD_TEXT_CHARS) };
      const by: Actor = { kind: msg.author };
      if (msg.authorName !== undefined) by.name = msg.authorName;
      if (msg.sessionId !== undefined) by.sessionId = msg.sessionId;
      const updated: Annotation = {
        ...existing,
        thread: mergeThreads(existing.thread, [msg]),
        rev: existing.rev + 1,
        updatedAt: stamp,
        updatedBy: by,
      };
      return finishOp(state, { annotations: state.annotations.map((x) => (x.id === updated.id ? updated : x)) }, by, stamp);
    }
    case 'annotation.delete': {
      const existing = state.annotations.find((x) => x.id === op.annotationId);
      if (!existing || existing.deleted) return state;
      const updated: Annotation = { ...existing, deleted: true, deletedAt: op.at, updatedAt: op.at, updatedBy: op.by, rev: existing.rev + 1 };
      return finishOp(state, { annotations: state.annotations.map((x) => (x.id === updated.id ? updated : x)) }, op.by, stamp);
    }
    case 'highlight.add': {
      const h = op.highlight;
      if (state.highlights.some((x) => x.id === h.id)) return state;
      if (h.targets.length === 0) return state;
      const clipped: Highlight = { ...h, targets: h.targets.slice(0, MAX_HIGHLIGHT_TARGETS) };
      if (clipped.message !== undefined) clipped.message = clip(clipped.message, MAX_HIGHLIGHT_MESSAGE_CHARS);
      return finishOp(state, { highlights: [...state.highlights, clipped] }, h.createdBy, stamp);
    }
    case 'highlight.dismiss': {
      const existing = state.highlights.find((x) => x.id === op.highlightId);
      if (!existing) return state;
      const at = cmpDate(existing.dismissedAt, op.at) >= 0 && existing.dismissedAt !== undefined ? existing.dismissedAt : op.at;
      return finishOp(state, { highlights: state.highlights.map((x) => (x.id === existing.id ? { ...x, dismissedAt: at } : x)) }, undefined, stamp);
    }
    case 'proposal.add': {
      const p = op.proposal;
      if (state.proposals.some((x) => x.id === p.id)) return state;
      // A proposal always enters as pending: an agent cannot pre-accept its own edit.
      const fresh: ProposedEdit = { ...p, status: 'pending' };
      delete fresh.decidedAt; delete fresh.decidedBy; delete fresh.appliedHash; delete fresh.reason; delete fresh.conflict;
      return finishOp(state, { proposals: [...state.proposals, fresh] }, p.createdBy, stamp);
    }
    case 'proposal.decide': {
      const existing = state.proposals.find((x) => x.id === op.proposalId);
      if (!existing || existing.status !== 'pending') return state;   // status is monotonic
      const decided: ProposedEdit = { ...existing, status: op.status, decidedAt: op.at, decidedBy: op.by };
      delete decided.conflict;
      if (op.appliedHash !== undefined) decided.appliedHash = op.appliedHash;
      if (op.reason !== undefined) decided.reason = clip(op.reason, MAX_PROPOSAL_REASON_CHARS);
      return finishOp(state, { proposals: state.proposals.map((x) => (x.id === decided.id ? decided : x)) }, op.by, stamp);
    }
    default:
      return state;
  }
}

// ---------------------------------------------------------------------------
// parse (§5.4 rule 8: drop invalid entities individually, keep unknown fields)
// ---------------------------------------------------------------------------

type Res<T> = { ok: true; value: T } | { ok: false; reason: string };
const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

function optString(o: Rec, key: string, max: number, path: string, issues: ParseIssue[]): Res<string | undefined> {
  const v = o[key];
  if (v === undefined || v === null) return { ok: true, value: undefined };
  if (typeof v !== 'string') return fail(`${key} must be a string`);
  if (v.length > max) { issues.push({ path: `${path}.${key}`, reason: `over limit (${v.length} > ${max} chars)` }); return fail(`${key} over limit`); }
  return { ok: true, value: v };
}

function parseActor(v: unknown): Res<Actor> {
  if (!isRec(v)) return fail('actor must be an object');
  if (v.kind !== 'user' && v.kind !== 'agent') return fail('actor.kind must be "user" or "agent"');
  const a: Actor = { ...extrasOf(v, KNOWN_ACTOR), kind: v.kind };
  if (v.name !== undefined) {
    if (typeof v.name !== 'string' || v.name.length > MAX_ACTOR_NAME_CHARS) return fail('actor.name invalid or over limit');
    a.name = v.name;
  }
  if (v.sessionId !== undefined) {
    if (typeof v.sessionId !== 'string' || v.sessionId.length > MAX_SESSION_ID_CHARS) return fail('actor.sessionId invalid or over limit');
    a.sessionId = v.sessionId;
  }
  return { ok: true, value: a };
}

function parseTarget(v: unknown): Res<Target> {
  if (!isRec(v)) return fail('target must be an object');
  if (typeof v.path !== 'string' || v.path.length === 0 || v.path.length > MAX_TARGET_PATH_CHARS) return fail('target.path invalid or over limit');
  const t: Target = { ...extrasOf(v, KNOWN_TARGET), path: v.path };
  if (v.kind !== undefined) {
    if (v.kind !== 'node' && v.kind !== 'container' && v.kind !== 'edge') return fail('target.kind invalid');
    t.kind = v.kind;
  }
  for (const k of ['src', 'dst', 'board'] as const) {
    const x = v[k];
    if (x === undefined) continue;
    if (typeof x !== 'string' || x.length > MAX_TARGET_PATH_CHARS) return fail(`target.${k} invalid or over limit`);
    t[k] = x;
  }
  if (v.label !== undefined) {
    if (typeof v.label !== 'string' || v.label.length > MAX_TARGET_LABEL_CHARS) return fail('target.label invalid or over limit');
    t.label = v.label;
  }
  return { ok: true, value: t };
}

const ID_RE = (prefix: string): RegExp => new RegExp(`^${prefix}_[A-Za-z0-9]{1,64}$`);
const A_ID = ID_RE('a');
const M_ID = ID_RE('m');
const H_ID = ID_RE('h');
const P_ID = ID_RE('p');
const HASH_RE = /^sha256:[0-9a-fA-F]{64}$/;

function parseMessage(v: unknown): Res<ThreadMessage> {
  if (!isRec(v)) return fail('message must be an object');
  if (typeof v.id !== 'string' || !M_ID.test(v.id)) return fail('message.id invalid');
  if (v.author !== 'user' && v.author !== 'agent') return fail('message.author invalid');
  if (typeof v.text !== 'string') return fail('message.text must be a string');
  if (v.text.length > MAX_THREAD_TEXT_CHARS) return fail(`message.text over limit (${v.text.length} > ${MAX_THREAD_TEXT_CHARS})`);
  if (!isIsoDate(v.createdAt)) return fail('message.createdAt invalid');
  const m: ThreadMessage = { ...extrasOf(v, KNOWN_MESSAGE), id: v.id, author: v.author, text: v.text, createdAt: v.createdAt };
  if (v.authorName !== undefined) {
    if (typeof v.authorName !== 'string' || v.authorName.length > MAX_ACTOR_NAME_CHARS) return fail('message.authorName invalid or over limit');
    m.authorName = v.authorName;
  }
  if (v.editedAt !== undefined) {
    if (!isIsoDate(v.editedAt)) return fail('message.editedAt invalid');
    m.editedAt = v.editedAt;
  }
  if (v.sessionId !== undefined) {
    if (typeof v.sessionId !== 'string' || v.sessionId.length > MAX_SESSION_ID_CHARS) return fail('message.sessionId invalid or over limit');
    m.sessionId = v.sessionId;
  }
  return { ok: true, value: m };
}

function parseAnnotation(v: unknown, path: string, issues: ParseIssue[]): Res<Annotation> {
  if (!isRec(v)) return fail('annotation must be an object');
  if (typeof v.id !== 'string' || !A_ID.test(v.id)) return fail('id invalid');
  const target = parseTarget(v.target);
  if (!target.ok) return target;
  const createdBy = parseActor(v.createdBy);
  if (!createdBy.ok) return fail(`createdBy: ${createdBy.reason}`);
  if (!isIsoDate(v.createdAt)) return fail('createdAt invalid');
  if (!isIsoDate(v.updatedAt)) return fail('updatedAt invalid');
  if (typeof v.rev !== 'number' || !Number.isInteger(v.rev) || v.rev < 0) return fail('rev must be a non-negative integer');
  let updatedBy = createdBy.value;
  if (v.updatedBy !== undefined) {
    const u = parseActor(v.updatedBy);
    if (!u.ok) return fail(`updatedBy: ${u.reason}`);
    updatedBy = u.value;
  } else {
    issues.push({ path: `${path}.updatedBy`, reason: 'missing; using createdBy' });
  }

  const note = optString(v, 'note', MAX_NOTE_CHARS, path, issues);
  if (!note.ok) return note;
  if (v.status !== undefined && !(STATUS_TAGS as readonly unknown[]).includes(v.status)) return fail('status is not a known tag');
  if (v.resolved !== undefined && typeof v.resolved !== 'boolean') return fail('resolved must be a boolean');
  if (v.orphaned !== undefined && typeof v.orphaned !== 'boolean') return fail('orphaned must be a boolean');
  if (v.deleted !== undefined && typeof v.deleted !== 'boolean') return fail('deleted must be a boolean');
  if (v.deletedAt !== undefined && !isIsoDate(v.deletedAt)) return fail('deletedAt invalid');

  const thread: ThreadMessage[] = [];
  if (v.thread !== undefined) {
    if (!Array.isArray(v.thread)) return fail('thread must be an array');
    v.thread.forEach((raw: unknown, i: number) => {
      const m = parseMessage(raw);
      if (m.ok) thread.push(m.value);
      else issues.push({ path: `${path}.thread[${i}]`, reason: `dropped: ${m.reason}` });
    });
  }
  thread.sort(byCreatedThenId);
  if (thread.length > MAX_THREAD_MESSAGES) {
    issues.push({ path: `${path}.thread`, reason: `over limit (${thread.length} > ${MAX_THREAD_MESSAGES}); oldest dropped` });
    thread.splice(0, thread.length - MAX_THREAD_MESSAGES);
  }

  const a: Annotation = {
    ...extrasOf(v, KNOWN_ANNOTATION),
    id: v.id,
    target: target.value,
    thread,
    resolved: v.resolved === true,
    createdBy: createdBy.value,
    createdAt: v.createdAt,
    updatedBy,
    updatedAt: v.updatedAt,
    rev: v.rev,
  };
  if (note.value !== undefined) a.note = note.value;
  if (v.status !== undefined) a.status = v.status as Annotation['status'];
  if (v.color !== undefined) {
    const c = sanitizeAnnotationColor(v.color);
    if (c !== undefined) a.color = c;
    else issues.push({ path: `${path}.color`, reason: 'invalid colour dropped' });
  }
  if (v.orphaned !== undefined) a.orphaned = v.orphaned as boolean;
  if (v.deleted === true) a.deleted = true;
  if (v.deletedAt !== undefined) a.deletedAt = v.deletedAt as string;
  return { ok: true, value: a };
}

function parseHighlight(v: unknown, path: string, issues: ParseIssue[]): Res<Highlight> {
  if (!isRec(v)) return fail('highlight must be an object');
  if (typeof v.id !== 'string' || !H_ID.test(v.id)) return fail('id invalid');
  if (!Array.isArray(v.targets) || v.targets.length < 1 || v.targets.length > MAX_HIGHLIGHT_TARGETS) return fail(`targets must have 1..${MAX_HIGHLIGHT_TARGETS} entries`);
  const targets: Target[] = [];
  for (const raw of v.targets as unknown[]) {
    const t = parseTarget(raw);
    if (!t.ok) return fail(`targets: ${t.reason}`);
    targets.push(t.value);
  }
  if (!(HIGHLIGHT_STYLES as readonly unknown[]).includes(v.style)) return fail('style is not a known style');
  const message = optString(v, 'message', MAX_HIGHLIGHT_MESSAGE_CHARS, path, issues);
  if (!message.ok) return message;
  const createdBy = parseActor(v.createdBy);
  if (!createdBy.ok) return fail(`createdBy: ${createdBy.reason}`);
  if (!isIsoDate(v.createdAt)) return fail('createdAt invalid');
  if (v.expiresAt !== undefined && !isIsoDate(v.expiresAt)) return fail('expiresAt invalid');
  if (v.dismissedAt !== undefined && !isIsoDate(v.dismissedAt)) return fail('dismissedAt invalid');
  const h: Highlight = {
    ...extrasOf(v, KNOWN_HIGHLIGHT),
    id: v.id,
    targets,
    style: v.style as Highlight['style'],
    createdBy: createdBy.value,
    createdAt: v.createdAt,
  };
  if (message.value !== undefined) h.message = message.value;
  if (v.expiresAt !== undefined) h.expiresAt = v.expiresAt as string;
  if (v.dismissedAt !== undefined) h.dismissedAt = v.dismissedAt as string;
  return { ok: true, value: h };
}

function parseProposal(v: unknown, path: string, issues: ParseIssue[]): Res<ProposedEdit> {
  if (!isRec(v)) return fail('proposal must be an object');
  if (typeof v.id !== 'string' || !P_ID.test(v.id)) return fail('id invalid');
  if (typeof v.title !== 'string' || v.title.length === 0 || v.title.length > MAX_PROPOSAL_TITLE_CHARS) return fail('title invalid or over limit');
  const rationale = optString(v, 'rationale', MAX_PROPOSAL_RATIONALE_CHARS, path, issues);
  if (!rationale.ok) return rationale;
  if (typeof v.diff !== 'string') return fail('diff must be a string');
  if (v.diff.length > MAX_PROPOSAL_DIFF_CHARS) return fail(`diff over limit (${v.diff.length} > ${MAX_PROPOSAL_DIFF_CHARS})`);
  if (typeof v.baseHash !== 'string' || !HASH_RE.test(v.baseHash)) return fail('baseHash must be "sha256:<64 hex>"');
  if (v.status !== 'pending' && v.status !== 'accepted' && v.status !== 'rejected') return fail('status is not a known status');
  const createdBy = parseActor(v.createdBy);
  if (!createdBy.ok) return fail(`createdBy: ${createdBy.reason}`);
  if (!isIsoDate(v.createdAt)) return fail('createdAt invalid');
  if (v.decidedAt !== undefined && !isIsoDate(v.decidedAt)) return fail('decidedAt invalid');
  if (v.conflict !== undefined && typeof v.conflict !== 'boolean') return fail('conflict must be a boolean');
  const reason = optString(v, 'reason', MAX_PROPOSAL_REASON_CHARS, path, issues);
  if (!reason.ok) return reason;
  if (v.appliedHash !== undefined && (typeof v.appliedHash !== 'string' || v.appliedHash.length > MAX_HASH_CHARS)) return fail('appliedHash invalid');
  const p: ProposedEdit = {
    ...extrasOf(v, KNOWN_PROPOSAL),
    id: v.id,
    title: v.title,
    diff: v.diff,
    baseHash: v.baseHash,
    status: v.status,
    createdBy: createdBy.value,
    createdAt: v.createdAt,
  };
  if (rationale.value !== undefined) p.rationale = rationale.value;
  if (v.conflict !== undefined) p.conflict = v.conflict as boolean;
  if (v.decidedAt !== undefined) p.decidedAt = v.decidedAt as string;
  if (v.decidedBy !== undefined) {
    const d = parseActor(v.decidedBy);
    if (!d.ok) return fail(`decidedBy: ${d.reason}`);
    p.decidedBy = d.value;
  }
  if (v.appliedHash !== undefined) p.appliedHash = v.appliedHash as string;
  if (reason.value !== undefined) p.reason = reason.value;
  return { ok: true, value: p };
}

function parseList<T extends { id: string }>(
  raw: unknown,
  name: string,
  parseOne: (v: unknown, path: string, issues: ParseIssue[]) => Res<T>,
  issues: ParseIssue[],
  join: (a: T, b: T) => T | null,
): T[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) { issues.push({ path: name, reason: 'must be an array; ignored' }); return []; }
  const map = new Map<string, T>();
  raw.forEach((item: unknown, i: number) => {
    const path = `${name}[${i}]`;
    const r = parseOne(item, path, issues);
    if (!r.ok) { issues.push({ path, reason: `dropped: ${r.reason}` }); return; }
    const prev = map.get(r.value.id);
    if (!prev) { map.set(r.value.id, r.value); return; }
    const m = join(prev, r.value);
    if (m) map.set(r.value.id, m);
  });
  return [...map.values()].sort(byId);
}

export function parseSidecar(text: string): { ok: true; value: SidecarFile; issues: ParseIssue[]; readOnly: boolean } | { ok: false; reason: string } {
  if (typeof text !== 'string') return { ok: false, reason: 'sidecar text must be a string' };
  if (utf8ByteLength(text) > SIDECAR_MAX_BYTES) return { ok: false, reason: `sidecar is larger than ${SIDECAR_MAX_BYTES} bytes` };
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let raw: unknown;
  try { raw = JSON.parse(src); } catch (e) { return { ok: false, reason: `invalid JSON: ${e instanceof Error ? e.message : String(e)}` }; }
  if (!isRec(raw)) return { ok: false, reason: 'sidecar must be a JSON object' };
  if (raw.format !== SIDECAR_FORMAT) return { ok: false, reason: `unsupported format ${JSON.stringify(raw.format)}` };
  if (typeof raw.version !== 'number' || !Number.isInteger(raw.version) || raw.version < 1) return { ok: false, reason: 'invalid version' };
  if (typeof raw.diagramId !== 'string' || raw.diagramId.length === 0) return { ok: false, reason: 'diagramId missing' };

  const issues: ParseIssue[] = [];
  const readOnly = raw.version > SIDECAR_VERSION;
  if (readOnly) issues.push({ path: 'version', reason: `unsupported version ${raw.version}; read-only, best-effort parse` });

  const file = typeof raw.file === 'string' ? raw.file : '';
  if (typeof raw.file !== 'string') issues.push({ path: 'file', reason: 'missing or not a string' });

  let writeSeq = 0;
  if (typeof raw.writeSeq === 'number' && Number.isInteger(raw.writeSeq) && raw.writeSeq >= 0) writeSeq = raw.writeSeq;
  else issues.push({ path: 'writeSeq', reason: 'invalid; using 0' });

  let updatedAt: ISODate = '1970-01-01T00:00:00.000Z';
  if (isIsoDate(raw.updatedAt)) updatedAt = raw.updatedAt;
  else issues.push({ path: 'updatedAt', reason: 'invalid; using epoch' });

  let updatedBy: Actor = { kind: 'agent' };
  const ub = parseActor(raw.updatedBy);
  if (ub.ok) updatedBy = ub.value;
  else issues.push({ path: 'updatedBy', reason: `${ub.reason}; using agent` });

  const annotations = parseList(raw.annotations, 'annotations', (v, p, i) => parseAnnotation(v, p, i), issues, mergeAnnotation);
  const highlights = parseList(raw.highlights, 'highlights', (v, p, i) => parseHighlight(v, p, i), issues, mergeHighlight);
  const proposals = parseList(raw.proposals, 'proposals', (v, p, i) => parseProposal(v, p, i), issues, mergeProposal);

  const value: SidecarFile = {
    ...extrasOf(raw, KNOWN_SIDECAR),
    format: SIDECAR_FORMAT,
    version: SIDECAR_VERSION,
    file,
    diagramId: raw.diagramId,
    writeSeq,
    updatedAt,
    updatedBy,
    annotations,
    highlights,
    proposals,
  };
  if (typeof raw.sourceHash === 'string' && raw.sourceHash.length <= MAX_HASH_CHARS) value.sourceHash = raw.sourceHash;
  else if (raw.sourceHash !== undefined) issues.push({ path: 'sourceHash', reason: 'invalid; dropped' });
  return { ok: true, value, issues, readOnly };
}

// ---------------------------------------------------------------------------
// serialize (§5.3)
// ---------------------------------------------------------------------------

function sortDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map((x) => (x === undefined ? null : sortDeep(x)));
  if (isRec(v)) {
    const out: Rec = Object.create(null) as Rec;
    for (const k of Object.keys(v).sort()) {
      const x = v[k];
      if (x !== undefined) out[k] = sortDeep(x);
    }
    return out;
  }
  return v;
}

/** UTF-8 JSON, LF, 2-space indent, trailing newline, sorted keys; arrays by id, thread messages by createdAt then id. */
export function serializeSidecar(state: DiagramState, meta: { file: string; sourceHash?: string }): string {
  const file: SidecarFile = {
    ...state,
    format: SIDECAR_FORMAT,
    version: SIDECAR_VERSION,
    file: meta.file,
    annotations: [...state.annotations].map((an) => ({ ...an, thread: [...an.thread].sort(byCreatedThenId) })).sort(byId),
    highlights: [...state.highlights].sort(byId),
    proposals: [...state.proposals].sort(byId),
  };
  if (meta.sourceHash !== undefined) file.sourceHash = meta.sourceHash;
  return JSON.stringify(sortDeep(file), null, 2) + '\n';
}
