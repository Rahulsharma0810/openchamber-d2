// Project file backend (DESIGN.md §3.2, §7.2, §10 Task D).
//
// Every path is validated with `validateProjectPath` BEFORE it reaches the host: project-relative POSIX,
// no `..`, no absolute, no NUL/backslash, no forbidden segments, and only `<name>.d2` or
// `<name>.d2.annotations.json`. The host re-checks and compares canonical paths (a symlink out of the
// project is `BAD_PATH`, sdk DOCUMENTATION.md "readFile / writeFile ..."), so runtime containment is the
// host's job; this layer guarantees nothing but validated names is ever sent.
//
// Writes go through the host's atomic `writeFile`, then are re-read and compared (DESIGN.md §5.4 rule 7).

import type { FileBackend, HostPort, Unsub } from '@shared/contracts';
import {
  FORBIDDEN_PATH_SEGMENTS,
  HOST_WRITE_MAX_CHARS,
  LISTDIR_MAX_ENTRIES,
  MAX_SOURCE_CHARS,
  PICKER_MAX_DEPTH,
  PICKER_MAX_FILES,
  POLL_MS_DEFAULT,
  POLL_MS_MAX,
  POLL_MS_MIN,
  SIDECAR_MAX_BYTES,
} from '@shared/constants';
import { utf8ByteLength } from '@shared/hash';
import { validateProjectPath } from '@shared/paths';
import { errorCode, errorMessage } from './host-adapter';

export type FileErrorCode =
  | 'BAD_PATH'
  | 'NOT_FOUND'
  | 'FILE_TOO_LARGE'
  | 'DENIED'
  | 'NOT_GRANTED'
  | 'UNSUPPORTED'
  | 'NO_DIRECTORY'
  | 'VERIFY_FAILED'
  | 'IO';

/** Readable file error. `code` is a SDK `HostRequestErrorCode` or one of this module's own codes. */
export class FileBackendError extends Error {
  readonly code: FileErrorCode;
  constructor(code: FileErrorCode, message: string) {
    super(message);
    this.name = 'FileBackendError';
    this.code = code;
  }
}

const KNOWN_CODES: readonly string[] = ['BAD_PATH', 'NOT_FOUND', 'FILE_TOO_LARGE', 'DENIED', 'NOT_GRANTED', 'UNSUPPORTED', 'NO_DIRECTORY'];

/** Map any thrown host error to a `FileBackendError` with a readable message. */
export function toFileError(err: unknown, what: string): FileBackendError {
  if (err instanceof FileBackendError) return err;
  const code = errorCode(err);
  if (code !== undefined && KNOWN_CODES.includes(code)) {
    const c = code as FileErrorCode;
    const hint: Record<string, string> = {
      BAD_PATH: 'the host rejected the path',
      NOT_FOUND: 'file not found',
      FILE_TOO_LARGE: 'file too large',
      DENIED: 'access denied',
      NOT_GRANTED: 'the "files" permission is not granted',
      UNSUPPORTED: 'not supported by this host',
      NO_DIRECTORY: 'no project is open',
    };
    return new FileBackendError(c, `${what}: ${hint[code] ?? code}`);
  }
  return new FileBackendError('IO', `${what}: ${errorMessage(err)}`);
}

export interface FileBackendOptions {
  /** Poll period for `watch`, read on every tick. Clamped to POLL_MS_MIN..POLL_MS_MAX. Default POLL_MS_DEFAULT. */
  pollMs?: () => number;
  /** Initial project directory (otherwise learned from `onReady` / `onDirectory`). */
  directory?: string | null;
  /** Verify writes by re-reading. Default true. */
  verifyWrites?: boolean;
}

function checked(path: string, ext?: '.d2' | '.d2.annotations.json'): string {
  const c = validateProjectPath(path, ext ? { ext } : undefined);
  if (!c.ok || c.path === undefined) throw new FileBackendError('BAD_PATH', `invalid path "${String(path).slice(0, 120)}": ${c.reason ?? 'rejected'}`);
  return c.path;
}

function isSidecarPath(p: string): boolean {
  return p.endsWith('.d2.annotations.json');
}

/**
 * Directory names excluded from the project file list by default: hidden dot-directories (`.scratch`,
 * `.git`, `.opencode`, …) and `node_modules`. Applied per path segment, never to file names.
 */
function isExcludedDirName(name: string): boolean {
  return name === 'node_modules' || (name.length > 0 && name.startsWith('.'));
}

function clampPoll(n: number | undefined): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : POLL_MS_DEFAULT;
  return Math.min(POLL_MS_MAX, Math.max(POLL_MS_MIN, v));
}

export function createFileBackend(host: HostPort, opts: FileBackendOptions = {}): FileBackend {
  let projectDir: string | null = opts.directory ?? null;
  const verify = opts.verifyWrites !== false;
  host.onReady((ctx) => {
    projectDir = ctx.directory;
  });
  host.onDirectory((d) => {
    projectDir = d;
  });

  async function readChecked(path: string): Promise<string> {
    const p = checked(path);
    const maxChars = isSidecarPath(p) ? SIDECAR_MAX_BYTES : MAX_SOURCE_CHARS;
    // `stat` first so an oversized file is refused with a readable error instead of being pulled across (§3.2).
    try {
      const st = await host.stat(p);
      if (st.kind === 'missing') throw new FileBackendError('NOT_FOUND', `read ${p}: file not found`);
      if (st.kind === 'directory') throw new FileBackendError('BAD_PATH', `read ${p}: is a directory`);
      // bytes: a sidecar is capped in bytes, a .d2 file in characters (at most 4 bytes each).
      if (typeof st.size === 'number' && st.size > (isSidecarPath(p) ? SIDECAR_MAX_BYTES : MAX_SOURCE_CHARS * 4)) {
        throw new FileBackendError('FILE_TOO_LARGE', `read ${p}: file is ${st.size} bytes`);
      }
    } catch (e) {
      if (e instanceof FileBackendError) throw e;
      const fe = toFileError(e, `stat ${p}`);
      // A host without `stat` support still allows reading; everything else is surfaced.
      if (fe.code !== 'UNSUPPORTED') throw fe;
    }
    let content: string;
    try {
      content = (await host.readFile(p)).content;
    } catch (e) {
      throw toFileError(e, `read ${p}`);
    }
    const tooBig = isSidecarPath(p) ? utf8ByteLength(content) > SIDECAR_MAX_BYTES : content.length > MAX_SOURCE_CHARS;
    if (tooBig) throw new FileBackendError('FILE_TOO_LARGE', `read ${p}: larger than ${maxChars} ${isSidecarPath(p) ? 'bytes' : 'characters'}`);
    return content;
  }

  async function writeChecked(path: string, content: string): Promise<void> {
    const p = checked(path);
    if (typeof content !== 'string') throw new FileBackendError('IO', `write ${p}: content must be a string`);
    if (content.length > HOST_WRITE_MAX_CHARS) throw new FileBackendError('FILE_TOO_LARGE', `write ${p}: more than ${HOST_WRITE_MAX_CHARS} characters`);
    if (!isSidecarPath(p) && content.length > MAX_SOURCE_CHARS) throw new FileBackendError('FILE_TOO_LARGE', `write ${p}: more than ${MAX_SOURCE_CHARS} characters`);
    if (isSidecarPath(p) && utf8ByteLength(content) > SIDECAR_MAX_BYTES) throw new FileBackendError('FILE_TOO_LARGE', `write ${p}: sidecar larger than ${SIDECAR_MAX_BYTES} bytes`);
    try {
      await host.writeFile(p, content);
    } catch (e) {
      throw toFileError(e, `write ${p}`);
    }
    if (!verify) return;
    let back: string;
    try {
      back = (await host.readFile(p)).content;
    } catch (e) {
      throw new FileBackendError('VERIFY_FAILED', `write ${p}: could not re-read to verify (${toFileError(e, 'read').message})`);
    }
    if (back !== content) throw new FileBackendError('VERIFY_FAILED', `write ${p}: file on disk differs from what was written (another writer?)`);
  }

  async function listDirRoot(path: string): Promise<{ entries: Array<{ name: string; kind: 'file' | 'directory' | 'other' }> }> {
    // UNCONFIRMED (§11): the root spelling. The client refuses an empty path; "." is tried first, "./" second.
    if (path !== '') return host.listDir(path);
    try {
      return await host.listDir('.');
    } catch (e) {
      if (errorCode(e) !== 'BAD_PATH') throw e;
      return host.listDir('./');
    }
  }

  // ---- watch: one shared poll loop, per-path stat signature ----
  const watched = new Map<string, { sig: string | null; listeners: Set<(p: string) => void> }>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;

  async function sigOf(p: string): Promise<string> {
    try {
      const st = await host.stat(p);
      return `${st.kind}:${st.mtime ?? ''}:${st.size ?? ''}`;
    } catch {
      return 'error';
    }
  }

  async function tick(): Promise<void> {
    if (running) return;
    running = true;
    try {
      for (const [p, w] of [...watched]) {
        const s = await sigOf(p);
        // `error` (transient host failure) never fires a change; the next successful poll compares against the last good one.
        if (s === 'error') continue;
        if (w.sig === null) {
          w.sig = s;            // baseline
          continue;
        }
        if (s !== w.sig) {
          w.sig = s;
          for (const fn of [...w.listeners]) {
            try {
              fn(p);
            } catch {
              /* a throwing listener must not stop the others */
            }
          }
        }
      }
    } finally {
      running = false;
    }
  }

  function schedule(): void {
    if (timer !== null || watched.size === 0) return;
    timer = setTimeout(async () => {
      timer = null;
      await tick();
      schedule();
    }, clampPoll(opts.pollMs?.()));
  }

  const backend: FileBackend = {
    get projectDir() {
      return projectDir;
    },

    async listD2Files(o) {
      const maxDepth = Math.max(0, Math.min(o?.maxDepth ?? PICKER_MAX_DEPTH, PICKER_MAX_DEPTH));
      const maxFiles = Math.max(1, Math.min(o?.maxFiles ?? PICKER_MAX_FILES, PICKER_MAX_FILES));
      const files: string[] = [];
      let truncated = false;
      const queue: Array<{ dir: string; depth: number }> = [{ dir: '', depth: 0 }];
      while (queue.length > 0 && !truncated) {
        const { dir, depth } = queue.shift() as { dir: string; depth: number };
        let entries: Array<{ name: string; kind: 'file' | 'directory' | 'other' }>;
        try {
          entries = (await listDirRoot(dir)).entries;
        } catch (e) {
          // The root failing is an error the UI must show; a nested directory failing is skipped.
          if (dir === '') throw toFileError(e, 'list project files');
          continue;
        }
        if (entries.length >= LISTDIR_MAX_ENTRIES) truncated = true;
        entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        for (const e of entries) {
          if (FORBIDDEN_PATH_SEGMENTS.includes(e.name)) continue;
          // Project file list: never descend into dot-directories (e.g. `.scratch`, `.git`-like hidden
          // folders) or `node_modules`; hidden files inside visible directories are unaffected.
          if (e.kind === 'directory' && isExcludedDirName(e.name)) continue;
          const rel = dir === '' ? e.name : `${dir}/${e.name}`;
          if (e.kind === 'directory') {
            if (depth < maxDepth) queue.push({ dir: rel, depth: depth + 1 });
            else truncated = true;
          } else if (e.kind === 'file' && validateProjectPath(rel, { ext: '.d2' }).ok) {
            if (files.length >= maxFiles) {
              truncated = true;
              break;
            }
            files.push(rel);
          }
        }
      }
      files.sort();
      return { files, truncated };
    },

    readText: readChecked,
    writeText: writeChecked,

    async stat(path) {
      const p = checked(path);
      try {
        const st = await host.stat(p);
        const out: { kind: string; size?: number; mtime?: number } = { kind: st.kind };
        if (st.size !== undefined) out.size = st.size;
        if (st.mtime !== undefined) out.mtime = st.mtime;
        return out;
      } catch (e) {
        throw toFileError(e, `stat ${p}`);
      }
    },

    watch(paths, onChange): Unsub {
      const mine: string[] = [];
      for (const raw of paths) {
        const c = validateProjectPath(raw);
        if (!c.ok || c.path === undefined) continue;     // invalid names are ignored, never forwarded to the host
        let w = watched.get(c.path);
        if (!w) {
          w = { sig: null, listeners: new Set() };
          watched.set(c.path, w);
        }
        w.listeners.add(onChange);
        mine.push(c.path);
      }
      // Baseline immediately so a change right after `watch()` is not swallowed by the first poll.
      void (async () => {
        for (const p of mine) {
          const w = watched.get(p);
          if (w && w.sig === null) {
            const s = await sigOf(p);
            if (s !== 'error' && w.sig === null) w.sig = s;
          }
        }
      })();
      schedule();
      return () => {
        for (const p of mine) {
          const w = watched.get(p);
          if (!w) continue;
          w.listeners.delete(onChange);
          if (w.listeners.size === 0) watched.delete(p);
        }
        if (watched.size === 0 && timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
      };
    },
  };
  return backend;
}
