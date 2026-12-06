// Compile output -> clickable element index -> DiagramView (DESIGN.md §1, §5.2, §8.5).
// D2 puts no ids on shapes/edges: identity is a base64 class of the D2 key on the
// outer <g>. We decode every class and keep only keys the compiler reported.

import type {
  CompiledInfo,
  DiagramView,
  ElementInfo,
  Rect,
  RenderEngineName,
  SourceRange,
} from '@shared/contracts';
import type { DiagramId, Target, TargetKind } from '@shared/types';
import { decodeKeyClass, normalizeEdgePath, parseEdgePath } from '@shared/d2keys';
import { locateKey, splitKeySegments } from './source-map';

const SVG_NS = 'http://www.w3.org/2000/svg';

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function point(v: unknown): { x: number; y: number } {
  if (v && typeof v === 'object') {
    const p = v as { x?: unknown; y?: unknown };
    return { x: num(p.x), y: num(p.y) };
  }
  return { x: 0, y: 0 };
}

/** Narrow the WASM `Diagram` object to the small info we expose. */
export function extractCompiledInfo(diagram: unknown): CompiledInfo {
  const d = (diagram ?? {}) as { shapes?: unknown; connections?: unknown };
  const shapes: CompiledInfo['shapes'] = [];
  if (Array.isArray(d.shapes)) {
    for (const item of d.shapes) {
      if (!item || typeof item !== 'object') continue;
      const s = item as Record<string, unknown>;
      const id = str(s.id);
      if (id === '') continue;
      shapes.push({
        id,
        label: str(s.label),
        pos: point(s.pos),
        width: num(s.width),
        height: num(s.height),
      });
    }
  }
  const connections: CompiledInfo['connections'] = [];
  if (Array.isArray(d.connections)) {
    for (const item of d.connections) {
      if (!item || typeof item !== 'object') continue;
      const c = item as Record<string, unknown>;
      const id = str(c.id);
      if (id === '') continue;
      connections.push({ id, src: str(c.src), dst: str(c.dst), label: str(c.label) });
    }
  }
  return { shapes, connections };
}

function shapeIds(compiled: CompiledInfo): Set<string> {
  return new Set(compiled.shapes.map((s) => s.id));
}

function parentOfShape(key: string, ids: Set<string>): string | undefined {
  const segments = splitKeySegments(key);
  for (let i = segments.length - 1; i > 0; i--) {
    const parent = segments.slice(0, i).join('.');
    if (ids.has(parent)) return parent;
  }
  return undefined;
}

function safeBBox(el: SVGGElement): Rect | null {
  try {
    const b = el.getBBox();
    if (Number.isFinite(b.width) && Number.isFinite(b.height) && (b.width > 0 || b.height > 0)) {
      return { x: b.x, y: b.y, w: b.width, h: b.height };
    }
  } catch {
    // detached / unsupported DOM: fall back to compiled geometry
  }
  return null;
}

/** Build the key -> ElementInfo index from a live SVG tree and compile info. */
export function buildElementIndex(
  svgRoot: SVGSVGElement,
  compiled: CompiledInfo,
  source: string,
): Map<string, ElementInfo> {
  const ids = shapeIds(compiled);
  const shapeById = new Map(compiled.shapes.map((s) => [s.id, s] as const));
  const connectionById = new Map(compiled.connections.map((c) => [c.id, c] as const));
  // The service tier returns SVG only: no compiled ids. In that case accept any
  // decodable class that looks like a D2 key (bounded, no control characters).
  const serviceOnly = compiled.shapes.length === 0 && compiled.connections.length === 0;
  const plausible = (key: string): boolean => key.length > 0 && key.length <= 512 && !/[\u0000-\u001f\u007f]/.test(key);
  const keyed = new Map<string, SVGGElement>();
  for (const g of Array.from(svgRoot.querySelectorAll('g'))) {
    for (const cls of Array.from(g.classList)) {
      const key = decodeKeyClass(cls);
      if (key && (ids.has(key) || connectionById.has(key) || (serviceOnly && plausible(key))) && !keyed.has(key)) {
        keyed.set(key, g);
      }
    }
  }

  const containerPrefixes = new Set<string>();
  for (const id of ids) {
    const segments = splitKeySegments(id);
    for (let i = 1; i < segments.length; i++) containerPrefixes.add(segments.slice(0, i).join('.'));
  }

  const out = new Map<string, ElementInfo>();
  for (const [key, element] of keyed) {
    const shape = shapeById.get(key);
    const connection = connectionById.get(key);
    const parsedFallback = serviceOnly ? parseEdgePath(key) : null;
    let kind: TargetKind;
    if (connection || parsedFallback) kind = 'edge';
    else if (containerPrefixes.has(key)) kind = 'container';
    else kind = 'node';

    const initialBBox: Rect | null = safeBBox(element) ??
      (shape ? { x: shape.pos.x, y: shape.pos.y, w: shape.width, h: shape.height } : null);

    const info: ElementInfo = {
      key,
      kind,
      label: shape?.label ?? connection?.label ?? '',
      bbox: initialBBox ?? { x: 0, y: 0, w: 0, h: 0 },
      element,
      sourceRange: locateKey(source, key),
    };
    // The SVG is usually still detached when the view is built; compute geometry
    // lazily once the app mounts it and interaction asks for a rectangle.
    let cachedBBox = initialBBox;
    Object.defineProperty(info, 'bbox', {
      enumerable: true,
      configurable: true,
      get: (): Rect => {
        if (!cachedBBox || (cachedBBox.w === 0 && cachedBBox.h === 0)) {
          const measured = safeBBox(element);
          if (measured) cachedBBox = measured;
        }
        return cachedBBox ?? { x: 0, y: 0, w: 0, h: 0 };
      },
    });
    if (connection) {
      info.src = connection.src;
      info.dst = connection.dst;
    } else if (parsedFallback) {
      info.src = parsedFallback.src;
      info.dst = parsedFallback.dst;
    }
    if (kind === 'edge') {
      const parsed = parseEdgePath(key);
      if (parsed?.container) info.parentKey = parsed.container;
    } else {
      const parent = parentOfShape(key, ids);
      if (parent) info.parentKey = parent;
    }
    out.set(key, info);
  }
  return out;
}

export interface BuildViewOptions {
  doc: Document;
  diagramId: DiagramId;
  file?: string;
  source: string;
  sourceHash: string;
  svg: string;
  compiled: CompiledInfo;
  engine: RenderEngineName;
  title?: string;
}

function makeOverlay(doc: Document): SVGGElement {
  const g = doc.createElementNS(SVG_NS, 'g') as SVGGElement;
  g.setAttribute('class', 'd2-overlay');
  g.setAttribute('aria-hidden', 'true');
  return g;
}

/** Parse the sanitised SVG into a live view with an overlay and target resolution. */
export function buildDiagramView(opts: BuildViewOptions): DiagramView | null {
  const { doc } = opts;
  let parsed: Document;
  try {
    parsed = new DOMParser().parseFromString(opts.svg, 'image/svg+xml');
  } catch {
    return null;
  }
  if (parsed.getElementsByTagName('parsererror').length > 0) return null;
  const root = doc.adoptNode(parsed.documentElement) as unknown as SVGSVGElement;
  if (!root || root.namespaceURI !== SVG_NS) return null;

  const label = opts.title ?? opts.file ?? 'D2 diagram';
  root.setAttribute('role', 'img');
  root.setAttribute('aria-label', `${label} (D2 diagram)`);
  root.setAttribute('tabindex', '0');
  const titleEl = doc.createElementNS(SVG_NS, 'title');
  titleEl.textContent = label;
  root.insertBefore(titleEl, root.firstChild);
  const descEl = doc.createElementNS(SVG_NS, 'desc');
  descEl.textContent = 'Interactive D2 diagram. Pan and zoom with the mouse, trackpad or keyboard.';
  root.insertBefore(descEl, titleEl.nextSibling);

  // The overlay lives in the inner D2 viewport so its coordinates match the diagram.
  const inner = root.querySelector('svg');
  const overlay = makeOverlay(doc);
  (inner ?? root).appendChild(overlay);

  const elements = buildElementIndex(root, opts.compiled, opts.source);

  const normalized = new Map<string, string>();
  for (const key of elements.keys()) normalized.set(normalizeEdgePath(key), key);

  const edges = opts.compiled.connections.length > 0
    ? opts.compiled.connections.map((c) => ({ id: c.id, src: c.src, dst: c.dst }))
    : [...elements.values()]
        .filter((i) => i.kind === 'edge' && i.src && i.dst)
        .map((i) => ({ id: i.key, src: i.src ?? '', dst: i.dst ?? '' }));

  const resolveTarget = (t: Target): ElementInfo | undefined => {
    const exact = elements.get(t.path);
    if (exact) return exact;
    const norm = normalized.get(normalizeEdgePath(t.path));
    if (norm) return elements.get(norm);
    const parsedEdge = parseEdgePath(t.path);
    if (parsedEdge || t.kind === 'edge') {
      const src = t.src ?? parsedEdge?.src;
      const dst = t.dst ?? parsedEdge?.dst;
      if (src && dst) {
        for (const info of elements.values()) {
          if (info.kind !== 'edge') continue;
          if ((info.src === src && info.dst === dst) || (info.src === dst && info.dst === src)) return info;
        }
      }
    }
    if (t.label) {
      const matches = [...elements.values()].filter((i) => i.kind === t.kind && i.label === t.label);
      if (matches.length === 1) return matches[0];
    }
    return undefined;
  };

  const elementAt = (node: EventTarget | null): ElementInfo | undefined => {
    let el: Element | null = isElementNode(node)
      ? (node as Element)
      : ((node as Node | null)?.parentElement ?? null);
    while (el) {
      const g = el.closest?.('g');
      if (!g) return undefined;
      for (const cls of Array.from(g.classList)) {
        const key = decodeKeyClass(cls);
        if (key) {
          const info = elements.get(key);
          if (info) return info;
        }
      }
      el = g.parentElement;
    }
    return undefined;
  };

  const neighbours = (key: string): { in: string[]; out: string[] } => {
    const info = elements.get(key);
    const ins = new Set<string>();
    const outs = new Set<string>();
    if (info?.kind === 'edge') {
      if (info.src) ins.add(info.src);
      if (info.dst) outs.add(info.dst);
    } else {
      for (const e of edges) {
        if (e.src === key) outs.add(e.dst);
        if (e.dst === key) ins.add(e.src);
      }
    }
    return { in: [...ins], out: [...outs] };
  };

  const listeners = new Set<() => void>();
  const onViewChange = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };

  const view: DiagramView = {
    diagramId: opts.diagramId,
    ...(opts.file !== undefined ? { file: opts.file } : {}),
    source: opts.source,
    sourceHash: opts.sourceHash,
    svg: root,
    overlay,
    elements,
    engine: opts.engine,
    resolveTarget,
    elementAt,
    neighbours,
    scrollIntoView: (key: string): void => {
      const info = elements.get(key);
      if (!info) return;
      try {
        info.element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } catch {
        // non-visual DOM: nothing to scroll
      }
    },
    onViewChange,
  };
  return view;
}

function isElementNode(node: EventTarget | null): boolean {
  return !!node && typeof node === 'object' && 'nodeType' in node && (node as Node).nodeType === 1;
}

/** Re-anchor helper: a SourceRange for a key in the current source. */
export function sourceRangeFor(source: string, key: string): SourceRange | null {
  return locateKey(source, key);
}
