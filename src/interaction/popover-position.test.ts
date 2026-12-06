import { describe, expect, it } from 'vitest';
import { computePopoverPosition, createPopover } from './popover';

const host = { left: 0, top: 0, width: 1000, height: 700 };
const size = { width: 240, height: 150 };

describe('computePopoverPosition (anchored to the clicked node, not the panel header)', () => {
  it('places the popover just below the node, centred on it', () => {
    const anchor = { left: 480, top: 300, width: 40, height: 20 };
    const p = computePopoverPosition(anchor, host, size);
    expect(p.placement).toBe('below');
    expect(p.top).toBe(300 + 20 + 8);
    expect(p.left).toBe(Math.round(500 - 120));
  });

  it('flips above when there is no room below', () => {
    const anchor = { left: 480, top: 640, width: 40, height: 20 };
    const p = computePopoverPosition(anchor, host, size);
    expect(p.placement).toBe('above');
    expect(p.top).toBe(640 - 8 - 150);
  });

  it('clamps inside the host at the left/right/top edges', () => {
    expect(computePopoverPosition({ left: 0, top: 100, width: 20, height: 20 }, host, size).left).toBe(8);
    expect(computePopoverPosition({ left: 990, top: 100, width: 10, height: 20 }, host, size).left).toBe(1000 - 240 - 8);
    const tall = computePopoverPosition({ left: 100, top: 0, width: 20, height: 20 }, { ...host, height: 120 }, size);
    expect(tall.top).toBeGreaterThanOrEqual(8);
  });

  it('uses host-relative coordinates when the host is offset in the viewport', () => {
    const offsetHost = { left: 300, top: 50, width: 800, height: 600 };
    const anchor = { left: 600, top: 250, width: 40, height: 20 };
    const p = computePopoverPosition(anchor, offsetHost, size);
    expect(p.top).toBe(250 - 50 + 20 + 8);
    expect(p.left).toBe(Math.round(600 - 300 + 20 - 120));
  });

  it('never returns a negative position for a popover larger than the host', () => {
    const p = computePopoverPosition({ left: 10, top: 10, width: 10, height: 10 }, { left: 0, top: 0, width: 100, height: 100 }, { width: 400, height: 400 });
    expect(p.left).toBeGreaterThanOrEqual(8);
    expect(p.top).toBeGreaterThanOrEqual(8);
  });
});

describe('createPopover anchor', () => {
  it('applies the computed left/top inline when the anchor and host have a layout', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    host.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    const anchor = document.createElement('div');
    anchor.getBoundingClientRect = () => ({ left: 400, top: 200, right: 440, bottom: 220, width: 40, height: 20, x: 400, y: 200, toJSON: () => ({}) }) as DOMRect;
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 200 });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 100 });
    try {
      const pop = createPopover({ host, doc: document, label: 'Actions', anchor });
      expect(pop.el.style.top).toBe('228px');
      expect(pop.el.style.left).toBe('320px');
      expect(pop.el.dataset.placement).toBe('below');
      pop.close();
    } finally {
      delete (HTMLElement.prototype as unknown as { offsetWidth?: unknown }).offsetWidth;
      delete (HTMLElement.prototype as unknown as { offsetHeight?: unknown }).offsetHeight;
      document.body.innerHTML = '';
    }
  });

  it('leaves the CSS default position when there is no layout (no anchor box)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const pop = createPopover({ host, doc: document, label: 'Actions' });
    expect(pop.el.style.top).toBe('');
    pop.close();
    document.body.innerHTML = '';
  });
});
