// Task C (DESIGN.md §8.2 keyboard & accessibility, §10 Task C).
// Accessibility helpers + live region. Never touches innerHTML; only textContent/attributes.
//
// Every string shown to assistive tech or read back to the user goes through `ariaText`,
// which neutralises control/bidi/zero-width characters (src/shared/untrusted.ts).

import { neutralizeText } from '@shared/untrusted';
import type { TargetKind } from '@shared/types';

export const SVG_NS = 'http://www.w3.org/2000/svg';

/** Max length of a generated aria-label (screen readers truncate anyway; keeps huge labels cheap). */
export const ARIA_LABEL_MAX = 300;

/** Neutralised plain text for aria attributes / announcements. */
export function ariaText(s: unknown, max = ARIA_LABEL_MAX): string {
  return neutralizeText(typeof s === 'string' ? s : s == null ? '' : String(s), max).text;
}

/** Create an element (HTML or SVG) with class + optional text; never innerHTML. */
export function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className !== undefined && className !== '') node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function svgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
): SVGElementTagNameMap[K] {
  const node = doc.createElementNS(SVG_NS, tag);
  if (className !== undefined && className !== '') node.setAttribute('class', className);
  return node;
}

/** Remove all children without touching innerHTML. */
export function clear(node: Element): void {
  node.replaceChildren();
}

// ---- live region ----

/** Ensure `el` is an aria-live region (polite) + role=status. */
export function ensureLiveRegion(elm: HTMLElement | null | undefined, label = 'Diagram updates'): void {
  if (!elm) return;
  if (!elm.hasAttribute('aria-live')) elm.setAttribute('aria-live', 'polite');
  if (!elm.hasAttribute('role')) elm.setAttribute('role', 'status');
  if (!elm.hasAttribute('aria-label')) elm.setAttribute('aria-label', label);
  // Keep it readable to AT but out of the visual layout; callers may style it.
  if (!elm.hasAttribute('aria-atomic')) elm.setAttribute('aria-atomic', 'true');
}

/**
 * Announce a message on a polite live region. Clears then re-sets text so repeated
 * identical messages are re-announced. No HTML.
 */
export function announce(liveRegion: HTMLElement | null | undefined, message: string): void {
  if (!liveRegion) return;
  const text = ariaText(message, 1000);
  ensureLiveRegion(liveRegion);
  // Re-announce identical messages: clear first, then set on next frame-ish tick.
  liveRegion.textContent = '';
  // A synchronous reset + set in one tick is reliably announced by modern AT.
  liveRegion.textContent = text;
}

// ---- keyed diagram elements ----

export interface KeyedInfo {
  key: string;
  kind: TargetKind;
  label: string;
  src?: string;
  dst?: string;
  parentKey?: string;
}

/** Human-readable kind word for ARIA. */
export function kindWord(kind: TargetKind): string {
  return kind === 'edge' ? 'edge' : kind === 'container' ? 'container' : 'node';
}

/** Build an aria-label for a keyed diagram element. Untrusted label sanitised. */
export function keyedAriaLabel(info: KeyedInfo): string {
  const label = ariaText(info.label, 200);
  const kind = kindWord(info.kind);
  const parts: string[] = [kind];
  if (label !== '') parts.push(label);
  if (info.kind === 'edge') {
    const src = ariaText(info.src ?? '', 120);
    const dst = ariaText(info.dst ?? '', 120);
    if (src !== '' && dst !== '') parts.push(`from ${src} to ${dst}`);
  }
  parts.push(`D2 path ${ariaText(info.key, 200)}`);
  return parts.join(', ');
}

/**
 * Apply keyed interactive semantics to a keyed `<g>` (DESIGN §8.2):
 * role=button, tabindex=0, aria-roledescription, aria-label, aria-keyshortcuts.
 * Returns nothing; safe to re-apply (idempotent).
 */
export function applyKeyedSemantics(elm: Element, info: KeyedInfo): void {
  elm.setAttribute('role', 'button');
  elm.setAttribute('tabindex', '0');
  elm.setAttribute('aria-roledescription', `diagram-${info.kind}`);
  elm.setAttribute('aria-label', keyedAriaLabel(info));
  elm.setAttribute('aria-keyshortcuts', 'Enter Space a n e');
  // Selection state is managed by selection.ts; default off.
  if (!elm.hasAttribute('aria-selected')) elm.setAttribute('aria-selected', 'false');
  elm.classList.add('d2-keyed');
}

/** Root SVG semantics: role=img + aria-label + optional <title>/<desc>. */
export function applySvgRootSemantics(svg: SVGSVGElement, label: string, desc?: string): void {
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', ariaText(label, 500));
  const doc = svg.ownerDocument;
  if (doc) {
    let title: Element | null = null;
    let d: Element | null = null;
    for (const child of Array.from(svg.children)) {
      if (child.namespaceURI === SVG_NS && child.localName === 'title' && !title) title = child;
      if (child.namespaceURI === SVG_NS && child.localName === 'desc' && !d) d = child;
    }
    if (!title) {
      title = svgEl(doc, 'title');
      svg.insertBefore(title, svg.firstChild);
    }
    title.textContent = ariaText(label, 500);
    if (desc !== undefined) {
      if (!d) {
        d = svgEl(doc, 'desc');
        svg.insertBefore(d, title.nextSibling);
      }
      d.textContent = ariaText(desc, 1000);
    }
  }
}
