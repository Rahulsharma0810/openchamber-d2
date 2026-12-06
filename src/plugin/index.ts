// Task E: OpenCode plugin entry (DESIGN.md §2 "opencodePlugin", §4.5, §10.1 Task E).
// Default export `{ id, setup }`, zero import statements in the built bundle (esbuild inlines
// the shared modules), no network, no telemetry.
//
// Registration follows the documented OpenCode 2 plugin API (verified against OpenCode 2.4.5):
//   ctx.tool.transform(editor => { editor.namespace(...); editor.add({ name, description, input, options, execute }) })
//   ctx.session.get({ sessionID }, { signal }) -> { id, location: { directory } }
// The skill is NOT registered here: `contributes.skills` (skills/d2-annotations/SKILL.md) already
// delivers it. The old `ctx.skill.transform` call passed a skill without `path`; OpenCode
// validates that inside its own transform pipeline (outside any try/catch of ours) and, on
// `SchemaError: Missing key at ["path"]`, disabled the WHOLE plugin so no d2_* tool existed.
// Lesson: an error thrown inside an editor callback kills the plugin, so each `editor.add` is
// guarded individually and every failure is logged (console.error), never swallowed silently.

import type { ToolDefinition } from '@shared/protocol';
import { buildTools } from './tools';
import { detectTransport } from './transport';

// Type surface shared with the page (DESIGN.md §10 Task E). Type-only: erased from the bundle.
export type {
  AnnotateInput,
  AnnotateOutput,
  AnnotationView,
  HighlightInput,
  HighlightOutput,
  ProposeEditInput,
  ProposeEditOutput,
  ProposalView,
  ReadAnnotationsInput,
  ReadAnnotationsOutput,
  StateOp,
  ToolContentItem,
  ToolName,
  ToolResult,
} from '@shared/protocol';
export type {
  Actor,
  ActorKind,
  Annotation,
  AnnotationColor,
  DiagramState,
  Highlight,
  ISODate,
  ProposalStatus,
  ProposedEdit,
  SidecarFile,
  StatusTag,
  Target,
  TargetInput,
  TargetKind,
} from '@shared/types';

interface Registration {
  dispose?(): unknown;
}

interface ToolEditor {
  namespace?(ns: { name: string; description?: string }): void;
  add(tool: unknown): void;
}

interface SetupContext {
  tool?: {
    transform?(fn: (editor: ToolEditor) => void | Promise<void>): Promise<Registration | void> | Registration | void;
  };
  session?: {
    get?(
      input: { sessionID?: string },
      options?: { signal?: AbortSignal },
    ): Promise<{ id?: string; location?: { directory?: string } } | undefined>;
  };
}

function logProblem(message: string, err?: unknown): void {
  // OpenCode shows plugin stderr in its log; staying silent here is what hid the registration failure.
  const detail = err === undefined ? '' : `: ${err instanceof Error ? err.message : String(err)}`;
  try {
    console.error(`[openchamber-d2] ${message}${detail}`);
  } catch {
    // no console in this runtime
  }
}

async function tryRegister(
  what: string,
  fn: () => Promise<Registration | void> | Registration | void,
): Promise<Registration | void> {
  try {
    return await fn();
  } catch (err) {
    // A missing or changed registration call must not break the plugin, but it must be visible.
    logProblem(`could not register ${what}`, err);
    return undefined;
  }
}

/**
 * OpenCode builds the final tool id as `<namespace>_<name>`. Our tool names already carry the
 * `d2_` prefix (`d2_highlight`), which the manifest's `d2_*` matcher and the agent-facing docs
 * use, so register the bare name under the `d2` namespace to end up with exactly `d2_highlight`
 * and not `d2_d2_highlight`.
 */
export function bareToolName(name: string, namespace: string): string {
  const prefix = `${namespace}_`;
  return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

/**
 * Session id from a tool context. The exact key is UNCONFIRMED (§11 U2), so accept every
 * documented/observed shape: `sessionID`, `sessionId`, or `session.id`.
 */
function sessionIdFrom(ctx: Record<string, unknown>): string | undefined {
  if (typeof ctx['sessionID'] === 'string') return ctx['sessionID'];
  if (typeof ctx['sessionId'] === 'string') return ctx['sessionId'];
  const session = ctx['session'];
  if (typeof session === 'object' && session !== null) {
    const id = (session as { id?: unknown }).id;
    if (typeof id === 'string') return id;
  }
  return undefined;
}

/** Resolve the session's project directory once per tool call and hand it to the transport. */
async function withDirectory(c: SetupContext, context: unknown): Promise<unknown> {
  const ctx = (typeof context === 'object' && context !== null ? context : {}) as Record<string, unknown>;
  const sessionID = sessionIdFrom(ctx);
  const signal = ctx['signal'];
  if (typeof c.session?.get === 'function' && sessionID !== undefined) {
    try {
      const session = await c.session.get(
        { sessionID },
        typeof signal === 'object' && signal !== null ? { signal: signal as AbortSignal } : undefined,
      );
      const directory = session?.location?.directory;
      if (typeof directory === 'string' && directory.length > 0) {
        const base = typeof context === 'object' && context !== null ? (context as Record<string, unknown>) : {};
        return { ...base, directory };
      }
    } catch {
      // fall back to the process working directory in the transport
    }
  }
  return context;
}

async function setup(ctx: unknown): Promise<() => Promise<void>> {
  const c = (ctx ?? {}) as SetupContext;
  const transport = detectTransport(globalThis);
  const tools: ToolDefinition[] = buildTools(transport);
  const disposers: Array<() => unknown> = [];

  const toolRegistration = await tryRegister('tools', async () => {
    const transform = c.tool?.transform;
    if (typeof transform !== 'function') {
      logProblem('ctx.tool.transform is not available in this OpenCode; d2_* tools are not registered (page-only mode)');
      return undefined;
    }
    return transform((editor) => {
      if (typeof editor.namespace === 'function') {
        try {
          editor.namespace({
            name: 'd2',
            description: 'Read and write D2 diagram annotations, highlights and proposed edits.',
          });
        } catch (err) {
          logProblem('could not declare the d2 tool namespace', err);
        }
      }
      for (const def of tools) {
        // Guard each add: an error thrown inside this callback is raised inside OpenCode's
        // transform pipeline and disables the whole plugin, so one bad tool must not kill the rest.
        try {
          editor.add({
            name: bareToolName(def.name, 'd2'),
            description: def.description,
            input: def.input,
            options: { namespace: 'd2', permission: def.name },
            execute: async (input: unknown, context: unknown) => {
              const enriched = await withDirectory(c, context);
              return def.execute(input, enriched);
            },
          });
        } catch (err) {
          logProblem(`could not register tool ${def.name}`, err);
        }
      }
    });
  });
  if (toolRegistration && typeof toolRegistration.dispose === 'function') {
    disposers.push(() => toolRegistration.dispose?.());
  }

  return async () => {
    for (const dispose of disposers) {
      try {
        await dispose();
      } catch {
        // teardown must never throw
      }
    }
  };
}

const plugin = {
  id: 'openchamber-d2' as const,
  setup,
};

export default plugin;
