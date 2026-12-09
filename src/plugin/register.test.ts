import { afterEach, describe, expect, it, vi } from 'vitest';
import plugin, { bareToolName } from './index';

interface AddedTool { name: string; options?: { namespace?: string; permission?: string }; input?: unknown; execute?: unknown }

/** OpenCode 2.4.5 `exposedToolName`: `<namespace>_<name>` (namespace dots become `_`), else the bare name. */
const exposed = (t: AddedTool): string => (t.options?.namespace === undefined ? t.name : `${t.options.namespace.replaceAll('.', '_')}_${t.name}`);

function makeCtx(opts: { failOn?: string } = {}) {
  const added: AddedTool[] = [];
  const namespaces: string[] = [];
  const skillTransform = vi.fn();
  const ctx = {
    tool: {
      async transform(fn: (e: { namespace(n: { name: string }): void; add(t: AddedTool): void }) => void) {
        fn({
          namespace: (n) => { namespaces.push(n.name); },
          add: (t) => {
            if (opts.failOn !== undefined && t.name === opts.failOn) throw new Error('SchemaError: boom');
            added.push(t);
          },
        });
      },
    },
    skill: { transform: skillTransform },
  };
  return { ctx, added, namespaces, skillTransform };
}

describe('OpenCode plugin registration (plugin was `failed` in OpenCode 2.4.5, so no d2_* tool existed)', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('has the { id, setup } default-export shape', () => {
    expect(plugin.id).toBe('openchamber-d2');
    expect(typeof plugin.setup).toBe('function');
  });

  it('does not call ctx.skill.transform: a skill without `path` made OpenCode disable the whole plugin', async () => {
    const { ctx, skillTransform } = makeCtx();
    await plugin.setup(ctx);
    expect(skillTransform).not.toHaveBeenCalled();
  });

  it('exposes exactly d2_open, d2_read_annotations, d2_annotate, d2_highlight, d2_propose_edit (not d2_d2_*)', async () => {
    const { ctx, added, namespaces } = makeCtx();
    await plugin.setup(ctx);
    expect(namespaces).toEqual(['d2']);
    expect(added.map(exposed).sort()).toEqual(['d2_annotate', 'd2_highlight', 'd2_open', 'd2_propose_edit', 'd2_read_annotations']);
    for (const t of added) {
      expect(t.options?.namespace).toBe('d2');
      expect(typeof t.execute).toBe('function');
    }
  });

  it('keeps registering the other tools (and logs) when one editor.add throws', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { ctx, added } = makeCtx({ failOn: 'highlight' });
    await expect(plugin.setup(ctx)).resolves.toBeTypeOf('function');
    expect(added.map(exposed).sort()).toEqual(['d2_annotate', 'd2_open', 'd2_propose_edit', 'd2_read_annotations']);
    expect(err.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/\[openchamber-d2\] could not register tool d2_highlight: SchemaError: boom/);
  });

  it('logs (instead of silently degrading) when ctx.tool.transform is missing', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const dispose = await plugin.setup({});
    expect(err.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/\[openchamber-d2\] ctx\.tool\.transform is not available/);
    await expect(dispose()).resolves.toBeUndefined();
  });

  it('logs when the transform call itself rejects', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await plugin.setup({ tool: { transform: () => { throw new Error('nope'); } } });
    expect(err.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/could not register tools: nope/);
  });
});

describe('registered input schemas', () => {
  it('d2_annotate registers a top-level object schema (merged oneOf) while execute still enforces per-action rules', async () => {
    const { ctx, added } = makeCtx();
    await plugin.setup(ctx);
    const annotate = added.find((t) => t.name === 'annotate');
    const schema = annotate?.input as { type: string; oneOf?: unknown; properties: Record<string, { enum?: string[] }>; required: string[]; additionalProperties: boolean };
    expect(schema.type).toBe('object');
    expect(schema.oneOf).toBeUndefined();
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required.sort()).toEqual(['action', 'file']);
    expect([...(schema.properties.action?.enum ?? [])].sort()).toEqual(['add', 'reply', 'set']);
    for (const key of ['file', 'target', 'note', 'status', 'color', 'comment', 'annotationId', 'resolved']) {
      expect(schema.properties).toHaveProperty(key);
    }
    // the strict per-action validation still rejects an incomplete reply
    const exec = annotate?.execute as (input: unknown, ctx: unknown) => Promise<{ content: unknown }>;
    const bad = JSON.stringify(await exec({ file: 'a.d2', action: 'reply' }, {}));
    expect(bad).toMatch(/annotationId|exactly one allowed shape|missing required/);
  });

  it('every registered schema is a top-level object', async () => {
    const { ctx, added } = makeCtx();
    await plugin.setup(ctx);
    expect(added).toHaveLength(5);
    for (const t of added) expect((t.input as { type?: string }).type).toBe('object');
  });
});

describe('bareToolName', () => {
  it('strips the namespace prefix so the exposed id is not doubled', () => {
    expect(bareToolName('d2_highlight', 'd2')).toBe('highlight');
    expect(bareToolName('highlight', 'd2')).toBe('highlight');
    expect(bareToolName('d2x_highlight', 'd2')).toBe('d2x_highlight');
  });
});
