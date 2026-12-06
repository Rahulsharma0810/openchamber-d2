import { describe, expect, it, vi } from 'vitest';
import type { DiagramView, ElementInfo } from '@shared/contracts';
import type { TargetKind } from '@shared/types';
import { NAMED_COLORS } from '@shared/constants';
import { Selection } from './selection';
import { makeAskContext } from './ask';
import { renderColourPicker } from './annotation-panel';

const SVG_NS = 'http://www.w3.org/2000/svg';

function keyClass(key: string): string {
  // base64 (UTF-8) class carrying the D2 key, matching decodeKeyClass.
  const bytes = new TextEncoder().encode(key);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function el(key: string, kind: TargetKind, label: string, extra?: Partial<ElementInfo>): ElementInfo {
  const g = document.createElementNS(SVG_NS, 'g') as SVGGElement;
  g.setAttribute('class', keyClass(key));
  const info: ElementInfo = {
    key, kind, label,
    bbox: { x: 0, y: 0, w: 10, h: 10 },
    element: g,
    sourceRange: null,
    ...extra,
  };
  return info;
}

function mkView(elements: ElementInfo[], opts?: Partial<DiagramView>): DiagramView {
  const svg = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
  const overlay = document.createElementNS(SVG_NS, 'g') as SVGGElement;
  overlay.setAttribute('class', 'd2-overlay');
  svg.appendChild(overlay);
  for (const e of elements) svg.appendChild(e.element);
  document.body.appendChild(svg);
  const map = new Map<string, ElementInfo>(elements.map((e) => [e.key, e]));
  return {
    diagramId: 'd1',
    file: 'a.d2',
    source: 'a -> b',
    sourceHash: 'sha256:x',
    svg, overlay, elements: map,
    engine: 'wasm',
    resolveTarget: () => undefined,
    elementAt: () => undefined, // force interaction-layer fallback resolution
    neighbours: () => ({ in: [], out: [] }), // under-reporting render layer
    scrollIntoView: () => {},
    onViewChange: () => () => {},
    ...opts,
  } as unknown as DiagramView;
}

describe('fix #2: mouse click on keyed SVG opens actions popover', () => {
  it('resolves keyed <g> from a nested <text> target via closest()/class scan', () => {
    const node = el('a', 'node', 'API gateway');
    const text = document.createElementNS(SVG_NS, 'text');
    text.textContent = 'API gateway';
    node.element.appendChild(text);
    const view = mkView([node]);

    const onOpen = vi.fn();
    const onSelect = vi.fn();
    const sel = new Selection(document, { onSelect, onOpen, onClose: () => {}, onKey: () => {} });
    sel.attach(view);

    // click on the nested <text>, not the keyed <g>
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'target', { value: text });
    // dispatch real event on the text node
    text.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0]?.[0]?.key).toBe('a');
    sel.destroy();
  });

  it('overlay is non-interactive (pointer-events=none) and selection layer does not intercept', () => {
    const node = el('a', 'node', 'X');
    const view = mkView([node]);
    const sel = new Selection(document, { onSelect: () => {}, onOpen: () => {}, onClose: () => {}, onKey: () => {} });
    sel.attach(view);
    expect(view.overlay.getAttribute('pointer-events')).toBe('none');
    sel.select('a');
    const layer = view.overlay.querySelector('.d2-layer-selection');
    expect(layer?.getAttribute('pointer-events')).toBe('none');
    sel.destroy();
  });
});

describe('fix #3: Ask prompt label + neighbours', () => {
  it('label falls back to SVG <text> when element-index label is empty', () => {
    const node = el('a', 'node', '');
    const text = document.createElementNS(SVG_NS, 'text');
    text.textContent = 'API gateway';
    node.element.appendChild(text);
    const view = mkView([node]);
    const ctx = makeAskContext(view, 'a', 'q', undefined, null);
    expect(ctx.element.label).toBe('API gateway');
  });

  it('NEIGHBOURS out/in computed from edges even when view.neighbours is empty', () => {
    const a = el('a', 'node', 'A');
    const b = el('b', 'node', 'B');
    const edge = el('(a -> b)[0]', 'edge', '', { src: 'a', dst: 'b' });
    const view = mkView([a, b, edge], { neighbours: () => ({ in: [], out: [] }) });
    const ctx = makeAskContext(view, 'a', 'q', undefined, null);
    expect(ctx.neighbours.out).toContain('b');
    expect(ctx.neighbours.in).not.toContain('b');
    // and incoming for the destination
    const ctxB = makeAskContext(view, 'b', 'q', undefined, null);
    expect(ctxB.neighbours.in).toContain('a');
  });
});

describe('fix #10: colour swatches render visible colours', () => {
  it('renders one swatch per named colour with data-color + inline background', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const picker = renderColourPicker(document, 'd2-color-test', undefined, () => {});
    host.appendChild(picker);
    const fieldset = host.querySelector('.d2-color-picker')!;
    const swatches = Array.from(fieldset.querySelectorAll('.d2-swatch')) as HTMLElement[];
    expect(swatches.length).toBe(NAMED_COLORS.length);
    const first = swatches[0]!;
    expect(first.getAttribute('data-color')).toBe(NAMED_COLORS[0]);
    expect(first.style.width).toBe('24px');
    expect(first.style.height).toBe('24px');
    const bg = first.style.getPropertyValue('background-color') || first.style.background;
    expect(bg).not.toBe('');
    expect(bg).not.toBe('transparent');
    // injected stylesheet present
    expect(document.getElementById('d2-swatch-styles')).toBeTruthy();
  });
});
