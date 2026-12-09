# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.2] - 2026-12-09

### Changed

- **Compact chat preview.** `D2Diagram` blocks render a fixed ~320px fitted preview, no panel toolbar clutter. Large diagrams (15+ nodes/containers or size threshold) show `Large diagram · N nodes`. Node click still offers Ask / Annotate; wheel interaction starts only after preview click. Manifest `contributes.blocks.height` 320.
- **Open in panel.** Chat preview adds **Open in panel**. File form opens that `.d2`; inline-source form opens in-memory source; no project `.d2` write until user picks **Save**. Save on inline diagram writes an unused project `.d2`; it never overwrites. 
- **Shared pending-open hand-off.** The chat block writes the `openchamber-d2.pending-open` extension-storage record (file or source) and calls `openSurface("plugin:openchamber-d2")`; no SDK direct file target in OpenChamber 2.9.0. **Nothing is ever written to the project root.** `d2_open(path)` runs inside OpenCode and cannot reach extension storage, so it leaves a record in the OS temp dir (`<tmpdir>/openchamber-d2/pending-<sha256(project path)>.json`, mode 600) that the extension service hands over via `POST /pending-open` (read + delete). Records older than 60 s are dropped (storage and temp). The panel reads + clears on open/ready/directory/`focus`/`visibilitychange` and polls extension storage every 1.5 s only while visible (the SDK has no storage change event; a click in the chat iframe does not focus the panel), so an already-open panel switches. The extension service is asked only on open/focus/visible and for 45 s after; an idle open panel makes no service requests, so the service can idle-stop.
- **`d2_open`** output clarifies shared pending-open, correct `D2Diagram`, panel fallback.
- **Agent guidance.** Skill + contributed `D2_INSTRUCTIONS`: big diagrams write `.d2`, use file form + Open in panel, not long inline source; `d2_open`.
- **Screenshots.** `docs/screenshots/chat-preview.png`, `docs/screenshots/chat-open-in-panel.png`, `chat-open-in-panel-already-open.png`, `chat-inline-source-open.png`, `docs/screenshots/canvas-first-closed.png`, `docs/screenshots/canvas-first-source-open.png`, `docs/screenshots/canvas-first-error.png`; no host popups / personal data. (`chat-diagram`, `chat-diagram-popover`, retained.)

### Fixed

- **Fit fills the panel.** Root cause: the narrow-surface rule `.d2-render-wrap { height: max(300px, 58vh) }` beat `inset: 0`, so the canvas was only 58% of the panel tall and Fit centred the diagram in that box (top half). The canvas-first wrap now resets `height: auto`. Fit also keeps clear of the floating toolbar (`fitInsets`), centres on both axes in the free area, and re-fits from a `ResizeObserver` and the first animation frames until the user pans or zooms (Fit re-arms it). A wide diagram in a tall panel is width-limited by design: it uses the full width minus padding and is vertically centred.
- **No `.d2-pending-open.json` in user projects** (it showed up in `git status`). See hand-off above; `PENDING_OPEN_PROJECT_FILE` removed.

### Proof

- Isolated OpenChamber 2.9.0 (scratch HOME, own port, stopped afterwards); big architecture diagram session + inline-source session. Screenshots `docs/screenshots/chat-preview.png`, `chat-open-in-panel.png` (diagram fills the panel width, centred), `chat-open-in-panel-already-open.png` (panel on another file switches after clicking Open in panel in chat), `chat-inline-source-open.png`. `git status --short` in a sample project after `d2_open`: empty.

## [0.1.1] - 2026-12-09

### Changed

- **Canvas-first panel.** Full-bleed diagram canvas (no card frame); pan / wheel / ctrl-cmd+wheel / pinch zoom; fit on open. Compact floating icon toolbar (title + aria-label); **Open / Paste / Save / SVG / PNG / Settings** in an overflow menu; separate **− % + Fit** zoom; engine badge moved to Settings + tooltip. Hidden resizable **D2 source** drawer (**Ctrl/Cmd+.** or source toggle; right drawer; bottom sheet when narrow; per-user open + size persistence); auto-opens on render error with readable diagnostics; source hidden by default. Click node/container/edge for **Ask**, **Annotate**, **Edit source**; annotation markers; highlight + accept/reject proposals; keyboard shortcuts; light/dark host themes. Lazy engine, shared `ui/chunks/d2-engine.js`, SVG cache, render debounce unchanged.
- **Chat `D2Diagram`.** Correct emission is an `openui-lang` fence containing `root = Stack([D2Diagram(...)])`; bare calls render as plain text. Positional-only args (no `name=value`); order `file`, `source`, `title`; ≤3; `file` wins over `source`. Source form accepts multi-line D2 containing quotes and `\n`; inside an openui-lang string escape actual newline `\n`, `"` `\"`, `\` `\\`; D2 `\n` inside D2 quoted labels needs `\\n`. `.d2` file form preferred. Click rendered elements for Ask / Annotate / Edit source; annotations + highlights + proposals preserved.
- **Screenshots.** `docs/screenshots/canvas-first-closed.png`, `canvas-first-source-open.png`, `canvas-first-error.png`, `chat-diagram.png`, `chat-diagram-popover.png`, captured in isolated OpenChamber 2.9.0. Canvas-first screenshots in README.

### Fixed

- **File paths.** `D2Diagram("examples/architectram.d2")` placeholder replaced. Project-relative `.d2` `file` resolves against session directory or project directory; NOT_FOUND retries through extension service checking session dir + discovered project root, inside those roots. See `D2Diagram("examples/architecture.d2")`.
- **`d2_open(path)`.** New OpenCode plugin tool. Since the extension SDK cannot open a specific extension-panel file, returns exact `openui-lang` / `D2Diagram` emit instructions + D2 Diagrams → Open → `path` fallback (or a link when supported); project-relative `.d2`; rejects absolute / `..` / forbidden paths.
- **Skill + agent instructions.** `skills/d2-annotations` + contributed `D2_INSTRUCTIONS` tell agents to (a) write a `.d2` file, (b) emit exact `D2Diagram` syntax, (c) fall back to `d2_open`; `d2_*` matcher; instructions ≤4096 chars.

### Proof

- NEW isolated OpenChamber 2.9.0 session, free model: `show me a diagram of a web app with an API and a database` rendered `diagrams/web-app.d2` inline; click opened **Ask about this** / **Annotate** / **Edit source**. Seeded renders verified file + multi-line source + `\n` + quotes + session/project-directory resolution.


### Fixed

- **Chat block `D2Diagram` (OC 2.9.0).** OpenChamber's openui-lang block parser is **positional-only**: documented `name=value` (`file=`/`source=`/`title=`) was rejected with `Undefined names` / `takes N arg(s)`. Docs (`README`, `docs/DESIGN.md` §4.6, `package.json`) now show `D2Diagram(<file>)`, `D2Diagram(<file>, "", <title>)`, `D2Diagram("", <source>, <title>)`; order `file`,`source`,`title`, ≤3 args.
- **Block file mode "Cannot open …: not a file".** `app.open` no longer requires `stat.kind === 'file'`; a `directory` is still rejected, but `kind: 'other'`/`'missing'`/a stat failure now falls through to `readText`, which surfaces the real read error (a sandboxed block frame can report a readable file imprecisely).
- **CSP in block frames.** Removed the strict `<meta http-equiv="Content-Security-Policy" … script-src 'self' 'wasm-unsafe-eval' …>` from `ui/block.html`. It intersected with the host guest-frame CSP and blocked host-injected inline bootstrap scripts (and `new Function`/blob workers). Now no meta CSP, matching `ui/index.html`.
- **docs/perf.md** shared-chunk size corrected to match a fresh `scripts/build.mjs` build.

### Changed

- Documentation refreshed to match the code as it is now (`README.md`, `docs/LISTING.md`, `docs/SUBMISSION.md`):
  - Rendering tiers stated exactly: default order is `wasm-blob` (in-page `@terrastruct/d2` WASM; in OpenChamber's opaque-origin guest frame the package's own bundled worker source runs on the main thread instead of a `blob:` worker) then `service`. The optional `wasm-worker` tier (`ui/d2-worker.js`, `scripts/build.mjs --with-worker`) is not shipped by the default build.
  - Service fallback stated exactly: the contributed service renders with the **same WASM engine's Node build** (`POST /render`, one render at a time, 15 s timeout) — **not** the `d2` CLI, with no `exec`/`sockets` and no subprocess. The engine package is not bundled into `service/main.js`; it is loaded at run time by dynamic `import("@terrastruct/d2")` from `node_modules` next to the extension, so the tier needs dependencies installed in a folder install and answers `D2_NOT_FOUND` with instructions otherwise.
  - Install steps corrected to the exercised folder path (Settings → Extensions → Add extension → absolute folder path → Add → approve permissions).
  - Build/test commands documented for both npm and Bun (direct Bun entrypoints are required where `node`/`npm` are not on `PATH`, because the `package.json` scripts shell out to them). Verified 2026-12-06 with Bun 1.3.10: `tsc --noEmit` clean, `scripts/build.mjs` → `build OK`, vitest **351 tests passed (31 files)** (up from 287), and `manifest OK` / `offline OK (94 files scanned)` / `plugin OK`.
  - Screenshots re-captured in an installed OpenChamber from an examples-only project (`engine: wasm-blob`): light, dark, ask popover, annotations, proposed edit, invalid error (with working `d2_*` tool calls in chat) and a large diagram, all embedded in `README.md`.
  - Agent tools, sidecar format (`openchamber-d2.annotations`, version 1) and privacy claims (offline, no telemetry) re-checked against `src/plugin/`, `src/shared/types.ts` and `src/service/`.
- Added a "Built with AI agents" note. Added `CONTRIBUTING.md` and `.github/ISSUE_TEMPLATE/bug_report.md`. `README.md` rewritten as a professional open-source README.
- Repository URL and support contact set: `package.json` `repository`/`homepage`/`bugs`, `README.md`, `docs/LISTING.md`, `docs/SUBMISSION.md` → https://github.com/Rahulsharma0810/openchamber-d2 ; support https://github.com/Rahulsharma0810/openchamber-d2/issues.

### Fixed

- In-page WASM never started inside the OpenChamber guest frame (`sandbox="allow-scripts"`, opaque origin: a `blob:` worker cannot start), so every diagram rendered through the `service` engine. The engine now runs the package's own bundled worker source on the main thread in that frame (and retries that way if a real worker fails to start). The badge shows `engine: wasm-blob`.
- Real mouse clicks on a node did nothing: the viewport captured the pointer on every `pointerdown`, which retargets the `click` to the root `<svg>`. The pointer is now captured only once a drag starts, the click that ends a drag is swallowed, and the selection layer also hit-tests by position.
- The agent tools (`d2_*`) were absent: the plugin passed a skill without `path` to `ctx.skill.transform`, OpenCode raised `SchemaError: Missing key at ["path"]` inside its own pipeline and disabled the whole plugin. The plugin no longer registers a skill (`contributes.skills` already ships it), guards each `editor.add`, and logs registration problems instead of swallowing them. Tools are registered under the `d2` namespace with bare names so the exposed ids are `d2_highlight` etc. (not `d2_d2_highlight`), and `d2_annotate` has a top-level object schema.
- The actions popover rendered over the panel header and file list: `interaction.css` was never part of the shipped `ui/main.css`. `ui/main.css` is now generated by the build from `src/ui/app.css` + `src/interaction/interaction.css`, and the popover is anchored next to the clicked node.
- Fit: the diagram re-fits when its container is resized (until the user pans or zooms), and narrow surfaces (rail panel) show the diagram first at a usable height instead of squeezing it between the file picker and the editor.

## [0.1.0] - 2026-12-06

First public release (not yet listed in the OpenChamber extension catalogue).

### Added

- Rail panel, page and inline block that render `.d2` files from the project as interactive SVG, with pan, zoom, fit and keyboard navigation.
- D2 rendering with the bundled `@terrastruct/d2` 0.3.0 WebAssembly engine, offline. Tiers: in-page `wasm-blob` (package `blob:` worker, or its bundled worker source run on the main thread in OpenChamber's opaque-origin guest frame), then the contributed local service rendering with the same engine's Node build (no `d2` CLI; loaded from `node_modules` next to the extension at run time). An optional same-origin `wasm-worker` tier exists behind `scripts/build.mjs --with-worker` and is not shipped by default.
- Readable D2 errors with line numbers; the last good render stays on screen.
- Source pane beside the diagram, with live re-rendering and save.
- Ask about a node, container or edge: a prompt with the element id, label, D2 path and surrounding source, inserted into the composer (or sent, with the `prompt` permission).
- Annotations on elements: note, status tag, colour, comment thread and resolve.
- Agent highlights that expire, and a `clear` option.
- Agent edit proposals as unified diffs, accepted or rejected by the user. Accepted edits are written to the `.d2` file.
- Persistence in host storage and in the `<file>.d2.annotations.json` sidecar.
- OpenCode plugin tools: `d2_read_annotations`, `d2_annotate`, `d2_highlight`, `d2_propose_edit`.
- `d2-annotations` skill and agent instructions documenting the convention.
- `D2Diagram` block for showing a diagram inline in an agent reply (experimental, see Known issues).
- Light and dark themes that follow OpenChamber.
- SVG and PNG export.
- Manifest, build and check scripts (`npm run build`, `npm test`, `npm run check`).

### Known issues

- **`D2Diagram` chat block is experimental in OpenChamber 2.9.0.** Agent replies containing `D2Diagram(...)` often render as plain text instead of the block, and the file form (`D2Diagram("examples/architecture.d2")`) can show "file not found" because the block frame's directory context does not match the project. Use the rail panel or page for reliable rendering.

### Performance

Measured on this repository with Bun 1.3.10, macOS arm64; full method, baselines and raw output in `docs/perf.md`. Fresh minified `scripts/build.mjs`; headless TTFSVG via `scripts/measure-ttfsvg.mjs` (`wasm-blob`, happy-dom, engine init + render + sanitise + view); single-run samples, treat deltas as signal.

- **Engine shipped once.** `@terrastruct/d2` WASM no longer inlined into both pages; one shared `ui/chunks/d2-engine.js` **5,423,104 B** + shared app chunk ~232,416 B; page shells `ui/main.js` **1,206 B** / `ui/block.js` **2,012 B** (were ~5.65 MB each); `service/main.js` 24,198 B; `plugin/index.js` 54,701 B. ~5.6 MB less first-paint per page.
- **Lazy engine init.** Dynamic `import` only on first render; one engine instance per frame; reply blocks defer via `IntersectionObserver` (200 px); engine init first trivial render **144.53 ms** (was 203.56 ms).
- **Rendered-SVG cache.** In-memory LRU bound 32, keyed `sha256(source + theme + layout)`. `examples/architecture.d2` (32 elements, 986 B): cold **165.17 ms** / warm **6.07 ms** / repeat **8.03 ms** (was 163.73 / 31.33 / 29.27). `examples/large.d2` (348 elements, 7,974 B): cold **295.73 ms** / warm **121.54 ms** / repeat **116.83 ms** (was 293.19 / 223.8 / 208.51). Cold TTFSVG ~unchanged; warm + repeats much faster.
- **Live re-render.** Debounce 500 ms; pauses above 50k source chars or 500 nodes with manual Render. `dagre` default; `elk` optional.
- **Service idle.** Watcher reacts to `fs.watch` (200 ms debounce, slow rescan only if unavailable, skips dot-dirs/`node_modules`/`.git`, ~23 fs calls ~22 dirs scan vs ~107 ~104 baseline); no idle timers/reads; idle fs calls **0/min** (was 4,240/min); startup RSS **+2.2 MB** (was +145.8 MB); Node WASM engine loaded on demand (was eager); OpenChamber 10-min idle-stop applies.
- Tests: typecheck clean; 390 passed (36 files) at time of writing (baselines in `docs/perf.md`); `check-manifest`, `check-no-network`, `check-plugin` green.

### Security and privacy

- No network requests, no telemetry, no analytics.
- SVG output is sanitised before display: scripts, `foreignObject`, anchors and external references are removed.
- File access is limited to project-relative `.d2` files and their sidecars. The plugin writes only the sidecar.
- The local service binds to `127.0.0.1`, requires a bearer token and has no `exec` or `sockets` permission.
