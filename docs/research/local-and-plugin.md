# OpenChamber extensions + OpenCode plugin API (local research)

Date: 2026-12-06
Scope: how this OpenChamber loads extensions; OpenCode plugin tool shape; how plugin/service talks to extension page.

## Sources (fetched)

- https://openchamber.dev/extensions/build/
- https://docs.openchamber.dev/sdk/
- https://docs.openchamber.dev/sdk/host/
- https://docs.openchamber.dev/sdk/example/
- https://raw.githubusercontent.com/openchamber/openchamber/main/packages/sdk/GUEST_SERVICES.md
- https://openchamber.dev/extensions/
- https://opencode.ai/docs/plugins/
- https://opencode.ai/docs/custom-tools/
- https://opencode.ai/docs/skills/

Local evidence (commands + real output, trimmed):

```text
$ which openchamber opencode
/opt/homebrew/bin/openchamber
~/.opencode/bin/opencode

$ openchamber --version
env: node: No such file or directory
# (brew wrapper failed in this shell; binary exists at /opt/homebrew/bin/openchamber)

$ opencode --version
opencode v2.4.5

$ ls -la ~/.config/openchamber/extensions
total 0
drwxr-xr-x@  7 user  staff   224 Nov 24 21:09 .
drwx------@ 66 user  staff  2112 Dec  6 00:58 ..
drwxr-xr-x@ 13 user  staff   416 Oct 19 22:34 excalidraw
drwxr-xr-x@ 14 user  staff   448 Oct 28 19:06 kanban-board
drwxr-xr-x@ 14 user  staff   448 Nov 24 20:39 resource-monitor
drwxr-xr-x@ 17 user  staff   544 Nov 24 21:09 squeez-stats
drwxr-xr-x@ 23 user  staff   736 Nov 24 20:41 task-panel

$ find ~/.config/openchamber -maxdepth 2 -name "extensions*" -type f
~/.config/openchamber/extensions.json

$ python3 (redacted structure view of ~/.config/openchamber/extensions.json)
{
  "paths": [
    "~/.config/openchamber/extensions/resource-monitor",
    "~/.config/openchamber/extensions/excalidraw",
    "~/.config/openchamber/extensions/kanban-board",
    "... (5 entries total)"
  ],
  "sources": { "<path>": "git", ... },
  "gitOrigins": { ... },   # present (values redacted)
  ...
}
# keys redacted where token/secret/password/key/cookie/auth-like.
```

Other observed local dirs (not modified): `~/.config/openchamber/` (preferences, projects, managed-opencode, etc.), `~/Library/Application Support/OpenChamber/` (Electron app data).

## What an extension is (manifest + package)

- Folder with `package.json` (contains `openchamber` block = manifest), `panel/index.html` (page shown by OpenChamber), `panel/main.js` (built classic IIFE script). OpenChamber never compiles code; ship built `.js`.
- Build: `bunx openchamber-guest-bundle panel/main.ts panel/main.js` (runs on Bun). Without Bun use esbuild/any bundler with `--format=iife --platform=browser`.
- `index.html` loads via normal `<script src="main.js"></script>`.
- Minimal manifest fields (from docs/example): `name`, `version` (semver, required), `openchamber.apiVersion: 1`, optional `openchamber.engines.openchamber` (e.g. `">=1.24.0"` / `1.24.0` meaning that or newer), `id` (kebab-case, unique), `name`, `icon` (Remixicon name like `window` or an `.svg` in folder), `contributes.panel.entry`. `contributes.panel` can be omitted for non-rail-panel extensions.
- `connectHost()` only works inside OpenChamber; outside, calls reject with `HOST_UNAVAILABLE`.

## Install / where it goes / reload

### Install from folder (local dev) — UI
1. Run OpenChamber (web or desktop).
2. Settings -> Extensions.
3. Paste absolute path of the extension folder and click Add.
4. OpenChamber reads manifest, shows approval dialog listing requested capabilities; approve -> icon appears on rail. Click to load.

Folder install runs from your folder directly (edit, rebuild, reload). (Docs do not spell out a "reload" button name; UNCONFIRMED exact reload gesture — likely reopen panel / re-add / app reload; folder runs from source so rebuild+reopen should pick up.)

### Install from git URL / zip / local .zip
- Can add local `.zip` or an https link to a git repo or zip file.
- Git install is the one that can update: raise `version` in `package.json` and push; OpenChamber checks soon after open and every few hours, tells user once, offers update in Settings -> Extensions.
- `openchamber://extensions/install?url=<encoded repository URL>` opens desktop app with repo in add dialog (install button). `#tag` or `#branch` pins.
- Git/URL/zip installs are copied into OpenChamber's data folder and run from that copy; ship built files, not `node_modules` or TS sources. Removing extension deletes the copy.

### Where kept (local evidence)
- Installed extension copies/folders observed at `~/.config/openchamber/extensions/<dir>/` (e.g. excalidraw, kanban-board, resource-monitor, squeez-stats, task-panel).
- Registry/metadata file: `~/.config/openchamber/extensions.json` (contains `paths`, `sources` git/folder, `gitOrigins`, etc. — structure observed; sensitive values not dumped).
- Desktop app data also under `~/Library/Application Support/OpenChamber/` (Electron state). UNCONFIRMED whether desktop stores extensions separately from `~/.config/openchamber` in this install; the config-dir `extensions/` is confirmed present.

### CLI
- `openchamber` binary exists (`/opt/homebrew/bin/openchamber`) but `--help/--version` failed in this shell with `env: node: No such file or directory` (brew node wrapper issue). UNCONFIRMED: whether CLI has an `extensions install` subcommand. Docs page shows UI flow; no CLI install command documented on fetched pages.

## Capabilities / permissions model (relevant)

- Panel + reading current session need no permission. Acting on user's behalf does; declare in `contributes.capabilities`.
- User approves full list once at install; new version asking more -> dialog again. Unapproved call fails `NOT_GRANTED`.
- Key capabilities: `prompt`, `sessions`, `files`, `model` (`host.generate`), `shells`, `microphone`; plus auto-added ones: `network` (integration), `service`, `filesystem`, `origins`, `conversation`, `transcript`, `sessionControl` (+ `sessionAnswers`), `instructions`, `skills`, `opencodePlugin`, `links`, `marks`, `providerAccounts`.

## Host API surface (panel <-> OpenChamber) — highlights for this project

From SDK docs (`connectHost()`):
- Context pushed: `onReady` (theme tokens/mode, locale, directory, session {id,title,busy,model?,agent?,context?,tokens?}, surface panel/dialog/page/status/file/block, item, connection, settings, device). Many `on*` replay latest value.
- Actions: `toast`, `openUrl`, `openSurface`, `writeClipboard`, `compose({text,mode})`, `attach(item)`, `startSession(...)`, `prompt({text,send?})`, `sessionLink/sessionUnlink`, `close`, `oauthStart/oauthDisconnect`, `request` (integration apiOrigin, token attached by host), `serviceRequest`, `serviceStatus`, `readFile/writeFile/listDir/stat`, `generate`, `onResolve` (slash commands), `setBadge`, `openCommit`, `openWalkthrough`, `setHeight`, file-editor hooks, `reportFileChange/requestFileSave/reportFileUnsupported`.
- Storage: `host.storage.get/set/delete/keys()` — extension-owned JSON on connected server, survives reloads/updates/reinstalls, removed on uninstall. No extra permission. Limits: key 1-128 chars, value <=64KiB serialized, namespace <=2MiB or 2000 keys. Writes atomic.
- Files: relative path = open project (needs `files`); absolute/`~/` must match `contributes.filesystem` patterns (needs `filesystem`). Atomic writes, UTF-8 text, <=2MB.
- Limits/errors notable: `HOST_UNAVAILABLE`, `HOST_TIMEOUT`, `HOST_REJECTED`, `DISCONNECTED`, `BAD_PATH`, `NO_INTEGRATION`, `NO_SESSION`, `SESSION_BUSY`, `DISABLED`, `NO_SERVICE`, `NOT_GRANTED`, `SERVICE_FAILED`, `NO_DIRECTORY`, `NOT_FOUND`, `FILE_TOO_LARGE`, `DENIED`, `NO_MODEL`, `MODEL_FAILED`, `UNSUPPORTED`.
- Subscriptions: `onProjects/onWorktrees/onSessions` (need `sessions` cap), live session activity/outcome/tool/context/tokens; `onRunningShells/readShellOutput/stopShell` (needs `shells`); `openMicrophone` (needs `microphone`).

## Contributes relevant to D2 extension

- `contributes.page: true` or `{entry,title}`: full-screen page from Pages section; reuses panel.entry when `true`. Same sandbox/permissions; uses `host.storage`. Good fit for diagram view.
- `contributes.statusSection`: section in Work Status.
- `contributes.fileEditors`: open matching files in custom page (`match` globs by filename, `content` text|binary, `onFileOpen/onFileSnapshot/onFileSaved/reportFileChange`). OpenChamber owns file I/O/save/autosave/conflict; editor returns whole content/version. Good fit for `.d2` files (text). Limits: <=8 editors, <=16 patterns each; files over 20MB stay in source view.
- `contributes.actions` / `commands` / `setBadge`.
- `contributes.blocks`: chat UI blocks (agent writes `Name(args)`), panel-like page draws; `host.answerBlock(text)` for one answer. Args untrusted.
- `contributes.links`: make identifiers/URLs clickable in chat.
- `contributes.opencodePlugin`: bundle an OpenCode plugin (see below).
- `contributes.skills`: package folder of skills available to every agent while extension on.
- `contributes.instructions`: service can add instructions (needs service/sessionControl context per docs). Also manifest-level? (docs list `instructions` capability when service adds to what agents read).

## OpenCode plugin tool — exact code shape

Two related shapes (important to distinguish):

### A) OpenCode plugin bundled inside an OpenChamber extension (`contributes.opencodePlugin`)

From OpenChamber SDK docs (example + "An OpenCode plugin in your package"):
- Manifest: `"opencodePlugin": "plugin"` (a folder inside package with `index.js` or `server.js` at root). For non-root entry, folder `package.json` must have `name` and `exports`. OpenCode does not read `main`.
- Entry default-exports `{ id, setup }` (shape OpenCode loads). It imports nothing (OpenCode loads with bare `import()` from your folder, where nothing is installed).
- A tool's `input` is plain JSON Schema, and its `execute` answers `{ content }`.
- Approval dialog shows "Add a plugin to OpenCode" (runs inside OpenCode with user's full access). Once allowed, OpenChamber lists folder in OpenCode config it manages (same file as `contributes.skills`); OpenCode watches and loads within a couple of seconds. Disable/remove extension takes plugin out. Nothing written into user's own `opencode.json`.
- Fallback: where managed config doesn't reach OpenCode, extension screen offers "Add to global config" (writes folder into user's global OpenCode config as entry owned from then on). Cases: OpenChamber didn't start the OpenCode it talks to, or server env sets own `OPENCODE_CONFIG` (loads at next OpenCode start). OpenCode on another machine cannot load a folder from this one.
- VS Code loads no extensions -> plugin not loaded there. Mobile connects to server -> plugin runs in server's OpenCode. Session in isolated space runs own OpenCode that never reads host config. Enterprise treats plugin like local service (install only from admin-listed repo).

Concrete shape (from OpenChamber docs text):

```js
// plugin/index.js (or server.js) — bundled in extension package
export default {
  id: "acme-d2-tools",
  setup(ctx) {
    // register tools/behavior via OpenCode plugin ctx (see opencode plugin API)
  },
};
```

OpenChamber docs state: "A tool’s `input` is plain JSON Schema, and its `execute` answers `{ content }`". The full runtime tool registration is via OpenCode plugin `setup(ctx)` (see B).

### B) OpenCode server plugin API (opencode.ai/docs/plugins) — tool registration

From https://opencode.ai/docs/plugins/ (fetched):
- Config: `"plugins": ["pkg", "pkg@1.2.0", "@scope/pkg", "./plugins/local", "file:///...", { "package": "@acme/opencode-plugin", "options": {...}}]`. Relative paths resolve from config file containing entry. Local paths must be directories. Discovery also loads direct `.ts`/`.js` and immediate package dirs from `.opencode/plugins/` and `~/.config/opencode/plugins/`.
- Entry shape:

```ts
import { Plugin } from "@opencode/plugin"

export default Plugin.define({
  id: "example",
  async setup(ctx) {
    // ctx has app/location/options/storage/provider/model/agent/command/...
    // ctx.tool.transform to register tools
  },
})
```

- Tool registration (exact example from docs):

```ts
const registration = await ctx.tool.transform((editor) => {
  editor.namespace({ name: "acme", description: "Customer account tools" })
  editor.add({
    name: "greeting",
    description: "Create a greeting",
    input: {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
      additionalProperties: false,
    },
    options: { namespace: "acme", codemode: true },
    execute: async (input, context) => {
      await context.progress({ status: "greeting" })
      return { content: `Hello ${(input as { name: string }).name}!` }
    },
  })
})
```

- Notes from docs: `input` is JSON-schema object; execute returns `{ content: ... }` (text) or tool content shapes; Promise tool executors receive `context.signal`; `editor.update/remove/get/list`; namespaced name becomes `acme_greeting` (dots -> `_`). Can also return rich `Tool.Content` (`Tool.TextContent`, `Tool.FileContent`).
- Also `setup` may return cleanup function.

### C) OpenCode "custom tools" (`opencode.ai/docs/custom-tools`) — different mechanism
- Custom tools are TS/JS files that use `tool()` helper from `@opencode-ai/plugin` / define tool definitions; discovered by OpenCode tool system. This is not the same as a bundled OpenChamber extension plugin entry, but is another OpenCode-native way to add tools. UNCONFIRMED whether OpenChamber's `contributes.opencodePlugin` expects shape (A/B) only or can also be a tool-module; docs say "OpenCode plugin in your package" with `{id, setup}` default export.

## How a bundled plugin talks to the extension page

There are two different "plugin" channels; they are easy to conflate.

### 1) OpenChamber local service <-> panel page (documented, direct)
Use when you need a long-lived local process / bridge.
- Manifest: `contributes.service = { entry: "service/main.js", runtime: "host", ... }` (+ optional keepRunning/schedule/surface/provides/permissions). Panel calls `host.serviceRequest({method,path,...})` -> host proxies to service loopback (`127.0.0.1` ephemeral port). Service auth: `Authorization: Bearer <OPENCHAMBER_SERVICE_TOKEN>`. Service gets env: `OPENCHAMBER_SERVICE_PORT`, `OPENCHAMBER_SERVICE_TOKEN`, `OPENCHAMBER_SERVICE_DATA_DIR`, `OPENCHAMBER_SERVICE_SOCKETS`, `OPENCHAMBER_HOST_CALLBACK_URL` (and `OPENCHAMBER_OPENCODE_URL` for approved `opencode` role).
- Service -> panel (push): `createServiceHost({ env: process.env }).emit(topic, data?)` reaches open frames via `host.onServiceEvent(...)`. Nothing replays; frame should read current state first.
- Panel -> service: `serviceRequest`.
- Service can also call OpenChamber host ops (`sessions.start/send/...`, `setMark`, `providerAccounts.*`, `readSettings`, etc.) via `createServiceHost` callback.

### 2) OpenCode plugin (contributes.opencodePlugin) <-> extension page
- The OpenCode plugin runs inside OpenCode process (server-side agent/tool runtime), not inside OpenChamber iframe and not as the OpenChamber "service" process. OpenChamber only wires its folder into OpenCode config it manages.
- Docs do NOT document a direct RPC channel from OpenCode plugin code to the extension iframe.
- Practical/possible bridges (inference, mark UNCONFIRMED unless noted):
  - UNCONFIRMED: direct in-process channel to iframe — none documented.
  - Via shared state the panel can read: plugin writes project files / annotation sidecar; panel reads via `host.readFile`/`listDir/stat` (panel needs `files`/`filesystem`). (Mechanism available; wiring is app-specific.)
  - Via OpenCode session/tool effects: plugin exposes tools (`d2_*`) that agent calls; results affect session/messages; panel observes session via host session APIs. (Indirect.)
  - Via OpenChamber service: bundle a `contributes.service` too; service and panel talk (serviceRequest/emit). Plugin could coordinate through filesystem/HTTP it owns. UNCONFIRMED integration pattern.
  - Via `contributes.sessionEvents` to service (host posts turn/permission/question events to service) — service can then emit to panel.

**Conclusion for design:** use `contributes.opencodePlugin` for agent-facing tools (d2_read_annotations / d2_annotate / d2_highlight / d2_propose_edit) running in OpenCode; use panel `host.*` (storage/files) for UI state; use a `service` only if real-time push/OS access needed. Direct plugin<->iframe bridge is not documented (UNCONFIRMED).

## Skills / instructions declaration

### Skills (OpenChamber extension manifest)
- `contributes.skills`: a package folder of skills that reach every agent while the extension is on. Declaring it adds `skills` capability (approval dialog). (Docs mention this in capabilities and "An OpenCode plugin..." / service sections.)
- UNCONFIRMED: exact expected folder layout inside that contributed folder (docs only state "a package folder of skills"). By OpenCode skill conventions, skills are `SKILL.md` files under skill dirs (`<name>/SKILL.md`) discoverable by OpenCode.

### OpenCode skill format (opencode.ai/docs/skills)
- `SKILL.md` in `.opencode/skills/<skill-id>/SKILL.md` (also `.claude/skills`, `.agents/skills`, global `~/.config/opencode/skills`; nested `SKILL.md` supported with discovery rules).
- Frontmatter: `name`, `description`, optional `metadata.opencode/autoinvoke: false` / `disable-model-invocation: true`. Paths inside skill relative to SKILL.md dir.
- Agent loads via `skill` tool by exact ID; permissions via `skill` action rules.

### Instructions
- Service-side: `contributes.instructions` capability exists when service adds to what agents read. `createServiceHost().setInstructions(directory, text)` (<=4096 chars) adds text agents read in every session under directory (or everywhere with `null`); needs `contributes.instructions`.
- OpenCode plugins can also influence behavior via hooks/tools (opencode plugin API).
- UNCONFIRMED: a static manifest-only `contributes.instructions` text field (not seen in docs; instructions shown as service capability/API).

## Notes / risks / UNCONFIRMED

- UNCONFIRMED: exact "reload" action for a folder-installed extension after rebuild (docs say "edit, rebuild, and reload" but not the UI control name). Likely reload panel/app or re-open; confirm in UI.
- UNCONFIRMED: `openchamber` CLI extension install command (CLI help couldn't be read here due to node env issue).
- UNCONFIRMED: desktop vs web may store extension copies in same config dir; `~/.config/openchamber/extensions/` confirmed on this machine.
- UNCONFIRMED: direct communication channel OpenCode plugin (contributes.opencodePlugin) -> extension iframe. Not documented; use service/host.storage/files/session side effects.
- UNCONFIRMED: exact `contributes.skills` folder structure expected by OpenChamber (OpenCode skill layout is documented).
- Plugin/service code runs with high privilege (plugin inside OpenCode full access; service runs with user's full access, no sandbox). Approval dialogs warn.
- VS Code does not load extensions; mobile uses connected server.
- Enterprise mode: extensions with origins/integration/service/opencodePlugin constrained (admin-listed repo etc.).
- OpenCode plugin entry must not import external packages (bare import() from folder where nothing installed) per OpenChamber docs.
- `opencodePlugin` declares plugin folder; OpenCode loads default export `{id, setup}`; tool `input` is plain JSON Schema; execute answers `{ content }`.

## Implications for D2 Diagrams (R1-R7)

- R1 .d2 file editor / page: `contributes.fileEditors` (match `*.d2`, content text) or `contributes.page` + file read; panel can render SVG via bundled `@terrastruct/d2` WASM (offline). File editor gives OpenChamber-managed save/conflict.
- R2 user->agent: panel can `compose` / `prompt({send:true})` / `attach`; needs `prompt` capability for send. Can include node id/label/D2 path/source snippet.
- R3 agent->user: `contributes.opencodePlugin` to register `d2_read_annotations`, `d2_annotate`, `d2_highlight`, `d2_propose_edit` tools (OpenCode plugin tool shape above). Also `contributes.skills` for convention/skill doc. Plugin<->panel sync likely via project files (`.d2.annotations.json` sidecar, R4) and/or host.storage; no direct plugin->iframe channel documented.
- R4 persistence: `host.storage` for UI state + export/import sidecar via `host.writeFile/readFile` (needs `files` capability) to `<file>.d2.annotations.json` in project.
- R5 source beside render / write-back: file editor snapshot/save or `host.writeFile`; live re-render on change.
- R6 offline/no telemetry/no IO outside project: bundle d2 WASM; no `origins`/integration/network; keep filesystem scoped.
- R7 theme: `onReady` gives `theme.mode/tokens`; apply via `applyHostReady`.
- Need to decide: fileEditor vs page (fileEditor fits "open .d2 file" naturally); may also need page/panel for annotations UI. Both possible (separate entries).
- Because agent tools need to act on annotations/highlights, a shared source of truth is needed (sidecar file in project is simplest and satisfies R4 export). Panel and plugin can both access project files (panel via host.readFile/writeFile; plugin via normal fs/tool execution in OpenCode context) — but plugin file access model depends on OpenCode runtime; UNCONFIRMED.
