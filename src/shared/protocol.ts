// src/shared/protocol.ts (Task A) — DESIGN.md §4 message protocol.
// Pure type module: no runtime exports.

import type {
  Actor,
  Annotation,
  AnnotationColor,
  DiagramId,
  Highlight,
  HighlightStyle,
  ISODate,
  ProposalStatus,
  ProposedEdit,
  StatusTag,
  Target,
  TargetInput,
  TargetKind,
  ThreadMessage,
} from './types';
import type { Diagnostic, RenderEngineName } from './contracts';

// ---- §4 envelope ----

/** Envelope for this extension's own messages. JSON only; unknown `type` is ignored; `v !== 1` is rejected. */
export interface D2Message<T = unknown> {
  v: 1;
  id: string;
  type: string;
  payload: T;
  ts?: ISODate;
  sessionId?: string;
}

// ---- §4.2 Prompt message (C1) ----

export interface AskEnvelope {
  mode: 'compose' | 'send';
  text: string;                       // 1..ASK_MAX_CHARS
}

// ---- §4.3 Sidecar ops (C3) ----

export type StateOp =
  | { op: 'annotation.upsert'; annotation: Annotation }
  | { op: 'annotation.reply'; annotationId: string; message: ThreadMessage }
  | { op: 'annotation.delete'; annotationId: string; at: ISODate; by: Actor }   // user only; plugin never emits this
  | { op: 'highlight.add'; highlight: Highlight }
  | { op: 'highlight.dismiss'; highlightId: string; at: ISODate }
  | { op: 'proposal.add'; proposal: ProposedEdit }
  | { op: 'proposal.decide'; proposalId: string; status: 'accepted' | 'rejected'; at: ISODate; by: Actor; appliedHash?: string; reason?: string };

// ---- §4.4 Service endpoints (C4) ----

export interface ServiceRenderRequest {
  source: string;                     // 1..SERVICE_SOURCE_MAX_CHARS
  layout: 'dagre' | 'elk';
  themeID: number;
  sketch: boolean;
  pad: number;
  salt: string;                       // [a-z0-9-]{0,40}
  themeMode?: 'light' | 'dark';
  darkThemeID?: number | null;
}
export type ServiceRenderResponse =
  | { ok: true; svg: string; engine: 'service'; d2Version: string }
  | { ok: false; code: 'D2_NOT_FOUND' | 'D2_INVALID' | 'D2_TIMEOUT' | 'TOO_LARGE'; message: string; diagnostics: Diagnostic[] };
export interface ServiceVersion { service: string; d2: string | null; d2Found: boolean }

// ---- §4.5 Agent tool messages (C5) ----

export interface ReadAnnotationsInput {
  file: string;
  includeResolved?: boolean;          // default false
  targetPath?: string;                // exact D2 path or prefix + '.'
  includeProposals?: boolean;         // default true: pending proposals only
}
export interface ReadAnnotationsOutput {
  summary: string;
  file: string;
  sourceHash: string | null;
  sidecar: 'present' | 'absent' | 'disabled';
  annotations: AnnotationView[];
  highlights: Highlight[];
  proposals: ProposalView[];
}

export type AnnotateInput =
  | { file: string; action: 'add'; target: TargetInput; note?: string; status?: StatusTag; color?: AnnotationColor; comment?: string }
  | { file: string; action: 'reply'; annotationId: string; comment: string }
  | { file: string; action: 'set'; annotationId: string; note?: string; status?: StatusTag; color?: AnnotationColor; resolved?: boolean };
export interface AnnotateOutput { summary: string; annotationId: string; rev: number }

export interface HighlightInput {
  file: string;
  targets: TargetInput[];             // 1..20 unless clear
  style?: HighlightStyle;             // default 'focus'
  message?: string;                   // at most MAX_HIGHLIGHT_MESSAGE_CHARS
  ttlSeconds?: number;                // default 3600, max 86400
  clear?: boolean;                    // dismiss all agent highlights on the file
}
export interface HighlightOutput { summary: string; highlightId: string | null; unmatchedTargets: string[] }

export interface ProposeEditInput {
  file: string;
  title: string;
  rationale?: string;
  diff?: string;                      // exactly one of diff / newContent
  newContent?: string;
}
export interface ProposeEditOutput { summary: string; proposalId: string; baseHash: string; applies: boolean; hunks: number; message?: string }

// ---- §4.6 Block messages (C6) ----

export interface D2BlockArgs { file?: string; source?: string; title?: string }   // model-written: untrusted
export interface D2BlockAnswer { text: string }

// ---- §4.7 In-page bus (C7) ----

export interface AppEvents {
  'diagram:opened': { diagramId: DiagramId; file?: string };
  'diagram:rendered': { diagramId: DiagramId; engine: RenderEngineName; elementCount: number };
  'diagram:render-failed': { diagramId: DiagramId; diagnostics: Diagnostic[] };
  'source:changed': { diagramId: DiagramId; source: string; origin: 'editor' | 'disk' | 'proposal-preview' };
  'source:saved': { diagramId: DiagramId; sourceHash: string };
  'selection:changed': { diagramId: DiagramId; key: string | null };
  'state:changed': { diagramId: DiagramId; origin: 'local' | 'sidecar' | 'storage' };
  'agent:attention': { diagramId: DiagramId; pendingProposals: number; newHighlights: number; newMessages: number };
  'theme:changed': { mode: 'light' | 'dark' };
}
export interface AppBus {
  on<K extends keyof AppEvents>(type: K, fn: (e: AppEvents[K]) => void): () => void;
  emit<K extends keyof AppEvents>(type: K, e: AppEvents[K]): void;
}

// ---- §6 Ask prompt context (C1) ----

export interface AskContext {
  question: string;                           // trusted, typed by the user
  file?: string;                              // project-relative .d2 path, or undefined (block/pasted)
  diagramId: DiagramId;
  element: { key: string; kind: TargetKind; label: string; src?: string; dst?: string; parentKey?: string };
  neighbours: { in: string[]; out: string[] };   // at most ASK_NEIGHBOURS_MAX each
  sourceExcerpt: { fromLine: number; toLine: number; text: string } | null;
  sourceHash: string | null;
  annotation?: { id: string; note?: string; status?: StatusTag; recentThread: ThreadMessage[] };  // last 5
  agentToolsAvailable: boolean;
}

export type AskOutcome = { ok: true; delivered: 'composer' | 'session' | 'block' } | { ok: false; reason: string };

// ---- plugin tool contract ----

export interface ToolContentItem { type: 'text'; text: string }
export interface ToolResult { content: ToolContentItem[] }

export type ToolName =
  | 'd2_open'
  | 'd2_read_annotations'
  | 'd2_annotate'
  | 'd2_highlight'
  | 'd2_propose_edit';

export interface ToolDefinition {
  name: ToolName;
  description: string;
  input: object;                                              // JSON Schema
  execute(input: unknown, ctx?: unknown): Promise<ToolResult>;
}

export interface AnnotationView {
  id: string;
  target: Target;
  note?: string;
  status?: StatusTag;
  color?: AnnotationColor;
  resolved: boolean;
  orphaned?: boolean;
  thread: ThreadMessage[];                                    // at most VIEW_THREAD_LAST
  threadTruncated: boolean;
  createdBy: Actor;
  createdAt: ISODate;
  updatedBy: Actor;
  updatedAt: ISODate;
  rev: number;
}
export interface ProposalView {
  id: string;
  title: string;
  rationale?: string;
  status: ProposalStatus;
  baseHash: string;
  applies: boolean | null;
  hunks: number;
  diff: string;                                               // cut at VIEW_DIFF_MAX_CHARS
  diffTruncated: boolean;
  createdBy: Actor;
  createdAt: ISODate;
}
