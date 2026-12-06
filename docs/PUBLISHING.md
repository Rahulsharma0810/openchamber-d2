# Publishing / listing "D2 Diagrams" on OpenChamber

Scope: how a third-party extension gets **listed** in the OpenChamber extension directory, and what a user needs to **install it from a GitHub repo**. Read-only research; sources fetched 2026-12-07. Nothing was submitted, published, or pushed.

## Sources

| Source | What it gave |
|---|---|
| https://openchamber.dev/extensions/ | The directory page and its **Send your extension** link (Cloudflare-obfuscated `mailto:`). |
| https://openchamber.dev/extensions/build/ | "What an extension can add" map; points to the SDK docs. No submission channel here. |
| https://docs.openchamber.dev/sdk/ (Build an extension) | Build/install-while-working, manifest fields, "OpenChamber never compiles your code", git URL + `#tag`/`#branch`, deep link. |
| https://docs.openchamber.dev/extensions/ (Use extensions) | User-facing install, SSH/HTTPS Git forms, private repos, update rules. |
| https://docs.openchamber.dev/install/ | No publishing information; listed for completeness. |
| `docs/research/extensions.md` | Canvas / Visual Markdown / Task Hub: what each repo actually commits (built output or not), README install instructions. |

No separate "publish" page exists in `docs.openchamber.dev`: the Extensions nav has only Use / Build / Host API / UI kit / Example. Submission is by email, not a form.

## 1. Exact submission channel and fields

The **Send your extension** link on https://openchamber.dev/extensions/ is a Cloudflare email-protection link (`/cdn-cgi/l/email-protection#e98f…`). Decoding its hex payload (first byte is the XOR key) yields:

```
mailto:feedback@openchamber.dev
  ?subject=OpenChamber extension for the directory
  &body=Extension name:
         Repository URL:
         Category (Monitoring / Workflow / DevOps / Usage / Preview & files /
                   Agent setup / Memory / Providers / Themes / Games):
         What it does:
```

- **Channel:** email to `feedback@openchamber.dev`.
- **Subject (prefilled, keep it):** `OpenChamber extension for the directory`.
- **Required fields (prefilled body, fill all four):**
  1. `Extension name:`
  2. `Repository URL:`
  3. `Category (Monitoring / Workflow / DevOps / Usage / Preview & files / Agent setup / Memory / Providers / Themes / Games):`
  4. `What it does:`
- **Category** must be one of the ten listed values — the same ten filters on the directory page. For D2: **Preview & files** (Canvas, Visual Markdown, Markmap and Artifact Gallery are filed there).
- **No web form, no GitHub issue, no PR to any OpenChamber repo.** Do not open an issue or PR to get listed. A PR to `openchamber/openchamber` is only the route for a bug report or a docs edit ("Found a bug? Open an issue", "Edit page" links), not for directory submission.
- The listing itself lives in authors' own repositories: each directory card links straight to the author's GitHub URL. There is no central manifest to add.

Suggested D2 body (fill before sending):

```
Extension name: D2 Diagrams
Repository URL: <public GitHub URL of openchamber-d2>
Category (…): Preview & files
What it does: Renders .d2 diagrams as interactive, annotatable SVG in a rail
panel and full-screen page, offline; agents can annotate and propose edits
through four d2_* tools.
```

## 2. Install-from-GitHub requirements (observed in the docs)

User path: **Settings → Extensions → Folder, ZIP, or URL → paste → Add**, then approve the permission dialog ("Allow and enable").

- **Accepted inputs:** absolute folder path, `.zip` path, https link to a git repository or zip, or SSH Git address (`git@github.com:owner/extension.git`, `ssh://git@github.com/owner/extension.git`). A folder install runs from the folder itself; a zip/URL is **copied into OpenChamber's own data folder** and run from that copy.
- **Release / tag: not required.** No GitHub Release, no published npm package, no built dist archive. The repository is cloned as-is. A Git URL works directly.
- **Branch/tag: optional.** Add `#tag` or `#branch` to the URL to pin what the extension follows, e.g. `#v1.2.0` or `#stable`. Without a fragment it follows the default branch. The fragment is kept for update checks.
- **Updates:** opening Settings → Extensions checks git installs at most once per hour ("Check for updates" forces it). An update is offered when `version` in `package.json` is raised and pushed. Folder and zip installs never auto-update. Enterprise mode only allows configured repositories.
- **Desktop deep link:** `openchamber://extensions/install?url=<encoded repository URL>` opens the desktop app with that repo in the Add dialog.
- **package.json fields that matter for install:**
  - `version` — required, semver; drives the update check and shows on the card.
  - `openchamber.apiVersion` — must be `1`; anything else is refused.
  - `openchamber.engines.openchamber` — optional, oldest supported host (`>=X.Y.Z` or `X.Y.Z`); checked before the rest of the manifest, so an old host gets a clear "needs newer version" message.
  - `openchamber.id` — kebab-case, unique among installed extensions. `name` and `icon` label the card (`icon` = Remixicon name or a package `.svg`).
  - `openchamber.contributes.*` — `panel`, `page`, `blocks`, `service`, `opencodePlugin`, `skills`, `instructions`, `tools`, etc. Unknown fields are ignored (but an unknown field does not hide an update).
  - Manifest asset paths are package-relative (no `..`, absolute path, or URL).
  - A top-level `repository` field is **not** an install requirement — install is a pasted URL — but it should be filled in for the submission email and for users. D2 sets `repository`/`homepage`/`bugs` to `https://github.com/Rahulsharma0810/openchamber-d2` (`package.json`).
- **Private repos:** HTTPS uses Git's HTTPS credentials; SSH uses a chosen global/saved Git identity (key must exist on the server). A saved identity signed in as Account can serve private HTTPS repos without a server-side key.
- **Permissions:** the install dialog lists every capability derived from `contributes` (`files`, `prompt`, `service`, `opencodePlugin`, `skills`, `instructions`, …). For D2 expect "Read and write project files", "Send messages in your sessions", "Run a local service", "Add to what agents read", "Add skills", "Add a plugin to OpenCode". More permissions in a new version trigger a new approval. `NOT_GRANTED` on unapproved calls.

## 3. Must built files be committed? — Yes

Docs are explicit:

- "OpenChamber never compiles your code. Ship the built `.js` file." — https://docs.openchamber.dev/sdk/
- "A git install … Those are copied into OpenChamber's data folder and run from that copy, so **ship the built files, not `node_modules` or TypeScript sources**."
- Pages load in a sandboxed iframe: browser entries must be classic IIFE scripts, not ES modules.
- `docs/research/extensions.md` §4 confirms all three reference repos commit what the host serves: Canvas (`panel/main.js`, `status/main.js`, `plugin/index.js`, `service/main.js`, `viewer/*`), Visual Markdown (`editor/*` — README: "OpenChamber runs the files in `editor/` as they are and compiles nothing, so `editor/` is committed"), Task Hub (`panel/main.js` — README: "OpenChamber never builds an extension at install time").
- Served file types: only `.html .js .css .svg .json .png` (enforced by Visual Markdown's build script; see `docs/research/extensions.md` §4.4 and `docs/DESIGN.md` §2). No standalone `.wasm` may be served.

D2 mapping — commit all of these (matching `docs/DESIGN.md` line 638):

| Path | Built? | Commit |
|---|---|---|
| `ui/index.html`, `ui/block.html`, `ui/main.css`, `icon.svg` | source/static | yes |
| `ui/main.js`, `ui/block.js` | built, IIFE browser bundles (WASM inlined) | **yes** |
| `service/main.js` | built, ESM/node bundle | **yes** |
| `plugin/index.js` | built, ESM/node bundle, zero `import`/`require` in output | **yes** |
| `skills/**` | plain Markdown, not built | yes |
| `d2-worker.js` | built, only if the `wasm-worker` tier is produced | yes, if present |
| `src/**/*.ts`, `node_modules/` | TypeScript sources / deps | **no** (must not be relied on at install) |

The D2 WASM is already inlined as base64+Brotli in the browser bundle (`docs/DESIGN.md` line 43), so there is no separate `.wasm` to commit or serve. Keep it that way.

## 4. Checklist before sending the email

1. Public GitHub repo exists and is reachable over HTTPS; `docs/PUBLISHING.md` and a README with install steps are in it.
2. `package.json`: check `repository.url`, `homepage` and `bugs` point at the public repository; `version` is semver; `openchamber.apiVersion: 1`; `openchamber.engines.openchamber` set; `openchamber.id` unique; all `contributes` paths resolve to committed files.
3. Run the build with Bun and commit every built artifact listed in §3: `ui/*.js`, `ui/*.html`, `ui/main.css`, `service/main.js`, `plugin/index.js`, `skills/**`, `icon.svg`.
4. Verify no `src/*.ts`, `node_modules`, `.wasm`, or unsupported file type is shipped; plugin output has no imports; no network origins/integration in the manifest (offline rule R6).
5. Run the repo checks with Bun: `~/.bun/bin/bun node_modules/typescript/bin/tsc --noEmit` ; `~/.bun/bin/bun scripts/build.mjs` ; `~/.bun/bin/bun node_modules/vitest/vitest.mjs run .` ; plus `check-manifest`, `check-no-network`, `check-plugin` from `package.json` scripts.
6. Test the real install path from a clean clone: Settings → Extensions → paste the GitHub URL → approve → panel/page/block render; then bump `version`, push, and confirm the update check offers an upgrade.
7. Prepare the four email fields; category **Preview & files**; subject unchanged. Send from a normal mail client to `feedback@openchamber.dev`. No release, tag, PR, or npm publish is needed.
8. After listing appears, verify the directory card text and link, and that stars/category match.

## 5. Limits / unverified

- The email link was decoded from the live page's Cloudflare protection on 2026-12-07; no reply time, acceptance criteria, or editorial policy is published. Whether a screenshot/logo is wanted is not stated in the prefilled body.
- Reading the docs does not confirm how strictly the guest file-type allowlist or CSP is enforced at runtime; `docs/DESIGN.md` keeps the host sandbox/CSP as UNCONFIRMED and carries the service render fallback.
- Star counts and directory contents change; no attempt was made to predict listing order.
- No email was sent, no repo was pushed, no release/tag created, no npm publish, and no install of D2 was performed.

## Evidence appendix (commands and output)

Decoding the `mailto:` from the directory page (Bun used because node/npm are not on PATH):

```
$ ~/.bun/bin/bun -e '<hex XOR decode of the 0xe9-prefixed payload>'
feedback@openchamber.dev?subject=OpenChamber%20extension%20for%20the%20directory&#38;body=Extension%20name%3A%0A...
```

URL-decoded with `decodeURIComponent`, rendered in §1.

Web fetches used: `webfetch` on the four URLs in §Sources, all `format: markdown`; the `/extensions/`, `/sdk/` and `/extensions/` docs pages returned full article text. No fetch failed.
