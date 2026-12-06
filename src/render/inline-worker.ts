// In-page WASM tier hardening for sandboxed, opaque-origin guest frames
// (DESIGN.md §1 F1; docs/research/d2-wasm.md; issue fix-render #1).
//
// `@terrastruct/d2` in the browser ALWAYS spawns `new Worker(blobURL,
// { type: "module" })`. Two things break that inside the OpenChamber guest
// frame:
//   1. a separate worker *URL* (`workerURL`, e.g. `d2-worker.js`) is not
//      shipped and is answered by a cross-origin redirect — Chrome:
//      "Refused to cross-origin redirects of the top-level worker script";
//   2. an opaque-origin (`origin: null`) sandboxed iframe cannot create/run a
//      `blob:null/...` worker at all — Chrome reports "D2 worker encountered
//      an error".
//
// `@terrastruct/d2` ships its worker source inline (a Blob built from bundled
// code, WASM base64-embedded; no network). We reuse that exact bundled source
// but execute it on the MAIN THREAD, so no `Worker`, no `blob:` worker URL,
// no separate `.wasm`, and no CDN are needed. We never request `d2-worker.js`.
//
// CSP (docs/research/sdk.md guest frame + docs/research/d2-wasm.md):
//   - needs `script-src ... 'wasm-unsafe-eval'` (WASM compilation);
//   - a main-thread run needs no `worker-src blob:`;
//   - no inline `<script>`, no `connect-src`, no shipped inline scripts;
//   - this shim uses `new Function` ONLY to run `@terrastruct/d2`'s own
//     already-bundled worker source on the main thread (no untrusted input);
//     callers fall back to a real blob worker, then to the service tier.

/** The slice of `Worker` `@terrastruct/d2` uses. */
export interface WorkerLike {
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((err: unknown) => void) | null;
  postMessage(message: unknown): void;
  terminate(): void;
  addEventListener?(type: string, listener: (...args: unknown[]) => void): void;
  removeEventListener?(type: string, listener: (...args: unknown[]) => void): void;
}

/** Scope object handed to `@terrastruct/d2`'s worker source as `self`. */
export interface WorkerScope {
  onmessage: ((ev: { data: unknown }) => void) | null;
  postMessage(message: unknown): void;
}

type WorkerConstructor = new (url: string | URL, options?: unknown) => WorkerLike;

/** Strip ESM `export { ... }` / `export default` so the source can run inside `new Function`. */
export function stripEsmExports(source: string): string {
  return source
    .replace(/export\s*\{[^}]*\}\s*;?/g, '')
    .replace(/export\s+default\s+/g, '')
    .replace(/\bexport\s+(?=(const|let|var|function|class|async)\b)/g, '');
}

/** Wrap bundled worker source into a `new Function` body that binds `self`. */
export function wrapWorkerSource(source: string): string {
  return `"use strict";\n${stripEsmExports(source)}`;
}

// ---- capture `@terrastruct/d2`'s inlined worker source ----

let capturedWorkerSource: string | null = null;
let blobTextFallback: Blob | null = null;

/**
 * Build a `Worker` constructor shim that runs `@terrastruct/d2`'s bundled
 * worker source on the main thread. Returns `{ worker, restore }`.
 */
export function installMainThreadWorker(): { worker: WorkerConstructor; restore: () => void } {
  const g = globalThis as Record<string, unknown>;
  const OrigBlob = globalThis.Blob;
  const hadWorker = 'Worker' in g;
  const OrigWorker = (g.Worker as WorkerConstructor | undefined) ?? null;
  const OrigCreate = typeof URL.createObjectURL === 'function' ? URL.createObjectURL.bind(URL) : null;

  // Patch Blob to capture `@terrastruct/d2`'s inlined worker source.
  const PatchedBlob = class extends OrigBlob {
    constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
      super(parts, options);
      const type = options?.type ?? '';
      if (type.includes('javascript') && parts && capturedWorkerSource === null) {
        capturedWorkerSource = parts.map((p) => (typeof p === 'string' ? p : '')).join('');
      }
    }
  };

  class MainThreadWorker implements WorkerLike {
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onerror: ((err: unknown) => void) | null = null;
    private scope: WorkerScope;
    private disposed = false;

    constructor(_url: string | URL, _options?: unknown) {
      const scope: WorkerScope = {
        onmessage: null,
        postMessage: (msg: unknown) => {
          if (this.disposed) return;
          const deliver = this.onmessage;
          queueMicrotask(() => { if (!this.disposed) deliver?.({ data: msg }); });
        },
      };
      this.scope = scope;
      void this.start();
    }

    private async start(): Promise<void> {
      try {
        let source = capturedWorkerSource;
        if ((source === null || source === '') && blobTextFallback !== null) {
          try { source = await blobTextFallback.text(); } catch { /* fall through */ }
        }
        if (source === null || source === '') throw new Error('D2 worker source unavailable for main-thread rendering');
        // `@terrastruct/d2`'s worker calls `setupMessageHandler(false, self, init)`.
        // Run it with `self` bound to our in-page scope; no real Worker is created.
        // eslint-disable-next-line no-new-func
        const run = new Function('self', wrapWorkerSource(source)) as (self: WorkerScope) => void;
        run.call(globalThis, this.scope);
      } catch (err) {
        // `@terrastruct/d2` assigns `onerror` only after its constructor's
        // first await, so deliver on a later task and read the handler then
        // (reading it now would drop the error and hang until the timeout).
        setTimeout(() => { if (!this.disposed) this.onerror?.(err); }, 0);
      }
    }

    postMessage(message: unknown): void {
      if (this.disposed) return;
      const handler = this.scope.onmessage;
      queueMicrotask(() => {
        if (this.disposed) return;
        try { handler?.({ data: message }); } catch (err) { this.onerror?.(err); }
      });
    }

    terminate(): void { this.disposed = true; this.scope.onmessage = null; }
    addEventListener(): void { /* `@terrastruct/d2` uses onmessage/onerror */ }
    removeEventListener(): void { /* noop */ }
  }

  const shim = MainThreadWorker as unknown as WorkerConstructor;

  // Capture a Blob fallback when createObjectURL is called with a JS blob.
  const patchedCreate = OrigCreate
    ? ((obj: Blob | MediaSource, ...rest: unknown[]) => {
        if (obj instanceof OrigBlob) blobTextFallback = obj;
        return (OrigCreate as (...a: unknown[]) => string)(obj, ...rest);
      }) as typeof URL.createObjectURL
    : null;

  g.Blob = PatchedBlob;
  g.Worker = shim;
  if (patchedCreate) URL.createObjectURL = patchedCreate;

  let restored = false;
  const restore = (): void => {
    if (restored) return;
    restored = true;
    g.Blob = OrigBlob;
    if (hadWorker) g.Worker = OrigWorker;
    else delete g.Worker;
    if (patchedCreate && OrigCreate) URL.createObjectURL = OrigCreate as typeof URL.createObjectURL;
  };

  return { worker: shim, restore };
}

/** Run `fn` with the main-thread worker shim installed; always restores. */
export async function withMainThreadWorker<T>(fn: () => Promise<T>): Promise<T> {
  const { restore } = installMainThreadWorker();
  try {
    return await fn();
  } finally {
    restore();
  }
}

/**
 * Synchronously run `make` (which must start `@terrastruct/d2`'s worker in its
 * own synchronous prefix, as `new D2()` does) with the main-thread worker shim
 * installed, then restore the globals immediately.
 */
export function constructWithMainThreadWorker<T>(make: () => T): T {
  const { restore } = installMainThreadWorker();
  try {
    return make();
  } finally {
    restore();
  }
}

/**
 * True inside the OpenChamber guest frame: `sandbox="allow-scripts"` without
 * `allow-same-origin` gives an opaque origin (`self.origin === 'null'`), where
 * a `blob:` module worker cannot start. (`location.origin` is NOT reliable
 * here: it reports the document URL's origin.)
 */
export function isOpaqueOrigin(scope: { origin?: unknown } = globalThis as { origin?: unknown }): boolean {
  return scope.origin === 'null';
}

/** True for the errors `@terrastruct/d2` raises when its worker cannot start. */
export function isWorkerStartFailure(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /worker encountered an error|failed to initialize|Failed to construct 'Worker'|SecurityError/i.test(message);
}

/** Reset captured state (tests). */
export function resetInlineWorkerState(): void {
  capturedWorkerSource = null;
  blobTextFallback = null;
}

// Re-exported for completeness; `@terrastruct/d2/worker` exposes the same symbol.
export type { WorkerConstructor };
