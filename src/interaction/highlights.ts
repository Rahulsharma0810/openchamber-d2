// Task C (DESIGN.md §3.3 agent->page highlights, §5.1 Highlight, §8.1 overlay, §8.3 overlay transforms with viewport,
// §10 Task C highlights.ts). applyHighlights draws agent (and user) highlight rings + badges in `view.overlay`;
// clearHighlights removes them. No innerHTML; SVG text via textContent. Overlay is non-interactive except badges.
// Re-applied on view change; transforms with viewport because it lives inside the svg. 

import type { DiagramView } from '@shared/contracts';
import type { Annotation, Highlight, Target } from '@shared/types';
import { ariaText, svgEl } from './a11y';
import { infoFor } from './selection';

const HIGHLIGHTS_LAYER = 'd2-layer-highlights';
const ANNOTATION_LAYER = 'd2-layer-annotations';
// (SVG namespace handled by a11y.svgEl)

/** Dispatch name for overlay dismiss buttons; createInteraction listens and mutates the store. */
export const HIGHLIGHT_DISMISS_EVENT = 'd2:highlight-dismiss';
/** Dispatch name for annotation badge clicks. */
export const ANNOTATION_OPEN_EVENT = 'd2:annotation-open';

// ===========================================================================
// agent highlights
// ===========================================================================

export function applyHighlights(view: DiagramView, highlights: Highlight[]): void {
  clearHighlights(view);
  const layer = svgEl(view.svg.ownerDocument ?? document, 'g', HIGHLIGHTS_LAYER);
  layer.setAttribute('aria-hidden', 'true');   // rings are decorative; list in panel is accessible
  layer.setAttribute('class', HIGHLIGHTS_LAYER);

  const active = (highlights ?? []).filter(isActiveHighlight);
  for (const h of active) {
    for (const target of h.targets) drawHighlight(layer, view, h, target);
  }
  if (layer.childNodes.length > 0) view.overlay.appendChild(layer);
  // NOTE: re-draw on view change is managed by createInteraction; `applyHighlights` is idempotent.
}

export function clearHighlights(view: DiagramView): void {
  removeLayer(view.overlay, HIGHLIGHTS_LAYER);
}

// ===========================================================================
// annotation badges
// ===========================================================================

export function applyAnnotationBadges(view: DiagramView, annotations: Annotation[]): void {
  const doc = view.svg.ownerDocument ?? document;
  removeLayer(view.overlay, ANNOTATION_LAYER);
  const layer = svgEl(doc, 'g', ANNOTATION_LAYER);
  layer.setAttribute('class', ANNOTATION_LAYER);

  // group live annotations by target key
  const byKey = new Map<string, Annotation[]>();
  for (const a of annotations ?? []) {
    if (a.deleted || a.orphaned) continue;
    const k = a.target.path;
    const list = byKey.get(k) ?? [];
    list.push(a);
    byKey.set(k, list);
  }

  for (const [key, list] of byKey) {
    const info = infoFor(view, key);
    if (!info) continue;
    const b = info.bbox;
    const g = svgEl(doc, 'g', `d2-ann-badge${list.every((a) => a.resolved) ? ' d2-ann-badge--resolved' : ''}`);
    g.setAttribute('transform', `translate(${num(b.x + b.w - 2)} ${num(b.y - 2)})`);
    g.setAttribute('role', 'button');
    g.setAttribute('tabindex', '0');
    g.setAttribute('aria-label', `${list.length} annotation${list.length === 1 ? '' : 's'} on ${ariaText(key, 200)}`);
    const firstColor = safeColor(list.find((a) => a.color !== undefined)?.color);
    if (firstColor !== undefined) g.style.setProperty('--d2-ann-color', firstColor);
    const circle = svgEl(doc, 'circle');
    circle.setAttribute('r', '8');
    circle.setAttribute('cx', '0'); circle.setAttribute('cy', '0');
    circle.setAttribute('class', 'd2-ann-badge-dot');
    g.appendChild(circle);
    const text = svgEl(doc, 'text');
    text.textContent = String(list.length);   // number only
    text.setAttribute('class', 'd2-ann-badge-num');
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('dominant-baseline', 'central');
    text.setAttribute('x', '0'); text.setAttribute('y', '0');
    g.appendChild(text);

    const open = (ev: Event): void => {
      ev.stopPropagation();
      ev.preventDefault();
      g.dispatchEvent(new CustomEvent(ANNOTATION_OPEN_EVENT, { bubbles: true, detail: { key } }));
    };
    g.addEventListener('click', open);
    g.addEventListener('keydown', (ev) => { const k = (ev as KeyboardEvent).key; if (k === 'Enter' || k === ' ') open(ev); });

    layer.appendChild(g);
  }

  if (layer.childNodes.length > 0) view.overlay.appendChild(layer);
}

export function clearAnnotationBadges(view: DiagramView): void {
  removeLayer(view.overlay, ANNOTATION_LAYER);
}

// ===========================================================================
// drawing
// ===========================================================================

function drawHighlight(layer: SVGGElement, view: DiagramView, h: Highlight, target: Target): void {
  const info = infoFor(view, target.path);
  if (!info) return;   // unmatched target: no ring; surfaced as `unmatchedTargets` upstream
  const doc = layer.ownerDocument ?? document;
  const b = info.bbox;
  const pad = 4;
  const g = svgEl(doc, 'g', `d2-hl d2-hl--${h.style}`);
  g.setAttribute('data-highlight-id', h.id);

  const ring = svgEl(doc, 'rect', 'd2-hl-ring');
  ring.setAttribute('x', num(b.x - pad)); ring.setAttribute('y', num(b.y - pad));
  ring.setAttribute('width', num(Math.max(0, b.w + pad * 2))); ring.setAttribute('height', num(Math.max(0, b.h + pad * 2)));
  ring.setAttribute('rx', '5'); ring.setAttribute('fill', 'none');
  g.appendChild(ring);

  // message badge (top-right)
  if (h.message && h.message !== '') {
    const label = svgEl(doc, 'g', 'd2-hl-badge');
    label.setAttribute('transform', `translate(${num(b.x + b.w)} ${num(b.y - 6)})`);
    const c = svgEl(doc, 'circle'); c.setAttribute('r', '4'); c.setAttribute('class', 'd2-hl-badge-dot');
    label.appendChild(c);
    const title = svgEl(doc, 'title');
    title.textContent = ariaText(h.message, 500);   // accessible; plain text
    label.appendChild(title);
    g.appendChild(label);
  }

  layer.appendChild(g);
}

function isActiveHighlight(h: Highlight): boolean {
  if (!h || h.targets === undefined || h.targets.length === 0) return false;
  if (h.dismissedAt !== undefined && h.dismissedAt !== '') return false;
  if (h.expiresAt !== undefined && h.expiresAt !== '') {
    const t = new Date(h.expiresAt).getTime();
    if (!Number.isNaN(t) && t <= Date.now()) return false;
  }
  return true;
}

// ===========================================================================
// layer management + redraw on view change
// ===========================================================================

function removeLayer(overlay: Element, className: string): void {
  for (const child of Array.from(overlay.children)) {
    if (child.getAttribute('class') === className || child.classList.contains(className)) overlay.removeChild(child);
  }
}


function num(n: number): string { return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : '0'; }


function safeColor(c: string | undefined): string | undefined {
  if (c === undefined) return undefined;
  if (c.startsWith('#') && /^#[0-9a-fA-F]{6}$/.test(c)) return c;
  return ['red','orange','yellow','green','blue','purple','pink','gray'].includes(c.toLowerCase()) ? c.toLowerCase() : undefined;
}
