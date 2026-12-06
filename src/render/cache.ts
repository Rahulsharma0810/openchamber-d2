// In-memory LRU cache for rendered SVG (optimize-render #3).
//
// Keyed by hash(source + theme + layout options). Bounded: the oldest entry is
// evicted once `maxEntries` is exceeded. Values are sanitized SVG STRINGS (not
// live DOM nodes): a fresh `SVGSVGElement` is built per consumer, so the same
// cached output can back repeated renders without sharing a mounted node.
// Nothing is persisted; the cache lives for one frame's renderer lifetime.

export interface LruCache<K, V> {
  get(key: K): V | undefined;
  set(key: K, value: V): void;
  has(key: K): boolean;
  delete(key: K): boolean;
  clear(): void;
  readonly size: number;
  keys(): K[];
}

export function createLruCache<K, V>(maxEntries: number): LruCache<K, V> {
  const capacity = Math.max(1, Math.floor(maxEntries));
  // Map preserves insertion order; we re-insert on access to track recency.
  const map = new Map<K, V>();

  return {
    get(key: K): V | undefined {
      const value = map.get(key);
      if (value === undefined && !map.has(key)) return undefined;
      // move to most-recently-used
      map.delete(key);
      map.set(key, value as V);
      return value;
    },
    set(key: K, value: V): void {
      if (map.has(key)) map.delete(key);
      map.set(key, value);
      while (map.size > capacity) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
    },
    has(key: K): boolean { return map.has(key); },
    delete(key: K): boolean { return map.delete(key); },
    clear(): void { map.clear(); },
    get size(): number { return map.size; },
    keys(): K[] { return [...map.keys()]; },
  };
}

/** A cached render result (everything needed to rebuild a DiagramView, no worker call). */
export interface CachedRender {
  /** Sanitized SVG string. */
  svg: string;
  /** Compiled element info extracted from the D2 diagram. */
  compiled: import('@shared/contracts').CompiledInfo;
  /** Engine that produced this output. */
  engine: import('@shared/contracts').RenderEngineName;
}
