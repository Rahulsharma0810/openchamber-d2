import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createViewport } from './viewport';

const SVG_NS = 'http://www.w3.org/2000/svg';

function pointer(type: string, init: { id?: number; x?: number; y?: number; button?: number } = {}): Event {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: init.x ?? 0, clientY: init.y ?? 0, button: init.button ?? 0 });
  Object.defineProperty(ev, 'pointerId', { value: init.id ?? 1 });
  return ev;
}

function setup() {
  const svg = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
  const node = document.createElementNS(SVG_NS, 'g');
  svg.appendChild(node);
  document.body.appendChild(svg);
  const capture = vi.fn();
  const release = vi.fn();
  (svg as unknown as { setPointerCapture: unknown }).setPointerCapture = capture;
  (svg as unknown as { releasePointerCapture: unknown }).releasePointerCapture = release;
  const viewport = createViewport({ minZoom: 0.1, maxZoom: 10, dragThreshold: 4, reducedMotion: false });
  viewport.mount(svg);
  return { svg, node, capture, release, viewport };
}

describe('viewport pointer handling (real click on a node must reach the node)', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  it('does NOT capture the pointer on a plain press/release (capture retargets the click to the <svg>)', () => {
    const { svg, node, capture } = setup();
    const clicks: EventTarget[] = [];
    svg.addEventListener('click', (e) => { if (e.target) clicks.push(e.target); });
    node.dispatchEvent(pointer('pointerdown', { x: 50, y: 50 }));
    node.dispatchEvent(pointer('pointerup', { x: 50, y: 50 }));
    node.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(capture).not.toHaveBeenCalled();
    expect(clicks).toEqual([node]);
  });

  it('captures once only after the drag threshold is crossed, releases on pointerup', () => {
    const { svg, capture, release } = setup();
    svg.dispatchEvent(pointer('pointerdown', { x: 0, y: 0 }));
    svg.dispatchEvent(pointer('pointermove', { x: 2, y: 0 }));
    expect(capture).not.toHaveBeenCalled();
    svg.dispatchEvent(pointer('pointermove', { x: 20, y: 0 }));
    svg.dispatchEvent(pointer('pointermove', { x: 30, y: 0 }));
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(1);
    svg.dispatchEvent(pointer('pointerup', { x: 30, y: 0 }));
    expect(release).toHaveBeenCalledWith(1);
  });

  it('swallows the click that ends a drag, but not the next real click', () => {
    const { svg, node } = setup();
    const onClick = vi.fn();
    svg.addEventListener('click', onClick);
    svg.dispatchEvent(pointer('pointerdown', { x: 0, y: 0 }));
    svg.dispatchEvent(pointer('pointermove', { x: 30, y: 0 }));
    svg.dispatchEvent(pointer('pointerup', { x: 30, y: 0 }));
    svg.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(onClick).not.toHaveBeenCalled();
    node.dispatchEvent(pointer('pointerdown', { x: 5, y: 5 }));
    node.dispatchEvent(pointer('pointerup', { x: 5, y: 5 }));
    node.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe('viewport auto-fit on container resize', () => {
  let rootRect = { width: 500, height: 300 };
  let observerCallback: ((entries: Array<{ contentRect: { width: number; height: number } }>) => void) | null = null;
  const win = window as unknown as { ResizeObserver?: unknown };
  const originalRO = win.ResizeObserver;
  const box = (w: number, h: number): DOMRect => ({ left: 0, top: 0, right: w, bottom: h, width: w, height: h, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

  /** Mount, then stub layout on the instances: content is a fixed 100x100 box, the svg viewport is `rootRect`. */
  const setupLaidOut = () => {
    const s = setup();
    const content = s.svg.querySelector('.d2-viewport-content') as unknown as Record<string, unknown>;
    content.getBBox = () => ({ x: 0, y: 0, width: 100, height: 100 });
    content.getBoundingClientRect = () => box(100, 100);
    (s.svg as unknown as Record<string, unknown>).getBoundingClientRect = () => box(rootRect.width, rootRect.height);
    return s;
  };

  beforeEach(() => {
    rootRect = { width: 500, height: 300 };
    observerCallback = null;
    win.ResizeObserver = class {
      constructor(cb: typeof observerCallback) { observerCallback = cb; }
      observe(): void { /* noop */ }
      disconnect(): void { /* noop */ }
    };
  });

  afterEach(() => {
    win.ResizeObserver = originalRO;
    document.body.innerHTML = '';
  });

  const resize = (w: number, h: number): void => {
    rootRect = { width: w, height: h };
    observerCallback?.([{ contentRect: { width: w, height: h } }]);
  };

  it('re-fits when the container resizes (first Fit ran before the panel had its final size)', () => {
    const { viewport } = setupLaidOut();
    resize(500, 300);
    expect(viewport.getState().zoom).toBeCloseTo(Math.min((500 - 48) / 100, (300 - 48) / 100), 5);
    resize(1000, 600);
    expect(viewport.getState().zoom).toBeCloseTo(Math.min((1000 - 48) / 100, (600 - 48) / 100), 5);
    resize(260, 200);
    expect(viewport.getState().zoom).toBeCloseTo(Math.min((260 - 48) / 100, (200 - 48) / 100), 5);
  });

  it('stops auto-fitting after a user pan or zoom; Fit turns it back on', () => {
    const { viewport } = setupLaidOut();
    resize(500, 300);
    viewport.panBy(10, 10);
    const before = viewport.getState();
    resize(1000, 600);
    expect(viewport.getState()).toEqual(before);
    viewport.fit();
    expect(viewport.getState().zoom).toBeCloseTo(Math.min((1000 - 48) / 100, (600 - 48) / 100), 5);
    resize(500, 300);
    expect(viewport.getState().zoom).toBeCloseTo(Math.min((500 - 48) / 100, (300 - 48) / 100), 5);
    viewport.zoomBy(1.5);
    const zoomed = viewport.getState();
    resize(800, 800);
    expect(viewport.getState()).toEqual(zoomed);
  });

  it('restoring the identical state after a re-render keeps auto-fit on', () => {
    const { viewport } = setupLaidOut();
    resize(500, 300);
    viewport.setState(viewport.getState());
    resize(1000, 600);
    expect(viewport.getState().zoom).toBeCloseTo(Math.min((1000 - 48) / 100, (600 - 48) / 100), 5);
  });
});
