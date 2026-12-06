// DESIGN.md §5.1, copied verbatim. Single-owner contract file (Task A).

export type ISODate = string;                 // new Date().toISOString()
export type DiagramId = string;               // "file:<project-relative path>" | "block:<id>"
export type ActorKind = 'user' | 'agent';

export interface Actor {
  kind: ActorKind;
  name?: string;                              // display only, at most 80 chars; self-asserted
  sessionId?: string;
}

export type TargetKind = 'node' | 'container' | 'edge';

/** What an agent may send. `kind` is resolved by the page. */
export interface TargetInput {
  path: string;                               // D2 key: "network.server.api" | "network.(client -> server.api)[0]"
  kind?: TargetKind;
}

/** What is stored. Extra fields are re-anchoring hints. */
export interface Target extends TargetInput {
  src?: string;                               // edge source key at creation time
  dst?: string;                               // edge destination key at creation time
  label?: string;                             // label snapshot at creation time, at most 200 chars
  board?: string;                             // reserved for layers/scenarios/steps; v1 always undefined (root board)
}

export type StatusTag =
  | 'todo' | 'in-progress' | 'blocked' | 'question' | 'needs-review' | 'done' | 'wontfix';

export type NamedColor = 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple' | 'pink' | 'gray';
export type AnnotationColor = NamedColor | `#${string}`;   // hex must match /^#[0-9a-fA-F]{6}$/ or it is dropped on read

export interface ThreadMessage {
  id: string;                                 // "m_" + 12 base32
  author: ActorKind;                          // 'user' | 'agent'
  authorName?: string;
  text: string;                               // plain text, at most 4000 chars; NEVER rendered as HTML
  createdAt: ISODate;
  editedAt?: ISODate;
  sessionId?: string;
}

export interface Annotation {
  id: string;                                 // "a_" + 12 base32
  target: Target;
  note?: string;                              // at most 2000 chars, plain text
  status?: StatusTag;
  color?: AnnotationColor;
  thread: ThreadMessage[];                    // at most 200 messages
  resolved: boolean;
  orphaned?: boolean;                         // set by the page when the target no longer exists
  createdBy: Actor;
  createdAt: ISODate;
  updatedBy: Actor;
  updatedAt: ISODate;
  rev: number;                                // integer, +1 on every change by any writer
  deleted?: boolean;                          // tombstone
  deletedAt?: ISODate;
}

export type HighlightStyle = 'focus' | 'info' | 'success' | 'warning' | 'error';

export interface Highlight {
  id: string;                                 // "h_" + 12 base32
  targets: Target[];                          // 1..20
  style: HighlightStyle;
  message?: string;                           // at most 500 chars
  createdBy: Actor;
  createdAt: ISODate;
  expiresAt?: ISODate;
  dismissedAt?: ISODate;
}

export type ProposalStatus = 'pending' | 'accepted' | 'rejected';

export interface ProposedEdit {
  id: string;                                 // "p_" + 12 base32
  title: string;
  rationale?: string;
  diff: string;                               // unified diff, one file, LF newlines; at most 200 000 chars
  baseHash: string;                           // "sha256:<64 hex>" of the target file after CRLF to LF normalisation
  status: ProposalStatus;
  conflict?: boolean;                         // UI flag, derived: diff no longer applies or file hash moved; not a status
  createdBy: Actor;
  createdAt: ISODate;
  decidedAt?: ISODate;
  decidedBy?: Actor;
  appliedHash?: string;                       // sha256 of the file after acceptance
  reason?: string;                            // rejection note, at most 500 chars
}

export interface DiagramState {
  diagramId: DiagramId;
  writeSeq: number;                           // integer, +1 per write
  updatedAt: ISODate;
  updatedBy: Actor;
  annotations: Annotation[];
  highlights: Highlight[];
  proposals: ProposedEdit[];
}

export interface SidecarFile extends DiagramState {
  format: 'openchamber-d2.annotations';
  version: 1;
  file: string;                               // project-relative path of the diagram at write time
  sourceHash?: string;                        // "sha256:<hex>" of the diagram at write time (informational)
}
