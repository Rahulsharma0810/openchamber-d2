// src/shared/contracts.ts (Task A) — DESIGN.md §10, verbatim.
// Single contract source: host port, stores, renderer, interaction and app surfaces.
// Pure type module: no runtime exports.

import type {
  Actor,
  DiagramId,
  DiagramState,
  ISODate,
  SidecarFile,
  Target,
  TargetKind,
} from './types';
import type { AppBus, D2BlockArgs, StateOp } from './protocol';
import type { ParseIssue } from './merge';

// ---- base ----

export type Unsub = () => void;
export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };

export type SurfaceKind = 'panel' | 'dialog' | 'page' | 'status' | 'file' | 'block' | 'background' | 'popover';

/** Render tiers, in the order they are tried (§1): wasm-blob → wasm-worker → service. */
export type RenderEngineName = 'wasm-blob' | 'wasm-worker' | 'service';

export interface Diagnostic {
  severity: 'error' | 'warning';
  line?: number;                    // 1-based, UTF-16 columns
  column?: number;
  endLine?: number;
  endColumn?: number;
  message: string;
  code?: string;
  file?: string;
}

export interface Rect { x: number; y: number; w: number; h: number }
export interface SourceRange { fromLine: number; toLine: number }   // 1-based inclusive

export interface Settings {
  layout: 'dagre' | 'elk';
  sketch: boolean;
  pad: number;
  themeLight: number;               // D2 theme id, default 0
  themeDark: number;                // default 200
  askMode: 'compose' | 'send';       // default 'compose'
  sidecar: 'off' | 'ask' | 'auto';   // default 'ask'
  pollMs: number;                   // 1000..10000, default 2000
  allowExternalImages: false;       // always false in v1 (§7.1)
  pngScale: 1 | 2 | 3;
  exportTransparent: boolean;
  playground: boolean;              // default false
}

// ---- host ----

export interface SessionSnapshot { id: string; title?: string; busy?: boolean }

/** Narrowed view of the SDK `HostReadyContext` (§3.4). Fields we read are typed; everything else stays in `raw`. */
export interface ReadyContext {
  surface: SurfaceKind;
  theme: { mode: 'light' | 'dark'; tokens: Record<string, string> };
  locale: string;
  directory: string | null;         // current project directory; onDirectory delivers later changes
  session: SessionSnapshot | null;  // current session or null; onSession delivers later changes
  features?: { deviceStorage?: boolean; sessionLinks?: boolean };
  device?: { formFactor: 'phone' | 'tablet' | 'desktop'; pointer: 'coarse' | 'fine' };
  raw: unknown;                     // untouched SDK HostReadyContext, passed to applyHostReady
}

/**
 * Typed SUBSET of the SDK `HostClient` (§3.1) plus one adapter-local method (`capabilities`).
 * Omitted optional SDK parameters are deliberately not used in v1: `openSurface` options,
 * `storage` options/scope. `serviceRequest` exposes the raw `body` text; the adapter parses it.
 */
export interface HostPort {
  onReady(fn: (ctx: ReadyContext) => void): Unsub;
  onDirectory(fn: (d: string | null) => void): Unsub;
  onSession(fn: (s: SessionSnapshot | null) => void): Unsub;
  readFile(path: string): Promise<{ content: string }>;
  writeFile(path: string, content: string): Promise<{ written: true }>;
  listDir(path: string): Promise<{ entries: Array<{ name: string; kind: 'file' | 'directory' | 'other' }> }>;
  stat(path: string): Promise<{ kind: 'file' | 'directory' | 'other' | 'missing'; size?: number; mtime?: number }>;
  storage: {
    get(key: string): Promise<JsonValue | undefined>;
    set(key: string, value: JsonValue): Promise<void>;
    keys(): Promise<string[]>;
    delete(key: string): Promise<void>;
  };
  compose(a: { text: string; mode?: 'append' | 'replace' }): Promise<void>;
  prompt(a: { text: string; send?: boolean }): Promise<{ sent: boolean }>;
  serviceRequest(a: { method: string; path: string; query?: Record<string, string>; body?: unknown }): Promise<{ status: number; body: string }>;
  serviceStatus(): Promise<'stopped' | 'starting' | 'ready' | 'failed'>;
  toast(a: { kind: 'info' | 'success' | 'error'; message: string }): void;
  openUrl(url: string): void;
  writeClipboard(text: string): Promise<void>;
  openSurface(id: string): Promise<void>;
  setBadge(count: number | null): void;
  setHeight(px: number): void;
  onBlock(fn: (b: { args: D2BlockArgs; answered: boolean }) => void): Unsub;
  answerBlock(text: string): Promise<void>;
  onServiceEvent(fn: (e: { topic: string; data: unknown }) => void): Unsub;
  /** ADAPTER-LOCAL feature detection (not an SDK method): probes documented calls in try/catch. */
  capabilities(): { prompt: boolean; files: boolean; service: boolean; blocks: boolean };
  dispose(): void;
}

// ---- files / stores ----

export interface FileBackend {
  readonly projectDir: string | null;
  listD2Files(opts?: { maxDepth?: number; maxFiles?: number }): Promise<{ files: string[]; truncated: boolean }>;
  readText(path: string): Promise<string>;
  writeText(path: string, content: string): Promise<void>;
  stat(path: string): Promise<{ kind: string; size?: number; mtime?: number }>;
  watch(paths: string[], onChange: (path: string) => void): Unsub;
}

export interface DiagramRef { diagramId: DiagramId; file?: string }

export interface StoreStatus {
  sidecar: 'off' | 'ask-pending' | 'present' | 'absent' | 'read-only' | 'error';
  lastSyncAt?: ISODate;
  issues: Array<{ path: string; reason: string }>;
  dirty: boolean;
}

export interface AnnotationStore {
  load(ref: DiagramRef): Promise<DiagramState>;
  get(ref: DiagramRef): DiagramState;
  mutate(ref: DiagramRef, op: StateOp): Promise<DiagramState>;
  subscribe(ref: DiagramRef, fn: (s: DiagramState, origin: 'local' | 'sidecar' | 'storage') => void): Unsub;
  status(ref: DiagramRef): StoreStatus;
  confirmSidecar(ref: DiagramRef, enable: boolean): Promise<void>;
  flush(): Promise<void>;
  /** Re-read the sidecar now and merge agent changes in (resolves true when something changed). */
  refresh?(ref: DiagramRef): Promise<boolean>;
  /** `refresh` for every loaded diagram of this project-relative `.d2` file; resolves to how many changed. */
  refreshFile?(file: string): Promise<number>;
}

export interface SettingsStore {
  get(): Settings;
  set(patch: Partial<Settings>): Promise<Settings>;
  subscribe(fn: (s: Settings) => void): Unsub;
}

export type PreviewOutcome =
  | { ok: true; newSource: string; hunks: number; baseHashMatches: boolean }
  | { ok: false; reason: string };

export interface ProposalService {
  preview(ref: DiagramRef, proposalId: string): Promise<PreviewOutcome>;
  accept(ref: DiagramRef, proposalId: string): Promise<{ ok: true; sourceHash: string } | { ok: false; reason: string; conflict: boolean }>;
  reject(ref: DiagramRef, proposalId: string, reason?: string): Promise<void>;
}

// ---- render ----

export interface CompiledInfo {
  shapes: Array<{ id: string; label: string; pos: { x: number; y: number }; width: number; height: number }>;
  connections: Array<{ id: string; src: string; dst: string; label: string }>;
  ast?: unknown;
}

export interface ElementInfo {
  key: string;
  kind: TargetKind;
  label: string;
  src?: string;
  dst?: string;
  parentKey?: string;
  bbox: Rect;                       // diagram coordinates
  element: SVGGElement;             // the keyed outer <g>
  sourceRange: SourceRange | null;
}

export interface DiagramView {
  readonly diagramId: DiagramId;
  readonly file?: string;
  readonly source: string;
  readonly sourceHash: string;
  readonly svg: SVGSVGElement;      // sanitised, live in the DOM
  readonly overlay: SVGGElement;    // inside the svg; interaction draws here
  readonly elements: ReadonlyMap<string, ElementInfo>;
  readonly engine: RenderEngineName;
  resolveTarget(t: Target): ElementInfo | undefined;
  elementAt(node: EventTarget | null): ElementInfo | undefined;
  neighbours(key: string): { in: string[]; out: string[] };
  scrollIntoView(key: string): void;
  onViewChange(fn: () => void): Unsub;
}

export interface RenderRequest {
  diagramId: DiagramId;
  file?: string;
  source: string;
  settings: Settings;
  mode: 'light' | 'dark';
}

export type RenderOutcome =
  | { ok: true; view: DiagramView; warnings: Diagnostic[] }
  | { ok: false; diagnostics: Diagnostic[]; lastGood: DiagramView | null; engineFailure?: { tried: RenderEngineName[]; reason: string } };

export interface RendererDeps {
  host: Pick<HostPort, 'serviceRequest' | 'serviceStatus' | 'capabilities'>;
  doc: Document;
  bus: AppBus;
}

export interface Renderer {
  render(req: RenderRequest): Promise<RenderOutcome>;
  rerenderTheme(mode: 'light' | 'dark'): Promise<RenderOutcome | null>;
  current(): DiagramView | null;
  engineState(): { engine: RenderEngineName | null; tried: RenderEngineName[]; failures: string[] };
  dispose(): Promise<void>;
}

// ---- viewport / export ----

export interface Viewport {
  mount(svg: SVGSVGElement): void;
  fit(): void;
  zoomBy(factor: number, at?: { x: number; y: number }): void;
  panBy(dx: number, dy: number): void;
  getState(): { zoom: number; x: number; y: number };
  setState(s: { zoom: number; x: number; y: number }): void;
  onChange(fn: () => void): Unsub;
  destroy(): void;
}

export interface ViewportOptions { minZoom: number; maxZoom: number; dragThreshold: number; reducedMotion: boolean; wheelRequiresActivation?: boolean;
  /** Rendered-px space (relative to the svg's top-left) that Fit keeps clear, e.g. the floating toolbar. */
  fitInsets?: () => { top?: number; right?: number; bottom?: number; left?: number } }

export interface ExportOutcome {
  ok: boolean;
  method: 'download' | 'writeFile' | 'clipboard' | 'modal' | 'none';
  path?: string;
  reason?: string;
  /** PNG exports that could not be downloaded or copied: the encoded image, for the manual-save dialog. */
  blob?: Blob;
}

// ---- interaction / app ----

export interface InteractionDeps {
  host: Pick<HostPort, 'compose' | 'prompt' | 'toast' | 'answerBlock' | 'capabilities'>;
  store: AnnotationStore;
  proposals: ProposalService;
  bus: AppBus;
  doc: Document;
  surface: SurfaceKind;
  slots: { popoverHost: HTMLElement; inspector: HTMLElement; liveRegion: HTMLElement };
  getSettings(): Settings;
  getEditorState(): { dirty: boolean };
  focusSource(range: SourceRange): void;
  previewSource(source: string | null): void;
  agentToolsAvailable(): boolean;
  /** Annotation inspector open request (annotation marker clicked or Annotate picked). */
  onInspectorOpen?(): void;
  /** Number of live (not deleted) annotations on the current diagram. */
  onAnnotationCountChanged?(count: number): void;
}

export interface InteractionController {
  attach(view: DiagramView, ref: DiagramRef): void;
  detach(): void;
  select(key: string | null): void;
  selected(): string | null;
  destroy(): void;
}

export interface AppDeps {
  /** Pending-open timing (tests). Defaults: storage poll 1500 ms; service asked every 5th poll, only for 45 s after open/focus/visible. */
  pendingOpenTiming?: { pollMs?: number; serviceEvery?: number; serviceWindowMs?: number };
  host: HostPort;
  bus: AppBus;
  renderer: Renderer;
  files: FileBackend;
  store: AnnotationStore;
  settings: SettingsStore;
  proposals: ProposalService;
  createInteraction(deps: InteractionDeps): InteractionController;
  surface: SurfaceKind;
  doc: Document;
}

export interface AppHandle {
  open(file: string): Promise<void>;
  openSource(source: string, title?: string): Promise<void>;
  destroy(): void;
}

// ---- store side (§4.1, §5.3) ----

export type SidecarRead =
  | { status: 'absent' }
  | { status: 'present'; sidecar: SidecarFile; issues: ParseIssue[]; readOnly: boolean; mtime?: number; size?: number }
  | { status: 'error'; reason: string };

export type SidecarWrite =
  | { ok: true; writeSeq: number; verified: boolean }
  | { ok: false; reason: string; retryable: boolean };

export interface StorageIndexEntry {
  diagramId: DiagramId;
  projKey: string;
  diagKey: string;
  file?: string;
  updatedAt: ISODate;
  bytes: number;
  inSidecar: boolean;
}
export interface StorageIndex { version: 1; entries: StorageIndexEntry[] }
export interface ChunkMeta { parts: number; bytes: number; sha256: string; updatedAt: ISODate; seenSeq: number }
export interface ProjectUiState {
  version: 1;
  lastFile?: string;
  views: Record<string, { zoom: number; x: number; y: number }>;
}

export interface ChunkedStorage {
  readDiagram(projKey: string, diagKey: string): Promise<DiagramState | null>;
  writeDiagram(projKey: string, diagKey: string, state: DiagramState): Promise<void>;
  deleteDiagram(projKey: string, diagKey: string): Promise<void>;
  readIndex(): Promise<StorageIndex>;
  writeIndex(index: StorageIndex): Promise<void>;
  readProjectUi(projKey: string): Promise<ProjectUiState>;
  writeProjectUi(projKey: string, ui: ProjectUiState): Promise<void>;
  usage(): Promise<{ keys: number; approxBytes: number }>;
  evict(projKey: string, keep: (entry: StorageIndexEntry) => boolean): Promise<number>;
}

export interface AnnotationStoreDeps {
  files: FileBackend;
  storage: ChunkedStorage;
  settings: SettingsStore;
  bus: AppBus;
  actor: Actor;                     // { kind: 'user' } in the page
  projectKey(): Promise<string | null>;
  now?: () => ISODate;
}
