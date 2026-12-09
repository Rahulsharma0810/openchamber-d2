// @vitest-environment node
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { takePendingOpenTemp } from '../src/shared/pending-open-file';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildTools } from '../src/plugin/tools';
import { TOOL_SCHEMAS, validateInput } from '../src/plugin/schemas';
import { D2_INSTRUCTIONS } from '../src/service/instructions';
import type { Transport } from '../src/plugin/transport';

const scratch = mkdtempSync(join(tmpdir(), 'd2-open-'));
afterAll(async () => {
  await takePendingOpenTemp([scratch]);    // drop any leftover temp record
  rmSync(scratch, { recursive: true, force: true });
});

const dummyTransport: Transport = {
  level: 'text',
  projectDir: () => null,
  readText: async () => null,
  writeText: async () => { throw new Error('no'); },
};

describe('d2_open', () => {
  it('is registered with schema {path} and no extra args', () => {
    const names = buildTools(dummyTransport).map((t) => t.name);
    expect(names).toContain('d2_open');
    const schema = TOOL_SCHEMAS.d2_open as { required?: string[]; properties?: Record<string, unknown>; additionalProperties?: boolean };
    expect(schema.required).toEqual(['path']);
    expect(Object.keys(schema.properties ?? {})).toEqual(['path']);
    expect(schema.additionalProperties).toBe(false);
    expect(validateInput('d2_open', { path: 'a.d2' }).ok).toBe(true);
    expect(validateInput('d2_open', { path: 'a.d2', extra: 1 }).ok).toBe(false);
    expect(validateInput('d2_open', { path: 'a.d2', source: 'x' }).ok).toBe(false);
  });

  it('rejects absolute / escaping / non-.d2 paths; accepts project-relative .d2', async () => {
    const tool = buildTools(dummyTransport).find((t) => t.name === 'd2_open')!;
    for (const bad of ['/etc/x.d2', '../x.d2', 'a.txt', 'a\\b.d2', '.git/x.d2']) {
      const res = await tool.execute({ path: bad });
      expect(res.content[0]?.type === 'text' && res.content[0].text.startsWith('Error:')).toBe(true);
    }
    const ok = await tool.execute({ path: 'examples/architecture.d2' }, { directory: scratch });
    expect(ok.content[0]?.type === 'text' && ok.content[0].text).toContain('Diagram: examples/architecture.d2');
  });

  it('returns exact correct emit syntax + panel fallback instructions', async () => {
    const tool = buildTools(dummyTransport).find((t) => t.name === 'd2_open')!;
    const res = await tool.execute({ path: 'examples/architecture.d2' }, { directory: scratch });
    const text = res.content[0]?.type === 'text' ? res.content[0].text : '';
    expect(text).toContain('```openui-lang');
    expect(text).toContain('root = Stack([D2Diagram("examples/architecture.d2")])');
    expect(text).toContain('positional');
    expect(text).toContain('D2 Diagrams → Open → examples/architecture.d2');
    // shared pending-open hand-off: OS temp dir keyed by project path, never a file in the project
    expect(text).not.toContain('.d2-pending-open.json');
    expect(readdirSync(scratch)).toEqual([]);
    const pending = await takePendingOpenTemp([scratch]) as { kind?: string; file?: string } | null;
    expect(pending?.kind).toBe('file');
    expect(pending?.file).toBe('examples/architecture.d2');
    expect(await takePendingOpenTemp([scratch])).toBeNull();     // read once, then gone
  });
});

describe('contributed agent instructions', () => {
  it('teaches write-to-.d2 + exact openui-lang D2Diagram syntax + d2_open fallback', () => {
    expect(D2_INSTRUCTIONS).toContain('`.d2` file');
    expect(D2_INSTRUCTIONS).toContain('```openui-lang');
    expect(D2_INSTRUCTIONS).toContain('root = Stack([D2Diagram("path/to/diagram.d2")])');
    expect(D2_INSTRUCTIONS).toContain('positional');
    expect(D2_INSTRUCTIONS).toContain('no name=value');
    expect(D2_INSTRUCTIONS).toContain('file, source, title');
    expect(D2_INSTRUCTIONS).toContain('`D2Diagram("", "a -> b", "Title")`');
    expect(D2_INSTRUCTIONS).toContain('multi-line D2 containing quotes and `\\n`');
    expect(D2_INSTRUCTIONS).toContain('escape actual newline as `\\n`, `"` as `\\"`, `\\` as `\\\\`');
    expect(D2_INSTRUCTIONS).toContain('D2 `\\n` inside a D2 quoted label needs `\\\\n`.');
    expect(D2_INSTRUCTIONS).toContain('Fallback: call `d2_open("path/to/diagram.d2")`');
    expect(D2_INSTRUCTIONS).toContain('Do not emit bare `D2Diagram(...)`');
  });

  it('instructions stay within the host cap', () => {
    expect(D2_INSTRUCTIONS.length).toBeLessThanOrEqual(4096);
  });
});
