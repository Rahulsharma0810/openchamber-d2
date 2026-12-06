# Performance

Measurements are taken on this repository with Bun (`~/.bun/bin/bun`; Node is not on PATH) and the commands shown.

## Service

### Baseline (before optimization)

Fresh build:

```
~/.bun/bin/bun scripts/build.mjs
wc -c ui/main.js ui/block.js service/main.js plugin/index.js
 5654115 ui/main.js
 5654590 ui/block.js
   20447 service/main.js
   54701 plugin/index.js
```

Metric probe (`scripts/perf-service.ts`, `IDLE_MS=6000`):

```
scan   : fs calls=213 (readdir=208 stat=4 readFile=0 realpath=1 watch=0) directories walked=208
idle   : fs calls=424 (readdir=416 stat=8 readFile=0 realpath=0 watch=0) directories walked=416 over 6000 ms -> 4240 fs calls/min, 4160 directories/min
memory : rss 58.1 -> 203.8 MB (+145.8), heapUsed 2.0 -> 1.8 MB (+-0.2)
```

The probe above ran the watcher's initial scan plus one explicit scan (two full scans). Per full scan that is ≈107 fs calls over ≈104 directories; `.scratch/` has grown since (thousands of directories), which is why the after figure below also benefits from skipping dot-directories.

The baseline watcher rescanned the whole tree every 3 s (`setTimeout` loop), so it kept reading the project while idle, and `startService()` loaded the Node WASM engine eagerly to report the D2 version in `d2.service-ready`.

### After optimization

Changes:

- The watcher discovers folders that contain `.d2` files (and watches the root plus the ancestor folders on the path to them), skips every dot-directory plus `node_modules`/`.git`, stays inside the depth/entry caps, and then reacts to `fs.watch` change events with a 200 ms debounce. A slow full rescan runs only when `fs.watch` is unavailable or throws.
- Watching starts on the first accepted `/instructions/refresh` directory. At idle there is no timer and no read; the host's 10-minute idle-stop applies (`contributes.service.keepRunning` stays omitted, i.e. off).
- `/instructions/refresh` only accepts the project root or a path inside it (canonical `realpath`, so a symlink cannot escape); anything else is 400.
- The Node WASM renderer is not loaded at startup. `d2.service-ready` reports `d2: null`; `/version` and `/render` load the engine on demand.

Fresh build:

```
~/.bun/bin/bun scripts/build.mjs
wc -c ui/main.js ui/block.js service/main.js plugin/index.js
  5655573 ui/main.js
  5656048 ui/block.js
   24198 service/main.js
   54701 plugin/index.js
```

The service bundle grows by 3.7 KiB (watcher rewrite + directory guard). The page bundles are not touched by this task; a concurrent render task changed them slightly between the two builds (ui/main.js +1458 B, ui/block.js +1458 B).

Metric probe (`scripts/perf-service.ts`, `IDLE_MS=6000`):

```
scan   : fs calls=23 (readdir=22 stat=1 readFile=0 realpath=0 watch=0) directories walked=22
idle   : fs calls=0 (readdir=0 stat=0 readFile=0 realpath=0 watch=0) directories walked=0 over 6000 ms -> 0 fs calls/min, 0 directories/min
memory : rss 62.5 -> 64.7 MB (+2.2), heapUsed 2.1 -> 2.1 MB (+0.1)
```

The scan figure is smaller because the probe now measures one full scan and dot-directories (including `.scratch/`) are skipped as well. Idle reads drop from 4240/min to 0 and startup RSS from +145.8 MB to +2.2 MB.

Verification: `~/.bun/bin/bun node_modules/typescript/bin/tsc --noEmit`; `~/.bun/bin/bun node_modules/vitest/vitest.mjs run .` (360 tests); `check-manifest`, `check-offline`, `check-plugin` all pass.

## Render

Task `optimize-render`. Metric: shipped bundle sizes after a fresh build
(`bun scripts/build.mjs`, minified, no sourcemaps) + time to first rendered SVG
(TTFSVG). TTFSVG is measured headlessly, no browser, by
`scripts/measure-ttfsvg.mjs`:

```
bun scripts/measure-ttfsvg.mjs            # human output
bun scripts/measure-ttfsvg.mjs --json     # machine output
```

It builds ONE `createRenderer` (`src/render/engine.ts`) over a happy-dom
document (globals `DOMParser`/`XMLSerializer` exposed, no service tier,
`wasm-blob` engine), measures lazy engine init with a trivial `a -> b` render,
then for each source (`examples/architecture.d2`, `examples/large.d2`) times:
first render (TTFSVG, incl. engine init on first call), warm render, and a
second identical render (cache probe). Runtime: Bun 1.3.10, macOS arm64.
Numbers are single-run samples; treat deltas, not absolute ms, as the signal.
(This measures engine init + render + sanitise + view, not bundle loading; the
bundle-size win is measured separately.)

### Baseline (before changes)

Recorded BEFORE any `src/` change, fresh `bun scripts/build.mjs` build.

Bundle sizes (bytes, `stat -f %z`):

```
ui/main.js       5654115
ui/block.js      5654590
service/main.js    20447
plugin/index.js    54701
```

```
engine init (first trivial render): 203.56 ms (ok=true)
examples/architecture.d2: TTFSVG 163.73 ms | warm 31.33 ms | 2nd identical 29.27 ms | ok=true engine=wasm-blob source=986B svg=22665B elements=32
examples/large.d2:        TTFSVG 293.19 ms | warm 223.8 ms | 2nd identical 208.51 ms | ok=true engine=wasm-blob source=7974B svg=132066B elements=348
```

Test suite baseline: `bun node_modules/vitest/vitest.mjs run .` -> 32 files,
360 tests passed.

### After changes

Same method, same harness, same runtime; fresh `bun scripts/build.mjs` build.

Bundle sizes (bytes, `stat -f %z`):

```
ui/main.js        1206   (was 5654115)
ui/block.js       2012   (was 5654590)
service/main.js  24198   (was  20447; source unmodified by this task)
plugin/index.js  54701   (was  54701)
```

`@terrastruct/d2` WASM engine shipped ONCE as a single shared asset, loaded
lazily on first render (dynamic `import`, only when a diagram is first shown;
reply blocks defer until visible via `IntersectionObserver`); one engine
instance reused per frame; no separate `.wasm`, no CDN, offline inside the
opaque-origin sandboxed guest frame (`script-src 'self' 'wasm-unsafe-eval'`,
inlined `blob:` worker + main-thread shim, no cross-origin worker URL):

```
ui/chunks/d2-engine.js      5423104   (one shared engine; previously inlined in BOTH pages)
ui/chunks/chunk-<hash>.js    232416   (shared app code; previously duplicated in both pages; measured `chunk-XZJ4LGB4.js`, `stat -f %z`)
```

```
engine init (first trivial render): 144.53 ms (ok=true)
examples/architecture.d2: TTFSVG 165.17 ms | warm  6.07 ms | 2nd identical  8.03 ms | ok=true engine=wasm-blob source=986B svg=22665B elements=32
examples/large.d2:        TTFSVG 295.73 ms | warm 121.54 ms | 2nd identical 116.83 ms | ok=true engine=wasm-blob source=7974B svg=132066B elements=348
```

TTFSVG (cold, first render) unchanged at the engine level; warm + repeated
identical renders improve sharply because rendered SVG is cached.

### What changed (this task)

1. **Engine shipped once.** `@terrastruct/d2` no longer inlined into both pages.
   One shared chunk (`ui/chunks/d2-engine.js`, stable name) emitted by esbuild
   `splitting`; both surfaces load it; shared app code emitted once; output ESM
   (`<script type="module">`). Blob worker + main-thread shim retained; no
   separate worker URL; offline + CSP.
2. **Lazy engine init.** `loadD2Ctor()` dynamic-`import`s the engine only on
   first render; `new D2()` only when a diagram is first shown; reply blocks
   defer via `IntersectionObserver` (rootMargin 200px; eager fallback); one
   engine instance reused per frame.
3. **Rendered-SVG cache.** in-memory LRU (bound 32), keyed
   `sha256(source + theme + layout options)`; unchanged source + theme + layout
   skips re-render (app-level skip + engine cache); cached SVG string rebuilds a
   fresh DOM node. `src/render/cache.ts`.
4. **Live re-render.** debounce `EDIT_DEBOUNCE_MS` 300 -> 500 ms; above
   `LIVE_RENDER_MAX_SOURCE_CHARS` (50k) OR `LIVE_RENDER_MAX_NODES` (500) live
   render pauses; manual `Render` button shown. `src/render/live-render.ts`.
5. **Layout default.** `dagre` default; `elk` only when chosen in settings
   (unchanged, verified).

### Verification

- `bun node_modules/typescript/bin/tsc --noEmit` -> clean
- `bun node_modules/vitest/vitest.mjs run .` -> 36 files, 386 tests passed
  (baseline 32/360; added cache, live-render, block-lazy, engine-cache tests)
- `bun scripts/build.mjs` -> build OK; `check-manifest`, `check-no-network`,
  `check-plugin` -> OK
- shared-engine chunk load in an opaque-origin sandboxed iframe with the
  `ui/block.html` CSP verified empirically with headless Chrome (local static
  server, no external network): `await import('ui/chunks/d2-engine.js')`
  resolves, `D2` is constructable; `origin: "null"`, `script-src 'self'
  'wasm-unsafe-eval'`, `worker-src 'self' blob:`, `connect-src 'none'`.

### Notes / honesty

- `service/main.js` grew 20447 -> 24198 bytes. This task adds no service code;
  the only shared input touched is `@shared/constants`, which is tree-shaken.
  `service/*` source is unmodified. (`## Service`, if present, is a separate
  concurrent task's own measurement; this line is from my `Render` run.)
- `plugin/index.js` unchanged (54701).
- Cold TTFSVG unchanged at engine level; the first-paint win is ~5.6 MB less
  per page + engine shipped once + lazy init + cached repeat renders.
