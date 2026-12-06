// D2 render engine (DESIGN.md §1): in-browser WASM first, service fallback,
// last-good SVG kept on errors, worker timeouts dispose and recreate.
//
// Tier order (fix-render #1): in-page WASM `wasm-blob` (no separate worker
// URL, no CDN; `@terrastruct/d2` inlines its worker + WASM; no CSP-blocked
// inline script in our page; see ./inline-worker.ts for a main-thread shim
// targeting opaque-origin sandboxed guest frames) -> service (POST /render via
// the host). The `wasm-worker` tier (a separate same-origin `d2-worker.js`,
// which is not shipped and is answered by a cross-origin redirect in the guest
// frame) is NOT used by default; it remains available only if explicitly
// preferred AND `ui/d2-worker.js` is shipped (`build --with-worker`).

import type { CompileOptions, Diagram, D2, RenderOptions } from '@terrastruct/d2';
import type {
  CompiledInfo,
  Diagnostic,
  DiagramView,
  RenderEngineName,
  Renderer,
  RendererDeps,
  RenderOutcome,
  RenderRequest,
} from '@shared/contracts';
import type { ServiceRenderRequest } from '@shared/protocol';
import {
  MAX_SOURCE_CHARS,
  RENDER_WORKER_TIMEOUT_MS,
  SERVICE_PAD_MAX,
  SERVICE_SALT_MAX_CHARS,
  SERVICE_THEME_ID_MAX,
} from '@shared/constants';
import { hashSource, normalizeNewlines, sha256Hex, shortHash } from '@shared/hash';
import { constructWithMainThreadWorker, isOpaqueOrigin, isWorkerStartFailure } from './inline-worker';
import { sanitizeSvg } from './sanitize';
import { mapDiagnostics } from './diagnostics';
import { buildDiagramView, extractCompiledInfo } from './element-index';
import { renderService, configureServiceRender } from './service-render';
import { d2ThemeFor } from './theme';
import { createLruCache, type CachedRender, type LruCache } from './cache';

type WasmEngine = 'wasm-blob' | 'wasm-worker';

/** Bound for the in-memory rendered-SVG LRU cache (optimize-render #3). */
const RENDER_CACHE_MAX_ENTRIES = 32;

interface CompiledState {
  diagram: Diagram;
  renderOptions: RenderOptions;
  compiled: CompiledInfo;
  salt: string;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function clampPad(pad: number): number {
  if (!Number.isFinite(pad)) return 100;
  return Math.max(0, Math.min(SERVICE_PAD_MAX, Math.round(pad)));
}

function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`D2 ${label} timed out after ${RENDER_WORKER_TIMEOUT_MS} ms`));
    }, RENDER_WORKER_TIMEOUT_MS);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

function workerUrl(doc: Document): string | null {
  try {
    const base = doc.baseURI && doc.baseURI !== 'about:blank' ? doc.baseURI : 'http://localhost/';
    return new URL('d2-worker.js', base).href;
  } catch {
    return null;
  }
}

type D2Ctor = new (options?: { workerURL?: string | { readonly href: string } }) => D2;

let d2ModulePromise: Promise<D2Ctor> | null = null;

/** Load `@terrastruct/d2` once; dynamic import lets the bundler emit one shared engine asset, fetched lazily on first render. */
export function loadD2Ctor(): Promise<D2Ctor> {
  if (!d2ModulePromise) {
    d2ModulePromise = import('@terrastruct/d2')
      .then((m) => m.D2 as unknown as D2Ctor)
      .catch((err) => { d2ModulePromise = null; throw err; }); // allow retry; caller falls back to service
  }
  return d2ModulePromise;
}

export function createRenderer(deps: RendererDeps): Renderer {
  configureServiceRender(deps.host);

  let current: DiagramView | null = null;
  let lastGood: DiagramView | null = null;
  let lastRequest: RenderRequest | null = null;
  let lastCompiled: CompiledState | null = null;
  let lastCacheKey: string | null = null;
  let engine: RenderEngineName | null = null;
  let tried: RenderEngineName[] = [];
  let failures: string[] = [];
  let wasm: { d2: D2; name: WasmEngine } | null = null;
  let preferred: WasmEngine = 'wasm-blob';
  let serviceOnly = false;
  let mainThread = isOpaqueOrigin();

  const saltFor = async (req: RenderRequest): Promise<string> => {
    const h = await sha256Hex(req.diagramId);
    return `d2-${shortHash(h, 16)}`.replace(/[^a-z0-9-]/g, '').slice(0, SERVICE_SALT_MAX_CHARS);
  };

  const disposeWasm = async (): Promise<void> => {
    const old = wasm;
    wasm = null;
    if (!old) return;
    try { await old.d2.dispose(); } catch { /* worker already gone */ }
  };

  const getWasm = async (name: WasmEngine): Promise<D2> => {
    if (wasm && wasm.name === name) return wasm.d2;
    if (wasm) await disposeWasm();
    const url = name === 'wasm-worker' ? workerUrl(deps.doc) : null;
    // The D2 WASM engine ships ONCE as a shared asset; load it lazily on first
    // use (optimize-render #1/#2). `@terrastruct/d2` then spawns its own
    // inlined blob worker; in the opaque-origin guest frame a blob: worker
    // cannot start, so run the package's own bundled worker source on the MAIN
    // THREAD (CSP there allows 'wasm-unsafe-eval'; no separate worker URL).
    const Ctor = await loadD2Ctor();
    const d2 = url
      ? new Ctor({ workerURL: url })
      : mainThread
        ? constructWithMainThreadWorker(() => new Ctor())
        : new Ctor();
    wasm = { d2, name };
    return d2;
  };

  const makeView = async (
    req: RenderRequest,
    svg: string,
    compiled: CompiledInfo,
    engineName: RenderEngineName,
  ): Promise<DiagramView | null> => {
    const sourceHash = await hashSource(req.source);
    return buildDiagramView({
      doc: deps.doc,
      diagramId: req.diagramId,
      ...(req.file !== undefined ? { file: req.file } : {}),
      source: req.source,
      sourceHash,
      svg,
      compiled,
      engine: engineName,
    });
  };

  const fail = (req: RenderRequest, diagnostics: Diagnostic[]): RenderOutcome => {
    deps.bus.emit('diagram:render-failed', { diagramId: req.diagramId, diagnostics });
    return { ok: false, diagnostics, lastGood };
  };

  const validateSource = async (d2: D2, req: RenderRequest): Promise<Diagnostic[] | null> => {
    try {
      const report = await withTimeout(d2.validate(req.source, { layout: req.settings.layout }), 'validate');
      if (report && report.valid === false) return mapDiagnostics(report);
    } catch {
      // worker is broken; caller falls through to the next tier
    }
    return null;
  };

  const compileOptionsFor = (req: RenderRequest, salt: string): CompileOptions => {
    const theme = d2ThemeFor(req.settings, req.mode);
    return {
      layout: req.settings.layout,
      sketch: req.settings.sketch,
      pad: clampPad(req.settings.pad),
      salt,
      themeID: Math.max(0, Math.min(SERVICE_THEME_ID_MAX, Math.round(theme.themeID))),
      ...(theme.darkThemeID !== null ? { darkThemeID: theme.darkThemeID } : {}),
      noXMLTag: true,
    };
  };

  type WasmResult = { svg: string; diagram: Diagram; renderOptions: RenderOptions; compiled: CompiledInfo };

  const renderWith = async (d2: D2, req: RenderRequest, compileOptions: CompileOptions): Promise<WasmResult> => {
    const compiled = await withTimeout(d2.compile(req.source, compileOptions), 'compile');
    const renderOptions: RenderOptions = { ...compiled.renderOptions, ...compileOptions };
    const svg = await withTimeout(d2.render(compiled.diagram, renderOptions), 'render');
    return { svg, diagram: compiled.diagram, renderOptions, compiled: extractCompiledInfo(compiled.diagram) };
  };

  const svgCache: LruCache<string, CachedRender> = createLruCache<string, CachedRender>(RENDER_CACHE_MAX_ENTRIES);

  /** Cache key: hash(source + theme + layout options) (optimize-render #3). */
  const cacheKeyFor = async (source: string, compileOptions: CompileOptions): Promise<string> => {
    const canonical = JSON.stringify(compileOptions, Object.keys(compileOptions as Record<string, unknown>).sort());
    return sha256Hex(normalizeNewlines(source) + '\u0000' + canonical);
  };

  const cachedOutcome = async (req: RenderRequest, cached: CachedRender, key: string): Promise<RenderOutcome> => {
    const view = await makeView(req, cached.svg, cached.compiled, cached.engine);
    if (!view) return fail(req, [{ severity: 'error', message: 'the rendered SVG could not be turned into a view' }]);
    engine = cached.engine;
    current = view;
    lastGood = view;
    // No fresh worker compile; a theme re-render must not reuse a stale diagram.
    lastCompiled = null;
    lastCacheKey = key;
    deps.bus.emit('diagram:rendered', { diagramId: req.diagramId, engine: cached.engine, elementCount: view.elements.size });
    return { ok: true, view, warnings: [] };
  };

  // wasm-blob (fix-render #1): in-page WASM. `@terrastruct/d2` inlines its
  // worker + WASM (no separate `d2-worker.js`, no CDN). For opaque-origin
  // sandboxed guest frames we first run that bundled worker source on the MAIN
  // THREAD; we then fall back to the package's own `blob:` worker; the caller
  // falls back to the service tier. No `workerURL`, no cross-origin redirect.
  const renderWasm = async (
    name: WasmEngine,
    req: RenderRequest,
    compileOptions: CompileOptions,
  ): Promise<WasmResult> => {
    try {
      return await renderWith(await getWasm(name), req, compileOptions);
    } catch (err) {
      // The real worker could not start (sandbox/CSP): retry once on the main thread.
      if (!mainThread && name === 'wasm-blob' && isWorkerStartFailure(err)) {
        mainThread = true;
        await disposeWasm();
        return renderWith(await getWasm(name), req, compileOptions);
      }
      throw err;
    }
  };

  const render = async (req: RenderRequest): Promise<RenderOutcome> => {
    tried = [];
    failures = [];
    lastRequest = req;
    if (req.source.length > MAX_SOURCE_CHARS) {
      return fail(req, [{
        severity: 'error',
        message: `D2 source is ${req.source.length} characters; the limit is ${MAX_SOURCE_CHARS}.`,
      }]);
    }
    const salt = await saltFor(req);
    const compileOptions = compileOptionsFor(req, salt);
    const cacheKey = await cacheKeyFor(req.source, compileOptions);
    // optimize-render #3: identical source + theme + layout reuses cached SVG;
    // unchanged source is not re-rendered. Cache hit still rebuilds a fresh view.
    const cached = svgCache.get(cacheKey);
    if (cached) return cachedOutcome(req, cached, cacheKey);
    const order: RenderEngineName[] = serviceOnly
      ? ['service']
      : preferred === 'wasm-worker'
        ? ['wasm-worker', 'wasm-blob', 'service']
        : ['wasm-blob', 'service'];

    for (const name of order) {
      tried.push(name);
      if (name === 'service') {
        const theme = d2ThemeFor(req.settings, req.mode);
        const svcReq: ServiceRenderRequest = {
          source: req.source,
          layout: req.settings.layout,
          themeID: Math.max(0, Math.min(SERVICE_THEME_ID_MAX, Math.round(theme.themeID))),
          sketch: req.settings.sketch,
          pad: clampPad(req.settings.pad),
          salt: salt.slice(0, SERVICE_SALT_MAX_CHARS),
          themeMode: req.mode,
          darkThemeID: theme.darkThemeID,
        };
        const res = await renderService(svcReq);
        if (res.ok) {
          const clean = sanitizeSvg(res.svg);
          if (clean.svg !== '') {
            const view = await makeView(req, clean.svg, { shapes: [], connections: [] }, 'service');
            if (view) {
              engine = 'service';
              serviceOnly = true;
              current = view;
              lastGood = view;
              lastCompiled = null;
              deps.bus.emit('diagram:rendered', { diagramId: req.diagramId, engine: 'service', elementCount: view.elements.size });
              return { ok: true, view, warnings: [] };
            }
            failures.push('service: the rendered SVG could not be turned into a view');
          } else {
            failures.push(`service: ${clean.issues[0]?.reason ?? 'SVG sanitising rejected the output'}`);
          }
        } else {
          if (res.code === 'D2_INVALID' || res.code === 'TOO_LARGE') {
            const diagnostics = res.diagnostics.length > 0 ? res.diagnostics : [{ severity: 'error' as const, message: res.message }];
            return fail(req, diagnostics);
          }
          failures.push(`service: ${res.message}`);
        }
        continue;
      }

      try {
        const result = await renderWasm(name, req, compileOptions);
        const clean = sanitizeSvg(result.svg);
        if (clean.svg === '') {
          throw new Error(`SVG sanitising rejected the output: ${clean.issues[0]?.reason ?? 'unknown reason'}`);
        }
        const view = await makeView(req, clean.svg, result.compiled, name);
        if (!view) throw new Error('the rendered SVG could not be turned into a view');
        engine = name;
        preferred = name;
        serviceOnly = false;
        current = view;
        lastGood = view;
        lastCompiled = { diagram: result.diagram, renderOptions: result.renderOptions, compiled: result.compiled, salt };
        lastCacheKey = cacheKey;
        svgCache.set(cacheKey, { svg: clean.svg, compiled: result.compiled, engine: name });
        deps.bus.emit('diagram:rendered', { diagramId: req.diagramId, engine: name, elementCount: view.elements.size });
        return { ok: true, view, warnings: [] };
      } catch (err) {
        const message = messageOf(err);
        failures.push(`${name}: ${message}`);
        if (/timed out/.test(message)) {
          void disposeWasm();
          continue;
        }
        const d2 = wasm?.d2;
        const diagnostics = d2 ? await validateSource(d2, req) : null;
        if (diagnostics && diagnostics.length > 0) {
          return fail(req, diagnostics);
        }
        void disposeWasm();
      }
    }
    return {
      ok: false,
      diagnostics: [{ severity: 'error', message: `D2 could not render: ${failures.join('; ') || 'unknown engine failure'}` }],
      lastGood,
      engineFailure: { tried: [...tried], reason: failures.join('; ') },
    };
  };

  const rerenderTheme = async (mode: 'light' | 'dark'): Promise<RenderOutcome | null> => {
    const base = lastRequest;
    if (!base) return null;
    const req: RenderRequest = { ...base, mode };
    lastRequest = req;
    // A cached theme variant (same source + new theme + layout) skips re-render.
    const salt = await saltFor(req);
    const cacheKey = await cacheKeyFor(req.source, compileOptionsFor(req, salt));
    const cached = svgCache.get(cacheKey);
    if (cached) return cachedOutcome(req, cached, cacheKey);
    if (lastCompiled && wasm && !serviceOnly) {
      try {
        const theme = d2ThemeFor(req.settings, mode);
        const options: RenderOptions = {
          ...lastCompiled.renderOptions,
          themeID: Math.max(0, Math.min(SERVICE_THEME_ID_MAX, Math.round(theme.themeID))),
          noXMLTag: true,
          salt: lastCompiled.salt,
        };
        delete options.darkThemeID;
        const svg = await withTimeout(wasm.d2.render(lastCompiled.diagram, options), 'render');
        const clean = sanitizeSvg(svg);
        if (clean.svg === '') throw new Error(`SVG sanitising rejected the output: ${clean.issues[0]?.reason ?? 'unknown reason'}`);
        const view = await makeView(req, clean.svg, lastCompiled.compiled, engine ?? 'wasm-blob');
        if (!view) throw new Error('the rendered SVG could not be turned into a view');
        current = view;
        lastGood = view;
        lastCacheKey = cacheKey;
        svgCache.set(cacheKey, { svg: clean.svg, compiled: lastCompiled.compiled, engine: engine ?? 'wasm-blob' });
        deps.bus.emit('diagram:rendered', { diagramId: req.diagramId, engine: engine ?? 'wasm-blob', elementCount: view.elements.size });
        return { ok: true, view, warnings: [] };
      } catch (err) {
        failures.push(`theme re-render: ${messageOf(err)}`);
      }
    }
    return render(req);
  };

  return {
    render,
    rerenderTheme,
    current: () => current,
    engineState: () => ({ engine, tried: [...tried], failures: [...failures] }),
    dispose: async () => {
      await disposeWasm();
      current = null;
      lastGood = null;
      lastCompiled = null;
      lastCacheKey = null;
      svgCache.clear();
    },
  };
}
