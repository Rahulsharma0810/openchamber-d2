import { describe, expect, it } from 'vitest';
import type { DiagramView } from '@shared/contracts';
import { SANITIZE_MAX_ELEMENTS } from '@shared/constants';
import { exportPng, exportSvg, sanitizedSvgText, serializeSvg } from './export';

const SVG_NS = 'http://www.w3.org/2000/svg';

function view(childCount: number, file = 'diagrams/arch.d2'): DiagramView {
  const svg = document.createElementNS(SVG_NS, 'svg') as SVGSVGElement;
  svg.setAttribute('viewBox', '0 0 10 10');
  for (let i = 0; i < childCount; i++) svg.appendChild(document.createElementNS(SVG_NS, 'g'));
  return { file, svg } as unknown as DiagramView;
}

describe('export is fail-closed', () => {
  it('exports sanitised SVG for a normal diagram (download/clipboard/modal chain reaches the modal here)', async () => {
    const v = view(3);
    const text = sanitizedSvgText(v, false);
    expect(text).toContain('<svg');
    expect(text).toContain('d2-scope');
    const out = await exportSvg(v, { mode: 'clipboard' });
    expect(out.method).toBe('clipboard');
  });

  it('never returns the raw serialisation when the sanitiser rejects an over-limit diagram', async () => {
    const huge = view(SANITIZE_MAX_ELEMENTS + 10);
    expect(serializeSvg(huge.svg)).toContain('<g'); // the raw text exists…
    expect(sanitizedSvgText(huge, false)).toBeNull(); // …but is never offered for export
    const svgOut = await exportSvg(huge, {});
    expect(svgOut).toMatchObject({ ok: false, method: 'none' });
    expect(svgOut.blob).toBeUndefined();
    const written: string[] = [];
    const out2 = await exportSvg(huge, { writeFile: async (_p, c) => { written.push(c); } });
    expect(out2.ok).toBe(false);
    expect(written).toEqual([]);
    const pngOut = await exportPng(huge, {});
    expect(pngOut).toMatchObject({ ok: false, method: 'none' });
  });

  it('inlines host token variables as a root style attribute, which the sanitiser keeps', () => {
    document.documentElement.style.setProperty('--oc-bg', '#101010');
    try {
      const text = sanitizedSvgText(view(1), false) ?? '';
      expect(text).toContain('--oc-bg:#101010');
      expect(text).not.toMatch(/<style/);
    } finally {
      document.documentElement.style.removeProperty('--oc-bg');
    }
  });
});

// fix-render #6: PNG export filename is `<stem>.png`, never `<stem>.svg.png`.
describe('PNG export filename', () => {
  it('names the PNG `<stem>.png` (not `<stem>.svg.png`) and strips `.d2`/`.svg`', async () => {
    const v = view(1, 'architecture.d2');
    // stub canvas rasterisation so we reach downloadBlob
    const ctx = { fillRect() {}, drawImage() {}, set fillStyle(_v: string) {} };
    const canvasProto = HTMLCanvasElement.prototype as unknown as { getContext: () => unknown; toBlob: (cb: (b: Blob) => void) => void };
    const origGet = canvasProto.getContext;
    const origToBlob = canvasProto.toBlob;
    canvasProto.getContext = () => ctx;
    canvasProto.toBlob = (cb) => cb(new Blob(['x'], { type: 'image/png' }));
    const OrigImage = globalThis.Image;
    (globalThis as unknown as { Image: unknown }).Image = class {
      decoding = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_v: string) { queueMicrotask(() => this.onload?.()); }
    };
    const origCreate = document.createElement.bind(document);
    const origCreateObjectURL = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let downloadedName = '';
    URL.createObjectURL = () => 'blob:test';
    URL.revokeObjectURL = () => undefined;
    document.createElement = ((tag: string) => {
      const el = origCreate(tag);
      if (tag === 'a') (el as HTMLAnchorElement).click = () => { downloadedName = (el as HTMLAnchorElement).download; };
      return el;
    }) as typeof document.createElement;
    try {
      const out = await exportPng(v, { mode: 'download' });
      expect(out.ok).toBe(true);
      expect((out as { path?: string }).path).toBe('architecture.png');
      expect(downloadedName).toBe('architecture.png');
      expect(downloadedName.endsWith('.svg.png')).toBe(false);
    } finally {
      canvasProto.getContext = origGet;
      canvasProto.toBlob = origToBlob;
      (globalThis as unknown as { Image: unknown }).Image = OrigImage;
      document.createElement = origCreate;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevoke;
    }
  });
});
