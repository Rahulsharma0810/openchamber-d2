// HTTP handler for the guest service (DESIGN.md §4.4). Transport-free: takes a plain request, returns a plain
// response, so it is unit-testable without a socket. `main.ts` adapts it to `node:http` on 127.0.0.1.
//
// Every route requires `Authorization: Bearer <OPENCHAMBER_SERVICE_TOKEN>` (compared in constant time); there is
// no CORS; `POST /read-d2` reads one validated `.d2` file inside session/project roots, nothing is written. Status convention: malformed requests are 400/404/
// 405/413 with `{ "error": "..." }`; a well-formed `POST /render` is always 200 with a `ServiceRenderResponse`
// (`ok:false` carries the D2 error, so the page has one parsing path).
//
// Routes:  GET /health -> {ok:true}   GET /version -> ServiceVersion   POST /render -> ServiceRenderResponse
//          POST /instructions/refresh {directory: string|null} -> {ok:true, applied:boolean}
//          POST /pending-open {directories: string[]} -> {pending: record|null}  (reads + deletes a <=60 s old
//          hand-off record in the OS temp dir; the only file it deletes)

import { createHash, timingSafeEqual } from 'node:crypto';
import {
  SERVICE_PAD_MAX,
  SERVICE_SALT_MAX_CHARS,
  SERVICE_SOURCE_MAX_CHARS,
  SERVICE_THEME_ID_MAX,
} from '@shared/constants';
import type { ServiceRenderRequest, ServiceRenderResponse, ServiceVersion } from '@shared/protocol';
import { takePendingOpenTemp } from '@shared/pending-open-file';
import { OutsideProjectError } from './project-root';
import { listD2FilesResolved, readD2FileResolved } from './d2-file';

export interface ServiceHandlerRequest {
  method: string;
  path: string;
  headers: Record<string, string | undefined>;
  body: string;
}
export interface ServiceHandlerResponse { status: number; body: string }

/** What the handler needs from the renderer (implemented by `createWasmRenderer`). */
export interface ServiceRenderer {
  render(req: ServiceRenderRequest): Promise<ServiceRenderResponse>;
  /** D2 core version string, or null when the engine cannot be loaded. */
  d2Version(): Promise<string | null>;
  dispose?(): Promise<void>;
}

export interface ServiceHandlerDeps {
  token: string;
  renderer: ServiceRenderer;
  /** Service identity; `d2` / `d2Found` are filled in from the renderer on each `/version` call. */
  version: { service: string };
  /** Re-apply the agent instructions for `directory` (`null` = everywhere); returns whether the host accepted them. */
  refreshInstructions?: (directory: string | null) => Promise<boolean>;
  /** Override the OS temp dir used for the pending-open hand-off (tests). */
  pendingOpenTmpDir?: string;
}

/** Largest request body accepted (the biggest legal render body is ~0.5 MB of source plus JSON escaping). */
export const MAX_BODY_CHARS = 2_000_000;
const MAX_DIRECTORY_CHARS = 4096;

function json(status: number, value: unknown): ServiceHandlerResponse {
  return { status, body: JSON.stringify(value) };
}

const sha256 = (s: string): Buffer => createHash('sha256').update(s, 'utf8').digest();

/** True when `header` is exactly `Bearer <token>` (scheme case-insensitive). Constant-time on the secret. */
export function bearerMatches(header: string | undefined, token: string): boolean {
  if (typeof header !== 'string' || token.length === 0) return false;
  const m = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header);
  if (!m || m[1] === undefined) return false;
  // Equal-length digests make timingSafeEqual valid for any input length and hide the token length.
  return timingSafeEqual(sha256(m[1]), sha256(token));
}

function isInt(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

/** Validate an untrusted `/render` body. */
export function parseRenderRequest(raw: unknown): { ok: true; req: ServiceRenderRequest } | { ok: false; error: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, error: 'body must be a JSON object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.source !== 'string' || r.source.length < 1) return { ok: false, error: 'source must be a non-empty string' };
  if (r.layout !== 'dagre' && r.layout !== 'elk') return { ok: false, error: 'layout must be "dagre" or "elk"' };
  if (!isInt(r.themeID, 0, SERVICE_THEME_ID_MAX)) return { ok: false, error: `themeID must be an integer 0..${SERVICE_THEME_ID_MAX}` };
  if (typeof r.sketch !== 'boolean') return { ok: false, error: 'sketch must be a boolean' };
  if (!isInt(r.pad, 0, SERVICE_PAD_MAX)) return { ok: false, error: `pad must be an integer 0..${SERVICE_PAD_MAX}` };
  if (typeof r.salt !== 'string' || r.salt.length > SERVICE_SALT_MAX_CHARS || !/^[a-z0-9-]*$/.test(r.salt)) {
    return { ok: false, error: `salt must match [a-z0-9-]{0,${SERVICE_SALT_MAX_CHARS}}` };
  }
  const req: ServiceRenderRequest = { source: r.source, layout: r.layout, themeID: r.themeID, sketch: r.sketch, pad: r.pad, salt: r.salt };
  if (r.themeMode !== undefined) {
    if (r.themeMode !== 'light' && r.themeMode !== 'dark') return { ok: false, error: 'themeMode must be "light" or "dark"' };
    req.themeMode = r.themeMode;
  }
  if (r.darkThemeID !== undefined && r.darkThemeID !== null) {
    if (!isInt(r.darkThemeID, 0, SERVICE_THEME_ID_MAX)) return { ok: false, error: `darkThemeID must be an integer 0..${SERVICE_THEME_ID_MAX} or null` };
    req.darkThemeID = r.darkThemeID;
  } else if (r.darkThemeID === null) {
    req.darkThemeID = null;
  }
  return { ok: true, req };
}

function parseJson(body: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(body) as unknown };
  } catch {
    return { ok: false };
  }
}

export function createServiceHandler(deps: ServiceHandlerDeps): (req: ServiceHandlerRequest) => Promise<ServiceHandlerResponse> {
  return async (req) => {
    const header = req.headers.authorization ?? req.headers.Authorization;
    if (!bearerMatches(header, deps.token)) return json(401, { error: 'unauthorized' });
    if (typeof req.body === 'string' && req.body.length > MAX_BODY_CHARS) return json(413, { error: 'request body too large' });

    const q = req.path.indexOf('?');
    const path = q >= 0 ? req.path.slice(0, q) : req.path;
    const method = req.method.toUpperCase();

    try {
      switch (path) {
        case '/health':
          if (method !== 'GET') return json(405, { error: 'method not allowed' });
          return json(200, { ok: true });

        case '/version': {
          if (method !== 'GET') return json(405, { error: 'method not allowed' });
          const d2 = await deps.renderer.d2Version().catch(() => null);
          const v: ServiceVersion = { service: deps.version.service, d2, d2Found: d2 !== null };
          return json(200, v);
        }

        case '/render': {
          if (method !== 'POST') return json(405, { error: 'method not allowed' });
          const p = parseJson(req.body);
          if (!p.ok) return json(400, { error: 'body is not valid JSON' });
          const v = parseRenderRequest(p.value);
          if (!v.ok) return json(400, { error: v.error });
          if (v.req.source.length > SERVICE_SOURCE_MAX_CHARS) {
            const tooLarge: ServiceRenderResponse = {
              ok: false,
              code: 'TOO_LARGE',
              message: `source is larger than ${SERVICE_SOURCE_MAX_CHARS} characters`,
              diagnostics: [],
            };
            return json(200, tooLarge);
          }
          return json(200, await deps.renderer.render(v.req));
        }

        case '/read-d2': {
          if (method !== 'POST') return json(405, { error: 'method not allowed' });
          const p = parseJson(req.body);
          if (!p.ok) return json(400, { error: 'body is not valid JSON' });
          const b = p.value;
          if (typeof b !== 'object' || b === null || Array.isArray(b)) return json(400, { error: 'body must be an object' });
          const file = (b as { file?: unknown }).file;
          if (typeof file !== 'string' || file.length === 0 || file.length > 1024) return json(400, { error: 'file must be a non-empty string (<=1024)' });
          const directory = (b as { directory?: unknown }).directory;
          if (directory !== undefined && directory !== null && (typeof directory !== 'string' || directory.length > 4096)) return json(400, { error: 'directory must be a string or null' });
          const projectDirectory = (b as { projectDirectory?: unknown }).projectDirectory;
          if (projectDirectory !== undefined && projectDirectory !== null && (typeof projectDirectory !== 'string' || projectDirectory.length > 4096)) return json(400, { error: 'projectDirectory must be a string or null' });
          let result: Awaited<ReturnType<typeof readD2FileResolved>>;
          try {
            result = await readD2FileResolved(file, {
              directory: typeof directory === 'string' ? directory : null,
              projectDirectory: typeof projectDirectory === 'string' ? projectDirectory : null,
            });
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            if (msg.startsWith('invalid path') || msg.startsWith('file is ')) return json(400, { error: msg });
            throw e;
          }
          if (result === null) return json(404, { error: `file not found: ${file}` });
          return json(200, { content: result.content });
        }

        case '/list-d2': {
          if (method !== 'POST') return json(405, { error: 'method not allowed' });
          const p = parseJson(req.body);
          if (!p.ok) return json(400, { error: 'body is not valid JSON' });
          const b = (p.value ?? {}) as { directory?: unknown; projectDirectory?: unknown; maxDepth?: unknown; maxFiles?: unknown };
          if (typeof b !== 'object' || b === null || Array.isArray(b)) return json(400, { error: 'body must be an object' });
          if (b.directory !== undefined && b.directory !== null && typeof b.directory !== 'string') return json(400, { error: 'directory must be a string or null' });
          if (b.projectDirectory !== undefined && b.projectDirectory !== null && typeof b.projectDirectory !== 'string') return json(400, { error: 'projectDirectory must be a string or null' });
          const result = await listD2FilesResolved({
            directory: typeof b.directory === 'string' ? b.directory : null,
            projectDirectory: typeof b.projectDirectory === 'string' ? b.projectDirectory : null,
            maxDepth: typeof b.maxDepth === 'number' ? b.maxDepth : undefined,
            maxFiles: typeof b.maxFiles === 'number' ? b.maxFiles : undefined,
          });
          return json(200, result);
        }

        case '/pending-open': {
          // Read + delete the d2_open hand-off record the OpenCode plugin left in the OS temp dir (never in the project).
          if (method !== 'POST') return json(405, { error: 'method not allowed' });
          const p = parseJson(req.body);
          if (!p.ok) return json(400, { error: 'body is not valid JSON' });
          const b = p.value;
          if (typeof b !== 'object' || b === null || Array.isArray(b)) return json(400, { error: 'body must be an object' });
          const dirs = (b as { directories?: unknown }).directories;
          if (!Array.isArray(dirs) || dirs.length > 4 || !dirs.every((d) => typeof d === 'string' && d.length > 0 && d.length <= MAX_DIRECTORY_CHARS)) {
            return json(400, { error: 'directories must be an array (<= 4) of non-empty strings' });
          }
          const record = await takePendingOpenTemp(dirs as string[], deps.pendingOpenTmpDir !== undefined ? { tmpdir: deps.pendingOpenTmpDir } : {});
          return json(200, { pending: record });
        }

        case '/instructions/refresh': {
          if (method !== 'POST') return json(405, { error: 'method not allowed' });
          const p = parseJson(req.body);
          if (!p.ok) return json(400, { error: 'body is not valid JSON' });
          const b = p.value;
          if (typeof b !== 'object' || b === null || Array.isArray(b) || !('directory' in b)) {
            return json(400, { error: 'body must be {"directory": string | null}' });
          }
          const dir = (b as { directory: unknown }).directory;
          if (dir !== null && (typeof dir !== 'string' || dir.length > MAX_DIRECTORY_CHARS)) {
            return json(400, { error: 'directory must be a string (<= 4096 chars) or null' });
          }
          try {
            const applied = deps.refreshInstructions ? await deps.refreshInstructions(dir as string | null) : false;
            return json(200, { ok: true, applied });
          } catch (e) {
            if (e instanceof OutsideProjectError) return json(400, { error: e.message });
            throw e;
          }
        }

        default:
          return json(404, { error: 'not found' });
      }
    } catch {
      // No stack, no internals: the caller is the host, and the log (stderr) is the place for details.
      return json(500, { error: 'internal error' });
    }
  };
}
