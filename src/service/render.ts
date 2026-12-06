// Node-side D2 WASM renderer for the F1 tier (DESIGN.md §1, §4.4).
//
// Used only when the in-page WASM engine cannot start (sandbox / CSP, §11 U6). It runs the same
// `@terrastruct/d2` WASM engine as the page, in a Node worker thread: no `d2` CLI, no `exec`, no network.
//
// The engine package is NOT bundled into `service/main.js`: its Node build reads `worker.js` and `d2.wasm`
// from its own install directory, which a bundle would break, and the shipped tree may not contain `.wasm`
// files (scripts/build.mjs). It is loaded at runtime with a non-literal dynamic `import()`, so it resolves
// from `node_modules` next to the extension (a folder install after `npm install`). If it cannot be
// loaded, `render` answers `{ok:false, code:'D2_NOT_FOUND'}` with a readable message and the page shows it;
// the in-page engine stays the primary path.

import { SERVICE_RENDER_TIMEOUT_MS, SERVICE_SOURCE_MAX_CHARS } from '@shared/constants';
import type { Diagnostic } from '@shared/contracts';
import type { ServiceRenderRequest, ServiceRenderResponse } from '@shared/protocol';
import type { ServiceRenderer } from './http';

/** The slice of the `@terrastruct/d2` `D2` class that this module uses. */
export interface D2Instance {
  renderSVG(source: string, options?: Record<string, unknown>): Promise<string>;
  validate(source: string, options?: Record<string, unknown>): Promise<{
    valid?: boolean;
    diagnostics?: Array<{ severity?: string; code?: string; file?: string; line?: number; column?: number; end_line?: number; end_column?: number; message?: string }>;
  }>;
  version(): Promise<string>;
  dispose(): Promise<void>;
}
export type D2Constructor = new () => D2Instance;

export interface WasmRendererOptions {
  /** Loads the `D2` class. Injectable for tests. Default: dynamic import of the engine package. */
  loadD2?: () => Promise<D2Constructor>;
  /** Per-render timeout. Default SERVICE_RENDER_TIMEOUT_MS. */
  timeoutMs?: number;
}

class Timeout extends Error {
  constructor() {
    super('D2 render timed out');
    this.name = 'Timeout';
  }
}

const ENGINE_PACKAGE = ['@terrastruct', 'd2'].join('/');

async function defaultLoadD2(): Promise<D2Constructor> {
  // Non-literal specifier: esbuild leaves it alone, Node resolves it from the service's own location.
  const mod = (await import(/* @vite-ignore */ ENGINE_PACKAGE)) as { D2?: D2Constructor; default?: { D2?: D2Constructor } };
  const D2 = mod.D2 ?? mod.default?.D2;
  if (typeof D2 !== 'function') throw new Error('the D2 engine module has no D2 class');
  return D2;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Timeout()), ms);
  });
  // The loser must never become an unhandled rejection (dispose rejects pending calls).
  p.catch(() => undefined);
  return Promise.race([p, t]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** `index:LINE:COL: message` -> diagnostic (1-based). */
function diagFromErrmsg(errmsg: string, range?: string): Diagnostic {
  const m = /^[^:\n]*:(\d+):(\d+):\s*([\s\S]*)$/.exec(errmsg);
  const d: Diagnostic = { severity: 'error', message: (m?.[3] ?? errmsg).trim() };
  if (m?.[1] !== undefined && m[2] !== undefined) {
    d.line = Number(m[1]);
    d.column = Number(m[2]);
  }
  // range is "<file>,<l0>:<c0>:<o0>-<l1>:<c1>:<o1>" with 0-based lines; only the end LINE is trusted (columns are bytes).
  const r = range === undefined ? null : /-(\d+):\d+:\d+$/.exec(range);
  if (r?.[1] !== undefined) d.endLine = Number(r[1]) + 1;
  return d;
}

/** D2 rejects with an Error whose message is JSON `[{range, errmsg}]`; null when it is not that shape. */
export function diagnosticsFromError(e: unknown): Diagnostic[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(errMessage(e));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null;
  const out: Diagnostic[] = [];
  for (const item of parsed as unknown[]) {
    if (typeof item !== 'object' || item === null) continue;
    const it = item as { range?: unknown; errmsg?: unknown };
    if (typeof it.errmsg !== 'string') continue;
    out.push(diagFromErrmsg(it.errmsg, typeof it.range === 'string' ? it.range : undefined));
  }
  return out.length > 0 ? out : null;
}

export function createWasmRenderer(opts: WasmRendererOptions = {}): ServiceRenderer {
  const load = opts.loadD2 ?? defaultLoadD2;
  const timeoutMs = opts.timeoutMs ?? SERVICE_RENDER_TIMEOUT_MS;
  let d2: D2Instance | null = null;
  let version: string | null | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  async function instance(): Promise<D2Instance> {
    if (!d2) {
      const D2 = await load();
      d2 = new D2();
    }
    return d2;
  }

  async function reset(): Promise<void> {
    const old = d2;
    d2 = null;
    version = undefined;
    try {
      await old?.dispose();
    } catch {
      /* already gone */
    }
  }

  async function versionOf(inst: D2Instance): Promise<string | null> {
    if (version !== undefined) return version;
    try {
      version = await inst.version();
    } catch {
      version = null;
    }
    return version;
  }

  /** Structured diagnostics for a failing source: `validate()` first, the rejected message as fallback. */
  async function diagnose(inst: D2Instance, req: ServiceRenderRequest, err: unknown): Promise<Diagnostic[]> {
    try {
      const rep = await withTimeout(inst.validate(req.source, { layout: req.layout }), timeoutMs);
      const list = (rep.diagnostics ?? []).filter((d) => typeof d.message === 'string');
      if (list.length > 0) {
        return list.map((d): Diagnostic => {
          const out: Diagnostic = { severity: d.severity === 'warning' ? 'warning' : 'error', message: d.message as string };
          if (typeof d.line === 'number') out.line = d.line;
          if (typeof d.column === 'number') out.column = d.column;
          if (typeof d.end_line === 'number') out.endLine = d.end_line;
          if (typeof d.end_column === 'number') out.endColumn = d.end_column;
          if (typeof d.code === 'string') out.code = d.code;
          return out;
        });
      }
    } catch {
      /* fall through to the message of the original error */
    }
    return diagnosticsFromError(err) ?? [{ severity: 'error', message: errMessage(err) }];
  }

  async function renderOnce(req: ServiceRenderRequest, retry: boolean): Promise<ServiceRenderResponse> {
    if (req.source.length > SERVICE_SOURCE_MAX_CHARS) {
      return { ok: false, code: 'TOO_LARGE', message: `source is larger than ${SERVICE_SOURCE_MAX_CHARS} characters`, diagnostics: [] };
    }
    let inst: D2Instance;
    try {
      inst = await instance();
    } catch (e) {
      return {
        ok: false,
        code: 'D2_NOT_FOUND',
        message: `The D2 engine is not available to the service (${errMessage(e)}). Run "npm install" in the extension folder; the in-page engine is used when it can start.`,
        diagnostics: [],
      };
    }
    const options: Record<string, unknown> = {
      layout: req.layout,
      themeID: req.themeID,
      sketch: req.sketch,
      pad: req.pad,
      salt: req.salt,
      noXMLTag: true,
    };
    if (req.darkThemeID !== undefined && req.darkThemeID !== null) options.darkThemeID = req.darkThemeID;
    try {
      const svg = await withTimeout(inst.renderSVG(req.source, options), timeoutMs);
      return { ok: true, svg, engine: 'service', d2Version: (await versionOf(inst)) ?? 'unknown' };
    } catch (e) {
      if (e instanceof Timeout) {
        await reset();                       // a stuck layout would block every later render
        return { ok: false, code: 'D2_TIMEOUT', message: `D2 did not finish within ${Math.round(timeoutMs / 1000)} s`, diagnostics: [] };
      }
      const msg = errMessage(e);
      if (/disposed/i.test(msg) && retry) {
        await reset();
        return renderOnce(req, false);
      }
      const diags = diagnosticsFromError(e);
      if (diags === null && /worker encountered an error|failed to initialize|disposed/i.test(msg)) {
        await reset();
        return { ok: false, code: 'D2_NOT_FOUND', message: `The D2 engine failed: ${msg}`, diagnostics: [] };
      }
      const diagnostics = await diagnose(inst, req, e);
      const first = diagnostics.find((d) => d.severity === 'error') ?? diagnostics[0];
      const where = first?.line !== undefined ? ` (line ${first.line})` : '';
      return { ok: false, code: 'D2_INVALID', message: `${first?.message ?? msg}${where}`, diagnostics };
    }
  }

  return {
    render(req) {
      // One render at a time: the engine is a single worker.
      const run = queue.then(() => renderOnce(req, true), () => renderOnce(req, true));
      queue = run.then(() => undefined, () => undefined);
      return run;
    },
    async d2Version() {
      try {
        return await versionOf(await instance());
      } catch {
        return null;
      }
    },
    async dispose() {
      await reset();
    },
  };
}
