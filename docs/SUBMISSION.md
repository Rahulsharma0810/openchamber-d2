# Submission email: DRAFT, NOT SENT

Status: draft only. Nothing has been sent. Review, fill the placeholders, then send it yourself.

Before sending: repository URL is https://github.com/Rahulsharma0810/openchamber-d2 and support
contact is https://github.com/Rahulsharma0810/openchamber-d2/issues; still to decide before
sending is the service-fallback dependency question in `docs/LISTING.md`.

---

**To:** OpenChamber team (use the address or form the OpenChamber site gives for extension listings)
**From:** [your name and reply address]
**Subject:** Listing request: D2 Diagrams (openchamber-d2) 0.1.0

Hello,

I would like to list **D2 Diagrams** (extension id `openchamber-d2`, version 0.1.0) in the OpenChamber extension catalogue, under *Preview & files*.

**What it does.** It renders D2 diagrams from the project as interactive SVG in a panel, a page and an inline chat block. Users can click a node, container or edge to ask the agent about it or to annotate it (note, status tag, colour, comment thread). The agent can read the annotations, highlight elements and propose D2 edits that the user accepts or rejects. Agent tools: `d2_read_annotations`, `d2_annotate`, `d2_highlight`, `d2_propose_edit`; annotations live in host storage and in a `<file>.d2.annotations.json` sidecar (`format: "openchamber-d2.annotations"`, version 1).

**Rendering.** Primary tier `wasm-blob`: `@terrastruct/d2` 0.3.0 WASM bundled into the page (no fetched `.wasm`, no network); in your guest frame's opaque origin the package's own bundled worker source runs on the main thread instead of a `blob:` worker — this is verified in the screenshots (header: `engine: wasm-blob`). Fallback tier `service`: the contributed local service renders with the **same engine's Node build** via `POST /render` — there is **no `d2` CLI**, no `exec`/`sockets` permission and no subprocess. One caveat to flag upfront: the service loads `@terrastruct/d2` at run time from `node_modules` next to the extension (it is not bundled into `service/main.js`, because that Node build reads its `worker.js`/`d2.wasm` from its own directory), so the fallback tier needs dependencies installed in a folder install; a copied Git/ZIP install relies on the in-page tier and the service otherwise answers `D2_NOT_FOUND` with instructions. Happy to discuss if the catalogue install should run a dependency install.

**Repository.** https://github.com/Rahulsharma0810/openchamber-d2. It is MIT licensed, and the built output is committed, so the folder runs without a build step. It declares `openchamber.engines.openchamber` `>=2.9.0` and `apiVersion` 1.

**Permissions.** `files` (project-relative `.d2` files and their sidecar only), `prompt` (optional, for sending a prompt), a localhost-only service with no `exec` and no `sockets`, an OpenCode plugin, a skill and agent instructions. It does not request `network`, `integration`, `filesystem` or `origins`.

**Privacy.** No network requests at run time and no telemetry. The D2 engine (WebAssembly, MPL-2.0 for D2 itself) is bundled. Third-party notices are in `THIRD-PARTY-NOTICES.md`.

**Verification.** Run 2026-12-07 with Bun 1.3.10 (`node`/`npm` are not on `PATH` in the build environment; the equivalent npm commands are in the README):

```text
$ ~/.bun/bin/bun node_modules/typescript/bin/tsc --noEmit
(no output; exit 0)

$ ~/.bun/bin/bun scripts/build.mjs
build OK

$ ~/.bun/bin/bun node_modules/vitest/vitest.mjs run .
 Test Files  36 passed (36)
      Tests  390 passed (390)

$ ~/.bun/bin/bun scripts/check-manifest.mjs   -> manifest OK
$ ~/.bun/bin/bun scripts/check-no-network.mjs -> offline OK (102 files scanned)
$ ~/.bun/bin/bun scripts/check-plugin.mjs     -> plugin OK
```

Also verified in an installed OpenChamber: the screenshots below were captured there (examples-only project, `engine: wasm-blob`), and the invalid-diagram capture shows the `d2_*` tools being exercised successfully in chat.

**Built with.** AI agents on OpenCode free models with Claude Haiku/Sonnet as fallback.

**Screenshots.** In the repository under `docs/screenshots/` (also embedded in the README): `architecture-light.png`, `architecture-dark.png`, `ask-popover.png`, `annotations.png`, `proposed-edit.png`, `invalid-error.png` and `large.png`.

**Known limitations.** In the opaque-origin guest frame the in-page engine runs on the main thread, so rendering a very large diagram can briefly block the panel; if WASM cannot start at all, the extension falls back to the service tier described above. Agent D2 code blocks are not intercepted; agents use the `D2Diagram` block. Support contact: https://github.com/Rahulsharma0810/openchamber-d2/issues.

Please tell me what else you need, such as a form, a README change or a different category.

Thank you,
[your name]
