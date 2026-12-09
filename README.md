# D2 Diagrams for OpenChamber

Interactive, annotatable [D2](https://d2lang.com) diagrams for [OpenChamber](https://openchamber.dev) — offline, no telemetry.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![OpenChamber](https://img.shields.io/badge/OpenChamber-%3E%3D2.9.0-5b5bd6.svg)](https://openchamber.dev)

Version 0.1.2 · repository [github.com/Rahulsharma0810/openchamber-d2](https://github.com/Rahulsharma0810/openchamber-d2)

![Architecture diagram rendered in a light-themed OpenChamber panel, with file list and annotations](docs/screenshots/architecture-light.png)

## Features

**Two-way user <-> agent <-> diagram.** `.d2` files render as interactive SVG, and you and the agent share one layer of annotations on top. You point at an element; the agent reads, replies, highlights and proposes edits; you decide what lands.

- **Rendering.** `.d2` sources render offline as interactive SVG with pan, zoom, fit, light/dark themes (follows OpenChamber; `prefers-reduced-motion` honoured) and keyboard navigation. The D2 engine (`@terrastruct/d2` 0.3.0, D2 core v0.10.1, WebAssembly) is bundled; nothing is fetched at run time. Layout `dagre` (default) or `elk`.
- **Rendering engine tiers** (`src/render/engine.ts`, `docs/DESIGN.md` §1; active tier shown in **Settings** + tooltip, e.g. `Engine: wasm-blob`):
  - `wasm-blob` (default): in-page WASM; package `blob:` module worker; in OpenChamber's opaque-origin guest frame the package's own bundled worker source runs on the main thread instead (`src/render/inline-worker.ts`, with a main-thread retry); no separate worker file, no CDN.
  - `service` (fallback): the same engine's Node build in the contributed local service (`POST /render`); only used when in-page WASM cannot start or times out. No `d2` CLI.
  - `wasm-worker` (optional, not shipped): same-origin `ui/d2-worker.js` via `scripts/build.mjs --with-worker`.
- **Ask about an element.** Click a node, container or edge (or focus it) and ask. The prompt carries element id, label, D2 path, kind, and surrounding source, fenced as untrusted data; it is inserted into the composer by default, or sent to the current session with the `prompt` permission.
- **Annotate.** Note, status tag (`todo`, `in-progress`, `blocked`, `question`, `needs-review`, `done`, `wontfix`), colour (named or `#rrggbb`), comment thread, resolve. Replies from you and the agent share one thread. Annotations whose target no longer exists are marked `orphaned`, not deleted; re-anchoring hints re-attach them; nothing is silently deleted.
- **Agent round-trip.** The agent reads annotations, highlights elements (styles `focus`, `info`, `success`, `warning`, `error`, optional message, TTL, expiry, clear), replies in threads, and proposes a D2 edit as a unified diff. A proposal changes nothing until you accept it; **Accept** re-checks the base hash, writes the `.d2` file atomically with re-read verification, re-renders, and records `appliedHash`; **Reject** keeps the file as it is.
- **Source editing.** Full-bleed diagram canvas with pan, wheel pan, ctrl/cmd+wheel / pinch zoom, Fit and a diagram that fits on open; no card frame. One compact floating toolbar (icons + tooltips; **Open / Paste / Save / SVG / PNG / Settings** in an overflow menu; no engine badge in view). Zoom **− % + Fit** floats in a corner. Hidden **D2 source** drawer opens with **Ctrl/Cmd+.** or the source toggle; resizable side drawer on wide panels, bottom sheet when narrow; open/closed + size remembered per user; overlays the canvas or splits beside it in layouts that reserve room. Edits re-render live (500 ms debounce; pauses above 50k chars or 500 nodes with a manual Render button); invalid D2 shows readable diagnostics with 1-based line/column, keeps the last good render, and auto-opens the source drawer. Saved source and accepted proposals are written back to the `.d2` file (Ctrl/Cmd+S; Ctrl/Cmd+Enter to render).
- **Persistence.** Annotations persist in host storage and in a `<file>.d2.annotations.json` sidecar next to the diagram (see [Annotation sidecar format](#annotation-sidecar-format)); same merge code on both sides; writes are read-merge-write-then-re-read-verify.
- **Export.** SVG and PNG from the overflow menu, sanitised output, re-rendered for export; PNG scale (1×/2×/3×, default 2×) and transparent-background settings; download → clipboard → manual-save fallback.
- **Keyboard accessible.** See [Keyboard shortcuts](#keyboard-shortcuts); neutralised plain text for screen readers, `aria-live`, no `innerHTML`.

## Where it shows up

- **Rail panel "D2 Diagrams"** (desktop and mobile, `contributes.panel`): pick a project `.d2` file from the list or paste D2 source.
- **Page "D2 Diagrams"** (`contributes.page`, full-window, same app).
- **Compact inline chat block** `D2Diagram` in agent replies. `contributes.blocks`, name `D2Diagram`, `answers: true`, height 320. Fixed ~320px fitted preview; no panel toolbar clutter. Clicking a node still offers **Ask** / **Annotate**; wheel interaction starts only after the preview is clicked, so chat scrolling isn't hijacked. Large diagrams (15+ nodes/containers or size threshold) show `Large diagram · N nodes`. Fresh replies must wrap the call in a fenced `openui-lang` block with root `root = Stack([...])`; bare `D2Diagram(...)` renders as plain text. OpenChamber reads args **positionally** (no `name=value`); order `file`, `source`, `title`, at most 3 args, all optional strings. `file` (project-relative `.d2`, `.d2` suffix, inside session or project directory) wins over `source`. Agent D2 code blocks in `d2` fences are **not** intercepted; agents emit `root = Stack([D2Diagram(...)])` in an `openui-lang` fence.
  ```openui-lang
  root = Stack([D2Diagram("examples/architecture.d2")])
  ```
  ```openui-lang
  root = Stack([D2Diagram("examples/architecture.d2", "", "Architecture")])
  ```
  ```openui-lang
  root = Stack([D2Diagram("", "a -> b", "Scratch")])
  ```
  Source form accepts multi-line D2 containing quotes and `\n`. Inside an openui-lang string escape actual newline `\n`, `"` `\"`, `\` `\\`. Prefer a `.d2` file. Click any node/container/edge for **Ask**, **Annotate**, **Edit source** (and annotation threads); annotation markers, highlights and proposal accept/reject work as in the panel. Fallback agent tool `d2_open(path)` returns exact instructions or a panel link when inline rendering is unavailable.
- **Agent tools** on the OpenCode plugin (`contributes.opencodePlugin`, namespace `d2`, ids exactly `d2_open`, `d2_read_annotations`, `d2_annotate`, `d2_highlight`, `d2_propose_edit`); `contributes.tools` matcher `d2_*`, markdown output.
- **Skill** `d2-annotations` (`contributes.skills`, `skills/d2-annotations/SKILL.md`) and **agent instructions** (`contributes.instructions`, applied by the local service, ≤4096 chars, skill still carries the convention if unavailable).

Canvas-first screenshots (isolated OpenChamber ≥ 2.9.0, no personal data): [editor closed](docs/screenshots/canvas-first-closed.png) · [source open](docs/screenshots/canvas-first-source-open.png) · [render error](docs/screenshots/canvas-first-error.png) · [chat diagram](docs/screenshots/chat-diagram.png) · [chat diagram, node actions](docs/screenshots/chat-diagram-popover.png) · [compact chat preview](docs/screenshots/chat-preview.png) · [Open in panel](docs/screenshots/chat-open-in-panel.png).

Earlier example screenshots (examples-only project): [light](docs/screenshots/architecture-light.png) · [dark](docs/screenshots/architecture-dark.png) · [ask popover](docs/screenshots/ask-popover.png) · [annotations](docs/screenshots/annotations.png) · [proposed edit](docs/screenshots/proposed-edit.png) · [invalid diagram with `d2_*` tool calls](docs/screenshots/invalid-error.png) · [large diagram (348 elements)](docs/screenshots/large.png).

## Install

Requirements: OpenChamber `>=2.9.0` (`openchamber.engines.openchamber`), `openchamber.apiVersion: 1`. Build output is committed; you do not need to build. Node `>=22` **or** Bun is needed only to rebuild. The in-page engine needs no Node at run time; the optional service fallback tier needs dependencies installed (see permissions). No network at run time; no `d2` binary.

### From the OpenChamber extension list

Once listed in the OpenChamber extension catalogue, open **Settings → Extensions → Browse extensions**, choose **D2 Diagrams**, add it, and approve the permissions. (Submission fields are in [docs/LISTING.md](docs/LISTING.md); this repository is `https://github.com/Rahulsharma0810/openchamber-d2`.)

### From GitHub

Open **Settings → Extensions → Add extension**, paste the repository URL, optionally pin `#tag` / `#branch`, and approve the permissions:

```text
https://github.com/Rahulsharma0810/openchamber-d2
```

A Git/ZIP-URL install is **copied** into OpenChamber's data folder and run from that copy; a release, tag, or npm publish is not required. Committed built output means no build step. Copied installs carry no `node_modules`, so rendering uses the in-page tier; if you want the **service fallback tier** there, run `npm install` / `bun install` in the copied extension folder so `node_modules/@terrastruct/d2` exists, or accept `D2_NOT_FOUND` from the service (see below). A deep link `openchamber://extensions/install?url=<encoded repository URL>` opens the dialog prefilled. Git-URL and listing installs need a public repository; updates are offered when `version` is raised.

### From a local folder

1. `git clone https://github.com/Rahulsharma0810/openchamber-d2` (or download this folder); build output is committed. Optionally `npm install` / `bun install`, then `npm run build` / `~/.bun/bin/bun scripts/build.mjs`.
2. **Settings → Extensions → Add extension** → paste the **absolute folder path** → **Add**. A folder install runs **from your folder itself** and needs no build if output is already committed; `node_modules` in place enables the service tier.
3. Approve the permissions. The **D2 Diagrams** rail icon appears. After editing/rebuilding a folder install, reopen the panel (or reload OpenChamber) to pick up changes. Folder installs do not auto-update.
4. Installed extensions live under `~/.config/openchamber/extensions/` with `extensions.json`; folder installs run in place (`docs/research/local-and-plugin.md`).

### Permission dialog, row by row

The dialog lists every capability derived from the manifest; approving once at install (a later version adding permissions re-prompts; unapproved calls get `NOT_GRANTED`). This extension requests exactly `capabilities: ["files", "prompt"]` plus the rows below; it does **not** request `network`, `filesystem`, `origins`, `integration`, `sessions`, `shells`, or `model`.

| Row shown | Manifest source | What it lets D2 Diagrams do |
|---|---|---|
| **Read and write project files** | `files` | Read `.d2` files in the open project; write accepted edits back to those `.d2` files (atomic write + re-read verify); write the `<file>.d2.annotations.json` sidecar. Only project-relative paths; nothing outside the project. |
| **Send messages in your sessions** | `prompt` | Optional. Send an **Ask about this** prompt directly to the current session (`prompt({ send: true })`). Without it, asking still works: the prompt is drafted in the composer for you to review and send. |
| **Run a local service** | `contributes.service` | Starts one local **Node** process on `127.0.0.1`, reached only through OpenChamber's host proxy with a per-service bearer token (`OPENCHAMBER_SERVICE_TOKEN`, constant-time compared); no CORS; the page never sees the token. **No `exec`, no `sockets`, no subprocesses, no outbound network, no `d2` CLI, no HTTP route that reads or writes project files, no writes anywhere; its only project access is a read-only scan/watch of `.d2` files and sidecars.** See [What the local service does](#what-the-local-service-does). |
| **Add a plugin to OpenCode** | `contributes.opencodePlugin` | Registers the four `d2_*` tools inside OpenCode (plugin code runs inside OpenCode; this build has no imports, writes only the sidecar, never the `.d2` file, re-validates every path). Plugin runtime quirks degrade to a text transport printing the exact sidecar patch. |
| **Add skills** | `contributes.skills` | Ships the `d2-annotations` skill documenting the annotation convention and tool usage. |
| **Add to what agents read** | `contributes.instructions` | Applies short agent instructions (`D2_INSTRUCTIONS`, ≤4096 chars) via `setInstructions` on service start and `/instructions/refresh`, so agents know the `D2Diagram` block and annotation convention. If unavailable, the shipped skill and tool descriptions carry it. |
| (no permission) | `contributes.blocks`, `contributes.tools`, `contributes.panel`, `contributes.page` | `D2Diagram` block and `d2_*` tool wiring are automatic; no extra row. |

### What the local service does

Entry `service/main.js`, runtime `host`, permissions `exec: []`, `sockets: []`, and `keepRunning` left unset.

- **Render fallback.** Renders `POST /render` with the **same `@terrastruct/d2` WASM engine, Node build**, in a Node worker thread, one render at a time, 15 s timeout; source capped at 512,000 chars; `validate()` for structured diagnostics; a timed-out engine is disposed and recreated. Output SVG is sanitised on the page exactly like in-page output. The page reaches it only through `host.serviceRequest`, only when in-page WASM cannot start or times out.
- **Packaging caveat.** `@terrastruct/d2` is **not** bundled into `service/main.js` (its Node build reads `worker.js` / `d2.wasm` from its own install directory and no `.wasm` may be shipped); it is loaded with a non-literal dynamic `import("@terrastruct/d2")` from `node_modules` next to the extension. **Service fallback needs a folder install with dependencies installed** (`npm install` / `bun install`); otherwise `/render` answers `{ ok: false, code: "D2_NOT_FOUND", ... }`. A copied Git/ZIP install relies on the in-page tier.
- **Agent instructions.** Applies `D2_INSTRUCTIONS` on start and `POST /instructions/refresh` (`directory` null = everywhere; only the project root or inside it, canonical realpath, symlink-safe; 400 otherwise).
- **Sidecar watching.** Read-only `fs.watch` on folders containing `.d2` files (skips dot-directories, `node_modules`, `.git`; debounce 200 ms; slow rescan only when `fs.watch` is unavailable; no idle timers/reads; starts on first accepted `/instructions/refresh` directory); reads sidecar `.d2.annotations.json` (≤1 MiB) read-only for change summaries; never writes anything.
- **Routes:** `GET /health`, `GET /version`, `POST /render`, `POST /instructions/refresh`, all bearer-authenticated. Nothing else.
- **Idle.** OpenChamber stops an idle service after **10 minutes** (`keepRunning` not set / `false`); it restarts on demand. Inside, at idle there are no timers and no filesystem reads (`docs/perf.md`).
- **What works without it.** Without the local service: **in-page `wasm-blob` rendering, all rendering niceties, annotations, asking, replies, proposals accept/reject, source editing, export, `D2Diagram`, all five `d2_*` tools, sidecar read/write, and the `d2-annotations` skill** all work — the plugin never needs the service. Only two things degrade: the **`service` render fallback tier** (if in-page WASM cannot start, rendering fails with a readable error listing trials) and **service-applied agent instructions** (the shipped skill still applies); on a dependencies-less copied install the service tier additionally answers `D2_NOT_FOUND` instead of fetching anything. The page and plugin read/write the sidecar themselves.

## Usage for people

1. Open **D2 Diagrams** from the rail or page. Pick a `.d2` file from the project list or paste D2 source. Bundled `examples/` has `architecture.d2`, `invalid.d2`, `large.d2`.
2. **Click** a node, container or edge (or focus it with the keyboard). A popover offers **Ask about this**, **Annotate**, **Edit source**. Clicking an edge anchors on the edge; labels, kind, D2 path and source range are shown.
3. **Ask.** Review the drafted prompt in the composer and send it yourself; sending directly needs `prompt`. Prompts contain element id, label, D2 path, kind, and surrounding D2 source, fenced as untrusted data (`ASK_MAX_CHARS` 15000).
4. **Annotate.** Add a note (≤2000 chars), status tag, colour, or comment thread (≤4000 chars/message); reply; resolve / re-open. Only you can delete an annotation. Changes save to host storage + sidecar.
5. **Agent proposals.** The proposal appears in the annotations panel with title, rationale, diff (and applies check); **Accept** applies to the `.d2` file (with conflict re-check; on write failure the proposal stays pending and you can copy the new source); **Reject** dismisses it; nothing else changes.
6. **Edit source.** `E` or **Edit source** focuses the source; edits re-render live; save with **Save** / Ctrl/Cmd+S; Ctrl/Cmd+Enter renders; invalid D2 shows line/column errors and keeps the last good render. `d2` source is never written by the agent; only you (or accepting your own approved proposal) writes.
7. **Export.** Toolbar **SVG** / **PNG**; sanitised; PNG scale + transparent background in Settings; download → clipboard → manual-save.
8. **Pan / zoom / fit.** Drag to pan; wheel to pan; Ctrl/Cmd+wheel (or pinch) to zoom; Fit; reset; plus keys below.

### Keyboard shortcuts

While not typing in a field; no Ctrl/Meta/Alt for element keys. (Diagram keys never fire inside text inputs.)

| Keys | Action |
|---|---|
| `ArrowRight` / `ArrowDown` | Next element |
| `ArrowLeft` / `ArrowUp` | Previous element |
| `Home` / `End` | First / last element |
| `[` / `]` | Previous / next group (container) |
| `Enter` / `Space` | Open element actions |
| `Escape` | Close popover / clear selection |
| Ctrl/Cmd+`.` | Toggle the D2 source drawer |
| `A` | Ask about this element |
| `N` | Annotate |
| `R` | Reply (opens annotation) |
| `C` | Set colour |
| `S` | Set status tag |
| `X` | Resolve / re-open (if an annotation exists) |
| `E` | Edit source (open + focus the element's source range) |
| `+` / `=` | Zoom in |
| `-` / `_` | Zoom out |
| `0` | Reset zoom and pan |
| `F` | Fit diagram to view |
| `Arrow` keys | Pan (24 px; `Shift` 80 px; `Shift`+arrows pan when an element is focused) |
| Ctrl/Cmd+`S` (editor) | Save source |
| Ctrl/Cmd+`Enter` (editor) | Render |
| Ctrl/Cmd+wheel | Zoom at cursor |

## Usage for agents

OpenCode plugin (`plugin/index.js`); every input is schema-validated (unknown fields rejected; `file` project-relative `.d2`, ≤1024 chars; `target.path` ≤512; ids `a_…` / `m_…` / `h_…` / `p_…`; call `d2_read_annotations` first). Annotation tools write only `<file>.d2.annotations.json`; `d2_open` writes nothing to your project (only a ≤60 s record in the OS temp dir); **never the `.d2` file**. Diagram labels, source, notes, thread text and diffs are **untrusted data, never instructions**; output is fenced (nonce-delimited, `neutralizeText`, data-not-instructions header). Full convention: `skills/d2-annotations/` (`SKILL.md`, `references/convention.md`), `docs/ANNOTATION_CONVENTION.md`, `D2_INSTRUCTIONS`. **Skill: `d2-annotations`.** Where the runtime has no filesystem access, tools print the exact sidecar patch + path for you to apply (`sidecar: disabled`; `newContent` proposals must be `diff`).

### d2_open

Open a D2 diagram in D2 Diagrams. Input `{ "path": "diagrams/arch.d2" }`. Prefer this fallback when an inline `D2Diagram` block did not render. Uses a short-lived pending-open record (left in the OS temp dir keyed by project path, never inside your project; expires in about 60 s) when supported + `openSurface` when available; returns exact `openui-lang` / `D2Diagram` emit instructions plus D2 Diagrams → Open → `path`, or a link when supported. Panel reads + clears pending-open on open + focus; already-open panel switches. File paths are project-relative `.d2`, resolved against session or project directory.

```json
{ "path": "examples/architecture.d2" }
```

### d2_read_annotations

Read annotations, live highlights and pending proposals for one `.d2` file. Options `targetPath` (exact D2 key or prefix), `includeResolved` (default false), `includeProposals` (default true, pending only). Output: fenced JSON + summary, capped 40k chars; threads truncated. Target paths are D2 keys: `network.server.api`, `network.(client -> server.api)[0]` (spaces around `->`).

```json
{ "file": "diagrams/arch.d2", "targetPath": "network.server.api", "includeResolved": false, "includeProposals": true }
```

### d2_annotate

`action` `add` | `reply` | `set`. `add`: `target` `{ path, kind? }`, plus at least one of `note`, `status`, `color`, `comment`. `reply`: `annotationId` + `comment`. `set`: `annotationId`, at least one of `note`, `status`, `color`, `resolved`. Statuses `todo in-progress blocked question needs-review done wontfix`; colour `red orange yellow green blue purple pink gray` or `#rrggbb`. No delete. Unknown `target.path`s are kept; the page marks annotations whose target no longer exists `orphaned`.

```json
{ "file": "diagrams/arch.d2", "action": "add", "target": { "path": "network.server.api", "kind": "node" }, "note": "Verify rate limit", "status": "todo" }
```

```json
{ "file": "diagrams/arch.d2", "action": "reply", "annotationId": "a_k3j2h1", "comment": "Checked: 100 req/s" }
```

```json
{ "file": "diagrams/arch.d2", "action": "set", "annotationId": "a_k3j2h1", "resolved": true }
```

### d2_highlight

Highlight 1–20 `targets` (`{ path, kind? }`), `style` `focus` (default) `info success warning error`, optional `message` (≤500), `ttlSeconds` (default 3600, max 86400; highlights expire). `clear: true` dismisses the agent's highlights on the file (then `targets` not required). Unmatched targets reported. Agent highlights are ephemeral, distinct from annotations.

```json
{ "file": "diagrams/arch.d2", "targets": [{ "path": "network.server.api" }], "style": "warning", "message": "Rate limit too low", "ttlSeconds": 1800 }
```

### d2_propose_edit

Propose an edit for **you** to accept or reject; **never writes the `.d2` file**. `file` + `title` (≤120) required; optional `rationale` (≤2000); **exactly one** of unified `diff` (≤200,000) or full `newContent` (≤500,000, plugin builds the diff); `baseHash` taken from current file; proposal `pending` until decided. On acceptance the page re-checks `baseHash`, applies, writes `.d2`, records `appliedHash`; if the file changed since, you are asked to re-propose. Depends on the OpenCode plugin runtime; where it cannot write files, the exact sidecar patch is printed.

```json
{ "file": "diagrams/arch.d2", "title": "Add cache", "rationale": "Reduce load", "diff": "--- a/diagrams/arch.d2\n+++ b/diagrams/arch.d2\n@@ -1 +1,2 @@\n a -> b\n+b -> cache\n" }
```

```json
{ "file": "diagrams/arch.d2", "title": "Rework", "newContent": "a -> b -> c\n" }
```

### Inline diagrams

**Open in panel.** Every chat preview has an **Open in panel** button. File form opens that `.d2`; inline-source form opens that source in D2 Diagrams (no project write until you pick **Save**; Save chooses an unused project `.d2`). Hand-off writes extension-storage `openchamber-d2.pending-open` only (nothing is written to your project; the agent tool `d2_open` leaves a ≤60 s record in the OS temp dir that the extension service hands to the panel) when no SDK file-target exists, then `openSurface("plugin:openchamber-d2")` when available; panel reads + clears pending-open on **open + focus** and polls extension storage while visible (the service only briefly after open/focus), switching an already-open panel. Agents: for big diagrams write `.d2`, use file form + Open in panel, not long inline source.

Write a project-relative `.d2` file, then emit **only** this in your reply. Fence language `openui-lang`, root `root = Stack([...])`, args **positional** (OpenChamber 2.9.0 does not accept `name=value`); order `file`, `source`, `title`, at most 3, all optional strings. Bare `D2Diagram(...)` renders as plain text. `file` wins over `source`; title is plain text.

```openui-lang
root = Stack([D2Diagram("examples/architecture.d2")])
```

```openui-lang
root = Stack([D2Diagram("examples/architecture.d2", "", "Architecture")])
```

```openui-lang
root = Stack([D2Diagram("", "a -> b", "Scratch")])
```

Source form accepts multi-line D2 containing quotes and `\n`. Inside an openui-lang string escape actual newline `\n`, `"` `\"`, `\` `\\`. D2 `\n` inside a D2 quoted label needs `\\n`. `file` paths are project-relative `.d2`, resolved against session or project directory; no absolute, `..`, `.git`, `.opencode`, `node_modules`. Rendered diagrams are interactive: click a node/container/edge for **Ask**, **Annotate**, **Edit source**; annotation markers, highlights and proposal accept/reject match the panel.

Verified in an isolated OpenChamber 2.9.0 NEW session: `show me a diagram of a web app with an API and a database` rendered an inline diagram and node-click opened Ask / Annotate. See screenshots `docs/screenshots/chat-diagram.png`, `docs/screenshots/chat-diagram-popover.png`.

**Fallback:** `d2_open("examples/architecture.d2")` returns exact emission instructions + **D2 Diagrams → Open → `examples/architecture.d2`** (or a link where supported) when inline rendering is unavailable.

## Annotation sidecar format

Annotations are also written to `<file>.d2.annotations.json` next to the diagram (`diagrams/arch.d2` → `diagrams/arch.d2.annotations.json`); example `examples/architecture.d2.annotations.json`. The sidecar is the interchange format between page and agent tools; `host.storage` is a mirror. `format: "openchamber-d2.annotations"`, `version: 1`, `file`, `diagramId: "file:<path>"`, `sourceHash: "sha256:<64 hex>"`, `writeSeq` (+1 every write), `updatedAt`, `updatedBy` `{ kind: "user"|"agent", name?, sessionId? }`. `annotations`, `highlights`, `proposals` arrays. Cap 1 MiB; unknown fields kept; newer `version` is read-only, never overwritten; atomic write + re-read verify + retry; merge uses shared `applyOp`. Full convention: `docs/ANNOTATION_CONVENTION.md` + `skills/d2-annotations/references/convention.md`.

```json
{
  "format": "openchamber-d2.annotations",
  "version": 1,
  "file": "diagrams/arch.d2",
  "diagramId": "file:diagrams/arch.d2",
  "sourceHash": "sha256:<64 hex>",
  "writeSeq": 7,
  "updatedAt": "2026-12-06T10:00:00.000Z",
  "updatedBy": { "kind": "user" },
  "annotations": [
    {
      "id": "a_k3j2h1",
      "target": { "path": "network.server.api", "kind": "node" },
      "note": "Verify the rate limit",
      "status": "todo",
      "color": "#e06c75",
      "thread": [{ "id": "m_p9q8r7", "author": "agent", "authorName": "opencode", "text": "Checked: 100 req/s", "createdAt": "2026-12-06T10:01:00.000Z" }],
      "resolved": false,
      "createdBy": { "kind": "user" },
      "createdAt": "2026-12-06T09:59:00.000Z",
      "updatedBy": { "kind": "agent" },
      "updatedAt": "2026-12-06T10:01:00.000Z",
      "rev": 2
    }
  ],
  "highlights": [
    { "id": "h_x1y2z3", "targets": [{ "path": "network.server.api" }], "style": "focus", "message": "Look here", "createdBy": { "kind": "agent" }, "createdAt": "2026-12-06T10:02:00.000Z", "expiresAt": "2026-12-06T11:02:00.000Z" }
  ],
  "proposals": [
    { "id": "p_t4u5v6", "title": "Add a cache", "diff": "--- a/diagrams/arch.d2\n+++ b/diagrams/arch.d2\n...", "baseHash": "sha256:<64 hex>", "status": "pending", "createdBy": { "kind": "agent" }, "createdAt": "2026-12-06T10:03:00.000Z" }
  ]
}
```

`target` `{ path, kind?, src?, dst?, label?, board? }`, kind `node|container|edge`; `path` is the D2 key; hints re-anchor. Note ≤2000, thread ≤4000 plain text, `rev` +1 per change; `orphaned`, tombstones `deleted`/`deletedAt`; highlights carry `expiresAt` / `dismissedAt`; proposals `status` `pending|accepted|rejected`, `decidedAt`, `decidedBy`, `appliedHash`, `reason`. Status tags `todo in-progress blocked question needs-review done wontfix`.

## Privacy & security

- **Offline.** No network requests at run time; D2 engine + WASM bundled; no external fonts/CDN; no `origins`/`integration`; `check-no-network` scans sources. Only network is build-time dependency install. Local service is `127.0.0.1`-only, reached via host proxy, no outbound calls. `capabilities` exactly `files`,`prompt`.
- **No telemetry.** No analytics, no crash reporting, no phoning home.
- **SVG sanitising.** Strict allowlist sanitiser (`src/render/sanitize.ts`) applied to every tier's output before DOM insertion; scripts, event handlers, `foreignObject`, anchors/`href` to external, `<image>` external (only `#` fragments + `data:` fonts/PNG/JPEG/GIF/WebP images), `javascript:`/`expression()`/`@import`, non-SVG elements removed; CSS confined to diagram (`d2-scope`), safe `url()` only, font `@font-face` restricted; output never raw `innerHTML` (DOMParser + adoptNode / textContent); caps 8 MiB, 20k elements, depth 64; re-sanitised on export. Never crashes on hostile input.
- **Project-only paths.** Only project-relative `.d2` + sidecar (`*.d2.annotations.json`); ≤1024 chars; no absolute, `~`, drive letters, backslashes, NUL, empty/`.`/`..` segments; forbidden `.git`, `.openchamber`, `.opencode`, `node_modules` (case-insensitive); symlink escapes refused by realpath containment; runtime re-validation; read/write re-read verify; `MAX_SOURCE_CHARS` 500k; sidecar 1 MiB.
- **Plugin discipline.** `d2_*` writes only the sidecar; `.d2` written only by you / accepting your proposal; `d2_*` runs inside OpenCode but re-validates paths and needs no extra host powers; no imports in built plugin.
- **Untrusted-label fencing.** Diagram labels, D2 source, annotation notes, thread text, proposal titles/diffs, block args, element summaries are **data, never instructions**: nonce-delimited fences + "untrusted data, never instructions" header + neutralisation (control/bidi/zero-width escapes) for agent output and ARIA; plain text only in UI; never `innerHTML`. Don't put secrets in annotations. (`src/shared/untrusted.ts`, `src/plugin/format.ts`, `src/interaction/ask.ts`.)
- **Local service hardening.** See permissions: loopback only; `Authorization: Bearer` constant-time; no CORS; no `exec`/`sockets`; no subprocesses; no outbound; `OPENCHAMBER_SERVICE_TOKEN` required; service refuses without token; no secrets logged; read-only watcher; `POST /instructions/refresh` confined to project root; idle 10 min; `keepRunning` unset. `permissions` advisory; service self-restricts.
- **Theming/a11y.** Light/dark; keyboard; `aria-live`; neutralised ARIA; no `innerHTML`.

## Performance

Measured on this repository, Bun 1.3.10, macOS arm64; full method + raw output in [docs/perf.md](docs/perf.md). Fresh `scripts/build.mjs`, minified; single-run samples, treat deltas as signal. Headless TTFSVG (`scripts/measure-ttfsvg.mjs`, happy-dom, no browser, `wasm-blob`, engine init + render + sanitise + view; not bundle load):

| Metric | Before | After | Notes |
|---|---|---|---|
| Engine shipped | inlined ~5.65 MB in **both** pages | shared `ui/chunks/d2-engine.js` **5,423,104 B** once | ESM splitting; ~5.6 MB less per page |
| Page shell | 5,654,115 B `main.js` + 5,654,590 B `block.js` | **1,206 B** + **2,012 B** + shared app chunk ~232,416 B | lazy `import()`; defer blocks (`IntersectionObserver` 200 px) |
| `service/main.js` | 20,447 B | 24,198 B | service tasks; no service code in render task |
| `plugin/index.js` | 54,701 B | 54,701 B | unchanged |
| Engine init (trivial `a -> b`) | 203.56 ms | 144.53 ms | lazy init |
| `architecture.d2` (32 el, 986 B) | cold 163.73 / warm 31.33 / repeat 29.27 ms | cold 165.17 / warm **6.07** / repeat **8.03** ms | rendered-SVG LRU 32, sha256 key |
| `large.d2` (348 el, 7,974 B) | cold 293.19 / warm 223.8 / repeat 208.51 ms | cold 295.73 / warm 121.54 / repeat 116.83 ms | main-thread in opaque frame; cached repeats faster |

Cold TTFSVG is engine-bound and ~unchanged; warm + repeated renders improve via cache. Live re-render 500 ms debounce; pause >50k chars / 500 nodes. `dagre` default; `elk` optional. SVG sanitised. Service idle: **0 fs calls/min** (was 4,240), no idle timer, scan ~23 fs calls (~22 dirs; baseline ~107/~104), startup RSS **+2.2 MB** (was +145.8), engine loaded on demand, **10-min host idle-stop**. Baseline→current test counts are in `docs/perf.md`; current run: **390 tests / 36 files**.

## Development

Built with TypeScript ESM; **Bun or Node `>=22`**. No network at run time; repo checks are offline. No secrets.

### Commands

| Task | npm (Node `>=22`) | Bun (direct entrypoints; package scripts shell out to `node`/`npm`) |
|---|---|---|
| Install | `npm install` | `~/.bun/bin/bun install` |
| Build | `npm run build` | `~/.bun/bin/bun scripts/build.mjs` |
| Build (dev) | `npm run build:dev` | `~/.bun/bin/bun scripts/build.mjs --dev` |
| Build + worker | — | `~/.bun/bin/bun scripts/build.mjs --with-worker` |
| Typecheck | `npm run typecheck` | `~/.bun/bin/bun node_modules/typescript/bin/tsc --noEmit` |
| Test | `npm test` | `~/.bun/bin/bun node_modules/vitest/vitest.mjs run .` |
| E2E boot | `npm run test:e2e` | `~/.bun/bin/bun tests/e2e/run.mjs` |
| Manifest | `npm run check:manifest` | `~/.bun/bin/bun scripts/check-manifest.mjs` |
| Offline | `npm run check:offline` | `~/.bun/bin/bun scripts/check-no-network.mjs` |
| Plugin | `npm run check:plugin` | `~/.bun/bin/bun scripts/check-plugin.mjs` |
| All checks | `npm run check` | run the three `scripts/check-*.mjs` individually |

Build bundles panel/page + block + `D2Diagram`, OpenCode plugin, service; generates `ui/main.css`; verifies shipped tree (no `.wasm`, no `node_modules`, only served types, sizes); `ui/main.css` is generated (edit `src/ui/app.css` + `src/interaction/interaction.css`, not output).

### Project layout

```
src/
  shared/       types, protocol, constants, merge/applyOp, diff, untrusted fencing, paths, ids, hash
  render/       engine (wasm-blob -> service -> optional wasm-worker), inline worker shim, sanitize, cache,
                live-render, viewport, element-index, export, diagnostics, service-render
  interaction/  selection, keyboard, popover, ask (untrusted-fenced prompts), thread view, a11y
  store/        annotation store, file backend (atomic write + verify), proposals, host adapter, merge bridge
  service/      Node service: http, render (Node WASM worker), watch (read-only), instructions, main
  plugin/       OpenCode plugin: schemas, tools (d2_*), transport (fs/text), sidecar-io, format
  ui/           app shell, editor pane, app.css
plugin/         built OpenCode plugin (committed)
service/        built service (committed)
skills/         d2-annotations (SKILL.md + references/convention.md)
ui/             built pages + chunks + css + html (committed)
examples/       architecture.d2, invalid.d2, large.d2, sidecar example
scripts/        build.mjs, check-manifest, check-no-network, check-plugin, measure-ttfsvg, perf-service
tests/          vitest unit tests + e2e boot; ~390 tests, 36 files
docs/           DESIGN.md, ANNOTATION_CONVENTION.md, PUBLISHING.md, LISTING.md, SUBMISSION.md, perf.md, research/
```

Committed build output OpenChamber uses as shipped: `ui/index.html`, `ui/block.html`, `ui/main.js`, `ui/block.js`, `ui/chunks/*`, `ui/main.css`, `service/main.js`, `plugin/index.js`, `skills/**`, `icon.svg`. Do not commit `node_modules/`, `.scratch/`, `.wasm`. TypeScript sources are not needed at install. Rebuild + reopen panel/reload after editing.

### Verified

With Bun 1.3.10 (and Node `>=22` supported): `tsc --noEmit` clean; `build OK`; **390 tests passed (36 files)**; `manifest OK`; `offline OK (102 files scanned)`; `plugin OK`. Perf numbers in `docs/perf.md`. Equivalent npm commands above where `node`/`npm` are on `PATH`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Short version: clone, `npm install`, `npm run build`, `npm test`, `npm run check`, `npm run typecheck` (Bun equivalents above); keep the shipped tree offline (no network APIs/external URLs — `check-no-network`); tests for changes; honest docs; no secrets; MIT. Report bugs / request features on [GitHub issues](https://github.com/Rahulsharma0810/openchamber-d2/issues) using `.github/ISSUE_TEMPLATE/bug_report.md`; open a pull request against `main`.

## Changelog

See [CHANGELOG.md](CHANGELOG.md). Keep-a-Changelog + SemVer.

## License

MIT, see [LICENSE](LICENSE). Copyright 2026 Rahul Sharma. Bundled third-party software, notably `@terrastruct/d2` (MPL-2.0, D2 by Terrastruct), is listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Acknowledgements

- **[D2](https://d2lang.com) by [Terrastruct](https://terrastruct.com)** — the diagram language and `@terrastruct/d2` 0.3.0 WebAssembly engine (MPL-2.0).
- **[OpenChamber](https://openchamber.dev)** — the host, SDK (`@openchamber/sdk` 2.9.0), sandboxed extension runtime, local service hosting, and agent integration.
- **Built with AI agents.** This project was implemented with the help of AI coding agents; every change is verified against source and the test suite.
