# Feasibility: in-browser D2 rendering with `@terrastruct/d2` (WASM)

- **Date:** 2026-12-05
- **Package tested:** `@terrastruct/d2@0.3.0` (npm registry), bundled D2 core **v0.10.1**
- **Test project:** `<repo>/.scratch/d2-wasm-test/` (gitignored scratch)
- **Node:** v26.14.0 (mise `node@lts`, invoked as `mise exec -- node ...`; `node`/`npm` are **not** on bare `PATH` in this environment)
- **npm:** 11.21.3
- **Browser tests:** Playwright (`playwright`, npm) driving system **Google Chrome 158.0.8127.108** headless, `executablePath`, `--no-sandbox`, isolated `TMPDIR`. No external network (request log captured; see §Evidence).

---

## VERDICT

# **WASM works.**

`@terrastruct/d2` renders D2 to SVG **fully in-browser and offline**. The entire engine ships as a
**WebAssembly binary inlined in the JS bundle** (base64 + Brotli), runs in a **blob-URL web worker**,
makes **no network requests**, needs **no fetched `.wasm` file**, and produces **stable per-shape /
per-edge identity in CSS classes** that map back to D2 keys for click handling (R2/R3). Invalid D2
yields **readable errors**, with a dedicated structured `validate()` API (R5). It runs in **web
workers** (and nested workers inside a worker) and in **sandboxed iframes with one condition** (see
§Sandboxed iframe). The only hard requirements are **Content-Security-Policy** allowances
(`'wasm-unsafe-eval'`, `worker-src`, see §CSP) and **no telemetry/network** (there is none to
disable). The **local `d2` CLI is not needed** for SVG; per task rules it was only checked, not
installed, and not used for rendering. **No fallback to a d2-CLI shell-out service is required**
(R1's stated preference is satisfied); keeping a CLI fallback would only add PNG/PDF export, not
needed for this check.

**Why:** package `type: module`, ESM + CJS builds, browser build self-contained, no runtime deps,
no `fetch`/`XMLHttpRequest`, no CDN, no external fonts (fonts embedded as `data:font/woff2;base64`),
worker code embedded, WASM embedded. The single real integration risks are **CSP** and the
**sandboxed-iframe `allow-same-origin`** requirement, both verified empirically below.

---

## 1. Package facts (read from `node_modules/@terrastruct/d2`)

### `package.json`
```json
{
  "name": "@terrastruct/d2",
  "description": "D2.js is a wrapper around the WASM build of D2, the modern text-to-diagram language.",
  "version": "0.3.0",
  "type": "module",
  "main": "./dist/node-cjs/index.js",
  "module": "./dist/node-esm/index.js",
  "browser": "./dist/browser/index.js",
  "exports": {
    ".": {
      "browser": "./dist/browser/index.js",
      "import": { "browser": "./dist/browser/index.js", "default": "./dist/node-esm/index.js", "types": "./index.d.ts" },
      "require": { "default": "./dist/node-cjs/index.js", "types": "./index.d.ts" },
      "default": "./dist/node-esm/index.js"
    },
    "./worker": "./dist/browser/worker.js"
  },
  "bin": { "d2-svg": "./cli/d2-svg.js" },
  "types": "./index.d.ts",
  "license": "MPL-2.0",
  "dependencies": {}
}
```
*(verbatim, trimmed)*

### Entry points
- **Browser:** `dist/browser/index.js` (ESM, ~5.42 MB minified, self-contained), `dist/browser/worker.js` (module worker, ~171 KB, for `workerURL`), subpath export `@terrastruct/d2/worker`.
- **Node ESM:** `dist/node-esm/index.js` + `dist/node-esm/worker.js` (`node:worker_threads`, `node:fs/promises`).
- **Node CJS:** `dist/node-cjs/index.js` + `dist/node-cjs/worker.js`.
- **Standalone WASM assets:** `dist/wasm/d2.wasm` (**11,585,917 bytes = 11.05 MiB**), `dist/wasm/wasm_exec.js` (**18,192 bytes**, TinyGo/Go WASM runtime shim). The browser build *also* inlines both.
- **Types:** `index.d.ts`.
- **CLI shim:** `d2-svg` (`bin`) → renders one `.d2` to SVG using the **same WASM engine**; native `d2` CLI only needed for PNG/PDF/etc.
- **README naming note:** README says new installs should use **`@d2lang/d2`**; *"`@terrastruct/d2` remains available as a compatibility package … during the namespace transition."* This test installs `@terrastruct/d2` as the task requires; `@d2lang/d2` itself was **not** installed/verified. All imports in evidence use `@terrastruct/d2`.

### Sizes (measured with `fs.statSync`, bytes)
```json
{
  "d2.wasm bytes": 11585917, "d2.wasm MB": 11.05,
  "browser bundle bytes": 5422867, "browser worker bytes": 171169, "wasm_exec.js bytes": 18192,
  "embedded base64 string length": 5242092, "embedded brotli approx bytes": 3931569
}
```

### README essentials (`node_modules/@terrastruct/d2/README.md`, verbatim claims, then verified below)
- *"D2.js uses webworkers to call a WASM file."*
- `new D2(options?)`; browsers use a **blob URL** by default; *"Calling the constructor from a dedicated browser worker starts a nested worker."*; Node uses its bundled worker.
- `workerURL?: string | {href}`; for CSP `worker-src 'self'`, serve `@d2lang/d2/worker` same-origin and pass `workerURL`; *"The worker's Content Security Policy must also allow WebAssembly compilation."*
- Built with **TinyGo**; WASM + JS runtime from TinyGo. (Build tooling not needed to *use* the package.)

---

## 2. How the WASM is loaded — inline vs fetched file, offline capability

### Browser build: **inlined, not fetched** (verified in code + at runtime)
In `dist/browser/index.js`:
```js
var g = "y///Nf/z+b43Z7eSER+Tn6SLEl09KhJz6JnCmZFapfY4aSQ5HoegJuTknJwEVz...";   // 5,242,092-char base64
async function q(f){ if (f === "./d2.wasm") return g; return null; }           // no fetch
...
// worker creation: Blob + object URL, module worker, no network
var A = new Blob([s, e], {type:"text/javascript;charset=utf-8"});
var l = URL.createObjectURL(A);
new Worker(l, {type:"module"}); /* revoke after init */
```
Inside the worker (embedded source):
```js
async function Sf(h){
  try {
    let i = new Go;
    let { instance: T } = await WebAssembly.instantiate(h, i.importObject);
    return await new Promise((Y,D)=>{ globalThis.onWasmInitialized=()=>Y(globalThis.d2); i.run(T).then(...); });
  } catch(i){ throw Error(`D2 WASM failed to initialize: ${i?.message??i}`, {cause:i}); }
}
// on 'init': if (typeof h==="string"){ h = base64decode(h); h = Yf(h); }   // Yf = embedded Brotli decompressor
```
- `q("./d2.wasm")` returns the embedded base64 string; worker base64-decodes + **Brotli-decompresses** it; **`WebAssembly.instantiate(bytes, go.importObject)`** — **no `fetch`, no network, no separate `.wasm` request.**
- `wasm_exec.js` is **embedded** in the worker source; `wasmExecContent` is `null` in browser mode (`j=!1`). A standalone `dist/wasm/wasm_exec.js` ships too.
- `grep -oE 'fetch\(|XMLHttpRequest|https?://' dist/browser/*.js dist/node-esm/*.js dist/node-cjs/*.js` → **no `fetch(`/`XMLHttpRequest`; only two `https://github.com/...` URLs inside comments.**
- Runtime request log (Playwright `page.on('request')`, `browser_network_requests`, `EXTERNAL NETWORK REQUESTS: []`, `ALL REQUESTS COUNT: 1–2` = page + `blob:` worker; no `.wasm` request). **Loads with zero network.** A *bundled file* isn't even required in-browser; in Node, WASM is read **from disk**.
- **Can it load without network from a bundled file? YES.** Two equivalent offline strategies:
  1. use `dist/browser/index.js` as-is (WASM already inside; only your app shell is served), or
  2. copy `dist/browser/worker.js` to your public dir (`node -e "require('fs').copyFileSync(require.resolve('@terrastruct/d2/worker'),'public/d2-worker.js')"` — README pattern) **and** rely on the worker's own inlined WASM; optionally serve `dist/wasm/d2.wasm` yourself for non-`d2.js` use. No CDN, no remote fonts.

### Node build: **reads bundled file from disk** (verified)
`dist/node-esm/index.js`:
```js
// reads `<pkg>/dist/wasm/d2.wasm`, fallback `<pkg>/../../wasm/d2.wasm`; reads `wasm_exec.js`; `Function(wasmExec).call(globalThis)`
fs.readFile(join(MODULE_DIR, "../wasm", e)) ...
new Worker(join(MODULE_DIR, "worker.js")) // node:worker_threads
```
No network. `grep` for `fetch`/`http` in `dist/node-*` → none.

### CSP requirements (**empirically verified**, Chrome 158, sandboxed iframe + `srcdoc`, `sandbox="allow-scripts allow-same-origin"`)
| CSP | Result |
|---|---|
| `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self' blob:` | **OK** `{ok:true,svgLength:2887}` |
| `script-src 'self' 'unsafe-inline'; worker-src 'self' blob:` (**no `wasm-unsafe-eval`**) | **FAIL** `D2 WASM failed to initialize: WebAssembly.instantiate(): Compiling or instantiating WebAssembly module violates the following Content Security policy directive because 'unsafe-eval' is not an allowed source of script in the following Content Security Policy directive: "script-src 'self' 'unsafe-inline'".` |
| `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self'` (**no `blob:`**) | **FAIL** `D2 worker encountered an error` (blob worker blocked) |
| `...; worker-src 'self' blob:` | **OK** |
CSP notes:
- Need **`'wasm-unsafe-eval'`** (or `'unsafe-eval'` on old Chrome) in `script-src` **of the frame that runs the worker / allows WASM**, matching README *"worker CSP must also allow WebAssembly compilation."*
- Need **`worker-src 'self' blob:`** for default blob worker; with a same-origin **`workerURL`**, `worker-src 'self'` suffices (**workerURL runtime-tested**, §Web worker; README `worker-src 'self'` pattern). `unsafe-inline` in my test only because the bundle was inlined into a `<script>` for convenience; load the bundle as an external same-origin module instead.
- No `connect-src` additions needed (no fetch); no `font-src` additions (fonts are `data:` in SVG `<style>`; if your CSP restricts `font-src`, allow `data:`).

### Web worker (**empirically verified**)
- Browser: package itself spawns `new Worker(blobURL, {type:"module"})`; console `worker created: blob:http://127.0.0.1:.../...`. `page.on('worker')` fires.
- `workerURL` tested: `new D2({ workerURL: new URL("/node_modules/@terrastruct/d2/dist/browser/worker.js", location.href).href })` with `worker-src 'self'` → **OK `{ok:true,svgLength:2887}`**, request to that same-origin worker file, no external network. (Trailing 404 in my log = my test server's `/favicon.ico`.)
- **Nested worker inside a worker** (Node `worker_threads` test constructing `new D2()` inside a worker; README claims browser nested worker too):
  `worker result: {"ok":true,"svgLength":2825,"version":"v0.10.1"}`.
- **Node `worker_threads` tested** (`eval:true`, `await import("@terrastruct/d2")` inside worker, `new D2()`, `renderSVG`, `version`, `dispose`): **OK**. (Caveat observed: don't run Node with `--input-type=module` for `node -e` when `@terrastruct/d2` spawns its worker → `ERR_INPUT_TYPE_NOT_ALLOWED ... Worker encountered an error`. Use a `.mjs` file. Harmless for real bundled apps.)

### Sandboxed iframe (**empirically verified**, Chrome 158, `srcdoc` **and** `src`, http://127.0.0.1 static server, no external requests)
| iframe | result |
|---|---|
| no sandbox (`srcdoc` / `src`) | **OK** `{ok:true,version:"v0.10.1",svgLength:2887}` |
| `sandbox="allow-scripts"` **only** (opaque origin `null`) | **FAIL** `{"ok":false,"error":"D2 worker encountered an error"}`; `worker created: blob:null/...`; `Worker encountered an error` |
| `sandbox="allow-scripts allow-same-origin"` (`srcdoc` / `src`) | **OK** `{ok:true,..., origin:"http://127.0.0.1:PORT"}` |
- **Reason:** D2 spawns a **blob module worker**; in an opaque-origin sandboxed iframe (`allow-scripts` without `allow-same-origin`) the `blob:null/...` worker can't load/run. **Fix:** `allow-same-origin`, **or** in an opaque-origin sandbox avoid a blob worker — `workerURL` still needs same-origin worker scripts, which an opaque origin can't satisfy (**inferred from web platform rules + README CSP guidance; not separately runtime-tested inside an opaque-origin sandbox**). `allow-scripts` alone is **not sufficient**; `allow-scripts allow-same-origin` works; `allow-same-origin` must not be combined with untrusted content on a same-origin frame (web-platform note).
- No network is needed inside the sandbox; only `worker-src`/`wasm-unsafe-eval` CSP.
- **OpenChamber's actual extension webview sandbox flags were NOT verified** — this repo is empty (no SDK present) and no OpenChamber docs were fetched (network rules). Verify `sandbox`, `allow-same-origin`, CSP `script-src 'wasm-unsafe-eval'`, `worker-src`, and `allowedOrigins` in the real OpenChamber extension host before relying on in-webview rendering. If the host sandbox forbids workers/WASM, fallbacks are (a) render on a **non-sandboxed page/rail panel**, (b) render **host-side** (Node `@terrastruct/d2` in the extension's backend) and pass SVG to the webview, or (c) the R1 **local-service d2-CLI** fallback — still offline. *Not required by evidence here; the package itself is verified offline.*

---

## 3. API reference (from `index.d.ts` + README + observed)

### `class D2`
```ts
new D2(options?: { workerURL?: string | { readonly href: string } });
format(source: string): Promise<string>;                       // `d2 fmt`; rejects on syntax error
validate(input: string | ValidationRequest, options?: ValidationOptions): Promise<ValidationReport>;
renderSVG(input: string | CompileRequest, options?: CompileOptions): Promise<string>; // one worker call; rejects on invalid; **rejects if ascii:true**
compile(input: string | CompileRequest, options?: CompileOptions): Promise<CompileResponse>;
render(diagram: Diagram, options?: RenderOptions): Promise<string>;                 // render compiled diagram again w/ different options
encode(source: string): Promise<string>;  decode(encoded: string): Promise<string>; // playground URL (raw DEFLATE + base64url)
version(): Promise<string>;     // observed "v0.10.1"   (D2 core in WASM)
jsVersion(): Promise<string>;   // observed "0.3.0"     (D2.js package in WASM)
dispose(): Promise<void>;       // terminate worker; idempotent; rejects pending
```
Observed `format("a->b")` → `"a -> b\n"`. `renderSVG` output starts `<?xml version="1.0" encoding="utf-8"?><svg ...>` unless `noXMLTag`. Empty source `""` and `"hello"` render OK.

### `CompileOptions extends RenderOptions`
- `layout?: "dagre" | "elk" | "tala"` — **default `"dagre"`.** **`dagre` ✓, `elk` ✓, `tala` ✓ (all produce distinct SVG; see §Layout).**
- `animateDuration?` 0–600000 ms; `fontRegular?/fontItalic?/fontBold?/fontSemibold?: Uint8Array` (TTF; default embedded **Source Sans Pro**).
### `RenderOptions`
- `sketch?: boolean` (default `false`; pencil style; observed output length 11,384→57,958) **✓**
- `themeID?: number` (default `0`) **✓**; `darkThemeID?: number | null` (**emits `@media (prefers-color-scheme: dark){...}` overrides**; observed; default no dark media) **✓**
- `themeOverrides?: ThemeOverrides | null`; `darkThemeOverrides?: ThemeOverrides | null` (`n1..n5,n7,b1..b6,aa2,aa4,aa5,ab4,ab5`) — **read from types; not runtime-tested.**
- `center?: boolean` (false); `pad?: number` (100); `scale?: number` (`-1` fit; `0.5` half; …); `forceAppendix?: boolean` (`vars.d2-config.force-appendix`); `salt?: string`; `noXMLTag?: boolean`; `ascii?: boolean` (**renderSVG rejects**; `compile`+`render` for ASCII; `asciiMode:"standard"|"extended"`); `target?: string` (multi-board: `'*'`, `'layers.x.*'`, `'scenarios...'`; needs positive `animateInterval`); `animateInterval?`, `animateProgress?`, `animateProgressColor?`. *(`themeOverrides`, `scale`, `forceAppendix`, `center`, `target`, animation, `ascii`, `asciiMode`, fonts: from `index.d.ts`/README; `pad`, `noXMLTag`, `salt`, `sketch`, `themeID`, `darkThemeID`, `layout`, `noXMLTag` runtime-tested.)*
### `CompileRequest` `{ fs?: Record<string,string>; inputPath?: string; options?: CompileOptions }`
Virtual filesystem for `@import`s; `input.options` overrides 2nd arg. Observed `CompileResponse` keys: `diagram, renderOptions, fs, graph, inputPath`.
Merged default `renderOptions` observed: `{"pad":100,"sketch":false,"center":false,"themeID":0,"darkThemeID":null,"themeOverrides":null,"darkThemeOverrides":null,"scale":null,"forceAppendix":null,"target":null,"animateInterval":null,"animateProgress":null,"salt":null,"noXMLTag":null,"ascii":null,"asciiMode":null}`. `graph` keys: `name,isFolderOnly,ast,root,edges,objects,theme`.
### Two-step API (observed)
```js
const { diagram, renderOptions } = await d2.compile(source);
const svg = await d2.render(diagram, renderOptions);                 // same output
// or re-render with different theme/sketch/pad/layout-independent options; compiled diagram retained incl. custom fonts; serializable to JSON
```
`diagram`: `{name,isFolderOnly,shapes,connections,root,layers?,scenarios?,steps?,legend?,config?,customFonts?,...}`.
**Shape** (`ShapeBase`, observed keys include): `id`, `type`, `label`, `labelWidth/Height`, `labelPosition`, `pos`, `width`, `height`, `opacity`, `fill`, `stroke`, `strokeWidth`, `strokeDash`, `borderRadius`, `classes`, `link`, `tooltip`, `level`, `zIndex`, `shape`-specific fields (`fields/methods/columns` for sql_table/class, `icon`, ...). **`shape.id` = D2 key**, e.g. `network.server.api`.
**Connection** (observed keys): `id`, `src`, `dst`, `srcArrow`, `dstArrow`, `label`, `labelWidth/Height`, `labelPosition`, `labelPercentage`, `route`, `isCurve`, `stroke`, `strokeWidth`, `strokeDash`, `opacity`, `borderRadius`, `color`, `italic`, `bold`, `underline`, `link`, `tooltip`, `icon`, `animated`, `zIndex`, ... **`connection.id` = `network.server.(api -> db)[0]`, `src`/`dst` = `network.server.api`→`network.server.db`, `route` = `[{x,y},...]`.**

---

## 4. Layout engines (empirical)

`renderSVG(source, { layout })`, same nested source (`network` + 4 children + 4 edges):
```
layout dagre: OK, svg length 11384    viewBox="0 0 489 1119"     (default)
layout elk:   OK, svg length 11537    viewBox="0 0 499 1270"
layout tala:  OK, svg length 11247    viewBox="0 0 1349 563"     (distinct output; not silently aliased to dagre)
```
MD5s differ. Task asks **dagre/elk**; both verified. `tala` is accepted by this WASM build and yields distinct SVG; **TALA licensing/fidelity was not assessed** and TALA is not required. D2 source can also set `vars.d2-config.layout-engine`; `validate({layout})` checks engine-specific source.

---

## 5. Theme-awareness (empirical)

- `themeID: 1` (vs default `0`) changes palette classes (`stroke:#CBA6f7`, `fill-*` values, `N1/N2/B1/B3...` resolved colors in embedded `<style>`); `pad` honored.
- `darkThemeID: 200` adds `@media (prefers-color-scheme: dark){ .d2-<id> .fill-N1{fill:#CDD6F4} ... }`. Without `darkThemeID`, no `prefers-color-scheme` block. → **OpenChamber light/dark (R7) can be satisfied by re-rendering with `darkThemeID` or letting the embedded dark `@media` work; or re-render on theme switch.** (`themeID`/`darkThemeID` numbers = D2 theme ids; list not enumerated in package.)
- `sketch: true` hand-drawn style. `noXMLTag` for inline HTML embedding. `salt` for collision-free ids. Fonts embedded as `data:font/woff2;base64` `@font-face`; no external font fetch.

---

## 6. Error shape (captured from a deliberately invalid diagram)

### `renderSVG` / `compile` reject with a plain **`Error`** (not a custom class; `instanceof Error === true`, own keys `["stack","message"]`)
`message` is a **JSON string** containing an **array** of diagnostics:
```json
[
  { "range": "index,0:0:0-0:4:4", "errmsg": "index:1:1: connection missing destination" }
]
```
- `range`: `"<file>,<startLine>:<startColByte>:<startOffset>-<endLine>:<endColByte>:<endOffset>"` (byte columns in raw form; **0-based line in `range`**, `errmsg` is **1-based** `file:line:col`). Multiple diagnostics → multiple array elements. Example (`a -> b\nthis is not valid d2 syntax at all {{{`):
```json
[{"range":"index,1:36:43-1:38:45","errmsg":"index:2:37: invalid text beginning unquoted key"},
 {"range":"index,1:35:42-1:38:45","errmsg":"index:2:36: maps must be terminated with }"}]
```
- **Unclosed container** `a: {\n  b\n` → `[{"range":"index,0:3:3-2:0:9","errmsg":"index:1:4: maps must be terminated with }"}]`.
- **Dangling edge** `a -> ` → `[{"range":"index,0:0:0-0:4:4","errmsg":"index:1:1: connection missing destination"}]`.
- **Unknown shape** `a: {shape: not-a-shape}` → `... "index:1:12: unknown shape \"not-a-shape\"" ...`.
- **Unknown keyword** `a: {\n  style.nope: true\n}` → `... "index:2:9: invalid style keyword: \"nope\"" ...`.
- **Wrapper errors (string `message`, not JSON):** `D2 worker encountered an error`, `D2 WASM failed to initialize: <cause>`, `D2 instance has been disposed`. (Worker `onerror` rejects.)
- **`format(source)`** on invalid rejects with a **plain `index:LINE:COL: message`** string (not JSON): `format("a -> ")` → `index:1:1: connection missing destination`.
- **Gotcha observed:** `a -x-> b` is **VALID** — parsed as shape **`a -x`** connected `-> b` (`(a -x -&gt; b)[0]`); "invalid arrow" must be a real syntax error. `""` and `"hello"` are valid.

### Structured, **readable error display** — `d2.validate(...)` (better than parsing `message`; recommended for R5)
```ts
validate(input: string | { fs; inputPath?; options? }, options?: { layout?; warn?: ("unmatched-glob"|"overwritten-style")[] }): Promise<{
  format_version: string;                 // observed "1.0"
  valid: boolean;                          // source errors => false; warnings keep true
  error_count: number; warning_count: number;
  diagnostics: Array<{
    severity: "error" | "warning";
    code?: string; file?: string;
    line?: number; column?: number;        // **1-based; columns UTF-16 code units; match JS string indices**
    end_line?: number; end_column?: number;
    message: string;
  }>;
}>
```
Observed `a -> `:
```json
{"format_version":"1.0","valid":false,"error_count":1,"warning_count":0,
 "diagnostics":[{"severity":"error","file":"index","line":1,"column":1,"end_line":1,"end_column":5,"message":"connection missing destination"}]}
```
`validate` **does not run layout**; malformed request (e.g. missing `fs` entry) **rejects**; source errors **resolve** `valid:false`. Warnings leave `valid:true`. Also `d2.format()` syntax check. → **For R5, render in `try/catch`, surface `error.message`, and/or use `d2.validate()` for precise line/column squiggles + readable message; re-render last-good SVG on failure.**

---

## 7. SVG id / class mapping back to D2 keys (click handling for R2/R3) — sample markup

**Findings (D2 v0.10.1 output, empirical):**
1. **No `id` on shapes/edges.** Per-element identity is a **CSS class = base64 of the D2 key** on an outer `<g>`. SVG `id`s (`d2-<n>`, `mk-<n>-1low1sm_`, `mask`, `marker`) are **not** key mapping.
2. **Shape:** `<g class="bmV0d29yay5zZXJ2ZXIuYXBp">` → base64-decode → **`network.server.api`** (matches `Shape.id`, containers included: `network`, `network.server`, `network.client`, `network.server.db`, `monitoring`; children are siblings, not nested inside parent `<g>`). Inner `<g class="shape">` holds geometry; label is `<text class="text...">`.
3. **Edge:** `<g class="bmV0d29yay4oY2xpZW50IC0mZ3Q7IHNlcnZlci5hcGkpWzBd">` → base64-decode → **`network.(client -&gt; server.api)[0]`**. **Two parallel edges share endpoints** → `[0]`, `[1]`. `-&gt;` is **HTML-escaped `->` *inside* the base64** (attribute itself needs no `&amp;`). **Unescape `&gt;`→`>`, `&lt;`→`<`, `&amp;`→`&` after base64-decode.** Compare to `Connection.id` (`network.(client -> server.api)[0]`, `->` unescaped) from `compile()`. Container-edge `network.server.(api -> db)[0]`; `network.(network -> monitoring)[0]`→`(network -> monitoring)[0]`. `src`/`dst` recoverable by parsing `(<src> -&gt; <dst>)[n]`, or just read `Connection.src/dst`.
4. **Other stable classes:** `shape`, `connection`, `text`, `text-bold`, `text-italic`, `fill-N1/N2/N7`, `stroke-B1`, `fill-B1/B3/B4/B5/B6`, `fill-AA5`, `fill-*`, `stroke-*`, `appendix`, `d2-svg`, `d2-<n>`. **No `data-*` attributes.** `<mask>`/`<marker>` use `url(#id)`. Labels are `<text>` inside the keyed `<g>`, **not** separately keyed; shape labels `<text class="text|text-bold fill-N1">`, edge labels `<text class="text-italic fill-N2">` inside edge `<g>`; `<marker>` arrowhead `<polygon class="connection fill-B1">`.
5. **Root:** `<svg class="d2-<n> d2-svg" ... data-d2-version="v0.10.1" viewBox=...>`; embedded `<style>` scopes everything under `.d2-<n>`. `<?xml ...?>` unless `noXMLTag`.
6. **`id`s (`d2-<n>`, `mk-<n>-...`):** `<n>` is a **per-instance random seed** (observed: `d2-2096294178` vs `d2-2044524636` across processes; **stable within one D2 instance**, two renders same process → same `<n>`; `1low1sm_` constant). **`salt` makes `<n>` deterministic across instances/processes** (`salt:"mysalt"`→`d2-192918346`, stable; `salt:"other"`→`d2-928363022`; `salt:"S"`→`d2-3856301981`; observed literal salt **not** appended despite README wording — it feeds the hash). **Do not use SVG `id` for key mapping.** Use `salt` when you need stable `id`s for `<defs>` references; **base64 class is always stable.** `mask="url(#d2-<n>)"`/`marker-end="url(#mk-<n>-1low1sm_)"` reference those ids → fix `<n>` via `salt` if re-rendering into one document, or scope CSS per instance.
7. **Click-handling recipe (R2/R3) — runtime-tested in Chrome 158 against rendered SVG + `compile()` ids:** keyed class is on the **outer `g`**; inner is `<g class="shape">` / `<path class="connection...">`, so **walk up `g.parentElement`.**
```js
const unesc = k => k.replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
const decode = c => { try { return atob(c); } catch { return null; } };   // Node: Buffer.from(c,'base64').toString('utf8')
const known = new Set([...diagram.shapes.map(s => s.id), ...diagram.connections.map(c => c.id)]);
function keyed(el) {
  let g = el.closest('g');
  while (g) {
    for (const c of g.classList) { const k = decode(c); if (k && known.has(unesc(k))) return { key: unesc(k), el: g }; }
    g = g.parentElement?.closest?.('g') ?? null;
  }
  return null;
}
svg.addEventListener('click', e => { const r = keyed(e.target); if (r) onPick(r.key, known.has(r.key)); });
```
Observed output `{key:"network.server.api"}` / `{key:"network.(client -> server.api)[0]", isEdge:true}` matching `compile()`. `atob` browser / `Buffer` Node.

### Sample markup (from `renderSVG(...)`, trimmed; `d2-2096294178` = per-instance id)
```xml
<?xml version="1.0" encoding="utf-8"?>
<svg xmlns="http://www.w3.org/2000/svg" data-d2-version="v0.10.1" preserveAspectRatio="xMinYMin meet" viewBox="0 0 489 1119">
  <svg class="d2-2096294178 d2-svg" width="489" height="1119" viewBox="-93 -121 489 1119">
    <rect x="-93" y="-121" width="489" height="1119" fill="#FFFFFF" class=" fill-N7" stroke-width="0"/>
    <style>.d2-2096294178 .text{font-family:d2-2096294178-font-regular}@font-face{font-family:d2-2096294178-font-regular;src:url(data:font/woff2;base64,d09GMgABAAAA...)}...</style>

    <!-- container shape: key "network" => base64 "bmV0d29yaw==" -->
    <g class="bmV0d29yaw==">
      <g class="shape"><rect x="8" y="20" width="287" height="632" stroke="#0D32B2" fill="#E3E9FD" class=" stroke-B1 fill-B4" style="stroke-width:2;"/></g>
      <text x="151.5" y="7" fill="#0A0F25" class="text fill-N1" style="text-anchor:middle;font-size:28px">Network</text>
    </g>

    <!-- nested shape: key "network.server.api" => base64 "bmV0d29yay5zZXJ2ZXIuYXBp" -->
    <g class="bmV0d29yay5zZXJ2ZXIuYXBp">
      <g class="shape"><rect x="119" y="287" width="69" height="66" stroke="#0D32B2" fill="#F7F8FE" class=" stroke-B1 fill-B6" style="stroke-width:2;"/></g>
      <text x="153.5" y="325.5" fill="#0A0F25" class="text-bold fill-N1" style="text-anchor:middle;font-size:16px">API</text>
    </g>

    <!-- edge key "network.server.(api -> db)[0]" => base64 "bmV0d29yay5zZXJ2ZXIuKGFwaSAtJmd0OyBkYilbMF0=" (note -&gt; inside base64) -->
    <g class="bmV0d29yay5zZXJ2ZXIuKGFwaSAtJmd0OyBkYilbMF0=">
      <marker id="mk-2096294178-1low1sm_" markerWidth="10" markerHeight="12" refX="7" refY="6" viewBox="0 0 10 12" orient="auto" markerUnits="userSpaceOnUse"><polygon points="0,0 10,6 0,12" fill="#0D32B2" class="connection fill-B1" stroke-width="2"/></marker>
      <path d="M 153.5 354.5 C ... 154 474" stroke="#0D32B2" fill="none" class="connection stroke-B1" style="stroke-width:2;" marker-end="url(#mk-2096294178-1low1sm_)" mask="url(#d2-2096294178)"/>
      <text x="153.5" y="419" fill="#676C7E" class="text-italic fill-N2" style="text-anchor:middle;font-size:16px">query</text>
    </g>
    ...
    <mask id="d2-2096294178" maskUnits="userSpaceOnUse" ...>...</mask>
  </svg>
</svg>
```
base64 decodes (`atob`, no HTML-unescape needed for shape keys; unescape `-&gt;` for edges):
```
bmV0d29yaw==                                     => network
bmV0d29yay5zZXJ2ZXIuYXBp                         => network.server.api
bmV0d29yay5zZXJ2ZXIuZGI=                         => network.server.db
bmV0d29yay4oY2xpZW50IC0mZ3Q7IHNlcnZlci5hcGkpWzBd => network.(client -&gt; server.api)[0]
bmV0d29yay5zZXJ2ZXIuKGFwaSAtJmd0OyBkYilbMF0=     => network.server.(api -&gt; db)[0]
KG5ldHdvcmsgLSZndDsgbW9uaXRvcmluZylbMF0=         => (network -&gt; monitoring)[0]
```

---

## 8. Rendering valid + invalid diagram — exact runnable Node script (what was executed)

`render.mjs` (valid) and `invalid.mjs` (invalid) in the test project; minimal core:

```js
// npm init -y && npm install @terrastruct/d2   (node + npm via mise; Node >= worker_threads)
import { D2 } from "@terrastruct/d2";

const d2 = new D2();                                   // spins up worker + WASM (async inside; first call awaits ready)
try {
  console.log(await d2.version());                     // v0.10.1
  console.log(await d2.jsVersion());                   // 0.3.0

  const source = `network: Network {
    direction: right
    client: Client {shape: person}
    server: Server { api: API; db: DB {shape: cylinder}; api -> db: query }
    client -> server.api: HTTP request
    client -> server.api: HTTP response
  }
  network -> monitoring: metrics
  monitoring: Monitoring {shape: cloud}`;

  // one-shot
  const svg = await d2.renderSVG(source, {
    layout: "dagre",          // "dagre" | "elk" | "tala"; default dagre
    themeID: 0, darkThemeID: 200, sketch: false,
    pad: 100, center: false, scale: -1, noXMLTag: true, salt: "network",
  });

  // two-step
  const { diagram, renderOptions } = await d2.compile(source);
  const svg2 = await d2.render(diagram, renderOptions);
  const svg3 = await d2.render(diagram, { ...renderOptions, sketch: true, themeID: 1 });   // re-render, no recompile

  // structured validation for readable errors (line/column)
  const report = await d2.validate(source);            // {valid, diagnostics:[{severity,line,column,end_line,end_column,message,...}]}

  // formatting
  const formatted = await d2.format("a->b");           // "a -> b\n"
} finally { await d2.dispose(); }

// invalid:
try { await d2.renderSVG("a -> "); }
catch (e) { /* e instanceof Error; e.message === '[{"range":"index,0:0:0-0:4:4","errmsg":"index:1:1: connection missing destination"}]' */ }
```

### Real captured output (trimmed)
```
d2.version()   = v0.10.1
d2.jsVersion() = 0.3.0

== compile() ==
shapes: 6 connections: 4
shape ids: network, network.client, network.server, network.server.api, network.server.db, monitoring
connection ids: network.server.(api -> db)[0] | network.(client -> server.api)[0] | network.(client -> server.api)[1] | (network -> monitoring)[0]
renderOptions merged: {"pad":100,"sketch":false,"center":false,"themeID":0,"darkThemeID":null,...,"salt":null,"noXMLTag":null,...}
graph keys: name,isFolderOnly,ast,root,edges,objects,theme

== renderSVG default ==   svg length: 11384
<?xml version="1.0" encoding="utf-8"?><svg ... data-d2-version="v0.10.1" ... viewBox="0 0 489 1119"><svg class="d2-2096294178 d2-svg" ...>
themed svg length: 11395 | sketch svg length: 57958
layout dagre: OK 11384 | layout elk: OK 11537 | layout tala: OK 11247
all ids: ["mk-2096294178-1low1sm_","d2-2096294178"]
all classes: ["fill-N7","stroke-B1 fill-AA5","stroke-B1 fill-B3",...,"connection fill-B1","connection stroke-B1","d2-... d2-svg","shape","text fill-N1","text-bold fill-N1","text-italic fill-N2", <base64 key classes>...]
data-* attrs: []
format: "a -> b\n"   noXMLTag startsWith <svg: true
```

### Layout-engine numbers
```
dagre viewBox="0 0 489 1119"  (11384)   elk viewBox="0 0 499 1270" (11537)   tala viewBox="0 0 1349 563" (11247)
```

---

## 9. d2 CLI check (informational only; **not installed**, **not used**)
```sh
$ which d2
/opt/homebrew/bin/d2
$ d2 --version
v0.10.1
```
Same D2 core version as the WASM build. Task constraint honored: no install, no rendering via CLI. (Package also ships a **`d2-svg`** WASM CLI; native `d2` needed only for PNG/PDF, per README. R1's CLI fallback would target this `d2` if ever needed.)

---

## 10. What was NOT verified (honesty)
- **Actual OpenChamber extension webview sandbox/CSP flags** (this repo has no OpenChamber SDK; no SDK docs fetched; network rules). The sandboxed-iframe/CSP/worker results above are from my own Chrome 158 tests approximating restrictive conditions, not from inside OpenChamber. (Product requirement R1 says verify SDK support for rendering in a page/rail panel and **D2 code blocks in agent replies** — that SDK check belongs to the extension implementation; **not tested here**, repo empty.)
- `@d2lang/d2` renamed package (only `@terrastruct/d2` installed, per task).
- `themeOverrides/darkThemeOverrides`, `target`, `forceAppendix`, `scale`, `center`, `animate*`, `ascii*`, custom TTF fonts, `encode/decode`, `validate({warn})`, `CompileRequest.fs` imports — read from `index.d.ts`/README; not all runtime-tested. `noXMLTag`, `salt`, `pad`, `sketch`, `themeID`, `darkThemeID`, `layout`, `format`, `validate`, `compile`, `render`, `dispose`, `version`, `jsVersion` **were** runtime-tested.
- `tala` licensing/fidelity; `tala` produced distinct SVG here but native-TALA quality not assessed.
- **PNG export** not tested (`renderSVG` → SVG only; `renderSVG(...,{ascii:true})` rejects; PNG would be canvas rasterization of the SVG in the page, or native `d2`, for R7; SVG export is native).
- `workerURL` tested on http localhost with CSP `worker-src 'self'`; **not** tested inside an opaque-origin sandboxed iframe (inferred blocked).
- Exact D2 theme-id list; D2 source-level features (`@import`, layers/scenarios/steps, `vars.d2-config`, `classes`, `sql_table`, `class`, markdown, `link`, `tooltip`, `icon`, `style`…) — engine supports them (compile output exposes them) but not individually exercised; `CompileRequest.fs` virtual FS read from docs.
- No telemetry/network exists in the package to disable (grep + request capture); R6 offline satisfied for rendering, but my **empirical browser tests used a localhost static server** (`http://127.0.0.1`, no external requests; `file://` variant also tested). Product must still avoid its own network use (R6).

---

## Evidence appendix — exact commands run (real outputs, trimmed)

### Environment / scaffolding
```sh
# node/npm NOT on bare PATH; mise toolchain used. `d2` CLI present.
node --version            # sh: node: command not found
mise exec -- node --version   # v26.14.0
mise exec -- npm --version    # 11.21.3
mise which node           # ~/.local/share/mise/installs/node/lts/bin/node
which d2                  # /opt/homebrew/bin/d2
d2 --version              # v0.10.1
git check-ignore -v .scratch  # .git/info/exclude:7:.scratch/  .scratch   (scratch gitignored; nothing committed)

mkdir -p .scratch/d2-wasm-test && cd .scratch/d2-wasm-test
mise exec -- npm init -y
mise exec -- npm install @terrastruct/d2        # added 1 package, audited 2 packages, 0 vulnerabilities
mise exec -- npm install playwright             # added 2 packages, 0 vulnerabilities   (browser test only)
```

### Package inspection
```sh
cat node_modules/@terrastruct/d2/package.json
ls node_modules/@terrastruct/d2/dist/{node-esm,node-cjs,browser,wasm}
# dist/browser/index.js 5422867  dist/browser/worker.js 171169  dist/node-esm/*.js 3633/2779  dist/node-cjs/*.js 4056/3201
# dist/wasm/d2.wasm 11585917  dist/wasm/wasm_exec.js 18192
grep -oE 'fetch\(|XMLHttpRequest|https?://' dist/browser/*.js dist/node-esm/*.js dist/node-cjs/*.js   # no fetch/XHR; 2 doc URLs in comments
grep -oE 'async function q\(f\)\{[^}]*\}' dist/browser/index.js    # async function q(f){if(f==="./d2.wasm")return g;return null}
grep -oE 'var g="[A-Za-z0-9+/=]{20}' dist/browser/index.js         # var g="y///Nf/z+b43Z7eSER+Tn6SLE...
grep -c '</script' dist/browser/index.js                            # 0
tail -c 100 dist/browser/index.js                                   # ...export{d as D2};
```

### Node render (`mise exec -- node render.mjs`, `inspect.mjs`, `invalid.mjs`, `worker-test.mjs`, `t-salt.mjs`)
Outputs in §3/§4/§5/§6/§7. Node `worker_threads` test → `worker result: {"ok":true,"svgLength":2825,"version":"v0.10.1"}`.
Gotcha: `node --input-type=module -e "..."` + `@terrastruct/d2` → `ERR_INPUT_TYPE_NOT_ALLOWED` + `Worker (node) encountered an error`; use a `.mjs` file.

### Browser tests (Playwright + system Chrome 158.0.8127.108 headless; own `node:http` static server on 127.0.0.1; `TMPDIR` inside repo; no external requests captured)
Self-contained page built by transforming `dist/browser/index.js` (`export{d as D2};` → `window.D2=d;`; bundle contains no `</script`).

**D2 in main page (no iframe), http://127.0.0.1, CSP `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self'`:**
```
PAGE RESULT: {"ok":true,"version":"v0.10.1","svgLength":2887}
EXTERNAL NETWORK REQUESTS: []   REQUESTS: [page, blob:http://127.0.0.1:PORT/...]   (trailing 404 = test server /favicon.ico)
CONSOLE: worker created: blob:... ; (no pageerror)
```

**iframe matrix (`src` + `srcdoc`; no external requests):**
```
no sandbox                                   => {"ok":true,"version":"v0.10.1","svgLength":2887,"origin":"http://127.0.0.1:PORT"}
sandbox="allow-scripts"                       => {"ok":false,"error":"D2 worker encountered an error"}   worker created: blob:null/... (+404)
sandbox="allow-scripts allow-same-origin"     => {"ok":true,...}
```
**and `srcdoc`-embedded variant of my sandboxed test:** `script-ran` received, then `D2 worker encountered an error` for `allow-scripts` only; OK with `allow-same-origin`; no-sandbox OK.

**CSP matrix (sandboxed `allow-scripts allow-same-origin` + `srcdoc`):**
```
script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self' blob:   => {"ok":true,"svgLength":2887}
script-src 'self' 'unsafe-inline';                   worker-src 'self' blob:   => FAIL D2 WASM failed to initialize: WebAssembly.instantiate(): CSP violation ... 'unsafe-eval' not allowed
script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self'        => FAIL D2 worker encountered an error  (blob blocked)
script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self' blob:  => {"ok":true,"svgLength":2887}
```

**workerURL + `worker-src 'self'`:**
```
new D2({workerURL: <same-origin .../dist/browser/worker.js>})  +  CSP script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self'
=> PAGE RESULT {"ok":true,"svgLength":2887} ; request: /node_modules/@terrastruct/d2/dist/browser/worker.js ; EXTERNAL NETWORK REQUESTS: []
```

**`file://` note (empirical, Chrome 158):** `file://` **main-page** `d2-page.html` → `{"ok":false,"error":"D2 worker encountered an error"}` (`Worker encountered an error`; no external requests). `file://` + sandboxed `srcdoc` → same. **Use http(s) same-origin.** Earlier `file://` + `--dump-dom` headless attempt also didn't render. (Blob worker + WASM itself needs no network; the failure is **worker-script loading on the `null`/`file://` origin**, not WASM fetching.)

### Offline proof
`grep` (no `fetch`/XHR; only comment URLs) **+** Playwright `page.on('request')` + `browser_network_requests`: `EXTERNAL NETWORK REQUESTS: []`, `ALL REQUESTS COUNT: 1–2` (page + `blob:` worker); only `blob:`/`data:`/same-origin requests. No `.wasm` network request in browser; Node reads `dist/wasm/d2.wasm` from disk. No telemetry in package. → **R6 offline satisfied; nothing to disable.**

---

## 11. Implications for "D2 Diagrams" extension requirements (from this check only)

- **R1:** in-browser `@terrastruct/d2` WASM render to interactive SVG — **feasible, offline, preferred; no CLI fallback needed** for SVG. `.d2` files: read text → `renderSVG`. Agent-reply D2 blocks → `renderSVG` on fenced `d2` content (OpenChamber SDK block support **not verified** here). Theme/keyboard/pan-zoom/export are app-side on top of SVG.
- **R2/R3:** stable base64-key classes (`g` outer) + `compile()` `shape.id`/`connection.id`/`src`/`dst` → click→node/edge→context (node id, label, D2 path, surrounding source); agent→highlight/annotate = add classes/wrapper; agent→`d2_propose_edit` diff = string diff on source; re-render accepted edit. Suggested annotation convention should key off **D2 key**, not SVG `id`; **`salt` per diagram**; `noXMLTag`.
- **R4/R5:** annotations sidecar (app-side); editing + **`d2.validate()`** structured diagnostics + `renderSVG` error + last-good render; `d2.format()`.
- **R6:** no network/telemetry in `@terrastruct/d2`; satisfy host CSP (`wasm-unsafe-eval`, `worker-src`, sandbox `allow-same-origin`, `font-src data:`); no reads/writes outside project; WASM asset shipped in package.
- **R7:** `themeID` + `darkThemeID` (`prefers-color-scheme: dark`) or re-render on OpenChamber light/dark; `sketch`; SVG→canvas→PNG app-side / `noXMLTag`; keyboard/a11y app-side.
```
