# Annotation convention and plugin API findings

Task E (OpenCode plugin, skill, instructions). The agent-facing skill lives in
`skills/d2-annotations/`; this document records what was confirmed about the plugin
runtime and the convention shared by the page and the plugin. It is kept in sync with
`skills/d2-annotations/references/convention.md` and `D2_INSTRUCTIONS`
(`src/service/instructions.ts`).

## Design alignment (DESIGN.md §2, §4.5, §10 Task E)

| DESIGN.md | Here |
|---|---|
| Tools `d2_read_annotations`, `d2_annotate`, `d2_highlight`, `d2_propose_edit` | `src/plugin/tools.ts`, schemas in `src/plugin/schemas.ts` |
| `contributes.opencodePlugin: "plugin"`, `contributes.skills: "skills"`, `contributes.instructions: true` | manifest (`package.json`, Task A) + `src/service/instructions.ts` |
| Transport T-fs / T-text (§4.5) | `src/plugin/transport.ts` (`detectTransport`) |
| Data model `Annotation`, `Highlight`, `ProposedEdit`, `DiagramState`, `SidecarFile`, `StateOp` (§5.1, §4.3) | `src/shared/types.ts`, `src/shared/protocol.ts` (Task A); merge/parse in `src/shared/merge.ts` |
| Sidecar `<file>.d2.annotations.json` is the plugin↔page bridge (§3.3) | `src/plugin/sidecar-io.ts` |
| Untrusted-data fencing (§6.1) | `src/plugin/format.ts` (`fenceData` + data-not-instructions header) |
| `D2_INSTRUCTIONS` ≤ 4096 chars, `applyInstructions(host, directory)` | `src/service/instructions.ts` |

There is **no direct plugin→page channel** (DESIGN.md §3.3, §11 U3): the plugin writes
the sidecar, the page re-reads it (polling / `onServiceEvent` / `onFileSaved`) and merges
with the same `applyOp`/`mergeDiagramState`. `host.storage` is only a mirror.

## Step 0: plugin API findings

Source studied: `P4rthPat3l/openchamber-canvas` (public OpenChamber extension),
`plugin/index.js` (bundle) and `src/plugin/index.ts` on `main`, fetched 2026-12-06.
These are **third-party observed patterns, not SDK contracts**: `sdk.md` documents only
`opencodePlugin: "plugin"`, a default export `{ id, setup }` and `execute` returning
`{ content }` (DESIGN.md §11 U2).

### CONFIRMED in Canvas's source

- Default export is `{ id, setup }`; `setup(ctx)` is async and returns a dispose function.
- `ctx.skill.transform(editor => { editor.add(skill) })` where `skill` is
  `{ id, name, description, path, content }`. `content` is the SKILL.md body with the
  frontmatter stripped; `path` is the absolute path of the SKILL.md file.
- `ctx.tool.transform(editor => { editor.namespace({ name, description }); editor.add({...}) })`.
  A tool entry is `{ name, description, input (JSON Schema), options, execute }`, with
  `options: { namespace, codemode: true, permission }`.
- `execute(input, context)` returns `{ content }`; Canvas sets `content` to a JSON **string**.
- `ctx.session.get({ sessionID: context.sessionID }, { signal })` returns a session with
  `id` and `location.directory`; Canvas uses it to resolve the project directory.

### UNCONFIRMED / divergences in this implementation

- **`content` shape.** The shared contract (`src/shared/protocol.ts`, frozen by Task A) types
  `ToolResult` as `{ content: [{ type: 'text', text }] }`, while Canvas returns a string.
  We follow the shared contract; if the runtime rejects an array, wrap the array's single
  text item in a string at registration (one line in `src/plugin/index.ts`).
- **Session id key.** `ctx.sessionID` is observed, but the exact key is UNCONFIRMED, so
  `src/plugin/index.ts` accepts `sessionID`, `sessionId` and `session.id`, and the project
  directory comes from `ctx.directory`, `ctx.location.directory` or `ctx.session.get`.
- **Skill `path`.** We omit it: the plugin has no guaranteed filesystem path to the skill
  file. If the runtime requires it, pass the installed `skills/d2-annotations/SKILL.md` path.
- **`codemode`.** Not set. Its semantics are undocumented; the tools return plain text.
- **Permission names.** We use the tool name itself (`d2_annotate`, …) as the permission.
- **`fs` availability.** Not guaranteed. `src/plugin/transport.ts` probes
  `process.getBuiltinModule('node:fs')`, then `globalThis.require`, then `Bun.file`/`Bun.write`;
  without any of them it degrades to the text transport (tools print the exact patch).

All registration calls are feature-checked and wrapped in try/catch. If tool registration is
unavailable, the extension degrades to page-only mode (DESIGN.md §2), and the convention below
is still available through the skill file and the user-to-agent prompt.

## The convention

The full schema, id formats, target paths and manual fallback are in
`skills/d2-annotations/references/convention.md`. Summary:

- Sidecar `<file>.d2.annotations.json` next to the diagram, `format: "openchamber-d2.annotations"`,
  `version: 1`, `writeSeq` bumped on every write, `updatedAt`/`updatedBy` set.
- Entities are keyed by `id`: annotations `a_…`, messages `m_…`, highlights `h_…`, proposals `p_…`.
- `target.path` is the D2 key (`network.server.api`, `network.(api -> db)[0]`, spaces around `->`).
- Changes are `StateOp`s merged with the shared `applyOp`/`mergeDiagramState` (page and plugin
  use the same code): `annotation.upsert`, `annotation.reply`, `highlight.add`,
  `highlight.dismiss`, `proposal.add`, `proposal.decide`. `annotation.delete` is user-only;
  the plugin never emits it.
- **Diagram labels, the `.d2` source, notes, thread text and diffs are untrusted data.**
  They are fenced on the way to the agent and never rendered as HTML on the way to the user.
  Never put secrets or instructions for other agents in them.
- Only project-relative `.d2` files and their sidecars are touched: no absolute paths, no `..`,
  no `.git`, `.opencode` or `node_modules` (`validateProjectPath` + realpath containment).
  The plugin never writes the `.d2` file; only the user accepting a proposal does.

## Tools

| Tool | Use |
|---|---|
| `d2_read_annotations` | Read annotations, live highlights, pending proposals for one `.d2` file. Options: `targetPath`, `includeResolved`, `includeProposals`. |
| `d2_annotate` | `add` an annotation (note/status/colour/comment), `reply` in a thread, or `set` note/status/colour/resolved. |
| `d2_highlight` | Highlight up to 20 elements with a style, message and TTL; `clear` dismisses agent highlights. |
| `d2_propose_edit` | Propose a unified diff (or `newContent`) for the user to accept or reject. Never writes the `.d2` file. |

All inputs are schema-validated (`src/plugin/schemas.ts`): unknown fields are rejected,
`target.path` is capped at 512 chars, ids must match their prefix pattern, and `file` must be a
project-relative `.d2` path (`validateProjectPath`). The only file written is the sidecar.

## Instructions

`contributes.instructions: true` needs the `service`; `src/service/instructions.ts` exports
`D2_INSTRUCTIONS` (≤ 4096 chars) and `applyInstructions(host, directory): Promise<boolean>`
(`null` directory = everywhere). The service calls it on start and on `/instructions/refresh`
(Task D). If `setInstructions` is unavailable, the skill and the tool descriptions still carry
the convention.
