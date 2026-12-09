# Catalogue listing: D2 Diagrams

## Description (1-2 sentences, where it shows up)

D2 Diagrams adds a rail panel, a page and an inline chat block that render D2 diagrams from the open project as interactive, annotatable SVG. The agent can read those annotations, highlight elements and propose D2 edits that you accept or reject.

## Submission fields

The research notes (`docs/research/extensions.md`) record the listing cards (name, category tag, one-line blurb, and the repository the card links to), but they do not list the form fields for a submission. Fill these in and check them against the form the OpenChamber team gives you.

| Field | Value |
|---|---|
| Name | D2 Diagrams |
| Extension id | `openchamber-d2` |
| Version | 0.1.2 |
| Category tag | Preview & files (the tag the Canvas and Visual Markdown cards use) |
| One-line blurb | Interactive, annotatable D2 diagrams for OpenChamber. Offline, no telemetry. |
| Description | The 1-2 sentences above |
| Repository URL | https://github.com/Rahulsharma0810/openchamber-d2 (public; contains the built output) |
| Install from folder or Git | Git URL, or folder path during development (Settings → Extensions → Add extension → paste the absolute folder path → Add → approve permissions; folder installs run from the folder itself) |
| License | MIT (`LICENSE`, copyright 2026 Rahul Sharma) |
| Icon | `icon.svg` |
| Minimum OpenChamber | 2.9.0 (`openchamber.engines.openchamber`) |
| Minimum API version | 1 (`openchamber.apiVersion`) |
| Permissions requested | `files`, `prompt`, local service (no `exec`, no `sockets`), OpenCode plugin, skills, instructions; blocks and tools (automatic) |
| Not requested | `network`, `integration`, `filesystem`, `origins`, `sessions`, `shells`, `model` |
| Screenshots | `docs/screenshots/architecture-light.png`, `architecture-dark.png`, `ask-popover.png`, `annotations.png`, `proposed-edit.png`, `invalid-error.png`, `large.png`. Captured in an installed OpenChamber from an examples-only project; header reads `engine: wasm-blob`. |
| Privacy | No network requests at run time, no telemetry, no analytics. The D2 renderer (`@terrastruct/d2` 0.3.0, WASM) is bundled into the page builds. The fallback local service renders with the same engine's Node build — no `d2` CLI, no subprocess, no outbound calls — loading `@terrastruct/d2` from `node_modules` next to the extension when present (see the open item below). |
| Rendering tiers | `wasm-blob` in-page WASM first (in OpenChamber's opaque-origin guest frame, the package's bundled worker source runs on the main thread), then the contributed `service` tier (`POST /render` via the host proxy). Optional `wasm-worker` (`ui/d2-worker.js`) only via `scripts/build.mjs --with-worker`; not shipped by default. |
| Agent tools | `d2_read_annotations`, `d2_annotate` (`add`/`reply`/`set`, no delete), `d2_highlight` (1–20 targets, TTL, `clear`), `d2_propose_edit` (unified diff or `newContent`, user accepts/rejects; never writes the `.d2` file). Plus the `D2Diagram` chat block, the `d2-annotations` skill and service-applied agent instructions. |
| Sidecar format | `<file>.d2.annotations.json` next to the diagram: `format: "openchamber-d2.annotations"`, `version: 1`, `file`, `diagramId` (`file:<path>`), `sourceHash`, `writeSeq`, `updatedAt`/`updatedBy`, and `annotations` / `highlights` / `proposals` arrays. Writes are read-merge-write-verify; a newer `version` is read-only. |
| Maintainer | Rahul Sharma |
| Support | https://github.com/Rahulsharma0810/openchamber-d2/issues (GitHub issues) |
| Build output committed | Yes: `ui/*.html`, `ui/main.js`, `ui/block.js`, `ui/main.css`, `service/main.js`, `plugin/index.js`, `skills/**`, `icon.svg` |
| Build / test | npm (Node ≥22): `npm install`, `npm run build`, `npm run typecheck`, `npm test`, `npm run check`. Bun (no `node`/`npm` on `PATH`): `~/.bun/bin/bun scripts/build.mjs`, `~/.bun/bin/bun node_modules/typescript/bin/tsc --noEmit`, `~/.bun/bin/bun node_modules/vitest/vitest.mjs run .`, and the three `scripts/check-*.mjs` individually. Verified 2026-12-07 with Bun 1.3.10: typecheck clean, `build OK`, 390 tests passed (36 files), `manifest OK`, `offline OK (102 files scanned)`, `plugin OK`. |
| Built with | AI agents on OpenCode free models with Claude Haiku/Sonnet as fallback |

## Open items before submission

- Repository URL set in `package.json` (`repository.url`, plus `homepage`/`bugs`), in `README.md` and in this file: https://github.com/Rahulsharma0810/openchamber-d2. Support contact: https://github.com/Rahulsharma0810/openchamber-d2/issues.
- Decide how a catalogue/Git install should provide `node_modules/@terrastruct/d2` for the
  service fallback tier: the engine is intentionally not bundled into `service/main.js` (its
  Node build needs its own `worker.js`/`d2.wasm` on disk, and the shipped tree must not contain
  `.wasm` files), so a copied install without `node_modules` relies on the in-page tier and the
  service answers `D2_NOT_FOUND` with instructions if ever reached. Accept that, or confirm the
  listing install runs a dependency install.
- Screenshots have been re-captured from a project containing only the example files
  (`examples/*.d2`); the earlier `.scratch/` captures are superseded. Re-check them once at
  submission size if the catalogue form requires specific dimensions.
