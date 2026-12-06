// SVG / PNG export with the documented fallback chain (DESIGN.md §8.4).
// The exported SVG is the sanitised diagram, viewport transform reset, host
// token variables inlined, and interaction overlays stripped unless asked for.

import type { DiagramView, ExportOutcome } from '@shared/contracts';
import { sanitizeSvg } from './sanitize';

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

export interface ExportOptions {
  includeAnnotations?: boolean;
  pngScale?: 1 | 2 | 3;
  transparent?: boolean;
  filename?: string;
  mode?: 'writeFile' | 'download' | 'clipboard' | 'modal';
  writeFile?: (p: string, c: string) => Promise<unknown>;
  toast?: (a: { kind: 'info' | 'success' | 'error'; message: string }) => void;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function baseName(view: DiagramView): string {
  if (view.file) {
    const last = view.file.split('/').pop() ?? 'diagram';
    const stem = last.replace(/\.d2$/, '').replace(/\.svg$/, '');
    if (stem) return stem;
  }
  return 'diagram';
}

/** Interaction-only markers never belong in an export. */
function stripInteractionMarks(root: SVGSVGElement): void {
  root.querySelectorAll('.d2-selected, .d2-highlight, .d2-annotation').forEach((el) => {
    for (const cls of ['d2-selected', 'd2-highlight', 'd2-annotation']) el.classList.remove(cls);
    el.removeAttribute('data-d2-selected');
    el.removeAttribute('aria-selected');
    el.removeAttribute('tabindex');
  });
  root.querySelectorAll('[data-d2-selected]').forEach((el) => el.removeAttribute('data-d2-selected'));
}

function cloneForExport(view: DiagramView, includeAnnotations: boolean): SVGSVGElement {
  const clone = view.svg.cloneNode(true) as SVGSVGElement;
  if (!includeAnnotations) clone.querySelectorAll('.d2-overlay').forEach((el) => el.remove());
  stripInteractionMarks(clone);
  return clone;
}

/** Serialise a live SVG to a standalone document (viewport transform reset). */
export function serializeSvg(svg: SVGSVGElement): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', SVG_NS);
  if (!clone.getAttribute('xmlns:xlink')) clone.setAttribute('xmlns:xlink', XLINK_NS);
  clone.removeAttribute('tabindex');
  clone.style.cursor = '';
  const content = clone.querySelector('.d2-viewport-content');
  content?.removeAttribute('transform');
  const vb = (clone.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb.every((n) => Number.isFinite(n))) {
    if (!clone.getAttribute('width')) clone.setAttribute('width', String(vb[2]));
    if (!clone.getAttribute('height')) clone.setAttribute('height', String(vb[3]));
  }
  const doc = svg.ownerDocument;
  const rootStyle = doc.documentElement.style;
  const decls: string[] = [];
  for (let i = 0; i < rootStyle.length; i++) {
    const prop = rootStyle.item(i);
    if (prop.startsWith('--')) decls.push(`${prop}:${rootStyle.getPropertyValue(prop)}`);
  }
  if (decls.length > 0) {
    // Inline on the root (a `style` attribute): the sanitiser confines `<style>` rules to descendants.
    const existing = (clone.getAttribute('style') ?? '').trim().replace(/;$/, '');
    clone.setAttribute('style', [existing, ...decls].filter(Boolean).join(';'));
  }
  return new XMLSerializer().serializeToString(clone);
}

/** Thrown when an export cannot be produced from sanitised SVG. The raw serialisation is never emitted. */
export class ExportSanitizeError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'ExportSanitizeError';
  }
}

/**
 * Sanitised SVG text for export / copy, or null when sanitising rejects the diagram
 * (fail closed: no raw fallback).
 */
export function sanitizedSvgText(view: DiagramView, includeAnnotations: boolean): string | null {
  const clean = sanitizeSvg(serializeSvg(cloneForExport(view, includeAnnotations)));
  return clean.svg !== '' ? clean.svg : null;
}

function sanitizedExport(view: DiagramView, includeAnnotations: boolean): string {
  const text = sanitizedSvgText(view, includeAnnotations);
  if (text === null) throw new ExportSanitizeError('the diagram was rejected by the SVG sanitiser (too large or unsafe content), so it was not exported');
  return text;
}

function downloadBlob(blob: Blob, filename: string): boolean {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return false;
  const root = document.body ?? document.documentElement;
  if (!root) return false;
  let url = '';
  try {
    url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    // `download` filename only (no path); `noopener` + rel for safety.
    a.setAttribute('download', filename);
    a.download = filename;
    a.rel = 'noopener';
    a.target = '_self';
    a.style.display = 'none';
    a.style.position = 'absolute';
    root.appendChild(a);
    a.click();
    a.remove();
    // Revoke on a later tick so a sandboxed/async downloader can finish reading
    // the object URL; do NOT revoke synchronously (that drops the download).
    const revoke = (): void => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } };
    if (typeof setTimeout === 'function') setTimeout(revoke, 10000);
    return true;
  } catch {
    if (url) { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }
    return false;
  }
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

async function copyPng(blob: Blob): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard || typeof ClipboardItem === 'undefined') return false;
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return true;
  } catch {
    return false;
  }
}

/** Export the diagram as SVG text. */
export async function exportSvg(view: DiagramView, opts: ExportOptions): Promise<ExportOutcome> {
  let text: string;
  try {
    text = sanitizedExport(view, opts.includeAnnotations === true);
  } catch (err) {
    opts.toast?.({ kind: 'error', message: `SVG export failed: ${messageOf(err)}` });
    return { ok: false, method: 'none', reason: messageOf(err) };
  }
  const filename = opts.filename ?? `${baseName(view)}.svg`;
  const mode = opts.mode;
  if ((mode === undefined || mode === 'writeFile') && opts.writeFile) {
    try {
      await opts.writeFile(filename, text);
      opts.toast?.({ kind: 'success', message: `Saved ${filename}` });
      return { ok: true, method: 'writeFile', path: filename };
    } catch (err) {
      opts.toast?.({ kind: 'error', message: `Could not save ${filename}: ${messageOf(err)}` });
      if (mode === 'writeFile') return { ok: false, method: 'writeFile', reason: messageOf(err) };
    }
  }
  if (mode === undefined || mode === 'download') {
    if (downloadBlob(new Blob([text], { type: 'image/svg+xml;charset=utf-8' }), filename)) {
      return { ok: true, method: 'download', path: filename };
    }
    if (mode === 'download') return { ok: false, method: 'download', reason: 'downloads are not available here' };
  }
  if (mode === undefined || mode === 'clipboard') {
    if (await copyText(text)) return { ok: true, method: 'clipboard' };
    if (mode === 'clipboard') return { ok: false, method: 'clipboard', reason: 'clipboard is not available here' };
  }
  return { ok: false, method: 'modal', reason: 'Choose a destination for the SVG export' };
}

/** Export the diagram as a PNG (canvas rasterisation of the sanitised SVG). */
export async function exportPng(view: DiagramView, opts: ExportOptions): Promise<ExportOutcome> {
  let text: string;
  try {
    text = sanitizedExport(view, opts.includeAnnotations === true);
  } catch (err) {
    opts.toast?.({ kind: 'error', message: `PNG export failed: ${messageOf(err)}` });
    return { ok: false, method: 'none', reason: messageOf(err) };
  }
  const filename = opts.filename ?? `${baseName(view)}.png`;
  let blob: Blob;
  try {
    blob = await rasterizePng(text, {
      scale: opts.pngScale ?? 1,
      transparent: opts.transparent === true,
    });
  } catch (err) {
    const reason = messageOf(err);
    opts.toast?.({ kind: 'error', message: `PNG export failed: ${reason}` });
    return { ok: false, method: 'modal', reason };
  }
  const mode = opts.mode;
  if (mode === 'writeFile') {
    return { ok: false, method: 'writeFile', reason: 'PNG is binary; the host writeFile API only accepts text' };
  }
  if (mode === undefined || mode === 'download') {
    if (downloadBlob(blob, filename)) return { ok: true, method: 'download', path: filename };
    if (mode === 'download') return { ok: false, method: 'download', reason: 'downloads are not available here' };
  }
  if (mode === undefined || mode === 'clipboard') {
    if (await copyPng(blob)) return { ok: true, method: 'clipboard' };
    if (mode === 'clipboard') return { ok: false, method: 'clipboard', reason: 'image clipboard is not available here' };
  }
  return { ok: false, method: 'modal', reason: 'Downloads and image copy are unavailable here, so the PNG is shown for manual saving.', blob };
}

function readViewBox(svg: string): { width: number; height: number } | null {
  const m = /viewBox\s*=\s*["']([^"']+)["']/.exec(svg);
  if (!m || !m[1]) return null;
  const parts = m[1].split(/[\s,]+/).map(Number);
  if (parts.length !== 4) return null;
  const w = parts[2] ?? 0;
  const h = parts[3] ?? 0;
  return w > 0 && h > 0 ? { width: w, height: h } : null;
}

/** Rasterise sanitised SVG text to a PNG blob using an offscreen canvas. */
export async function rasterizePng(svg: string, opts: { scale: number; transparent: boolean }): Promise<Blob> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    throw new Error('PNG export needs a browser canvas');
  }
  const box = readViewBox(svg) ?? { width: 800, height: 600 };
  const scale = Math.max(0.25, Math.min(4, Number.isFinite(opts.scale) ? opts.scale : 1));
  const maxDim = 16384;
  let width = Math.max(1, Math.round(box.width * scale));
  let height = Math.max(1, Math.round(box.height * scale));
  const over = Math.max(width / maxDim, height / maxDim);
  if (over > 1) {
    width = Math.max(1, Math.round(width / over));
    height = Math.max(1, Math.round(height / over));
  }
  const blobUrl = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = new Image();
    img.decoding = 'sync';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('the SVG could not be rasterised'));
      img.src = blobUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas 2D context is not available');
    if (!opts.transparent) {
      const bg = getComputedStyle(document.documentElement).getPropertyValue('--oc-bg').trim();
      ctx.fillStyle = bg || '#ffffff';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(img, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('the canvas could not encode a PNG');
    return blob;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}
