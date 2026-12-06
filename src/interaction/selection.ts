// Task C (DESIGN.md §8.2 selection & focus, §5.2 targets, §10 Task C selection.ts).
// Select nodes, edges and containers on the rendered SVG by click and keyboard.
// Keyed elements (`view.elements`, D2 base64 key classes mapped by the render layer) are made
// focusable with ARIA; selection state is reflected in classes + aria-selected; `selection:changed` is emitted.

import type { AppBus } from '@shared/protocol';
import type { DiagramView, ElementInfo } from '@shared/contracts';
import type { Target, TargetKind } from '@shared/types';
import { MAX_TARGET_LABEL_CHARS, MAX_TARGET_PATH_CHARS } from '@shared/constants';
import { neutralizeText } from '@shared/untrusted';
import { decodeKeyClass } from '@shared/d2keys';
import { applyKeyedSemantics, applySvgRootSemantics, ariaText, svgEl } from './a11y';
import { keyToAction, isTypingTarget } from './keyboard';

const SELECTED_CLASS = 'd2-selected';
const KEYED_CLASS = 'd2-keyed';
const SELECTION_LAYER = 'd2-layer-selection';

/** Ordered list of keyed element keys in reading order (renderer `elements` insertion order). */
export function keyedKeys(view: DiagramView): string[] {
  return Array.from(view.elements.keys());
}

export function infoFor(view: DiagramView, key: string | null): ElementInfo | null {
  if (key === null) return null;
  return view.elements.get(key) ?? view.resolveTarget({ path: key }) ?? null;
}

/** Neutralised, capped target snapshot for storage/prompts. */
export function makeTarget(info: ElementInfo): Target {
  const t: Target = {
    path: clip(info.key, MAX_TARGET_PATH_CHARS),
    kind: normalizeKind(info.kind),
  };
  const label = neutralizeText(resolveElementLabel(info), MAX_TARGET_LABEL_CHARS).text;
  if (label !== '') t.label = label;
  if (info.kind === 'edge') {
    if (info.src !== undefined && info.src !== '') t.src = clip(info.src, MAX_TARGET_PATH_CHARS);
    if (info.dst !== undefined && info.dst !== '') t.dst = clip(info.dst, MAX_TARGET_PATH_CHARS);
  }
  return t;
}

/** Label from the element index, falling back to SVG <text>/<tspan> content. */
export function resolveElementLabel(info: { label?: string; element?: Element } | null): string {
  if (!info) return '';
  const direct = (info.label ?? '').trim();
  if (direct !== '') return direct;
  return svgTextLabel(info.element);
}

function svgTextLabel(elm: Element | undefined | null): string {
  if (!elm) return '';
  try {
    const parts: string[] = [];
    const nodes = elm.querySelectorAll ? Array.from(elm.querySelectorAll('text, tspan')) : [];
    for (const t of nodes) {
      if (t.localName === 'tspan') {
        const p = t.parentElement;
        if (p && p.localName === 'text' && nodes.includes(p)) continue;
      }
      const s = (t.textContent ?? '').trim();
      if (s !== '') parts.push(s);
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  } catch { return ''; }
}

function normalizeKind(k: TargetKind): TargetKind {
  return k === 'edge' || k === 'container' ? k : 'node';
}

function clip(s: string, max: number): string {
  return neutralizeText(s, max).text;
}

// ---------------------------------------------------------------------------

export interface SelectionCallbacks {
  onSelect(key: string | null, info: ElementInfo | null): void;
  onOpen(info: ElementInfo): void;
  onClose(): void;                       // Escape
  onKey(action: string, info: ElementInfo | null): void;   // a/n/r/c/s/x/e + others
}

/**
 * Wires click + keyboard selection on a DiagramView's SVG.
 * `emit` (optional AppBus) receives `selection:changed`.
 */
export class Selection {
  private view: DiagramView | null = null;
  private selectedKey: string | null = null;
  private disposers: Array<() => void> = [];
  private unsubView: (() => void) | null = null;

  constructor(
    private readonly doc: Document,
    private readonly cb: SelectionCallbacks,
    private readonly bus?: AppBus,
  ) {}

  attach(view: DiagramView): void {
    this.detach();
    this.view = view;
    const svg = view.svg;

    // Root SVG semantics (render layer may already set these; we fill gaps).
    applySvgRootSemantics(svg, svgLabel(view), `D2 diagram${view.file ? ' ' + ariaText(view.file, 200) : ''}. ${view.elements.size} interactive elements.`);

    // Keyed semantics + overlay layer.
    this.applyKeyedToAll();
    // The overlay sits on top of the diagram; it must never intercept pointer events,
    // otherwise clicks land on decoration instead of keyed SVG groups.
    try { view.overlay.setAttribute('pointer-events', 'none'); } catch { /* ignore */ }

    const onClick = (ev: MouseEvent) => this.handleClick(ev);
    const onKeydown = (ev: KeyboardEvent) => this.handleKeydown(ev);
    svg.addEventListener('click', onClick);
    svg.addEventListener('keydown', onKeydown);
    this.disposers.push(() => svg.removeEventListener('click', onClick));
    this.disposers.push(() => svg.removeEventListener('keydown', onKeydown));

    // Re-apply after re-render / viewport changes.
    this.unsubView = view.onViewChange(() => this.reapply());
  }

  reapply(): void {
    if (!this.view) return;
    this.applyKeyedToAll();
    this.applySelectionClasses();
    this.drawSelectionRing();
  }

  private applyKeyedToAll(): void {
    if (!this.view) return;
    for (const info of this.view.elements.values()) {
      applyKeyedSemantics(info.element, {
        key: info.key,
        kind: info.kind,
        label: info.label,
        src: info.src,
        dst: info.dst,
        parentKey: info.parentKey,
      });
    }
  }

  detach(): void {
    for (const d of this.disposers) { try { d(); } catch { /* ignore */ } }
    this.disposers = [];
    if (this.unsubView) { try { this.unsubView(); } catch { /* ignore */ } }
    this.unsubView = null;
    if (this.view) this.clearSelectionMarks(this.view);
    this.view = null;
    this.selectedKey = null;
  }

  destroy(): void { this.detach(); }

  // ---- selection state ----

  selected(): string | null { return this.selectedKey; }

  select(key: string | null, opts?: { focus?: boolean; emit?: boolean }): void {
    const view = this.view;
    const next = key !== null && view?.elements.has(key) ? key : null;
    const changed = next !== this.selectedKey;
    this.selectedKey = next;
    this.applySelectionClasses();
    this.drawSelectionRing();
    if (opts?.focus && next && view) focusKeyed(view, next);
    if (changed && opts?.emit !== false) this.emitSelection(next);
  }

  clear(): void { this.select(null); }

  private emitSelection(key: string | null): void {
    const view = this.view;
    if (!view) return;
    const info = infoFor(view, key);
    this.cb.onSelect(key, info);
    this.bus?.emit('selection:changed', { diagramId: view.diagramId, key });
  }

  private applySelectionClasses(): void {
    if (!this.view) return;
    for (const [k, info] of this.view.elements) {
      const on = k === this.selectedKey;
      info.element.classList.toggle(SELECTED_CLASS, on);
      info.element.setAttribute('aria-selected', on ? 'true' : 'false');
      if (on) info.element.setAttribute('aria-current', 'true');
      else info.element.removeAttribute('aria-current');
    }
  }

  private clearSelectionMarks(view: DiagramView): void {
    for (const info of view.elements.values()) {
      info.element.classList.remove(SELECTED_CLASS);
      info.element.setAttribute('aria-selected', 'false');
      info.element.removeAttribute('aria-current');
    }
    removeLayer(view.overlay, SELECTION_LAYER);
  }

  /** Visible selection ring in the overlay (never affects layout; overlay is non-interactive). */
  private drawSelectionRing(): void {
    const view = this.view;
    if (!view) return;
    removeLayer(view.overlay, SELECTION_LAYER);
    const key = this.selectedKey;
    if (!key) return;
    const info = infoFor(view, key);
    if (!info) return;
    const layer = svgEl(this.doc, 'g', SELECTION_LAYER);
    layer.setAttribute('aria-hidden', 'true');
    layer.setAttribute('pointer-events', 'none');
    const b = info.bbox;
    const pad = 3;
    const ring = svgEl(this.doc, 'rect', 'd2-selected-ring');
    ring.setAttribute('x', num(b.x - pad));
    ring.setAttribute('y', num(b.y - pad));
    ring.setAttribute('width', num(Math.max(0, b.w + pad * 2)));
    ring.setAttribute('height', num(Math.max(0, b.h + pad * 2)));
    ring.setAttribute('rx', '4');
    ring.setAttribute('fill', 'none');
    layer.appendChild(ring);
    view.overlay.appendChild(layer);
  }

  // ---- events ----

  private handleClick(ev: MouseEvent): void {
    const view = this.view;
    if (!view) return;
    // Ignore clicks inside my own overlay controls.
    const target = ev.target as (Element | null);
    if (target && target.closest && target.closest('.d2-layer-highlights .d2-hl-dismiss')) return;
    // Resolve the keyed SVG group under the pointer. Prefer the render layer's
    // elementAt(), but fall back to a closest()/class scan so a click on any
    // nested <text>/<tspan>/<rect>/<path> (or an overlay descendant) still maps
    // to its keyed <g>, and clicks on empty overlay space don't swallow hits.
    let info = safeElementAt(view, ev.target);
    if (!info) info = keyedInfoFromTarget(view, ev.target);
    // A click retargeted to the <svg> root (pointer capture, overlay, or a host
    // quirk) still means "whatever is under the pointer": hit-test by position.
    if (!info) info = this.keyedInfoAtPoint(view, ev);
    if (info) {
      ev.stopPropagation();
      const already = this.selectedKey === info.key;
      this.select(info.key, { focus: false });
      // Click always opens the actions popover (toggle off if clicking same element again closes it).
      if (!already) this.cb.onOpen(info);
      else this.cb.onClose();
    } else {
      // Click on empty canvas: clear selection + close popover.
      this.select(null);
      this.cb.onClose();
    }
  }

  private keyedInfoAtPoint(view: DiagramView, ev: MouseEvent): ElementInfo | null {
    if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return null;
    const doc = this.doc as Document & { elementsFromPoint?: (x: number, y: number) => Element[] };
    if (typeof doc.elementsFromPoint !== 'function') return null;
    try {
      for (const node of doc.elementsFromPoint(ev.clientX, ev.clientY)) {
        if (!view.svg.contains(node)) continue;
        const info = safeElementAt(view, node) ?? keyedInfoFromTarget(view, node);
        if (info) return info;
      }
    } catch { /* hit-testing unavailable */ }
    return null;
  }

  private handleKeydown(ev: KeyboardEvent): void {
    const view = this.view;
    if (!view) return;
    if (isTypingTarget(ev.target)) return;
    const action = keyToAction(ev, true);
    if (!action) return;

    // Arrow keys navigate only from a focused diagram element. With focus on the diagram background, or with
    // Shift held, they are left alone so the viewport pans (render/viewport.ts), keeping large diagrams reachable.
    const isArrow = ev.key.startsWith('Arrow');
    const onElement = this.keyForTarget(view, ev.target);
    if (isArrow && (ev.shiftKey || onElement === null)) return;

    const focusedKey = onElement ?? this.selectedKey;
    const info = infoFor(view, focusedKey);
    const hasKeys = keyedKeys(view).length > 0;
    // Only claim the key (preventDefault/stopPropagation) when it actually did something.
    let handled = true;

    switch (action.type) {
      case 'next': this.move(view, focusedKey, 1); handled = hasKeys; break;
      case 'prev': this.move(view, focusedKey, -1); handled = hasKeys; break;
      case 'first': this.focusIndex(view, 0); handled = hasKeys; break;
      case 'last': this.focusIndex(view, keyedKeys(view).length - 1); handled = hasKeys; break;
      case 'next-group': this.move(view, focusedKey, 1); handled = hasKeys; break;
      case 'prev-group': this.move(view, focusedKey, -1); handled = hasKeys; break;
      case 'open': {
        if (info) { this.select(info.key, { focus: true }); this.cb.onOpen(info); } else handled = false;
        break;
      }
      case 'close': {
        handled = this.selectedKey !== null;
        if (this.selectedKey !== null) this.select(null);
        this.cb.onClose();
        break;
      }
      case 'ask':
      case 'annotate':
      case 'reply':
      case 'colour':
      case 'status':
      case 'resolve':
      case 'edit-source': {
        if (info) {
          if (this.selectedKey !== info.key) this.select(info.key, { focus: false });
          this.cb.onKey(action.type, info);
        } else handled = false;
        break;
      }
      default: return;
    }
    if (handled) {
      ev.stopPropagation();
      ev.preventDefault();
    }
  }

  private keyForTarget(view: DiagramView, target: EventTarget | null): string | null {
    const info = safeElementAt(view, target) ?? keyedInfoFromTarget(view, target);
    return info ? info.key : null;
  }

  private move(view: DiagramView, fromKey: string | null, delta: number): void {
    const keys = keyedKeys(view);
    if (keys.length === 0) return;
    let idx = fromKey !== null ? keys.indexOf(fromKey) : -1;
    if (idx < 0) idx = delta > 0 ? -1 : keys.length;
    let next = idx + delta;
    if (next < 0) next = keys.length - 1;         // wrap
    if (next >= keys.length) next = 0;
    this.focusIndex(view, next);
  }

  private focusIndex(view: DiagramView, index: number): void {
    const keys = keyedKeys(view);
    if (keys.length === 0) return;
    const i = Math.max(0, Math.min(keys.length - 1, index));
    const key = keys[i];
    if (key === undefined) return;
    this.select(key, { focus: true });
  }
}

// ---------------------------------------------------------------------------

function safeElementAt(view: DiagramView, target: EventTarget | null): ElementInfo | null {
  try { return view.elementAt(target) ?? null; } catch { return null; }
}

/**
 * Fallback target resolution: walk up from `target`, scanning classList for a D2
 * base64 key class that maps to a known element. Skips non-interactive overlay layers.
 */
function keyedInfoFromTarget(view: DiagramView, target: EventTarget | null): ElementInfo | null {
  let el: Element | null = isElementNode(target)
    ? (target as Element)
    : ((target as Node | null)?.parentElement ?? null);
  while (el) {
    if (!isOverlayNode(el)) {
      const key = keyClassOf(el);
      if (key) {
        const info = view.elements.get(key);
        if (info) return info;
      }
    }
    el = el.parentElement;
  }
  return null;
}

function keyClassOf(el: Element): string | null {
  const list = el.classList;
  if (!list) return null;
  for (const cls of Array.from(list)) {
    const key = decodeKeyClass(cls);
    if (key) return key;
  }
  return null;
}

function isElementNode(n: EventTarget | null): boolean {
  return !!n && typeof n === 'object' && (n as Node).nodeType === 1;
}

function isOverlayNode(el: Element): boolean {
  const cls = el.getAttribute('class') ?? '';
  return cls.split(/\s+/).some((c) => c === 'd2-overlay' || c.startsWith('d2-layer-'));
}

// ---------------------------------------------------------------------------

export function focusKeyed(view: DiagramView, key: string): void {
  const info = infoFor(view, key);
  const elm = info?.element;
  if (elm && typeof elm.focus === 'function') {
    (elm as unknown as { focus(): void }).focus();
    // bring into view without scrolling the whole page
    view.scrollIntoView(key);
  }
}

function svgLabel(view: DiagramView): string {
  return `D2 diagram${view.file ? ' ' + ariaText(view.file, 200) : ''}`;
}

function num(n: number): string {
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : '0';
}

function removeLayer(overlay: Element, className: string): void {
  for (const child of Array.from(overlay.children)) {
    if (child.getAttribute('class') === className || child.classList.contains(className)) overlay.removeChild(child);
  }
}

// Re-export the keyed class for CSS wiring.
export { KEYED_CLASS };
