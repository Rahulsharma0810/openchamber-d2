import { describe, expect, it } from 'vitest';
import { computeFit, createViewport } from './viewport';

describe('computeFit (fix-render #8)', () => {
  it('scales a small diagram up to fill the viewport and centres it', () => {
    const r = computeFit({
      viewW: 100, viewH: 100,
      baseW: 50, baseH: 50, baseLeft: 0, baseTop: 0,
      boxX: 0, boxY: 0, sTotal: 1, boxW: 50, boxH: 50,
      margin: 24, minZoom: 0.1, maxZoom: 10,
    });
    // available = 100 - 48 = 52 -> zoom = 52/50 = 1.04
    expect(r.zoom).toBeCloseTo(1.04, 5);
    const renderedW = 50 * r.zoom;
    const renderedH = 50 * r.zoom;
    // centred: left == (viewW - renderedW)/2
    expect(r.x).toBeCloseTo((100 - renderedW) / 2, 5);
    expect(r.y).toBeCloseTo((100 - renderedH) / 2, 5);
  });

  it('scales a large diagram down to fit', () => {
    const r = computeFit({
      viewW: 100, viewH: 100,
      baseW: 1000, baseH: 1000, baseLeft: 0, baseTop: 0,
      boxX: 0, boxY: 0, sTotal: 1, boxW: 1000, boxH: 1000,
      margin: 24, minZoom: 0.001, maxZoom: 10,
    });
    expect(r.zoom).toBeCloseTo(52 / 1000, 5);
  });

  it('respects clamped min/max zoom', () => {
    const r = computeFit({
      viewW: 100, viewH: 100,
      baseW: 1, baseH: 1, baseLeft: 0, baseTop: 0,
      boxX: 0, boxY: 0, sTotal: 1, boxW: 1, boxH: 1,
      margin: 24, minZoom: 0.5, maxZoom: 2,
    });
    expect(r.zoom).toBe(2); // would be 52, clamped to maxZoom
  });

  it('accounts for rendered-px-per-local-unit (nested svg / viewBox / CSS scaling)', () => {
    // rendered is 2x local units (sTotal=2); content is local 50x50 -> rendered 100x100.
    const r = computeFit({
      viewW: 200, viewH: 200,
      baseW: 100, baseH: 100, baseLeft: 10, baseTop: 10,
      boxX: 0, boxY: 0, sTotal: 2, boxW: 50, boxH: 50,
      margin: 24, minZoom: 0.001, maxZoom: 100,
    });
    // available=152; rendered base=100 -> zoom=1.52; rendered=152; centred ~24
    expect(r.zoom).toBeCloseTo(1.52, 5);
    // re-solve renderedLeft = baseLeft - sTotal*boxX + sTotal*(zoom*boxX + x); want (viewW-renderedW)/2
    const renderedW = 100 * r.zoom;
    expect(2 * (0 + r.x)).toBeCloseTo((200 - renderedW) / 2 - 10, 4);
  });

  it('never returns NaN', () => {
    const r = computeFit({
      viewW: 0, viewH: 0, baseW: 0, baseH: 0, baseLeft: 0, baseTop: 0,
      boxX: 0, boxY: 0, sTotal: 0, boxW: 0, boxH: 0, margin: 24, minZoom: 0.1, maxZoom: 10,
    });
    expect(Number.isFinite(r.zoom)).toBe(true);
    expect(Number.isFinite(r.x)).toBe(true);
    expect(Number.isFinite(r.y)).toBe(true);
  });
});

describe('computeFit centring + insets (panel fill)', () => {
  const base = { baseLeft: 0, baseTop: 0, boxX: 0, boxY: 0, sTotal: 1, margin: 24, minZoom: 0.1, maxZoom: 10 };
  it('wide diagram in a tall panel: uses full width and is centred vertically', () => {
    const r = computeFit({ ...base, viewW: 600, viewH: 800, baseW: 500, baseH: 200, boxW: 500, boxH: 200 });
    expect(r.zoom).toBeCloseTo((600 - 48) / 500, 5);                  // width-limited: fills the width minus padding
    expect(r.x).toBeCloseTo((600 - 500 * r.zoom) / 2, 5);
    expect(r.y).toBeCloseTo((800 - 200 * r.zoom) / 2, 5);             // centred, not stuck at the top
  });
  it('tall diagram in a wide panel: uses full height and is centred horizontally', () => {
    const r = computeFit({ ...base, viewW: 900, viewH: 400, baseW: 100, baseH: 600, boxW: 100, boxH: 600 });
    expect(r.zoom).toBeCloseTo((400 - 48) / 600, 5);
    expect(r.x).toBeCloseTo((900 - 100 * r.zoom) / 2, 5);
    expect(r.y).toBeCloseTo((400 - 600 * r.zoom) / 2, 5);
  });
  it('keeps clear of the floating toolbar inset and centres in the free area', () => {
    const r = computeFit({ ...base, viewW: 600, viewH: 400, baseW: 100, baseH: 400, boxW: 100, boxH: 400, insetTop: 50 });
    expect(r.zoom).toBeCloseTo((400 - 50 - 48) / 400, 5);
    const h = 400 * r.zoom;
    expect(r.y).toBeCloseTo(50 + (350 - h) / 2, 5);
    expect(r.y).toBeGreaterThanOrEqual(50 + 24 - 1e-6);               // never under the toolbar
  });
});

describe('viewport auto-fit settles until the user interacts', () => {
  type RoCb = () => void;
  function setup() {
    const cbs: RoCb[] = [];
    const rafs: Array<() => void> = [];
    const win = window as unknown as { ResizeObserver?: unknown; requestAnimationFrame: (f: () => void) => number };
    const origRO = win.ResizeObserver; const origRaf = win.requestAnimationFrame;
    win.ResizeObserver = class { constructor(cb: RoCb) { cbs.push(cb); } observe() {} disconnect() {} unobserve() {} };
    win.requestAnimationFrame = (f) => { rafs.push(f); return rafs.length; };
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement;
    svg.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'rect'));
    document.body.appendChild(svg);
    let size = { w: 600, h: 300 };                                     // panel not at its final size yet
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: size.w, height: size.h, right: size.w, bottom: size.h, x: 0, y: 0, toJSON() {} }) as DOMRect;
    const g = (): SVGGElement => svg.querySelector('g.d2-viewport-content') as SVGGElement;
    // the content is 500x200 local units rendered 1:1; its client rect is the (untransformed) box + our transform
    const patchContent = (): void => {
      const el = g() as unknown as { getBBox: () => unknown; getBoundingClientRect: () => DOMRect };
      el.getBBox = () => ({ x: 0, y: 0, width: 500, height: 200 });
      el.getBoundingClientRect = () => {
        const t = /translate\(([-\d.e]+) ([-\d.e]+)\) scale\(([-\d.e]+)\)/.exec((el as unknown as Element).getAttribute('transform') ?? '');
        const [x, y, z] = t ? [Number(t[1]), Number(t[2]), Number(t[3])] : [0, 0, 1];
        return { left: x, top: y, width: 500 * z, height: 200 * z, right: x + 500 * z, bottom: y + 200 * z, x, y, toJSON() {} } as DOMRect;
      };
    };
    const v = createViewport({ minZoom: 0.1, maxZoom: 10, dragThreshold: 4, reducedMotion: false });
    return {
      svg, v, g,
      mount() { v.mount(svg); patchContent(); },
      resize(w: number, h: number) { size = { w, h }; for (const cb of cbs) cb(); },
      frames() { while (rafs.length) rafs.shift()!(); },
      restore() {
        win.ResizeObserver = origRO; win.requestAnimationFrame = origRaf;
        v.destroy(); svg.remove();
      },
    };
  }

  it('re-fits and centres on both axes when the panel grows after the first fit; stops after a pan', () => {
    const t = setup();
    try {
      t.mount();
      t.v.fit();
      let s = t.v.getState();
      expect(s.zoom).toBeCloseTo((600 - 48) / 500, 3);
      expect(s.y).toBeCloseTo((300 - 200 * s.zoom) / 2, 3);

      t.resize(600, 800);                                              // panel reaches its final height
      s = t.v.getState();
      expect(s.zoom).toBeCloseTo((600 - 48) / 500, 3);
      expect(s.y).toBeCloseTo((800 - 200 * s.zoom) / 2, 3);            // centred in the tall panel, not stuck at the top

      t.v.panBy(30, 10);                                               // user pans: auto-fit stops
      const panned = t.v.getState();
      t.resize(900, 900); t.frames();
      expect(t.v.getState()).toEqual(panned);

      t.v.fit();                                                       // Fit button re-arms it
      expect(t.v.getState().zoom).toBeCloseTo((900 - 48) / 500, 3);
    } finally { t.restore(); }
  });

  it('a user zoom also stops auto-fit', () => {
    const t = setup();
    try {
      t.mount(); t.v.fit();
      t.v.zoomBy(1.5);
      const z = t.v.getState();
      t.resize(900, 900); t.frames();
      expect(t.v.getState()).toEqual(z);
    } finally { t.restore(); }
  });
});

describe('viewport', () => {
  it('sets preserveAspectRatio=xMidYMid meet on mount (fix-render #8, not D2 xMinYMin top-left)', () => {
    const v = createViewport({ minZoom: 0.1, maxZoom: 10, dragThreshold: 4, reducedMotion: false });
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    document.body.appendChild(svg);
    v.mount(svg as SVGSVGElement);
    expect(svg.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet');
    expect(svg.querySelector('g.d2-viewport-content')).not.toBeNull();
    v.destroy();
    svg.remove();
  });
});
