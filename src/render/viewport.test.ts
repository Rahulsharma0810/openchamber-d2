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
