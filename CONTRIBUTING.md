# Contributing

Thanks for helping improve D2 Diagrams for OpenChamber.

## Setup

- Requirements: **Bun** or **Node `>=22`**. This project is TypeScript ESM.
- `git clone https://github.com/Rahulsharma0810/openchamber-d2`
- `npm install` (or `~/.bun/bin/bun install`)

## Build, test, check

```sh
# npm (Node >= 22)
npm run build && npm test && npm run check && npm run typecheck

# Bun (direct entrypoints; package scripts shell out to node/npm)
~/.bun/bin/bun scripts/build.mjs
~/.bun/bin/bun node_modules/vitest/vitest.mjs run .
~/.bun/bin/bun scripts/check-manifest.mjs
~/.bun/bin/bun scripts/check-no-network.mjs
~/.bun/bin/bun scripts/check-plugin.mjs
~/.bun/bin/bun node_modules/typescript/bin/tsc --noEmit
```

Everything must pass before a PR. `npm run check` / `check-*` are offline; no network at run time, no secrets. E2E boot: `npm run test:e2e`.

## Ground rules

- **Stay offline.** No runtime network APIs or external URLs in shipped code; no `origins`/`integration`; no fetching `.wasm`; `check-no-network` must stay green. No `d2` CLI, no subprocesses in the service; no `exec`/`sockets`.
- **Don't break the shipped tree.** Committed build output must stay consistent with source: run `npm run build` and commit `ui/*`, `ui/chunks/*`, `ui/main.css`, `service/main.js`, `plugin/index.js`; never commit `node_modules/`, `.scratch/`, `.wasm`. `ui/main.css` is generated; edit `src/ui/app.css` + `src/interaction/interaction.css`. Plugin output stays import-free. Manifest checks must stay green.
- **Tests.** Add/update tests for changes; don't weaken checks; don't commit scratch. Vitest + happy-dom.
- **Security invariants.** SVG sanitising stays strict; project-relative path limits stay; sidecar rules (read-merge-write-verify, unknown fields kept, `version>1` read-only, 1 MiB, never write `.d2`, user-only delete) stay; untrusted-label fencing stays; service stays loopback + bearer + no CORS + no subprocesses + idle-stopped. See `docs/DESIGN.md`, `docs/ANNOTATION_CONVENTION.md`.
- **Docs.** Update README/DESIGN/ANNOTATION_CONVENTION/CHANGELOG when behaviour changes; be honest about what is verified vs. unconfirmed.
- **No secrets.** Never commit tokens, keys, or real user data; don't put secrets in annotations.

## Pull requests

Keep changes focused; describe what + why; show the check output; note anything not verified. No PRs to OpenChamber itself are needed to list this extension (see `docs/PUBLISHING.md`); bug fixes/docs for OpenChamber go upstream separately.

## Reporting bugs

Use `.github/ISSUE_TEMPLATE/bug_report.md` with exact reproduction, versions, and real output. Security issues: please report privately via GitHub security advisories rather than a public issue.

## Code style

Match `.editorconfig`; small typed functions; no `innerHTML`; plain text + `textContent`; neutralise untrusted text. Commits follow Conventional Commits where practical.

## License

MIT. Contributions are licensed under MIT.
