import { describe, expect, it } from 'vitest';
import { LIVE_RENDER_MAX_NODES, LIVE_RENDER_MAX_SOURCE_CHARS } from '@shared/constants';
import { estimateNodeCount, isLiveRenderPaused } from './live-render';

describe('estimateNodeCount', () => {
  it('counts simple shapes', () => {
    expect(estimateNodeCount('a\nb\nc')).toBe(3);
  });

  it('counts connection endpoints', () => {
    expect(estimateNodeCount('a -> b')).toBeGreaterThanOrEqual(2);
    expect(estimateNodeCount('a -> b -> c')).toBeGreaterThanOrEqual(3);
  });

  it('counts shaped keys', () => {
    expect(estimateNodeCount('a: hello\nb: world')).toBeGreaterThanOrEqual(2);
  });

  it('ignores comments and quoted-label arrows', () => {
    const withComments = 'a -> b\n# a -> z -> y\nb -> c';
    expect(estimateNodeCount(withComments)).toBe(estimateNodeCount('a -> b\nb -> c'));
    expect(estimateNodeCount('a: "x -> y"\nb')).toBe(estimateNodeCount('a\nb'));
  });

  it('empty source has no nodes', () => {
    expect(estimateNodeCount('')).toBe(0);
    expect(estimateNodeCount('   \n# nothing\n')).toBe(0);
  });
});

describe('isLiveRenderPaused', () => {
  it('not paused for small sources', () => {
    expect(isLiveRenderPaused('a -> b')).toBe(false);
    expect(isLiveRenderPaused('')).toBe(false);
  });

  it('paused above the source-size threshold', () => {
    const big = 'a'.repeat(LIVE_RENDER_MAX_SOURCE_CHARS + 1);
    expect(isLiveRenderPaused(big)).toBe(true);
    expect(isLiveRenderPaused('a'.repeat(LIVE_RENDER_MAX_SOURCE_CHARS))).toBe(false);
  });

  it('paused above the node threshold', () => {
    const many = Array.from({ length: LIVE_RENDER_MAX_NODES + 5 }, (_, i) => `n${i}`).join('\n');
    expect(isLiveRenderPaused(many)).toBe(true);
  });

  it('paused when last rendered element count is above threshold', () => {
    expect(isLiveRenderPaused('a -> b', LIVE_RENDER_MAX_NODES + 1)).toBe(true);
    expect(isLiveRenderPaused('a -> b', 3)).toBe(false);
  });
});
