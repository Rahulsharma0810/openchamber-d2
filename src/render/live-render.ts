// Live re-render policy (optimize-render #4).
//
// While typing, re-render is debounced (~500 ms, EDIT_DEBOUNCE_MS). For large
// sources (above a size OR node threshold) live render is PAUSED and a manual
// Render button is shown, so a huge diagram isn't re-rendered on every
// keystroke. Pure functions; no DOM. Node count is a cheap estimate used only
// for the threshold (the exact count comes from the rendered view).

import { LIVE_RENDER_MAX_NODES, LIVE_RENDER_MAX_SOURCE_CHARS } from '@shared/constants';

/** Strip D2 comments (`# ...`, `; ...`) so they don't inflate the node count. */
function stripComments(source: string): string {
  return source
    .replace(/"[^"]*"/g, '""') // don't count inside quoted labels
    .split('\n')
    .map((line) => {
      const hash = line.indexOf('#');
      const semi = line.indexOf(';');
      let cut = line.length;
      if (hash !== -1) cut = Math.min(cut, hash);
      if (semi !== -1) cut = Math.min(cut, semi);
      return line.slice(0, cut);
    })
    .join('\n');
}

const ARROW_RE = /<->|->|<-|--/g;
const SHAPE_KEY_RE = /(^|[\s{};])((?:[A-Za-z0-9_][\w.-]*(?:\s*->\s*[A-Za-z0-9_][\w.-]*)*)|(?:[A-Za-z0-9_][\w.-]*))(?=\s*[:{]|\s*$)/gm;

/**
 * Cheap estimate of node count. Not exact (D2 syntax is rich); used only for
 * the live-render threshold. Counts connection endpoints + shaped keys.
 */
export function estimateNodeCount(source: string): number {
  if (typeof source !== 'string' || source === '') return 0;
  const body = stripComments(source);
  // count arrow endpoints
  let arrowCount = 0;
  for (const _ of body.matchAll(ARROW_RE)) arrowCount++;

  const keys = new Set<string>();
  for (const m of body.matchAll(SHAPE_KEY_RE)) {
    const key = m[2]?.trim();
    if (!key) continue;
    for (const part of key.split(/<->|->|<-|--/)) {
      const k = part.trim();
      if (k !== '') keys.add(k);
    }
  }

  // every arrow implies two endpoints; keys set covers named shapes.
  return Math.max(keys.size, arrowCount * 2, keys.size + arrowCount);
}

/** True when live re-render should pause for this source (size OR node threshold). */
export function isLiveRenderPaused(source: string, lastElementCount?: number): boolean {
  if (typeof source !== 'string') return false;
  if (source.length > LIVE_RENDER_MAX_SOURCE_CHARS) return true;
  if (estimateNodeCount(source) > LIVE_RENDER_MAX_NODES) return true;
  if (typeof lastElementCount === 'number' && lastElementCount > LIVE_RENDER_MAX_NODES) return true;
  return false;
}
