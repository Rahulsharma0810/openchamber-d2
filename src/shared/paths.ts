// DESIGN.md §7.2 path validation. Pure; no Node `path`.

import type { DiagramId } from './types';
import {
  D2_EXT,
  FORBIDDEN_PATH_SEGMENTS,
  MAX_PATH_CHARS,
  SIDECAR_EXT,
  SIDECAR_SUFFIX,
} from './constants';

export interface PathCheck { ok: boolean; path?: string; reason?: string }

function bad(reason: string): PathCheck {
  return { ok: false, reason };
}

/** Strip leading `./` prefixes (§7.2: "`./` prefixes are normalised away"). */
function stripDotSlash(p: string): string {
  let q = p;
  while (q.startsWith('./')) q = q.slice(2);
  return q;
}

export function validateProjectPath(p: string, opts?: { ext?: '.d2' | '.d2.annotations.json' }): PathCheck {
  if (typeof p !== 'string') return bad('path must be a string');
  if (p.length === 0) return bad('path is empty');
  if (p.length > MAX_PATH_CHARS) return bad(`path is longer than ${MAX_PATH_CHARS} chars`);
  if (p.indexOf('\u0000') >= 0) return bad('path contains NUL');
  if (p.indexOf('\\') >= 0) return bad('path contains a backslash');

  const q = stripDotSlash(p);
  if (q.length === 0 || q === '.') return bad('path is empty');
  if (q.startsWith('/')) return bad('absolute paths are not allowed');
  if (q.startsWith('~')) return bad('paths starting with ~ are not allowed');
  if (/^[A-Za-z]:/.test(q)) return bad('drive letters are not allowed');

  const segments = q.split('/');
  for (const seg of segments) {
    if (seg === '') return bad('empty path segment');
    if (seg === '..') return bad('".." segments are not allowed');
    // UNCONFIRMED: §7.2 only names `..` and empty segments; a bare "." in the middle is also rejected (ambiguous, never needed).
    if (seg === '.') return bad('"." segments are not allowed');
    // Case-insensitive file systems (APFS default, NTFS) and Windows (trailing dots/spaces ignored) alias these names.
    const folded = seg.toLowerCase().replace(/[. ]+$/, '');
    if (folded === '' || folded === '..') return bad(`segment "${seg}" is not allowed`);
    if (FORBIDDEN_PATH_SEGMENTS.indexOf(folded) >= 0) return bad(`segment "${seg}" is not allowed`);
  }

  const last = segments[segments.length - 1] ?? '';
  const isSidecar = last.endsWith(SIDECAR_EXT) && last.length > SIDECAR_EXT.length;
  const isD2 = last.endsWith(D2_EXT) && last.length > D2_EXT.length;
  const want = opts?.ext;
  if (want === '.d2') {
    if (!isD2) return bad('expected a ".d2" file');
  } else if (want === '.d2.annotations.json') {
    if (!isSidecar) return bad('expected a "<name>.d2.annotations.json" file');
  } else if (!isD2 && !isSidecar) {
    return bad('expected a ".d2" file or a "<name>.d2.annotations.json" file');
  }
  return { ok: true, path: q };
}

/** The only builder of sidecar paths (§5.3). Callers validate the result with `validateProjectPath`. */
export function toSidecarPath(d2Path: string): string {
  return stripDotSlash(d2Path) + SIDECAR_SUFFIX;
}

/** Inverse of `toSidecarPath`; null for any other name (§5.3). */
export function fromSidecarPath(sidecarPath: string): string | null {
  const c = validateProjectPath(sidecarPath, { ext: SIDECAR_EXT });
  if (!c.ok || c.path === undefined) return null;
  const d2 = c.path.slice(0, c.path.length - SIDECAR_SUFFIX.length);
  return validateProjectPath(d2, { ext: D2_EXT }).ok ? d2 : null;
}

/** `file:<project-relative path>` (§5.1). */
export function diagramIdForFile(path: string): DiagramId {
  return 'file:' + stripDotSlash(path);
}

/** Directory part of a project-relative path; '' for a top-level file. */
export function dirname(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}
