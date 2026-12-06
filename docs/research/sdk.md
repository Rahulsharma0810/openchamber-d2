# OpenChamber Extension SDK — Research (D2 Diagrams extension, `openchamber-d2`)

Date: 2026-12-06. Rewritten from scratch; every statement re-verified against the sources listed in §0.
Marks: **CONFIRMED** = read in a fetched doc or in the published package source/types. **UNCONFIRMED** = not found in any source read. **DOCS-ONLY** = stated on the website but not in the package types I read.

---

## 0. Sources and what was verified

| Source | How read | Result |
|---|---|---|
| https://openchamber.dev/extensions/build/ | webfetch markdown | ok — capability map overview, no install commands |
| https://docs.openchamber.dev/sdk/ | webfetch markdown | ok — manifest, capabilities, plugin, links, files, statusSection, fileEditors, actions/commands, tools, providerLogos, phone |
| https://docs.openchamber.dev/sdk/host/ | webfetch markdown | ok — every `connectHost` method, limits, error codes |
| https://docs.openchamber.dev/sdk/ui/ | webfetch markdown | ok — UI kit, `applyHostReady` |
| https://docs.openchamber.dev/sdk/example/ | webfetch markdown | ok — 3-file example |
| https://docs.openchamber.dev/themes/ | webfetch markdown | ok — user `.octheme`/JSON themes; not an extension API |
| https://openchamber.dev/extensions/ | webfetch markdown | ok — catalog list; no D2 extension listed |
| https://raw.githubusercontent.com/openchamber/openchamber/main/packages/sdk/GUEST_SERVICES.md | webfetch text, read in full (884 lines) | ok |
| npm registry `@openchamber/sdk` | `curl` of `https://registry.npmjs.org/@openchamber%2fsdk`, tarball `sdk-2.9.0.tgz`, unpacked to `.scratch/sdk-pack/tarball/package/` | **latest = 2.9.0**. Read: `package.json`, `dist/*.d.ts`, `dist/parse.js`, `dist/ui/theme.js`, `API.md`, `DOCUMENTATION.md`, `README.md`, `GUEST_SERVICES.md`, `scripts/bundle-guest.ts`, `scripts/check-guest.ts` |

**Version gap:** the website pages describe the 2.8.x line (e.g. "2.8.3" floors); the package on npm is **2.9.0**. Where they disagree, this file says so. The website example's dependency `"@openchamber/sdk": "^1.24.0"` is stale.

**Not run:** no Node, npm or Bun is installed on this machine (`npm: command not found`; `command -v node bun` empty). So `openchamber-guest-bundle` and `openchamber-guest-check` were **not executed**. Nothing here is built or checked locally.

**Not fetched:** `packages/sdk/examples/*` source (the docs say it exists on GitHub; not needed for the contract, but needed for the exact `opencodePlugin` `setup` signature — see §6).

---

## 1. Manifest

Lives in the extension folder's `package.json`. **CONFIRMED** (`dist/parse.js` `openChamberManifestSchema`, `API.md` §3.1).

```jsonc
{
  "name": "@acme/d2-diagrams",          // package name
  "version": "1.0.0",                    // REQUIRED, semver. Error code invalid-version
  "openchamber": {
    "apiVersion": 1,                     // REQUIRED, literal 1. Other value → unsupported-api-version
    "engines": { "openchamber": ">=2.9.0" },   // optional floor, "X.Y.Z" or ">=X.Y.Z"
    "id": "openchamber-d2",              // identity, kebab-case: ^[a-z][a-z0-9-]*$ (PANEL_ID)
    "name": "D2 Diagrams",
    "icon": "window",                    // Remixicon kebab name OR package-relative .svg path
    "contributes": { /* §1.2 */ }
  }
}
```

### 1.1 Identity and top-level keys

- `id`, `name`, `icon` may sit **beside `contributes`** in `openchamber` (the current form, **CONFIRMED** in `API.md` §3.1 and in `parse.js` `liftIdentity`, which moves them into `contributes.panel`). The older form, inside `contributes.panel`, still works (**CONFIRMED**).
- Missing identity → `missing-panel` ("The manifest needs id, name and icon.").
- `icon` is a Remixicon name (`RiWindowLine` → `window`) or an `.svg` inside the package. Absolute paths and URLs refused.
- `engines.openchamber` is optional. Hosts below the floor return `host-too-old` before manifest validation (**CONFIRMED**, `API.md` §3.1 note).
- Fields not in the schema are dropped ("Extra keys are dropped, not forwarded", `API.md`).
- Limits (`GUEST_*`, **CONFIRMED** in `dist/manifest.d.ts`/`.js`): `PANEL_ID` `^[a-z][a-z0-9-]*$`; `panel.id` ≤ 64 in general, ≤ 28 for `sourceControl`/`notifications`/`tracker`/`quota` providers (host id becomes `ext-<panel.id>`); `GUEST_ORIGINS_MAX` 8; `GUEST_FILESYSTEM_PATTERNS_MAX` 16, pattern ≤ 256; `GUEST_PROVIDER_LOGOS_MAX` 256; `GUEST_TOOLS_MAX` 16; `GUEST_ACTIONS_MAX` 8; `GUEST_COMMANDS_MAX` 8; `GUEST_BLOCKS_MAX` 4; `GUEST_BLOCK_ARGS_MAX` 8; `GUEST_BLOCK_HEIGHT_MAX` 960; `SERVICE_SCHEDULE_MAX` 8; `QUOTA_PROVIDERS_MAX` 16; `GUEST_SURFACE_DOCK_SIZE_*` 24–480 (default 40); `GUEST_STATUS_SECTION_HEIGHT_*` 24–480 (default 120); `GUEST_STATUS_SECTION_TITLE_MAX` 60.

### 1.2 `contributes` — every key

Type names from `dist/manifest.d.ts` (`OpenChamberContributes`, **CONFIRMED**):

| Key | Type / shape | Notes |
|---|---|---|
| `panel` | `{ id, name, icon, entry?, dock?, size?, mobile?: true }` | `entry` = HTML path in package. Omit → no rail icon. `dock` ∈ `top\|bottom\|left\|right` (service surface only) |
| `background` | `{ entry }` | **CONFIRMED** `API.md`; background HTML run on demand for background actions/commands |
| `attach` | `boolean \| "panel" \| "dialog" \| { mode: "panel"\|"dialog", entry? }` | + menu entry |
| `page` | `true \| { entry, title?, mobile? }` | full-screen page from sidebar Pages section |
| `statusSection` | `true \| { entry?, source?, title?, height?, defaultExpanded?, requiresProject? }` | Work Status section; `height` 24–480, default 120 (**DOCS-ONLY** for `source`/`defaultExpanded`/`requiresProject` details, but keys confirmed in types) |
| `capabilities` | `("prompt"\|"sessions"\|"files"\|"model"\|"shells"\|"microphone")[]`, max 8 | author-declared; §2 |
| `integration` | `{ name, description, token \| oauth \| host, settings? }` | `token`: `{ apiOrigin, account?, scheme? }`; `oauth`: `{ authorizeUrl, tokenUrl, apiOrigin, scopes?, account? }`; `host`: `{ provider: "linear" }`. `settings[]`: `{ id, label, secret? }` (**CONFIRMED** types + docs) |
| `service` | `{ entry, runtime: "host", provides?, keepRunning?, schedule?, surface?, permissions?: { sockets?, exec? } }` | `entry` built `.js`; `runtime` only `"host"` (**CONFIRMED** GUEST_SERVICES). `provides` ∈ `browser`, `source-control`, `notifications`, `tracker`, `quota`, `opencode` |
| `filesystem` | `string[]` (1–16 globs, each starts with `/` or `~/`) | `*` one segment, `**` any depth; no `..` (**CONFIRMED** API.md) |
| `origins` | `string[]` (≤ 8 https origins) | page `fetch`/images/fonts/media only; never scripts (**CONFIRMED** docs) |
| `actions` | `{ id, label(1–40), icon?, where: "message"\|"session"\|"selection"\|"file"\|"diff", mode?: "open"\|"background", roles?, payload?: ["messages"], display?: "label"\|"icon"\|"both" }[]` (≤ 8) | **CONFIRMED** types + API.md |
| `commands` | `{ name: /^[a-z][a-z0-9-]{0,23}$/, description?(≤ 80) }[]` (≤ 8) | `/name args` → `onResolve` |
| `tools` | `{ match, name?, icon?, title?, subtitle?, output?, language?, columns?, card? }[]` (≤ 16) | chat rendering only, no code runs (**CONFIRMED**) |
| `providerLogos` | `Record<providerId, "x.svg"\|"x.png">` (≤ 256) | up to 1 MiB each |
| `fileEditors` | `{ id, title(≤60), match: string[](1–16), entry, content?: "text"\|"binary" }[]` (≤ 8) | host owns read/write; §4.4 |
| `sourceControl` | Git-host contribution (strict object) | required iff `service.provides` includes `source-control` |
| `notifications` | `{ label, instances, token }` | required iff `provides: ["notifications"]` |
| `tracker` | `{ wire: 1, label, instances, auth, capabilities, stateFilters, identifier, urls }` | required iff `provides: ["tracker"]`; not with `sourceControl` |
| `quota` | `{ providers: string[] }` (≤ 16 OpenCode provider ids) | required iff `provides: ["quota"]` |
| `sessionEvents` | `{ events: (1–8 distinct of turn-started, session-created, session-archived, session-deleted, turn-finished, turn-failed, permission-asked, question-asked)[], content?: true }` | needs `service` (`invalid-session-events`) |
| `sessionControl` | `{ content?: true, answers?: true }` | **DOCS-ONLY** shape (keys named in docs: `sessionControl: { content: true }`, `sessionControl: { answers: true }`); needs `service` |
| `waits` | `{ id, title(1–40), description(1–200), params(≤ 8 flat args), interval?(10000–3600000, default 30000) }[]` | needs `service`; `wake` capability |
| `instructions` | `true` | needs `service`; text supplied by `setInstructions` (§6) |
| `marks` | `true` | needs `service`; sidebar icons via `setMark` |
| `providerAccounts` | `true` | needs `service`; list/activate accounts |
| `mentions` | `{ label }` | `@`-menu section; service answers `/mentions/search`, `/mentions/resolve` |
| `blocks` | `{ name, description, args: string[], entry, height?, answers? }[]` (≤ 4) | agent-written components in chat (**CONFIRMED**) |
| `links` | `{ action: "open"\|"attach", identifier?: { keys: string[](≤ 8 upper-case) }, urls?: { origin, identifier: "key-number"\|"number"\|"short-code", item: string[](≤ 8) } }` | claims `DEMO-12`-style text in agent/user messages |
| `skills` | `string` — package folder | **CONFIRMED** from `DOCUMENTATION.md`: "a package folder of `<name>/SKILL.md` skills"; listed in managed OpenCode config. Adds `skills` capability |
| `opencodePlugin` | `string` — package folder | §6 |

Not in the 2.9.0 types but on the website: none found. Keys named on the website but **absent** from the 2.9.0 types: none.

### 1.3 Parse-time facts relevant here

- Unknown `contributes` keys are dropped. Wrong shape → `invalid-<area>` code (e.g. `invalid-skills`, `invalid-opencode-plugin`, `invalid-file-editors`, `invalid-blocks`, `invalid-links`).
- A `.html` entry must be a classic IIFE: `openchamber-guest-check` refuses `<script src="x.ts">` and refuses a `src` that is not built (**CONFIRMED** `scripts/check-guest.ts`). Install-time check also reads built scripts (**CONFIRMED** `DOCUMENTATION.md`).

---

## 2. Capabilities and approval

### 2.1 Exact names (**CONFIRMED**, `dist/capabilities.js`)

All 22 `GUEST_CAPABILITIES`:
`prompt, sessions, files, model, shells, microphone, conversation, service, network, filesystem, origins, transcript, sessionControl, sessionAnswers, instructions, skills, opencodePlugin, opencode, links, wake, marks, providerAccounts`

Author-declarable (`DECLARED_GUEST_CAPABILITIES`, **CONFIRMED**): `prompt, sessions, files, model, shells, microphone`.

Added automatically by declared contributions (**CONFIRMED** `requestedGuestCapabilities` signature + docs):
- `network` ← `integration`
- `service` ← `service`
- `filesystem` ← `filesystem`
- `origins` ← `origins`
- `conversation` ← action with `payload: ["messages"]`
- `transcript` ← `sessionEvents.content` or `sessionControl.content`
- `sessionControl` ← `sessionControl`
- `sessionAnswers` ← `sessionControl.answers`
- `instructions` ← `instructions`
- `skills` ← `skills`
- `opencodePlugin` ← `opencodePlugin`
- `links` ← `links`
- `wake` ← `waits`
- `marks` ← `marks`
- `providerAccounts` ← `providerAccounts`
- `opencode` ← `service.provides` includes `opencode` (implicit, not declared)

### 2.2 Rules (**CONFIRMED** docs)

- Reading the current project/session needs no capability.
- A call needing an unapproved capability fails `NOT_GRANTED`. `serviceRequest` without grant → `NO_SERVICE`.
- Approval is once at install; a newer version adding capabilities re-prompts.
- Scope is per contribution: a `sessionEvents` version that adds an event type shows "Needs approval" (**CONFIRMED** GUEST_SERVICES).

### 2.3 Capabilities needed for D2 requirements

| Need | Capability |
|---|---|
| Read/write relative project files (`.d2`, sidecar `.d2.annotations.json`) via `readFile`/`writeFile` | `files` |
| `filesystem` globs outside project | `filesystem` (declared) |
| Agent-side plugin tools | `opencodePlugin` (declared) |
| `prompt({ send: true })` / `startSession` with `text` | `prompt` (sessions needed for `startSession`) |

---

## 3. Host API (page side)

```js
import { connectHost, HostRequestError } from "@openchamber/sdk";
const host = connectHost();   // throws/rejects HOST_UNAVAILABLE outside OpenChamber
```

**Type source:** `dist/host.d.ts` `HostClient` (**CONFIRMED**). Permission column: docs statement; "—" = not stated in any source read (**UNCONFIRMED** whether gated).

### 3.1 Methods (exact names from `HostClient`)

| Method | Signature (from `host.d.ts` / contract) | Returns | Permission |
|---|---|---|---|
| `onReady` | `(listener: (ctx: HostReadyContext) => void) => () => void` | unsubscribe | — |
| `onDirectory` | `(listener: (directory: string\|null) => void)` | unsub | — |
| `onSession` | `(listener: (session: SessionSnapshot\|null) => void)` | unsub | — |
| `onSessionLifecycle` | `(listener: (e: SessionLifecycleEvent) => void)` | unsub | — (`phase`: `started`/`completed`/`failure`, DOCS-ONLY names) |
| `onConnection` | `(listener: (c: GuestConnection) => void)` | unsub | — |
| `onSettings` | `(listener: (s: GuestSettings) => void)` | unsub | — |
| `onItem` | `(listener: (item: GuestItem\|null) => void)` | unsub | — |
| `onBlock` | `(listener: (b: GuestBlockCall) => void)` | unsub | — (`contributes.blocks`; gate not stated) |
| `answerBlock` | `(text: string) => Promise<void>` | — | — (same) |
| `onServiceEvent` | `(listener: ({ topic, data }) => void)` | unsub | — (events from `service.emit`; gate not stated) |
| `onStatusControl` | `(listener: (e: GuestStatusControlEvent) => void)` | unsub | — (**UNCONFIRMED** purpose; types only) |
| `setStatusControls` | `(controls: GuestStatusControl[]) => Promise<void>` | — | — (**UNCONFIRMED** semantics) |
| `onPopoverClosed` | `(listener: (e: GuestPopoverClosedEvent) => void)` | unsub | — |
| `openPopover` | `(request: GuestPopoverRequest) => Promise<void>` | — | — |
| `closePopover` | `(id: string, reason?: "closed"\|"escape") => Promise<void>` | — | — |
| `setPopoverAnchorActive` | `(id: string, active: boolean) => Promise<void>` | — | — |
| `onResolve` | `(handler: (req: ResolveRequest) => AttachIssueRequest\|null \| Promise<...>) => () => void` | unsub | — (for `contributes.commands`; DOCS: returns attach item or `null`) |
| `onAction` | `(handler: (item: GuestActionItem) => void \| Promise<void>) => () => void` | unsub | — (for `contributes.actions` with `mode: "background"`) |
| `toast` | `({ kind: "info"\|"success"\|"error", message }) => Promise<void>` | — | — |
| `openUrl` | `(url: string) => Promise<void>` | — | — |
| `writeClipboard` | `(text: string) => Promise<void>` (1–32000 chars) | — | — |
| `compose` | `({ text, mode?: "append"\|"replace" }) => Promise<void>` (1–16000 chars after trim) | — | — |
| `attach` | `(req: AttachIssueRequest) => Promise<void>` | — | — (one chip at a time) |
| `startSession` | `(req: StartSessionRequest) => Promise<StartSessionResult>` | `{ sessionId, directory, sent, linked, worktree? , failure? }` | `sessions` (+`prompt` if `text`) |
| `prompt` | `({ text, send? }) => Promise<PromptResult>` | `{ sent }` | writes without `send`: —; `send: true` needs `prompt` |
| `sessionLink` | `(req: SessionLinkRequest) => Promise<void>` (`AttachIssueRequest & { sessionId? }`) | — | — (gated by `features.sessionLinks`) |
| `sessionUnlink` | `({ url, sessionId? }) => Promise<void>` | — | — |
| `close` | `() => Promise<void>` | — | attach window only |
| `oauthStart` / `oauthDisconnect` | `() => Promise<void>` | — | integration `oauth`/Linear |
| `request` | `({ method, path, query?, body? }) => Promise<{ status, body }>` | `body` is text | `network` (integration `apiOrigin` only); 20 s → `HOST_TIMEOUT` |
| `serviceRequest` | `({ method, path, query?, body? }) => Promise<{ status, body }>` | | `service` |
| `serviceStatus` | `() => Promise<ServiceStatusResult>` | `stopped\|starting\|ready\|failed` | `service` |
| `readFile` | `(path) => Promise<{ content }>` | | `files` (relative) / `filesystem` (`/`, `~/`) |
| `writeFile` | `(path, content) => Promise<{ written: true }>` | atomic, creates parents | same |
| `listDir` | `(path) => Promise<{ entries: { name, kind: "file"\|"directory"\|"other" }[] }>` | ≤ 2000 entries | same |
| `stat` | `(path) => Promise<{ kind: "file"\|"directory"\|"other"\|"missing", size, mtime }>` | | same |
| `generate` | `({ prompt, system?, maxOutputTokens? }) => Promise<{ text }>` | prompt 1–64,000 chars; system ≤ 8,000; maxOutputTokens 1–4,000; waits ≤ 960 s | `model` |
| `onLateGenerateResult` | `(listener: (r: LateGenerateResult) => void) => () => void` | | `model` |
| `openMicrophone` | `() => Promise<GuestMicrophone>` | | `microphone` |
| `setBadge` | `(count: number\|null) => Promise<void>` (0–999) | | — |
| `setHeight` | `(px: number) => Promise<void>` | status/blocks | — |
| `onFileOpen` | `(listener: (f: FileEditorDocument) => void) => () => void` | `{ path, name, readOnly, encoding: "text", content }` or `{ ..., encoding: "binary", bytes }` | file editors |
| `onFileSnapshot` | `(handler: (purpose: "save"\|"handoff") => Promise<FileEditorSnapshot>\|FileEditorSnapshot) => () => void` | `{ content, version }` / `{ bytes, version }` | file editors. **Package type takes a `purpose` arg** (`FileSnapshotPurpose = 'save' \| 'handoff'`, `dist/file-editor.d.ts`); docs show no arg |
| `onFileSaved` | `(listener: (version: string) => void) => () => void` | | file editors |
| `reportFileChange` | `({ dirty, edited }) => void` | | file editors |
| `requestFileSave` | `() => void` | | file editors |
| `reportFileUnsupported` | `() => void` | | file editors |
| `dispose` | `() => void` | in-flight calls reject `HOST_UNAVAILABLE` | — |
| `openSurface` | `(surfaceId: string, options?: { tab: "notes"\|"todos"\|"plans" } \| { item: GuestItem }) => Promise<void>` | | — (min engine 2.8.3 per docs) |
| `openCommit` | `(sha: string) => Promise<void>` (7–64 hex) | | — |
| `openWalkthrough` | `({ base }) => Promise<void>` | | — |
| `openSession` | `(sessionId: string, options?: { messageId? }) => Promise<void>` | | — |
| `listProjects` | `() => Promise<GuestProjectsSnapshot>` | | `sessions` (**UNCONFIRMED** gate; docs say "uses the existing sessions permission") |
| `listWorktrees` | `(projectId) => Promise<GuestWorktreesSnapshot>` | | `sessions` |
| `listSessions` | `(projectId) => Promise<GuestSessionsSnapshot>` | | `sessions` |
| `onProjects` / `onWorktrees` / `onSessions` | `(…, listener) => Promise<() => void>` | Promise resolves to unsubscribe; max 32 per frame | `sessions` |
| `storage.get` | `(key, options?) => Promise<JsonValue \| undefined>` | | — |
| `storage.set` | `(key, value: JsonValue, options?) => Promise<void>` | | — |
| `storage.delete` | `(key, options?) => Promise<void>` | | — |
| `storage.keys` | `(options?) => Promise<string[]>` | | — |
| `onRunningShells` | `(scope, listener) => Promise<() => void>` | | `shells` |
| `readShellOutput` | `(shellId, { cursor?, tailBytes? }) => Promise<{ output, cursor, skipped }>` | | `shells` |
| `stopShell` | `(shellId) => Promise<…>` | | `shells` |

`connectHost(options?: HostClientOptions)`; `HostRequestError` has `code: HostRequestErrorCode`.

### 3.2 Storage limits (**CONFIRMED** `/sdk/host/`, `API.md`)

- No extra capability.
- Keys 1–128 chars; each JSON value ≤ 64 KiB UTF-8; namespace ≤ 2 MiB or 2,000 keys.
- Atomic writes. Survives reloads/updates/reinstalls; deleted on uninstall.
- **Implication for R4:** one annotation file per diagram key (e.g. `d2:<path>`) stays under 64 KiB; large annotation sets should go to the sidecar file instead.

### 3.3 File limits (**CONFIRMED** host page; byte-vs-char **UNCONFIRMED**)

- Path ≤ 1024 chars; content ≤ **2,000,000 characters** → `FILE_TOO_LARGE`; listing ≤ 2000 entries.
- The `/sdk/` page says "up to 2 MB"; the `/sdk/host/` page says "2,000,000 characters". Unit is **UNCONFIRMED**.
- File editors: up to 20,000,000 characters (**DOCS-ONLY**, `/sdk/` fileEditors section and `API.md`).

### 3.4 Context object `HostReadyContext` (**CONFIRMED** `dist/contract.d.ts`)

```
{ theme: { mode: "light"|"dark", tokens: HostThemeTokens },
  locale: string, directory: string|null, session: SessionSnapshot|null,
  surface: GuestHostSurface, connection: GuestConnection, settings: GuestSettings,
  item: GuestItem|null, block?, popover?, features?, device? }
```
`GuestHostSurface` = `'panel'|'dialog'|'page'|'background'|'status'|'file'|'popover'|'block'`. (Docs list six; the type has eight.)
`device` = `{ formFactor: "phone"|"tablet"|"desktop", pointer: "coarse"|"fine", insets: {top,right,bottom,left}, keyboard: number }`.

### 3.5 Error codes (**CONFIRMED** `HOST_REQUEST_ERROR_CODES`)

`HOST_UNAVAILABLE, HOST_TIMEOUT, HOST_REJECTED, DISCONNECTED, DISABLED, BAD_PATH, NO_INTEGRATION, NO_SERVICE, SERVICE_FAILED, REQUEST_FAILED, RESPONSE_TOO_LARGE, NO_SESSION, SESSION_BUSY, NOT_GRANTED, NO_DIRECTORY, NOT_FOUND, FILE_TOO_LARGE, DENIED, NO_MODEL, MODEL_FAILED, UNSUPPORTED`

Timeout per call: 20 s (`HOST_TIMEOUT`), except `generate` (960 s) and `startSession` (180 s).

### 3.6 No D2-specific host hooks

No method exposes a rendered chat message's fenced code block, a node id, or a diagram. **UNCONFIRMED:** whether a fenced ```d2 block in an agent reply can be intercepted. The only chat hooks are `blocks` (agent writes `Name(args)`), `links` (identifier text), `tools` (rendering of tool calls), `actions` (message menu), `mentions` (`@` menu).

---

## 4. Page contributions for D2

### 4.1 Rail panel, page, attach
- `panel.entry` → rail icon; `page: true` or `{ entry, title }` → full screen from sidebar Pages section (**CONFIRMED**).
- `attach` → + menu; `"dialog"` opens a window (**CONFIRMED**).
- `ctx.surface` tells which mount it is in.

### 4.2 Blocks (agent-written diagrams in chat)
`blocks: [{ name: "D2Diagram", description, args: ["path"], entry: "blocks/d2.html", height?, answers? }]`. Page gets `host.onBlock(({ args, answered }) => …)`, `host.answerBlock(text)`, `host.setHeight(px)` from `ResizeObserver`. Args are model-written: treat as untrusted (**CONFIRMED**). Max 4 components.

### 4.3 Links
`links: { action: "open", identifier: { keys: ["D2"] } }` makes `D2-…` text clickable; `"open"` needs `panel.entry`. Not useful for diagram nodes; **UNCONFIRMED** whether node ids can be claimed. Probably skip.

### 4.4 File editor — the candidate for `.d2` (R5)
```jsonc
"fileEditors": [{ "id": "d2", "title": "D2 Diagram", "match": ["*.d2"], "entry": "editor/index.html", "content": "text" }]
```
**CONFIRMED** (`/sdk/` "An editor for your file type"):
- Host reads/writes the file; the page never touches disk and needs no `files` capability.
- `onFileOpen` gives `{ path, name, readOnly, encoding: "text", content }`.
- `onFileSnapshot` returns `{ content, version }`; `onFileSaved(version)`; `reportFileChange({ dirty, edited })`; `reportFileUnsupported()`.
- Host handles Cmd/Ctrl+S, autosave, unsaved prompt, line endings, external changes.
- Page reloads when file changes on disk, discard, or fullscreen move.
- Caveat: **first enabled extension whose pattern matches wins**; this replaces the text editor for every `.d2` file. The source toggle stays with the host.
- Editor is a separate HTML entry; can be the only entry (no `panel.entry`).
- Limit: 20,000,000 characters (**DOCS-ONLY**).

### 4.5 Work Status section
`statusSection: { entry, title, height }` shows a compact diagram/summary in Work Status (**CONFIRMED**). Only while visible and expanded.

---

## 5. UI kit and theme token flow

### 5.1 Theme tokens (exact, **CONFIRMED** `dist/contract.d.ts` `HostThemeTokens`)

Required: `background, elevated, foreground, muted, subtle, border, hover, selection, focus, primary, mutedSurface, elevatedForeground, active, selectionForeground, primaryForeground, primaryText, successText, warningText, errorText, infoText, success, warning, error, info, font, mono, radius`
Optional: `fontSize`, `syntaxKeyword, syntaxString, syntaxNumber, syntaxFunction, syntaxType, syntaxComment, syntaxVariable, syntaxOperator`

### 5.2 Flow (**CONFIRMED** `dist/ui/theme.js`)
1. `host.onReady(ctx => …)` delivers `ctx.theme = { mode, tokens }` on the first snapshot and on each refresh.
2. `applyHostReady(ctx, document.documentElement)` from `@openchamber/sdk/ui` calls `applyHostTheme`, which:
   - sets `root.style.colorScheme = theme.mode`;
   - sets the CSS variables below;
   - sets `font-family`, `font-size` (default `0.875rem`), `line-height` 1.45, `color`;
   - sets `data-oc-surface` and `data-oc-theme` on the root.
3. Variables (exact names from `TOKEN_VARS`):

| Token | Variables written |
|---|---|
| background | `--oc-bg`, `--surface-background` |
| elevated | `--oc-elevated`, `--surface-elevated` |
| foreground | `--oc-fg`, `--surface-foreground` |
| muted | `--oc-muted`, `--surface-muted-foreground` |
| subtle | `--oc-subtle`, `--surface-subtle` |
| border | `--oc-border`, `--interactive-border` |
| hover | `--oc-hover`, `--interactive-hover` |
| selection | `--oc-selection`, `--interactive-selection` |
| focus | `--oc-focus`, `--interactive-focus-ring` |
| primary | `--oc-primary`, `--primary` |
| mutedSurface | `--oc-muted-surface`, `--surface-muted` |
| elevatedForeground | `--oc-elevated-fg`, `--surface-elevated-foreground` |
| active | `--oc-active`, `--interactive-active` |
| selectionForeground | `--oc-selection-fg`, `--interactive-selection-foreground` |
| primaryForeground | `--oc-primary-fg`, `--primary-foreground` |
| primaryText | `--oc-primary-text`, `--primary-text` |
| successText / warningText / errorText / infoText | `--oc-{x}-text`, `--{x}-text` |
| success / warning / error / info | `--oc-{x}`, `--status-{x}` |
| font / mono / radius | `--oc-font`, `--font-sans` / `--oc-mono`, `--font-mono` / `--oc-radius`, `--radius` |
| syntax* | `--oc-syntax-{k}`, `--syntax-{k}` (k = keyword, string, number, function, type, comment, variable, operator) |

4. Kit controls read these variables. UI kit updates colours/hover/focus on OpenChamber updates without rebuild; sizes stay build-time (**CONFIRMED** `/sdk/ui/`).
5. The page must apply every snapshot; mount controls once (**CONFIRMED** docs).

### 5.3 Implication for D2 (R7)
- Theme-aware UI: style with `var(--oc-bg)`, `var(--oc-fg)`, `var(--oc-border)`, `var(--oc-primary)`, `var(--oc-focus)`, `var(--oc-font)`. Switch D2 render theme on `ctx.theme.mode`. D2 WASM theme choice: **UNCONFIRMED** mapping (not an SDK concern; D2's own theme IDs are outside this doc).
- Focus ring: `--oc-focus`.

### 5.4 UI kit exports (**CONFIRMED** `dist/ui/index`)
`applyHostReady, applyHostTheme, mountButton, mountTextField, mountSearchField, mountSelect, filterSelectOptions, mountCheckbox, mountSwitch, mountTabs, mountBadge, mountList, mountEmpty, mountSpinner, mountBanner, mountSeparator, mountProgress, mountMenu, mountText, splitTextMedia, mountPopoverAnchor, openPopup, moveListSelection, navigationKey`.

---

## 6. OpenCode plugin, skills, instructions

### 6.1 `contributes.opencodePlugin` (folder)
- Value: folder inside package (`isSafeAssetPath`: no `..`, no absolute path, no URL; else `invalid-opencode-plugin`).
- Entry: `index.js` or `server.js` at folder root, **or** folder `package.json` with `name` + `exports` (OpenCode does not read `main`) — **CONFIRMED** `API.md`/`DOCUMENTATION.md`.
- Entry **default-exports `{ id, setup }`** and **imports nothing** (OpenCode loads with bare `import()` from the folder where nothing is installed) — **CONFIRMED** `/sdk/` and `DOCUMENTATION.md`.
- Tool `input` = plain JSON Schema; `execute` answers `{ content }` (no `output` without output schema) — **CONFIRMED** `/sdk/` and `DOCUMENTATION.md`.
- `setup` argument/return shape: **UNCONFIRMED** (examples/opencode-plugin not fetched).
- Needs no `service`. Adds `opencodePlugin` capability. Approval row text (docs): **Add a plugin to OpenCode** — plugin code runs inside OpenCode with the user's full access.
- Delivery: listed in OpenChamber-managed OpenCode config (same file as `skills`). Managed OpenCode loads/unloads within a couple of seconds; disable/remove takes it out. **Not** written into the user's `opencode.json`.
- Fallback when managed file doesn't reach OpenCode: screen offers **Add to global config** (writes a path entry into user's global `opencode.json(c)`; the user owns it afterwards). Remote OpenCode: nothing offered.
- Plugin failures appear in OpenCode's plugin list; extension keeps working.
- Editing a folder install's plugin code is picked up on the next tool call without restart (**DOCUMENTATION.md** note, OpenCode 2.2.5).

**Implication for R3 (`d2_read_annotations`, `d2_annotate`, `d2_highlight`, `d2_propose_edit`):**
- Plugin tools run inside OpenCode with the user's full access. A plugin imports nothing, so it cannot import `@openchamber/sdk`.
- **UNCONFIRMED:** a documented channel from a plugin tool to the extension page (needed for highlight/annotate to reach the open diagram). None found in the SDK. The `opencode` service role is read-only (GUEST_SERVICES: "writes, prompts, configuration … answer 403"), so it cannot push highlights. The only channel visible in the sources is shared state on disk: the plugin writes the sidecar `<file>.d2.annotations.json` and the page re-reads it via `readFile` (or `fileEditors` reload). Decision needed; see §13.

### 6.2 `contributes.skills` (folder)
- Folder of `<name>/SKILL.md` skills (**CONFIRMED** `DOCUMENTATION.md`); invalid → `invalid-skills`; missing folder fails install.
- Listed in OpenCode managed config while extension active; adds `skills` capability.
- Exact SKILL.md front-matter schema: **UNCONFIRMED** (not in sources read; follow OpenCode's own skill format, to be checked against OpenCode docs).

### 6.3 `contributes.instructions` (`true`)
- Needs `service`. Text is set from the service: `host.setInstructions(directory, text)` in `createServiceHost` (**CONFIRMED** GUEST_SERVICES): text ≤ 4096 chars (`SERVICE_INSTRUCTIONS_MAX`), `null` for everywhere, empty text removes. Stored on server; no process needed per turn.
- Not a file. Not a page API.

### 6.4 Chat tools rendering
`tools: [{ match: "d2_*", name, icon, title, subtitle, output, columns, card }]` styles tool calls only; no code (**CONFIRMED**).

---

## 7. Guest services (local process)

Source: GUEST_SERVICES.md (full, **CONFIRMED**). **Not required for D2 unless we need a local process** — page + `files` cover R1–R5. Listed for completeness.

### 7.1 Manifest
```json
"service": { "entry": "service/main.js", "runtime": "host", "provides"?: ["..."], "keepRunning"?: true,
             "schedule"?: [{ "id": "nightly", "cron": "0 3 * * *", "timezone"?: "Europe/Kyiv" }],
             "surface"?: true, "permissions"?: { "sockets"?: [...], "exec"?: ["docker"] } }
```

### 7.2 Page side
`host.serviceRequest({ method, path, query?, body? })`, `host.serviceStatus()` → `stopped|starting|ready|failed`. Errors `NO_SERVICE`, `DISABLED`, `SERVICE_FAILED`, `REQUEST_FAILED`, `RESPONSE_TOO_LARGE`.

### 7.3 Process contract
- Env: `OPENCHAMBER_SERVICE_PORT`, `OPENCHAMBER_SERVICE_TOKEN`, `OPENCHAMBER_SERVICE_DATA_DIR`, `OPENCHAMBER_SERVICE_SOCKETS`, `OPENCHAMBER_HOST_CALLBACK_URL`, `OPENCHAMBER_OPENCODE_URL` (opencode role only). Env is otherwise minimal (PATH, HOME, temp, locale only).
- Listen `127.0.0.1` only. Every request needs `Authorization: Bearer <OPENCHAMBER_SERVICE_TOKEN>`. Ready = `GET /health` 200 within 15 s.
- Built `.js` only; bundle with `--node`.
- Idle stop: 10 min. `keepRunning` keeps it up.

### 7.4 Roles and paths (**CONFIRMED**)
`POST /browser-control`, `/source-control`, `/notifications`, `/tracker`, `/quota`, `/session-events`, `/waits/start`, `/waits/check`, `/surface/frame`, `/surface/input`, `/surface/control`, `/surface/resize`, `/surface/clipboard`, `/schedule`, `/mentions/search`, `/mentions/resolve`, `/health`.

### 7.5 `createServiceHost({ env: process.env })` (**CONFIRMED**)
`sessions.start / send / retry / status / lastReply / stop / answerPermission / answerForm`, `setInstructions(directory, text)`, `setMark(target, mark)`, `providerAccounts.list / activate`, `emit(topic, data?)`, `readSettings()`, `needsConfiguration(message)`.

### 7.6 Hard limits
Prompts 60/hour; status 30/min; events 30/s; marks 200 held, 60/min change. Past limit → 429.

### 7.7 Service surface (`surface: true`)
Host-drawn live picture in the rail panel with user input routed back (browser/simulator use). Not needed for D2.

---

## 8. Packaging and build

### 8.1 Package `@openchamber/sdk` (**CONFIRMED** from tarball `package/package.json`, version **2.9.0**)
- `"type": "module"`, `main: dist/index.js`, `types: dist/index.d.ts`.
- `exports`: `"."` → `dist/index.js`; `"./ui"` → `dist/ui/index.js`; `"./schemas"` → `dist/schemas.js`.
- `bin`: `openchamber-guest-bundle` → `scripts/bundle-guest.ts`; `openchamber-guest-check` → `scripts/check-guest.ts`.
- `dependencies`: `zod ^4.3.6`. `license: MIT`. `publishConfig.access: public`.
- `files`: `dist`, the two scripts, `README.md`, `API.md`, `DOCUMENTATION.md`, `GUEST_SERVICES.md`, `LICENSE`.

### 8.2 Bundler (**CONFIRMED** `scripts/bundle-guest.ts`)
- `bunx openchamber-guest-bundle panel/main.ts panel/main.js` → `format: "iife"`, `target: "browser"`, `minify: true`.
- `bunx openchamber-guest-bundle --node service/main.ts service/main.js` → `format: "esm"`, `target: "node"`, not minified.
- **Needs Bun** (`globalThis.Bun.build`). Non-Bun alternative: any bundler with IIFE output (`esbuild --format=iife --platform=browser`) — **DOCS-ONLY**.
- Output is written with `write: false` and then `writeFile`.

### 8.3 Checker (**CONFIRMED** `scripts/check-guest.ts`)
`bunx openchamber-guest-check [dir]` — reports missing/unbuilt pages, `.ts` script refs. Not run here.

### 8.4 Folder layout (**CONFIRMED** `/sdk/` and `API.md`)
```
package.json          # with openchamber block
panel/index.html      # <script src="main.js"></script>
panel/main.js         # built IIFE
icon.svg              # optional
```
Ship built files; do not ship `node_modules` or TypeScript sources. Commit the lockfile; keep `node_modules/` ignored (**DOCS-ONLY**).

### 8.5 Runtime limits
Sandboxed iframe, origin `null`, no ESM, no network except `origins`/`integration`. `fetch` reaches only package files.

---

## 9. Install from folder

**CONFIRMED** (`/sdk/` "Install it while you work"; `README.md`):
1. Run OpenChamber (web or desktop).
2. Settings → Extensions.
3. Paste the absolute path of the folder and click **Add**.
4. Approval dialog lists capabilities; approve → icon appears on rail.

Other install forms (**DOCS-ONLY**): `.zip` local file, https git repo, https zip; `openchamber://extensions/install?url=<encoded repo URL>` deep link opens the add dialog; `#tag` or `#branch` pins.

Behaviour:
- **Folder install** stores the realpath with `source: "path"`; runs from the folder directly; edit → rebuild → reload. Uninstall drops the row and extension storage, **not** the folder (**CONFIRMED** `DOCUMENTATION.md`).
- **Zip / git install** copies to `{dataDir}/extensions/{id}`; ships built files only; git installs update when `version` is bumped (**CONFIRMED** `DOCUMENTATION.md`/`README.md`).

**UNCONFIRMED:** the exact dialog button label (earlier note said "Allow and enable" — not found in any source read); the input's label ("Folder, ZIP, or URL" — not found; docs say "paste the absolute path"); any CLI install command (none found).

---

## 10. Permissions, network and safety (**CONFIRMED** docs)

- Page scripts/styles/images/fonts/media only from package. `fetch` only package files.
- `origins` opens https origins for `fetch`/images/fonts/styles/media, never scripts. D2 needs **none** (WASM is bundled).
- `integration` calls go through `host.request` with token attached; token never reaches page.
- Enterprise mode: extensions with `origins`, `integration` or `service` install only from listed Git repos.
- Guest services run with the user's full access; `permissions.sockets`/`exec` are advisory (**CONFIRMED**).

---

## 11. Mapping to the D2 product requirements

| Req | SDK feature | Status |
|---|---|---|
| R1 render `.d2` as SVG in page/rail, in-browser, bundled WASM | `panel`, `page`, `statusSection`, `blocks`; page bundles `@terrastruct/d2` WASM in package | Feasible. WASM bundled in package; no `origins` needed. Bundle with IIFE |
| R1 agent D2 code blocks | no hook | **UNCONFIRMED**; use `blocks` (`D2Diagram(path)`) instead |
| R2 click node → ask / annotate | page DOM; `attach`/`compose`/`prompt` for asking | Feasible. `compose` (no send) or `prompt({ text, send: true })` (needs `prompt`) |
| R3 agent tools | `opencodePlugin` (plugin tools) + `skills` + `instructions` (service) | Feasible for tools. **Channel from plugin tool to page UNCONFIRMED** (§6.1) |
| R3 propose-edit diff accepted/rejected | page UI + `writeFile` or `fileEditors` save | Feasible |
| R4 persist annotations | `host.storage` (≤ 64 KiB per value, 2 MiB/2000 keys) and sidecar via `writeFile` | Feasible; sidecar needs `files` |
| R5 source beside render, accepted edits written | `fileEditors` (`*.d2`) gives save/autosave/dirty handling; or `files` + `writeFile` | Feasible both ways (§4.4) |
| R5 live re-render | `onFileOpen`/`onFileSnapshot`, or `readFile` polling | Feasible |
| R6 offline, no telemetry | no `origins`, no `integration`, no `service` | Feasible by construction |
| R6 IO only in project + approved paths | `files` relative; `filesystem` globs only if needed | Feasible |
| R7 theme, keyboard, pan/zoom, export | `theme.tokens` → `--oc-*`; export via page DOM/canvas | Feasible; export triggers `writeFile`/download path **UNCONFIRMED** (no download API in host list; `writeFile` into project is known) |

---

## 12. Discrepancies and corrections versus the previous `sdk.md`

Previous file (dated 2026-12-05) was prose-only and marked several items UNCONFIRMED that are now confirmed. Changes:

- **Confirmed now:** full `contributes` key set and types (§1.2); all 22 capability names and auto-add rules (§2.1); `statusSection`, `actions`, `commands`, `providerLogos`, `mentions`, `marks`, `providerAccounts`, `origins`, `quota`, `tracker`, `notifications`, `sessionEvents`, `integration`, `waits`, `sourceControl`, `links`, `blocks` shapes (§1.2); full `HostClient` method list (§3.1); theme token key list and CSS variable map (§5.1–5.2); `skills` folder layout and `instructions` via `setInstructions` (§6); `serviceRequest` needs the `service` capability only (no `integration` requirement in GUEST_SERVICES) (§7.2).
- **Corrected:** previous §1 said `id`/`name`/`icon` are required in `openchamber`; they are required as identity but may be at top level or in `contributes.panel` (`liftIdentity`) (§1.1). Previous §3.3 listed `onSessions` etc. without signatures — now given.
- **Corrected:** previous §3.1 `serviceRequest` "integration also needed?" — answered: not stated as required.
- **Corrected:** previous §3.6 error list — the full set is `HOST_REQUEST_ERROR_CODES` (21 codes, §3.5), which includes `REQUEST_FAILED`, `RESPONSE_TOO_LARGE` and `DISABLED`.
- **Removed:** previous install-dialog label "Allow and enable" and input label "Folder, ZIP, or URL" — not found in any fetched source (§9).
- **Removed:** previous claim "Official example extension: openchamber/openchamber-extension-docker" as packaging guidance — keep only as a catalog reference (it appears on the extensions page as "openchamber Official").
- **Added:** version gap (npm 2.9.0 vs docs 2.8.x; docs' `^1.24.0` stale) (§0).
- **Added:** `GuestHostSurface` has `background` and `popover` in addition to the six in the docs (§3.4).
- **Added:** `FileSnapshotPurpose` `'save' | 'handoff'` argument in `onFileSnapshot` (§3.1).
- **Added:** `opencode`, `wake`, `sessionAnswers` capabilities (§2.1).

---

## 13. Open questions (UNCONFIRMED, need a check before implementation)

1. `opencodePlugin`: exact `setup` signature and tool-registration API (read `examples/opencode-plugin` on GitHub or install OpenCode and inspect).
2. Channel from OpenCode plugin tools to an open extension page (for highlight/annotate). None in the SDK. Candidate: sidecar file polled by the page, or `sessions`/`prompt` roles — decide in design.
3. `contributes.skills` `SKILL.md` front-matter schema (follow OpenCode's skill format; verify).
4. Byte vs character semantics for the 2 MB `readFile`/`writeFile` limit.
5. Whether `fileEditors` for `*.d2` should replace the text editor for all users or be opt-in (the first matching enabled extension wins; no per-user switch documented).
6. Whether `sessionControl` shape beyond `{ content, answers }` exists (`SessionControlContribution` not read).
7. Export path for SVG/PNG downloads: no download API in `HostClient`. Options: `writeFile` into project, `openUrl` with a `data:` URL (not verified), or clipboard (`writeClipboard`, text only). Needs a decision.
8. Build: nothing built here (no Bun). The IIFE and `openchamber-guest-check` paths are verified by reading the scripts only.

---

## Appendix A — Commands run and real output (trimmed)

```
$ curl -sS https://registry.npmjs.org/@openchamber%2fsdk > meta.json        # via .scratch/sdk-pack
latest 2.9.0
desc Contract for OpenChamber guests: manifest parse and iframe host bridge.
deps {'zod': '^4.3.6'}
bin {'openchamber-guest-bundle': 'scripts/bundle-guest.ts', 'openchamber-guest-check': 'scripts/check-guest.ts'}
engines None
tarball https://registry.npmjs.org/@openchamber/sdk/-/sdk-2.9.0.tgz
exports ['.', './ui', './schemas']

$ tar -xzf pkg.tgz -C tarball     # unpacked to .scratch/sdk-pack/tarball/package (gitignored via .scratch/)

$ command -v node bun       # empty
$ npm view ...              # sh: npm: command not found
```

Extraction is gitignored (`.gitignore` line `.scratch/`). Nothing was written outside `<repo>`.
