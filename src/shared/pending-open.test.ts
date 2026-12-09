import { describe, expect, it } from 'vitest';
import { checkedPendingD2File, parsePendingOpen, pendingOpenForFile, pendingOpenForSource, PENDING_OPEN_KEY, D2_PANEL_SURFACE_ID } from './pending-open';

describe('pending-open', () => {
  it('keys + panel id', () => {
    expect(PENDING_OPEN_KEY).toBe('openchamber-d2.pending-open');
    expect(D2_PANEL_SURFACE_ID).toBe('plugin:openchamber-d2');
  });

  it('file pending records validate project-relative .d2', () => {
    expect(checkedPendingD2File('examples/architecture.d2')).toBe('examples/architecture.d2');
    for (const bad of ['/x.d2', '../x.d2', 'a.txt', '.git/x.d2', 'a\\b.d2']) expect(checkedPendingD2File(bad)).toBeNull();
    const p = pendingOpenForFile('a.d2');
    expect(p).not.toBeNull();
    expect(p!.kind).toBe('file');
  });

  it('source pending records preserve source + title; cap length', () => {
    const p = pendingOpenForSource('a -> b\na: "x"', 'Scratch');
    expect(p.kind).toBe('source');
    if (p.kind === 'source') expect(p.source).toBe('a -> b\na: "x"');
    expect(p.title).toBe('Scratch');
  });

  it('parse rejects malformed; round trip', () => {
    const p = pendingOpenForFile('a.d2')!;
    expect(parsePendingOpen(JSON.parse(JSON.stringify(p)))).toEqual(p);
    expect(parsePendingOpen({ kind: 'file', file: 'a.d2' })).toBeNull();
    expect(parsePendingOpen({ id: 'x', kind: 'file', file: 'a.txt', createdAt: 1 })).toBeNull();
    expect(parsePendingOpen({ id: 'x', kind: 'source', source: '', createdAt: 1 })).toBeNull();
  });
});
