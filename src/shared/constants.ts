// Every numeric/string limit named by docs/DESIGN.md, in one place (Task A).
// Each constant cites the section it comes from. Values are taken only from DESIGN.md.

import type { HighlightStyle, NamedColor, StatusTag } from './types';

const KIB = 1024;
const MIB = 1024 * 1024;

// ---- Text limits for host calls (§4.2, §5.1, §6.1) ----
/** Host `compose`/`prompt`/label text limit (§4.2: "host limit 16000"). */
export const MAX_LABEL_CHARS = 16000;
/** Alias with a clearer name for the same 16 000-char host limit (§4.2, §6.1). */
export const HOST_TEXT_MAX_CHARS = 16000;
/** Max chars of a produced ask prompt (§4.2, §6.1: 15 000, margin under 16 000). */
export const ASK_MAX_CHARS = 15000;

// ---- Source and file limits (§4.4, §5.1, §7.1, §7.2) ----
/** D2 source cap for rendering and editing (§5.1, §8.5). */
export const MAX_SOURCE_CHARS = 500_000;
/** Host `writeFile` hard limit in chars (§5.1, CONFIRMED). */
export const HOST_WRITE_MAX_CHARS = 2_000_000;
/** Service request `source` upper bound, chars (§4.4 `ServiceRenderRequest`: 1..512000). */
export const SERVICE_SOURCE_MAX_CHARS = 512_000;
/** Service `themeID` upper bound (§4.4: 0..999). */
export const SERVICE_THEME_ID_MAX = 999;
/** Service `pad` upper bound (§4.4: 0..500). */
export const SERVICE_PAD_MAX = 500;
/** Service `salt` max length, pattern `[a-z0-9-]{0,40}` (§4.4). */
export const SERVICE_SALT_MAX_CHARS = 40;
/** Service `d2` execution timeout (§4.4: 15 s). */
export const SERVICE_RENDER_TIMEOUT_MS = 15_000;
/** Host's service readiness timeout (§4.4: 15 s, CONFIRMED). */
export const SERVICE_READY_TIMEOUT_MS = 15_000;
/** Agent instruction text cap, chars (§4.4: `setInstructions` ≤ 4096). */
export const INSTRUCTIONS_MAX = 4096;
/** Max project-relative path length (§7.2: 1024 chars). */
export const MAX_PATH_CHARS = 1024;
/** Max `target.path` length accepted from agents (§4.5: 512 chars). */
export const MAX_TARGET_PATH_CHARS = 512;
/** Path segments never accepted or listed (§7.2). */
export const FORBIDDEN_PATH_SEGMENTS: readonly string[] = ['.git', '.openchamber', '.opencode', 'node_modules'];
/** Diagram file extension (§7.2, case-sensitive). */
export const D2_EXT = '.d2';
/** Sidecar suffix appended to the diagram path (§5.3). */
export const SIDECAR_SUFFIX = '.annotations.json';
/** Full sidecar extension (§7.2). */
export const SIDECAR_EXT = '.d2.annotations.json';
/** Sidecar `format` value (§5.1). */
export const SIDECAR_FORMAT = 'openchamber-d2.annotations';
/** Sidecar `version` this build understands (§5.1, §5.4 rule 8). */
export const SIDECAR_VERSION = 1;
/** Sidecar max size, bytes (§5.1, §10.2.1: 1 MiB). */
export const SIDECAR_MAX_BYTES = 1 * MIB;
/** `host.listDir` entry cap per directory (§7.2, CONFIRMED). */
export const LISTDIR_MAX_ENTRIES = 2000;
/** File picker walk depth (§7.2). */
export const PICKER_MAX_DEPTH = 8;
/** File picker file cap (§7.2). */
export const PICKER_MAX_FILES = 5000;

// ---- Render and edit timing (§1, §7.4, §8.5, §10.1 Task B) ----
/** Editor debounce before live re-render while typing (optimize-render #4: ~500 ms). */
export const EDIT_DEBOUNCE_MS = 500;
/** Live re-render is paused above this source size; show a manual Render button (optimize-render #4). */
export const LIVE_RENDER_MAX_SOURCE_CHARS = 50_000;
/** Live re-render is paused above this (estimated) node count; show a manual Render button (optimize-render #4). */
export const LIVE_RENDER_MAX_NODES = 500;
/** Render worker timeout before dispose and recreate (§7.4, Task B: 20 s). */
export const RENDER_WORKER_TIMEOUT_MS = 20_000;

// ---- SVG sanitiser limits (§7.1 "Size") ----
/** Input at most 8 MB. UNCONFIRMED: read as 8 MiB. */
export const SANITIZE_MAX_BYTES = 8 * MIB;
/** At most 20 000 elements (§7.1). */
export const SANITIZE_MAX_ELEMENTS = 20_000;
/** Depth at most 64 (§7.1). */
export const SANITIZE_MAX_DEPTH = 64;

// ---- host.storage limits (§4.1, CONFIRMED) ----
/** Max UTF-8 bytes per stored value (§4.1: 64 KiB). */
export const STORAGE_VALUE_MAX_BYTES = 64 * KIB;
/** Chunk byte budget per key (§4.1, task brief: 64 KiB). */
export const CHUNK_BYTES = 64 * KIB;
/** Max chars per chunk part (§4.1: 15 000, worst case 4 bytes/char = 60 000 B). */
export const CHUNK_PART_MAX_CHARS = 15_000;
/** Namespace size limit (§4.1: 2 MiB). */
export const STORAGE_NAMESPACE_MAX_BYTES = 2 * MIB;
/** Namespace key-count limit (§4.1: 2000). */
export const STORAGE_MAX_KEYS = 2000;
/** Key length bounds (§4.1: 1-128 chars). */
export const STORAGE_KEY_MIN_CHARS = 1;
export const STORAGE_KEY_MAX_CHARS = 128;
/** Soft budget before eviction (§4.1: 1.5 MiB). */
export const STORAGE_SOFT_CAP_BYTES = 1.5 * MIB;
/** Index entry cap (§4.1, §10.2.1: 200). */
export const INDEX_MAX_ENTRIES = 200;
/** Per-project view entries cap (§4.1, §10.2.1: 40). */
export const PROJECT_UI_MAX_VIEWS = 40;
/** `projKey` = first 12 hex chars of SHA-256 (§4.1). */
export const PROJ_KEY_HEX_CHARS = 12;
/** `diagKey` = first 16 hex chars of SHA-256 (§4.1). */
export const DIAG_KEY_HEX_CHARS = 16;
/** Storage key names (§4.1). */
export const STORAGE_KEY_SETTINGS = 'd2.v1.settings';
export const STORAGE_KEY_INDEX = 'd2.v1.index';
export const STORAGE_KEY_PROJECT_PREFIX = 'd2.v1.p.';

// ---- Annotation model limits (§5.1) ----
/** Annotations per diagram (§5.1: 500). */
export const MAX_ANNOTATIONS = 500;
/** Thread messages per annotation (§5.1: 200). */
export const MAX_THREAD_MESSAGES = 200;
/** Live highlights per diagram (§5.1: 100). */
export const MAX_LIVE_HIGHLIGHTS = 100;
/** Proposals per diagram in total (§5.1: 100). */
export const MAX_PROPOSALS = 100;
/** Decided proposals kept after pruning (§5.1: newest 50). */
export const MAX_DECIDED_PROPOSALS = 50;
/** Actor display name (§5.1: 80). */
export const MAX_ACTOR_NAME_CHARS = 80;
/** Actor session id. UNCONFIRMED: design names no limit; defensive cap. */
export const MAX_SESSION_ID_CHARS = 200;
/** Target label snapshot (§5.1: 200). */
export const MAX_TARGET_LABEL_CHARS = 200;
/** Thread message text (§5.1: 4000). */
export const MAX_THREAD_TEXT_CHARS = 4000;
/** Annotation note (§5.1: 2000). */
export const MAX_NOTE_CHARS = 2000;
/** Highlight message (§4.5, §5.1: 500). */
export const MAX_HIGHLIGHT_MESSAGE_CHARS = 500;
/** Highlight targets per call/entity (§4.5, §5.1: 1..20). */
export const MAX_HIGHLIGHT_TARGETS = 20;
/** Highlight default TTL, seconds (§4.5: 3600). */
export const HIGHLIGHT_TTL_DEFAULT_S = 3600;
/** Highlight max TTL, seconds (§4.5: 86400). */
export const HIGHLIGHT_TTL_MAX_S = 86_400;
/** Proposal title (§4.5: 120). */
export const MAX_PROPOSAL_TITLE_CHARS = 120;
/** Proposal rationale (§4.5: 2000). */
export const MAX_PROPOSAL_RATIONALE_CHARS = 2000;
/** Proposal diff (§5.1: 200 000). */
export const MAX_PROPOSAL_DIFF_CHARS = 200_000;
/** Proposal rejection reason (§5.1: 500). */
export const MAX_PROPOSAL_REASON_CHARS = 500;
/** Hash string length cap. UNCONFIRMED: defensive; "sha256:" + 64 hex = 71. */
export const MAX_HASH_CHARS = 100;
/** Accepted named colours (§5.1). */
export const NAMED_COLORS: readonly NamedColor[] = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'gray'];
/** Hex colour pattern (§5.1). */
export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
/** Accepted status tags (§5.1). */
export const STATUS_TAGS: readonly StatusTag[] = ['todo', 'in-progress', 'blocked', 'question', 'needs-review', 'done', 'wontfix'];
/** Accepted highlight styles (§5.1). */
export const HIGHLIGHT_STYLES: readonly HighlightStyle[] = ['focus', 'info', 'success', 'warning', 'error'];

// ---- Merge and prune (§5.4) ----
/** Tombstones older than 30 days are purged on write (§5.4 rule 3). */
export const TOMBSTONE_TTL_DAYS = 30;
/** Highlights older than 7 days are pruned (§5.4 rule 5). */
export const HIGHLIGHT_MAX_AGE_DAYS = 7;
/** Highlights dismissed more than 1 day ago are pruned (§5.4 rule 5). */
export const HIGHLIGHT_DISMISSED_GRACE_DAYS = 1;
/** Concurrent-writer retries before giving up (§5.4 rule 7: up to 3). */
export const WRITE_RETRY_MAX = 3;
/** Milliseconds per day (helper for the three TTLs above). */
export const MS_PER_DAY = 86_400_000;

// ---- Prompt construction (§6.1) ----
/** Nonce length in hex chars (§6.1 rule 1: 16). */
export const NONCE_HEX_CHARS = 16;
/** Label truncation inside prompts (§6.1 rule 4: 200). */
export const ASK_LABEL_MAX_CHARS = 200;
/** Neighbour keys per direction (§6.1: at most 10). */
export const ASK_NEIGHBOURS_MAX = 10;
/** Recent thread messages in an ask prompt (§6.1: at most last 5). */
export const ASK_THREAD_MAX = 5;
/** Source excerpt limits (§6.1 rule 3: 60 lines, 6000 chars, 300 chars/line). */
export const EXCERPT_MAX_LINES = 60;
export const EXCERPT_MAX_CHARS = 6000;
export const EXCERPT_LINE_MAX_CHARS = 300;
/** Context lines around a located key (§6.1 fallback: +2 lines). */
export const EXCERPT_CONTEXT_LINES = 2;
/** Lines used when a key cannot be located (§6.1: first 40 lines). */
export const EXCERPT_UNKNOWN_LINES = 40;
/** File hash chars shown in prompts (§6.1 rule 5: 12). */
export const ASK_HASH_CHARS = 12;

// ---- Agent tool views (§10.2.1) ----
/** Thread messages included per annotation view (§10.2.1: last 20). */
export const VIEW_THREAD_LAST = 20;
/** Proposal diff cut in views (§10.2.1: 20 000 chars). */
export const VIEW_DIFF_MAX_CHARS = 20_000;

// ---- Polling (§10.1 Task D, §10.2 Settings) ----
export const POLL_MS_DEFAULT = 2000;
export const POLL_MS_MIN = 1000;
export const POLL_MS_MAX = 10_000;

// ---- Diff (§10.1 diff.ts) ----
/** Default unified-diff context lines. UNCONFIRMED: design names no number; 3 is the unified-diff convention. */
export const DIFF_DEFAULT_CONTEXT = 3;
