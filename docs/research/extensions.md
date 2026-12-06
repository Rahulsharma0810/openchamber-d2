# OpenChamber extension study: Canvas, Visual Markdown, Task Hub

Reference study for the "D2 Diagrams" extension (id `openchamber-d2`). Rewritten 2026-12-06 from primary sources; it replaces the 2026-12-05 version.

**Sources**
- Listing: https://openchamber.dev/extensions/ (fetched 2026-12-06). Cards: Canvas (Preview & files), Visual Markdown (Preview & files), Task Hub (Workflow).
- Repo files: `raw.githubusercontent.com/<owner>/<repo>/HEAD/...` and the GitHub REST API (`api.github.com/repos/<owner>/<repo>`, `/git/trees/HEAD?recursive=1`, `/commits/HEAD`), read 2026-12-06.
- Nothing was cloned. Nothing was installed or run. The repos were not written to.

**Evidence labels**
- **Observed**: read verbatim in the repo files at the commit below.
- **Inferred**: follows from observed files, not run.
- **UNCONFIRMED**: not verified; see the list in §5.

**Pinned commits (HEAD at read time; the repos move)**

| Extension | Repo | Commit | Committer date (UTC) |
|---|---|---|---|
| Canvas | https://github.com/P4rthPat3l/openchamber-canvas | `c8d261fa04dcff9a0c287955a7cbbd3861250d55` | 2026-11-12 19:05 |
| Visual Markdown | https://github.com/TrellaceTeam/openchamber-visual-markdown | `68381cc6b75da3e24a725200cb05555db734382e` | 2026-12-03 02:41 |
| Task Hub | https://github.com/smdd-laj/task-hub | `948bbf2ef2d043a211505b7ae93b72bb536c726b` | 2026-12-05 08:20 |

---

## 1. Canvas (P4rthPat3l)

**Repo:** https://github.com/P4rthPat3l/openchamber-canvas
**Listing:** "Preview & files", "A project gallery for the charts, diagrams, reports and mockups agents make". Listing stars: 6. GitHub API at read time: 7 stars, 2 forks, `license: null`, `default_branch: main`, not archived. Package version `0.7.0`.

### 1.1 Layout

Tree from the GitHub API (trimmed; the full tree has 116 blobs).

```
/
├── .gitignore  AGENTS.md  PRODUCT.md  README.md  bun.lock  package.json  tsconfig.json
│                                   (no LICENSE file in the tree)
├── docs/            design/, features/FEAT-001-*.md (240 KB), research/, images/, upgrade-native-plugin.md, plugin.example.json
├── examples/        README.md, chart.html, diagram.html, mockup.html, report.html, design-system.html
├── panel/           index.html, main.ts (52 KB), style.css, main.js   <- main.js is BUILT and committed (164 KB)
├── status/          index.html, main.ts, style.css, main.js           <- BUILT and committed (90 KB)
├── plugin/          index.js                                          <- BUILT, ~1.6 MB, committed (OpenCode plugin entry)
├── service/         main.js                                           <- BUILT, ~118 KB, committed (host service)
├── viewer/          server.js (BUILT, 110 KB), runtime/canvas.js (BUILT),
│                    libraries/{chartjs.js, d3.js, mermaid.js, manifest.json}   <- vendored, sha256-pinned
│                    build.json                                       <- viewer identity hash
├── skills/canvas-authoring/   SKILL.md (13 KB), references/ (6 files), evals/ (6 cases)
├── src/             agent/, plugin/index.ts, preview/, service/{main,routes}.ts, store/, viewer/, version.ts
├── tests/           agent, ensure, feedback, manifest, plugin, policy, preview, rendering, service, skill, store, version, viewer (*.test.ts)
│                    browser/ (panel, viewer, examples; Playwright) + fixtures/
└── scripts/build.ts
```

Notes:
- `scripts/build.ts` lists `panel/page.ts` as a build entry, but `panel/page.ts` is **not in the tree**. The build skips missing entries (`if (!existsSync(item.entry)) continue;`), so there is no error. `panel/main.ts`, `status/main.ts` and `src/*.ts` are present. Observed.
- `src/` holds the TypeScript sources; the `.js` files next to the `.ts` ones are build output and are committed.

### 1.2 Manifest (`package.json`, verbatim, trimmed)

Trimmed: `scripts`, `devDependencies`, and `dependencies` omitted here, see §1.3.

```json
{
  "name": "openchamber-canvas",
  "version": "0.7.0",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./plugin/index.js"
  },
  "description": "A project gallery for agent-generated artifacts in OpenChamber.",
  "license": "MIT",
  "openchamber": {
    "apiVersion": 1,
    "engines": {
      "openchamber": ">=2.7.0"
    },
    "contributes": {
      "panel": {
        "id": "canvas",
        "name": "Canvas",
        "icon": "artboard",
        "entry": "panel/index.html"
      },
      "page": true,
      "statusSection": {
        "entry": "status/index.html",
        "title": "Canvas",
        "height": 76,
        "requiresProject": true
      },
      "service": {
        "entry": "service/main.js",
        "runtime": "host"
      },
      "opencodePlugin": "plugin",
      "tools": [
        {
          "match": "canvas_*",
          "name": "Canvas",
          "icon": "artboard",
          "title": "{input.title}",
          "subtitle": "{output.kind} v{output.version}",
          "output": "markdown"
        }
      ]
    }
  },
  "engines": {
    "bun": ">=1.4.0",
    "node": ">=24.0.0"
  }
}
```

Observed: `contributes` uses `panel`, `page`, `statusSection`, `service` (runtime `host`), `opencodePlugin` (folder form `"plugin"`), and `tools` (display rules for tool cards, matched by name glob). No `capabilities`, `filesystem`, `skills`, `instructions` or `fileEditors`.

### 1.3 Build and packaging

- Dev dependencies: `@opencode/plugin` 2.2.0, `chart.js` 4.6.1, `d3` 7.9.0, `mermaid` 12.2.0, `playwright` 1.64.1, `typescript`, `@types/bun`. Runtime dependencies: `@openchamber/sdk` 2.7.0, `fflate` 0.8.3, `zod` 4.6.7.
- Scripts: `build` = `bun run scripts/build.ts`; `test` = `bun test`; `test:browser` = build then three Playwright files; `typecheck`/`lint` = `tsc --noEmit`.
- `scripts/build.ts` runs `Bun.build` once per entry (`target: browser|node`, `format: iife|esm`, `sourcemap: none`). It then copies `chart.umd.min.js`, `d3.min.js`, `mermaid.min.js` from `node_modules` into `viewer/libraries/`, writes `viewer/libraries/manifest.json` (`file`, `bytes`, `sha256` per library, set id `canvas-2026-10`), and writes `viewer/build.json` (a sha256 identity over `viewer/server.js`, `viewer/runtime/canvas.js` and the libraries manifest). Observed.
- Packaging: the committed build output is the distribution. The root `exports` points at the built plugin. Observed.
- Engines: Node ≥ 24 and Bun ≥ 1.4 are required to build (README "Requirements"). Installation needs OpenChamber 2.7.0+ and OpenCode 2.2.0+ (README).
- Installation per README: **Settings → Extensions → Add**, paste the Git URL, approve the `service` and `opencodePlugin` permissions. There is no manual plugin config step. A 0.6.0 install needed the plugin path removed from `plugins`. Observed in README.

### 1.4 Host API use (observed call sites)

Panel (`panel/main.ts`): `connectHost()` from `@openchamber/sdk`; `@openchamber/sdk/ui` for UI helpers (`ButtonHandle`, `ButtonVariant`, `ListItem`, `MenuItem` types, plus helpers). Calls: `host.serviceRequest({...})`, `host.toast({kind, message, copy?, persistent?})`, `host.writeClipboard(text)`, `host.storage.set('gallery.preferences', {view, sort})` and `host.storage.get(...)` (with try/catch fallback to in-memory state), `host.setBadge(n|null)`, `host.compose({text, mode: 'append'})`, `host.openUrl(url)`, `host.attach({providerId, id, title, url, data})`, `host.serviceStatus()`, `host.onReady(ctx)`, `host.onDirectory(fn)`, `host.dispose()`.

Status section (`status/main.ts`): `connectHost`, `applyHostReady(context, document.documentElement)`, `mountBanner`, `mountSpinner`, `host.serviceRequest({method:'GET', path})`, `host.setHeight(76)`, `host.onReady`, `host.onDirectory`, `host.dispose()`. It polls `/list` every 5 s while `document.visibilityState === 'visible'`, and cleans up on `pagehide`.

Service (`service/main.js`, built from `src/service/main.ts`): reads `OPENCHAMBER_SERVICE_PORT` and `OPENCHAMBER_SERVICE_TOKEN` from env, exits if either is missing, listens on `127.0.0.1`. Observed. Also reads `CANVAS_STORE`, `CANVAS_VIEWER_PORT_FILE`, `CANVAS_VIEWER_ENTRY`, `CANVAS_VIEWER_TIMEOUT_MS`.

Plugin (`plugin/index.js`, built from `src/plugin/index.ts`): `setup(ctx)` with:
- `ctx.skill.transform(editor => editor.add(skill))` where `skill` is built from `skills/canvas-authoring/SKILL.md` with frontmatter stripped (`Skill.ID.make`, `Skill.Name.make`, `Skill.Info`).
- `ctx.tool.transform(editor => { editor.namespace({...}); editor.add({name, description, input: z.toJSONSchema(...), options: {namespace:'canvas', codemode:true, permission:`canvas_${name}`}, execute(input, context) {...}}) })` for seven tools: `preview, publish, update, list, read, archive, result`.
- `ctx.session.get({sessionID}, {signal})` to get `session.location.directory` and `session.id` for each call.
- Returns a dispose function that aborts and disposes both registrations.
- Imports `@opencode/plugin` (`Skill`, `Plugin` type). Observed.

Storage (observed): only `host.storage.get/set` for `gallery.preferences`. Its failure is handled with a toast saying preferences will last for this panel session only.

### 1.5 Notable patterns

- **Chat handoff, never auto-send.** `host.compose({text, mode:'append'})` followed by a toast "Prompt added to the composer. Review it before sending." Used for revise, feedback, and sample prompt. Directly relevant to D2 R2.
- **Plugin registers skill and tools in code.** The skill is not in `contributes`. It is registered at runtime with `ctx.skill.transform`. Relevant to `docs/DESIGN.md` §2 (which deliberately omits `contributes.skills`).
- **Tool descriptions carry the workflow.** Each description says what to load first and what to verify. Observed in `plugin/index.ts` (source).
- **Two processes.** Plugin and service are separate (the plugin runs in OpenCode, the service in OpenChamber's host). The README says the viewer daemon outlives plugin reloads. Observed in README.
- **Vendored, pinned libraries, no CDN.** Chart.js, d3, and Mermaid are copied into the repo and hashed. The README says the viewer runtime and libraries are not in standalone exports. Observed in `scripts/build.ts` and README.
- **Test layering.** `bun test` (unit and contract), plus a check that loads the package in a real OpenCode server "when `opencode` is on PATH" (README; explicitly skipped otherwise), plus Playwright browser tests against an opaque mock host. Observed in README and `tests/`.
- **Untrusted artifact HTML.** The README says artifact HTML is model output and the viewer sandboxes it. Observed.

### 1.6 README structure

`# OpenChamber Canvas` → `## What you get` → `## See it` (screenshots) → `## Install` (requirements, numbered Settings steps, a fallback note, update note) → `## Use it` (bold-led paragraphs per action) → `## How it works` (four parts, plus the permissions note) → `## Development` (bash block, bullets) → `## Requirements and limits` (bullets) → `## License` ("MIT").

---

## 2. Visual Markdown (TrellaceTeam)

**Repo:** https://github.com/TrellaceTeam/openchamber-visual-markdown
**Listing:** "Preview & files", "Opens Markdown files as documents you edit in place". Listing stars: 4. GitHub API: 4 stars, 0 forks, MIT, `default_branch: main`, not archived. Package version `0.1.2`.

### 2.1 Layout

Tree from the GitHub API (trimmed; 116 blobs).

```
/
├── .gitattributes  .gitignore  LICENSE  README.md  THIRD-PARTY-NOTICES.md (82 KB)  icon.svg
├── package.json  package-lock.json  tsconfig.json
├── docs/            visual-markdown-light.png, visual-markdown-dark.png
├── editor/          <- BUILT, committed (served by OpenChamber)
│                    index.html, webview.js (4.7 MB), webview.css (691 KB), highlighting-worker.js (224 KB),
│                    shim.js (267 KB), theme.css, build.json, l10n/{es,ja,pt-br,ru,zh-cn}.json
├── patches/         0001-exact-blank-lines … 0005-links .patch (5 patches on upstream)
├── scripts/         build.mjs, fetch-upstream.mjs, make-patch.mjs, notices.mjs, test-unit.mjs,
│                    console-noop.js, upstream.json
├── src/             index.html, styles/theme.css
│                    shim/  index.ts (33 KB), documentHost.ts, fileIndex.ts, linkedTabs.ts, styleMerge.ts (26 KB),
│                           drafts.ts, images.ts, paths.ts, reference.ts, viewState.ts, mermaidTheme.ts, ...
│                           stubs/{crypto.ts, vscode.ts}
├── test/            corpus/ (39 Markdown cases), harness/ (run.mjs, host.js, visual.mjs, perf.mjs, …), unit/ (8 *.test.ts),
│                    showcase.md, readme-sample.md
```

The upstream editor source is **not in the repo**. `scripts/fetch-upstream.mjs` clones it into `.upstream/` at the pinned tag (`scripts/upstream.json`: `concretios/markdown-for-humans` `v0.4.6`, commit `8f3fecfb…`, MIT), then applies `patches/`. Observed.

### 2.2 Manifest (`package.json`, verbatim, trimmed)

Trimmed: `scripts` and `devDependencies` omitted here, see §2.3.

```json
{
  "name": "openchamber-visual-markdown",
  "version": "0.1.2",
  "description": "Read and edit Markdown as a document in OpenChamber. The file stays plain Markdown.",
  "license": "MIT",
  "private": true,
  "type": "module",
  "openchamber": {
    "apiVersion": 1,
    "engines": {
      "openchamber": ">=2.7.0"
    },
    "id": "visual-markdown",
    "name": "Visual Markdown",
    "icon": "icon.svg",
    "contributes": {
      "fileEditors": [
        {
          "id": "visual-markdown",
          "title": "Visual Markdown",
          "match": [
            "*.md",
            "*.markdown"
          ],
          "entry": "editor/index.html"
        }
      ],
      "capabilities": [
        "files"
      ]
    }
  }
}
```

Observed: this is the only one of the three that declares an `openchamber.id`. It contributes `fileEditors` (glob `match`, `entry` HTML) and the capability `files`. No panel, no service, no plugin, no skill.

### 2.3 Build and packaging

- Dev dependencies: `@openchamber/sdk` 2.7.0, `esbuild` ^0.28.2, `playwright-core` ^1.56.0, `typescript`, `@types/node`.
- Scripts: `upstream` (fetch), `build` (`node scripts/build.mjs`), `build:dev` (`--dev`), `typecheck`, `test` (`node scripts/test-unit.mjs`), `test:harness` (`node test/harness/run.mjs`), `check` (`bunx openchamber-guest-check`).
- `scripts/build.mjs` (esbuild):
  - Four entry points, each `bundle: true`, `format: 'iife'`, `platform: 'browser'`, `target: ['chrome120','firefox121','safari17']`, `sourcemap: false`, `treeShaking: true`, `legalComments: 'none'`. Release mode also minifies and strips `console.log/debug/info` (`pure` + `inject: console-noop.js`).
  - Outputs: `webview.js` (upstream editor), `highlighting-worker.js` (loaded from a Blob URL by the page), `shim.js` (this project's `src/shim/index.ts`, with aliases for `vscode` and `crypto` stubs and `__VM_VERSION__`/`__VM_UPSTREAM__` defines), and `theme.css`.
  - KaTeX woff/ttf fonts are emptied; woff2 is inlined as data URL.
  - Copies `src/index.html`, copies upstream `l10n/bundle.l10n.*.json`, and writes `editor/build.json`.
  - **Fails the build** if any output file is not `.html .js .css .svg .json .png`: `OpenChamber will not serve: …`. Observed. This comment is the source of the served-types constraint (also in its header: "OpenChamber serves only .html, .js, .css, .svg, .json and .png from an extension, and never compiles anything").
  - Writes `THIRD-PARTY-NOTICES.md` through `scripts/notices.mjs` in release builds.
- `editor/` is committed. The README says "OpenChamber runs the files in `editor/` as they are and compiles nothing, so `editor/` is committed."
- Installation per README: Settings → Extensions → Add extension → paste the Git URL → read the permission → **Allow and enable**. Requires OpenChamber 2.7.0+. Tested on Windows desktop only, per README.

### 2.4 Host API use (observed call sites)

`src/shim/index.ts` (the page side that replaces VS Code's extension host):
- `connectHost()`, `createFileSaveTracker`, `OPENCHAMBER_SDK_CHANNEL` from `@openchamber/sdk`; `applyHostReady` from `@openchamber/sdk/ui`; types `FileEditorDocument`, `HostReadyContext`.
- Files: `host.readFile(path)`, `host.writeFile(path, content)`, `host.stat(path)`, `host.listDir(path)`.
- Lifecycle: `host.onReady(ready => …)`, `host.onDirectory(next => …)`, `host.onFileOpen(next => …)`, `host.onFileSnapshot(async () => …)`, `host.onFileSaved(version => …)`, `host.reportFileChange({dirty, edited})`, `host.reportFileUnsupported()`, `host.requestFileSave()`.
- Storage: `host.storage.get/set/delete/keys`. A `{scope:'device'}` option is passed only when `context.features.deviceStorage === true` (observed in `shim/index.ts`, around line 152).
- Other: `host.toast({kind, message})`, `host.writeClipboard(text)`, `host.openUrl(url)`, `host.compose({text, mode:'append'})`.
- Linked tabs: `window.parent.postMessage({channel, type:'open', path}, '*')`. Observed in `shim/index.ts` (line ~448) and `src/shim/linkedTabs.ts`.

### 2.5 Notable patterns

- **Host owns the save; extension supplies text.** The README says the app asks the editor for the text and writes it. The extension calls `requestFileSave()` and answers `onFileSnapshot`. Observed. Relevant to D2 R5 (accepted edits must write the file).
- **Explicit version tracking.** `createFileSaveTracker` and `versionOf(text)` decide dirty/edited state. It re-reads the file before each save and refuses to overwrite a changed file (README, "Linked files"). Observed.
- **Upstream is patched, not forked in place.** A pinned upstream is fetched, patches are applied in order, and `make-patch.mjs` rewrites the last patch from edits. Observed.
- **Offline by construction.** README: "no network access. It names no outside hosts." CSP is not read; the claim comes from the README. UNCONFIRMED at the manifest level.
- **Unsaved text in storage.** Up to 800 KB per file, in extension storage, while a conflict choice waits (README).
- **Limits are documented honestly.** README "What doesn't work yet" lists picture files, large-file timing, and hidden VS Code-only features.
- **Localization.** Per-language JSON loaded on demand; the shim picks one from the OpenChamber locale. Observed.

### 2.6 README structure

`# Visual Markdown` → `## What it does` → `## Install it` (numbered steps, `### Update it`, `### The permission it asks for`) → `## Linked files` → `## What a save changes` → `## What doesn't work yet` → `## Where the editor comes from` → `## Work on it` (bash block, `### Change the editor underneath`) → `## Licence`. Note the British spelling "Licence" (observed).

---

## 3. Task Hub (smdd-laj)

**Repo:** https://github.com/smdd-laj/task-hub
**Listing:** "Workflow", "Groups the sessions working on one task around a shared progress folder". Listing stars: 4. GitHub API: 4 stars, 0 forks, MIT, `default_branch: main`, not archived. Package version `1.9.11`. Repo created 2026-10-29.

### 3.1 Layout

Tree from the GitHub API (34 blobs; no `tests/`).

```
/
├── .gitignore  DESIGN.md (6.7 KB)  LICENSE  README.md  README.zh-CN.md  RELEASE.md  icon.svg  package.json
├── bin/             taskhub.mjs (23 KB)                      <- CLI, the "taskhub" command
├── docs/            QUICKSTART/WORKFLOW/AGENTS/AGENT-PROMPT (zh-CN), dev-workflow.html
├── integrations/opencode/
│                    agents/        看板操作.md, worktree-builder.md, 信箱调度.md           (core)
│                    agents-full/   code-reviewer, code-scout, commit-reviewer, design-reviewer,
│                                   explore, general, implementer, solution-designer, 分档开发主代理.md   (full preset)
│                    skills/task-board/SKILL.md
├── panel/           index.html (21.7 KB), main.js (233 KB, BUILT, committed), src.js (150 KB, source)
├── scripts/         board-gen.mjs (21.6 KB), install-integrations.mjs (7.8 KB)
└── service/         main.js (26.7 KB, hand-written, not bundled)
```

Observed: there is no `src/` folder. `panel/src.js` is the panel source; `panel/main.js` is its esbuild output. The service is plain Node with no bundling.

### 3.2 Manifest (`package.json`, verbatim, trimmed)

Trimmed: `scripts` included here in full because it is short; `bin` is shown.

```json
{
  "name": "task-hub",
  "version": "1.9.11",
  "private": true,
  "license": "MIT",
  "description": "One task, many agent sessions, one shared progress folder.",
  "bin": {
    "taskhub": "bin/taskhub.mjs"
  },
  "scripts": {
    "build:panel": "esbuild panel/src.js --bundle --format=iife --platform=browser --outfile=panel/main.js",
    "integrations:install": "node scripts/install-integrations.mjs",
    "integrations:dry": "node scripts/install-integrations.mjs --dry-run"
  },
  "openchamber": {
    "apiVersion": 1,
    "engines": {
      "openchamber": ">=1.24.0"
    },
    "contributes": {
      "panel": {
        "id": "task-hub",
        "name": "Task Hub",
        "icon": "icon.svg",
        "entry": "panel/index.html"
      },
      "page": {
        "entry": "panel/index.html",
        "title": "Task Hub"
      },
      "capabilities": [
        "sessions",
        "prompt"
      ],
      "filesystem": [
        "~/.task-hub/**"
      ],
      "service": {
        "entry": "service/main.js",
        "runtime": "host",
        "permissions": {
          "exec": [
            "opencode"
          ]
        }
      }
    }
  }
}
```

Observed: `engines.openchamber` is `>=1.24.0`, the lowest of the three. There is no `openchamber.id`, no `opencodePlugin`, no `fileEditors`, no `statusSection`, and no `skills`/`instructions`. `page` and `panel` share an entry. `filesystem` is a home-relative glob. `service.permissions.exec` is `["opencode"]`.

### 3.3 Build and packaging

- No devDependencies. Only `esbuild` is invoked, through `npx`, per the README "Development" section (not declared in `package.json`). Observed.
- `build:panel` produces `panel/main.js` (IIFE, browser). The README says: "`panel/main.js` is committed: OpenChamber never builds an extension at install time."
- `service/main.js` is not built. It imports only Node built-ins (`node:fs`, `node:child_process`, `http`, and so on). Observed by grep. The npm `bin` `taskhub` is a separate CLI in `bin/taskhub.mjs`, installed with `npm link` (README Quick start).
- `scripts/install-integrations.mjs` copies the agent kit into `~/.config/opencode/` (`agent/` and `skills/`), substituting `{{MAIN_AGENT}}`, `{{TASK_HUB_HOME}}`, `{{CONFIG_DIR}}`, `{{WORKSPACE}}`, `{{EXPLAIN_CLI}}`. It skips existing files; `--force` backs them up; `--dry-run` previews. Observed in the script header and README. **This is a write outside the project, done by a separate script the user runs, not by the extension.**
- Installation per README: Settings → Extensions → paste the folder, ZIP or git URL → Add. Approve `sessions` and the file pattern `~/.task-hub/**`.

### 3.4 Host API use (observed call sites)

Panel (`panel/src.js`): `connectHost` from `@openchamber/sdk`; `applyHostReady` from `@openchamber/sdk/ui`.
- Files: `host.readFile(path)` (returns `{content}`), `host.writeFile(path, text)`, `host.listDir(dir)`, `host.stat(path)`. Paths are home-relative (`~/.task-hub/...`) and use forward slashes (source comment: backslash paths caused `BAD_PATH`).
- Sessions and projects: `host.listProjects()`, `host.listSessions(projectId)`, `host.onSessions(projectId, fn)`, `host.openSession(id)`, `host.openSurface('plugin:task-hub')`, `host.startSession(payload)` (wrapped in a 180 s timeout).
- Service: `host.serviceRequest({method, path, query?, body?})`, for paths `/schedules` (GET/POST/DELETE) and `/states` and `/sendFile`.
- Composer and clipboard: `host.compose({text, mode:'replace'|'append'})`, `host.writeClipboard(text)`, `host.openUrl(url)` (falls back to copying the URL).
- Badge and storage: `host.setBadge(n|null)` (guarded with `typeof … === 'function'`), `host.storage.set(AUTO_KEY | NEEDS_KEY, …)`.
- Lifecycle: `host.onReady(ctx => …)`.

Service (`service/main.js`): a `http.createServer` listening on `127.0.0.1:OPENCHAMBER_SERVICE_PORT`, checking `Authorization: Bearer OPENCHAMBER_SERVICE_TOKEN`, `GET /health` for readiness, `setInterval` jobs (line ~735 and ~738). It runs the `opencode` CLI through `execFile` (line ~213 and ~225). Observed. Its header comment cites a contract file named `GUEST_SERVICES.md` (not in the repo).

**Out-of-scope writes (observed):** `service/main.js` reads and writes OpenChamber's global settings at `~/.config/openchamber/settings.json` (path constant at line 28; `OPENCHAMBER_DATA_DIR` env override at line 57). `registerProject()` (line ~274) appends a project entry and sets `defaultAgent` to `"信箱调度"` in that file. None of this falls under `filesystem: ["~/.task-hub/**"]`.

### 3.5 Notable patterns

- **Progress folders as the shared state.** Each task has a `~/.task-hub/<id>/` folder with `HEAD.md` and `SUMMARY.md`. The panel reads them with `host.readFile`. Observed.
- **Two storage modes.** "Readable" (under the declared pattern) and "recorded only" (any path, shown as `external`), because the host only exposes the declared pattern. README "Where progress files live".
- **Panel refuses to read past the declared pattern.** The README says OpenChamber cannot read paths outside the pattern and the panel shows the path instead. Observed in README.
- **Explicit "does not do" list.** README "What it deliberately does not do": no sending into another session, no local service, no background daemon, no per-turn timing (SDK does not expose it), no auto discovery. **Conflicts with the code** (see §5, U-f).
- **Timeouts around host calls.** `withTimeout(host.startSession(...), 180000, 'startSession')`. Observed.
- **Agents and skills as files for the user to install.** The agent kit ships OpenCode agent and skill Markdown, installed by a Node script, not by the plugin system (no `opencodePlugin` key). Observed.
- **Localized UI.** Strings are Chinese; `README.zh-CN.md` and `docs/*.zh-CN.md` exist. Observed.
- **No test directory.** Observed. There is no `test/` or `tests/` folder in the tree.

### 3.6 README structure

`# Task Hub` → `## Quick start` (bash block, then a paragraph and links) → `## Agent kit` (table) → `## What it does` → `## Files` → `## Status` → `## Install` (one line, one paragraph) → `## Where progress files live` (bullets) → `## What it deliberately does not do` (bullets) → `## Development` (bash block) → `## License`.

---

## 4. Conventions common to all three

Verified in all three unless marked.

1. **Manifest location.** `package.json` → top-level `openchamber` object → `apiVersion: 1` and `engines.openchamber` (`>=2.7.0`, `>=2.7.0`, `>=1.24.0`). Under `openchamber.contributes`. Observed in all three.
2. **Contribution keys used.** `panel` (Canvas, Task Hub), `page` (Canvas as `true`, Task Hub as object), `statusSection` (Canvas), `service` with `runtime: "host"` (Canvas, Task Hub), `opencodePlugin` as folder path (Canvas), `tools` display rules (Canvas), `fileEditors` (Visual Markdown), `capabilities` (VMD: `files`; Task Hub: `sessions`, `prompt`), `filesystem` (Task Hub). Observed.
3. **Only the declared keys matter for the host.** Each repo declares exactly the capabilities it uses. None uses `integration`, `links`, or `contributes.skills`/`instructions`. Observed by absence.
4. **Committed build output.** Each repo commits what OpenChamber serves: Canvas (`panel/main.js`, `status/main.js`, `plugin/index.js`, `service/main.js`, `viewer/*`), VMD (`editor/*`), Task Hub (`panel/main.js`). OpenChamber serves only `.html .js .css .svg .json .png` and does not compile (VMD's build script enforces this). Observed.
5. **Bundling.** Browser entries are IIFE. Canvas uses `Bun.build` (`target: browser|node`, `format: iife|esm`). VMD and Task Hub use `esbuild`. Service code is ESM for Canvas (bundled) and plain Node for Task Hub (unbundled). Observed.
6. **Service contract.** Env `OPENCHAMBER_SERVICE_PORT` and `OPENCHAMBER_SERVICE_TOKEN`; bind `127.0.0.1`; bearer-token check; `GET /health` (Task Hub). Canvas checks the token and port at start and exits if missing. Panels call `host.serviceRequest({method, path, query?, body?})`. Observed in Canvas and Task Hub.
7. **SDK entry points.** `connectHost()` from `@openchamber/sdk`; UI helpers from `@openchamber/sdk/ui` (`applyHostReady`, `mountBanner`, `mountSpinner`, …). `@openchamber/sdk` is pinned `2.7.0` in Canvas and VMD (devDependency in VMD, dependency in Canvas); Task Hub uses it without declaring it in `package.json`. Observed.
8. **Host lifecycle.** `host.onReady(ctx)` → `applyHostReady` → mount; `host.onDirectory(fn)` for project switches; `host.dispose()` on `pagehide` (Canvas). Observed in all three.
9. **Composer handoff, never auto-send.** `host.compose({text, mode: 'append' | 'replace'})`, followed by a toast that asks the user to review (Canvas). Task Hub uses `mode:'replace'` for prompts. Observed in Canvas, VMD and Task Hub.
10. **Storage.** `host.storage.get/set/delete/keys` with namespaced string keys (`gallery.preferences`, Task Hub `AUTO_KEY`/`NEEDS_KEY`). Failures are caught and degrade gracefully. Observed in all three.
11. **Feedback UI.** `host.toast({kind, message, copy?, persistent?})`, `host.writeClipboard`, `host.openUrl`. Observed in Canvas, VMD and Task Hub.
12. **Permissions in plain words.** The install card shows approvals. VMD README quotes "Read and write project files". Canvas asks `service` and `opencodePlugin`. Task Hub asks `sessions` and the file pattern. Observed in READMEs.
13. **Install path.** Settings → Extensions → Add → Git URL / folder / ZIP (all three READMEs). Observed.
14. **README shape.** H1 name, then a short product description, then install steps (numbered), usage, how it works, development commands in one bash block, requirements or limits, license. All three follow this shape. Observed.
15. **Tests.** Canvas: `bun test` plus Playwright browser tests. VMD: node unit tests plus Playwright harness plus `openchamber-guest-check`. Task Hub: none in the tree. Observed.
16. **License.** MIT in all three package manifests. Canvas's GitHub API reports `license: null` (see U-b). Observed.

**Plugin-side pattern (Canvas only):** `setup(ctx)` returns a dispose function; it registers a skill with `ctx.skill.transform` and tools with `ctx.tool.transform`; each tool calls `ctx.session.get` for directory and session. Observed; SDK contract UNCONFIRMED (see U-a).

### 4.1 Implications for D2 (short)

- Manifest keys that the reference repos confirm, spelled the same way: `panel`, `page`, `service` (runtime `host`, permissions `exec`), `opencodePlugin` (folder form), `capabilities` (`files`), `fileEditors` (`match` globs). `docs/DESIGN.md` §2 lists these; use them as-is.
- `fileEditors` is the one way a `.d2` file can open in its own editor. No reference repo combines `fileEditors` with `panel`. Combining them is UNCONFIRMED (U-e). `docs/DESIGN.md` marks this as not used in v1; keep it that way unless tested.
- Skill registration: Canvas registers its skill from plugin code with `ctx.skill.transform`, not from `contributes.skills`. This is observed in a third-party extension, not an SDK contract. It supports `docs/DESIGN.md` U5, not U4.
- Served file types: D2's WASM is inlined as base64 in the JS bundle (`docs/research/d2-wasm.md`), so it does not violate the `.html .js .css .svg .json .png` rule. Keep it that way; do not ship a standalone `.wasm`.
- Do not copy Task Hub's settings write. A write to `~/.config/openchamber/settings.json` would break R6 ("no IO outside the project except approved manifest paths").
- Chat handoff: use `host.compose({text, mode:'append'})` plus a review toast, as Canvas does. Matches D2 R2.
- Vendored, hashed, committed libraries with a manifest (Canvas `viewer/libraries/manifest.json`) fit D2's offline rule (R6).

---

## 5. UNCONFIRMED and limits

- **U-a. Plugin and SDK contract.** `ctx.skill.transform`, `ctx.tool.transform`, `ctx.session.get`, `editor.namespace`, `editor.add`, and `Skill.*` are observed only in Canvas's source (`plugin/index.ts`). No SDK type definitions or docs were read. Treat as third-party usage, not contract.
- **U-b. Canvas license.** GitHub API: `license: null`. `package.json`: `"license": "MIT"`. README "License" section: "MIT". No LICENSE file in the tree. Which one the author intends is UNCONFIRMED; check with the author before copying code.
- **U-c. Canvas `page.ts` and `page: true`.** `scripts/build.ts` lists `panel/page.ts`, which is absent. `"page": true` has no entry path. Effect on the host is UNCONFIRMED.
- **U-d. Canvas plugin bundle.** `@opencode/plugin` is a devDependency but is imported at runtime in `plugin/index.js`. Presumed bundled by `Bun.build` (default). Inferred from the 1.6 MB size; not run.
- **U-e. `fileEditors` with `panel`.** Not present in any of the three repos. Behaviour when combined is UNCONFIRMED.
- **U-f. Task Hub "no local service".** README says "no local service, no background daemon". `service/main.js` runs an HTTP server on `127.0.0.1` and `execFile`s `opencode`, and the manifest declares a host service. Code is treated as authoritative; the README is inconsistent. Which is intended is UNCONFIRMED.
- **U-g. Task Hub settings write.** `service/main.js` writes `~/.config/openchamber/settings.json`. Whether OpenChamber tolerates or expects that is UNCONFIRMED; the file format is internal to OpenChamber as far as this study knows.
- **U-h. Star counts.** Listing (Canvas 6, VMD 4, Task Hub 4) vs GitHub API at read time (7, 4, 4). Counts move.
- **U-i. Moving HEAD.** The commits in the table above are what was read. The repos may have changed since.
- **U-j. `openchamber-guest-check`.** VMD's `npm run check` runs an OpenChamber checker whose rules were not read. Its rules are UNCONFIRMED.
- **U-k. Nothing executed.** No install, build, test, or runtime check was run for any of the three. All findings are from reading source.
- **U-l. Host behaviour.** `host.writeFile` atomicity, `host.storage` scoping (VMD passes `{scope:'device'}` under a feature flag), and `host.serviceRequest` response shape are observed from call sites only. `docs/DESIGN.md` also lists these as UNCONFIRMED.
