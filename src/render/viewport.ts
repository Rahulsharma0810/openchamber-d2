// Pan & zoom for the rendered SVG (DESIGN.md §8.3).
// A single <g> wraps the D2 content (annotation overlay included) and carries
// translate+scale. Pointer drag pans, wheel pans, ctrl/⌘-wheel (pinch) zooms at
// the cursor, two pointers pinch, and + - 0 F arrows work from the keyboard.

import type { Viewport, ViewportOptions } from '@shared/contracts';

const SVG_NS = 'http://www.w3.org/2000/svg';

interface Point { x: number; y: number }

/** Pure fit computation (fix-render #8). Measured in rendered px + content
 * local units; `apply()` uses `translate(x y) scale(zoom)`, translate in
 * `<g>` local units. `sTotal` = rendered px per local unit. */
export interface FitInput {
  /** rendered px size of the svg viewport */
  viewW: number; viewH: number;
  /** rendered px size of content, untransformed */
  baseW: number; baseH: number;
  /** rendered px offset of content box, untransformed, relative to svg */
  baseLeft: number; baseTop: number;
  /** content local-unit bbox origin */
  boxX: number; boxY: number;
  /** rendered px per local unit */
  sTotal: number;
  /** local-unit bbox size (untransformed) */
  boxW: number; boxH: number;
  margin: number; minZoom: number; maxZoom: number;
  /** rendered px at each edge the diagram must stay clear of (floating toolbar etc.); default 0 */
  insetTop?: number; insetRight?: number; insetBottom?: number; insetLeft?: number;
}
export interface FitResult { zoom: number; x: number; y: number }
const inset = (v: number | undefined): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
/** Fit = largest zoom that keeps the content inside (view - insets - margin), centred on both axes in that area. */
export function computeFit(i: FitInput): FitResult {
  const margin = Number.isFinite(i.margin) ? i.margin : 24;
  const sTotal = i.sTotal > 0 && Number.isFinite(i.sTotal) ? i.sTotal : 1;
  const baseW = i.baseW > 0 ? i.baseW : sTotal * i.boxW;
  const baseH = i.baseH > 0 ? i.baseH : sTotal * i.boxH;
  const iT = inset(i.insetTop), iR = inset(i.insetRight), iB = inset(i.insetBottom), iL = inset(i.insetLeft);
  const areaW = Math.max(1, i.viewW - iL - iR);
  const areaH = Math.max(1, i.viewH - iT - iB);
  const availW = Math.max(1, areaW - margin * 2);
  const availH = Math.max(1, areaH - margin * 2);
  const zoomRaw = Math.min(availW / baseW, availH / baseH);
  const zoom = Math.min(i.maxZoom, Math.max(i.minZoom, Number.isFinite(zoomRaw) ? zoomRaw : 1));
  const renderedW = baseW * zoom;
  const renderedH = baseH * zoom;
  const baseLeft = Number.isFinite(i.baseLeft) ? i.baseLeft : 0;
  const baseTop = Number.isFinite(i.baseTop) ? i.baseTop : 0;
  const targetLeft = iL + (areaW - renderedW) / 2;
  const targetTop = iT + (areaH - renderedH) / 2;
  // renderedLeft = baseLeft - sTotal*boxX + sTotal*(zoom*boxX + x)
  const x = (targetLeft - baseLeft + sTotal * i.boxX - sTotal * zoom * i.boxX) / sTotal;
  const y = (targetTop - baseTop + sTotal * i.boxY - sTotal * zoom * i.boxY) / sTotal;
  return { zoom, x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0 };
}

export function createViewport(opts: ViewportOptions): Viewport {
  let svg: SVGSVGElement | null = null;
  let content: SVGGElement | null = null;
  let state: { zoom: number; x: number; y: number } = { zoom: 1, x: 0, y: 0 };
  const listeners = new Set<() => void>();
  const cleanups: Array<() => void> = [];
  const pointers = new Map<number, Point>();
  const captured = new Set<number>();
  let suppressClick = false;
  let dragging = false;
  let moved = false;
  let start: Point = { x: 0, y: 0 };
  let last: Point = { x: 0, y: 0 };
  let pinchDistance = 0;
  let pinchCenter: Point = { x: 0, y: 0 };
  let wheelActive = false;   // optional: wheel only after click (chat compact preview)

  const clampZoom = (z: number): number => Math.min(opts.maxZoom, Math.max(opts.minZoom, z));

  const changed = (): void => {
    for (const fn of listeners) {
      try { fn(); } catch { /* listeners must not break the viewport */ }
    }
  };

  const apply = (): void => {
    if (!content) return;
    content.setAttribute('transform', `translate(${state.x} ${state.y}) scale(${state.zoom})`);
  };

  const rectOf = (): { left: number; top: number; width: number; height: number } => {
    if (!svg) return { left: 0, top: 0, width: 0, height: 0 };
    const r = svg.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  };

  const toLocal = (clientX: number, clientY: number): Point => {
    const r = rectOf();
    return { x: clientX - r.left, y: clientY - r.top };
  };

  // While true the diagram is "auto-fit": a container resize (panel expanded,
  // rail opened, inspector shown) re-fits it. Any user pan/zoom turns it off;
  // pressing Fit turns it back on. Persists across mount() of the next render.
  let autoFit = true;
  let lastObservedW = 0;
  let lastObservedH = 0;

  const insetsNow = (): { insetTop?: number; insetRight?: number; insetBottom?: number; insetLeft?: number } => {
    let v: ReturnType<NonNullable<ViewportOptions['fitInsets']>> | undefined;
    try { v = opts.fitInsets?.(); } catch { v = undefined; }
    if (!v) return {};
    return {
      ...(v.top !== undefined ? { insetTop: v.top } : {}),
      ...(v.right !== undefined ? { insetRight: v.right } : {}),
      ...(v.bottom !== undefined ? { insetBottom: v.bottom } : {}),
      ...(v.left !== undefined ? { insetLeft: v.left } : {}),
    };
  };

  // Fit may run before the panel has its final size (opened from chat, panel animating in, layout not done).
  // Besides the ResizeObserver, re-fit on the next two animation frames; each refit is a no-op once the user
  // has panned or zoomed (autoFit false) and `fit()` itself re-arms it.
  const settleFits = (): void => {
    const win = svg?.ownerDocument.defaultView;
    const raf = win?.requestAnimationFrame?.bind(win);
    if (!raf) return;
    const target = svg;
    raf(() => {
      if (autoFit && svg === target) fitNow();
      raf(() => { if (autoFit && svg === target) fitNow(); });
    });
  };

  const fit = (): void => {
    autoFit = true;
    fitNow();
    settleFits();
  };

  const fitNow = (): void => {
    if (!svg || !content) return;
    // Measure rendered output empirically (robust to D2's nested <svg>,
    // viewBox, preserveAspectRatio and CSS scaling). Remove our own transform
    // first so we measure the intrinsic rendered box, then restore it.
    const savedTransform = content.getAttribute('transform');
    content.removeAttribute('transform');
    let box: { x: number; y: number; width: number; height: number };
    try {
      box = content.getBBox();
    } catch {
      if (savedTransform !== null) content.setAttribute('transform', savedTransform);
      return;
    }
    const r = rectOf();
    let base: { left: number; top: number; width: number; height: number } | null = null;
    try {
      const br = content.getBoundingClientRect();
      base = { left: br.left - r.left, top: br.top - r.top, width: br.width, height: br.height };
    } catch {
      base = null;
    }
    if (savedTransform !== null) content.setAttribute('transform', savedTransform);
    if (!(box.width > 0) || !(box.height > 0)) return;
    const viewW = r.width || Number(svg.getAttribute('width')) || box.width;
    const viewH = r.height || Number(svg.getAttribute('height')) || box.height;
    const sTotal = base && base.width > 0 ? base.width / box.width : 1;
    const next = computeFit({
      viewW, viewH,
      baseW: base && base.width > 0 ? base.width : sTotal * box.width,
      baseH: base && base.height > 0 ? base.height : sTotal * box.height,
      baseLeft: base ? base.left : 0,
      baseTop: base ? base.top : 0,
      boxX: box.x, boxY: box.y,
      sTotal,
      boxW: box.width, boxH: box.height,
      margin: 24,
      minZoom: opts.minZoom,
      maxZoom: opts.maxZoom,
      ...insetsNow(),
    });
    state = next;
    apply();
    changed();
  };

  const zoomBy = (factor: number, at?: Point): void => {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const r = rectOf();
    const p = at ?? { x: r.width / 2, y: r.height / 2 };
    const zoom = clampZoom(state.zoom * factor);
    if (zoom === state.zoom) return;
    autoFit = false;
    const cx = (p.x - state.x) / state.zoom;
    const cy = (p.y - state.y) / state.zoom;
    state = { zoom, x: p.x - cx * zoom, y: p.y - cy * zoom };
    apply();
    changed();
  };

  const panBy = (dx: number, dy: number): void => {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    if (dx !== 0 || dy !== 0) autoFit = false;
    state = { ...state, x: state.x + dx, y: state.y + dy };
    apply();
    changed();
  };

  const setState = (s: { zoom: number; x: number; y: number }): void => {
    const next = {
      zoom: clampZoom(Number.isFinite(s.zoom) ? s.zoom : 1),
      x: Number.isFinite(s.x) ? s.x : 0,
      y: Number.isFinite(s.y) ? s.y : 0,
    };
    // Restoring the current state (re-render of the same diagram) keeps auto-fit.
    if (next.zoom !== state.zoom || next.x !== state.x || next.y !== state.y) autoFit = false;
    state = next;
    apply();
    changed();
  };

  const clearListeners = (): void => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      try { fn?.(); } catch { /* ignore */ }
    }
    pointers.clear();
    captured.clear();
    suppressClick = false;
    dragging = false;
    moved = false;
    pinchDistance = 0;
  };

  const mount = (next: SVGSVGElement): void => {
    if (svg === next && content) return;
    clearListeners();
    svg = next;
    const doc = next.ownerDocument;
    const g = doc.createElementNS(SVG_NS, 'g') as SVGGElement;
    g.setAttribute('class', 'd2-viewport-content');
    while (next.firstChild) g.appendChild(next.firstChild);
    next.appendChild(g);
    content = g;
    // Center within the viewport + never let D2's xMinYMin leave it top-left (fix-render #8).
    try { next.setAttribute('preserveAspectRatio', 'xMidYMid meet'); } catch { /* ignore */ }
    next.style.touchAction = 'none';
    next.style.cursor = 'grab';
    next.style.userSelect = 'none';

    // Pointer capture is taken lazily (only once a real drag or pinch starts).
    // Capturing on pointerdown retargets the following `click` to the <svg>
    // root, so a plain click on a node would never reach the node (Chrome).
    const capture = (id: number): void => {
      if (captured.has(id) || !svg) return;
      try { svg.setPointerCapture(id); captured.add(id); } catch { /* unsupported */ }
    };

    const onPointerDown = (e: PointerEvent): void => {
      if (!svg || e.button !== 0) return;
      wheelActive = true;
      pointers.set(e.pointerId, toLocal(e.clientX, e.clientY));
      suppressClick = false;
      if (pointers.size === 1) {
        dragging = true;
        moved = false;
        start = { x: e.clientX, y: e.clientY };
        last = start;
      } else if (pointers.size === 2) {
        for (const id of pointers.keys()) capture(id);
        const [a, b] = [...pointers.values()];
        if (a && b) {
          pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
          pinchCenter = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        }
      }
    };

    const onPointerMove = (e: PointerEvent): void => {
      if (!pointers.has(e.pointerId)) return;
      const p = toLocal(e.clientX, e.clientY);
      pointers.set(e.pointerId, p);
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        if (!a || !b) return;
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        if (pinchDistance > 0) zoomBy(distance / pinchDistance, center);
        panBy(center.x - pinchCenter.x, center.y - pinchCenter.y);
        pinchDistance = distance;
        pinchCenter = center;
        return;
      }
      if (!dragging) return;
      if (!moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < opts.dragThreshold) return;
      if (!moved) {
        moved = true;
        capture(e.pointerId);
        if (svg) svg.style.cursor = 'grabbing';
      }
      panBy(e.clientX - last.x, e.clientY - last.y);
      last = { x: e.clientX, y: e.clientY };
    };

    const onPointerUp = (e: PointerEvent): void => {
      pointers.delete(e.pointerId);
      if (captured.delete(e.pointerId)) {
        try { svg?.releasePointerCapture(e.pointerId); } catch { /* unsupported */ }
      }
      if (pointers.size < 2) pinchDistance = 0;
      if (pointers.size === 0) {
        // A drag ends with a synthetic click on the capture target; swallow it so
        // panning never selects or closes anything.
        if (moved && e.type === 'pointerup') suppressClick = true;
        dragging = false;
        moved = false;
        if (svg) svg.style.cursor = 'grab';
      }
    };

    const onClickCapture = (e: MouseEvent): void => {
      if (!suppressClick) return;
      suppressClick = false;
      e.stopPropagation();
      e.preventDefault();
    };

    const onWheel = (e: WheelEvent): void => {
      if (opts.wheelRequiresActivation === true && !wheelActive) return;   // let chat scroll until preview clicked
      e.preventDefault();
      const at = toLocal(e.clientX, e.clientY);
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rectOf().height : 1;
      if (e.ctrlKey || e.metaKey) {
        zoomBy(Math.exp(-e.deltaY * unit * 0.002), at);
      } else {
        panBy(-e.deltaX * unit, -e.deltaY * unit);
      }
    };

    const onKey = (e: KeyboardEvent): void => {
      if (!svg) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target instanceof Element && e.target !== svg) {
        // Focus is on a diagram element (the interaction layer owns plain arrows there): only Shift+arrows pan
        // and the zoom/fit keys work, so a focused element never traps keyboard users in a large diagram.
        const arrow = e.key.startsWith('Arrow');
        if (arrow ? !e.shiftKey : !['+', '=', '-', '_', '0', 'f', 'F'].includes(e.key)) return;
      }
      const step = e.shiftKey ? 80 : 24;
      switch (e.key) {
        case '+': case '=':
          e.preventDefault(); zoomBy(1.2); break;
        case '-': case '_':
          e.preventDefault(); zoomBy(1 / 1.2); break;
        case '0':
          e.preventDefault(); setState({ zoom: 1, x: 0, y: 0 }); break;
        case 'f': case 'F':
          e.preventDefault(); fit(); break;
        case 'ArrowLeft':
          e.preventDefault(); panBy(step, 0); break;
        case 'ArrowRight':
          e.preventDefault(); panBy(-step, 0); break;
        case 'ArrowUp':
          e.preventDefault(); panBy(0, step); break;
        case 'ArrowDown':
          e.preventDefault(); panBy(0, -step); break;
        default:
          break;
      }
    };

    next.addEventListener('pointerdown', onPointerDown);
    next.addEventListener('pointermove', onPointerMove);
    next.addEventListener('pointerup', onPointerUp);
    next.addEventListener('pointercancel', onPointerUp);
    next.addEventListener('click', onClickCapture, true);
    next.addEventListener('wheel', onWheel, { passive: false });
    next.addEventListener('keydown', onKey);
    if (opts.wheelRequiresActivation === true) {
      const onDocumentPointerDown = (ev: PointerEvent): void => {
        const target = ev.target as Node | null;
        wheelActive = Boolean(svg && target && svg.contains(target));
      };
      doc.addEventListener('pointerdown', onDocumentPointerDown, true);
      cleanups.push(() => { doc.removeEventListener('pointerdown', onDocumentPointerDown, true); });
    }

    // Re-fit when the container is resized while auto-fit is on. The observer's
    // first callback (right after layout) also corrects a Fit that ran before the
    // panel had its final size, which is what cropped the diagram at first load.
    lastObservedW = 0;
    lastObservedH = 0;
    const RO = (doc.defaultView as (Window & { ResizeObserver?: typeof ResizeObserver }) | null)?.ResizeObserver;
    if (typeof RO === 'function') {
      try {
        const observer = new RO(() => {
          const r = next.getBoundingClientRect();
          const w = Math.round(r.width || next.clientWidth);
          const h = Math.round(r.height || next.clientHeight);
          if (w === lastObservedW && h === lastObservedH) return;
          lastObservedW = w;
          lastObservedH = h;
          if (autoFit && svg === next && w > 0 && h > 0) fitNow();
        });
        observer.observe(next);
        cleanups.push(() => observer.disconnect());
      } catch { /* ResizeObserver unavailable: manual Fit still works */ }
    }

    cleanups.push(() => {
      next.removeEventListener('pointerdown', onPointerDown);
      next.removeEventListener('pointermove', onPointerMove);
      next.removeEventListener('pointerup', onPointerUp);
      next.removeEventListener('pointercancel', onPointerUp);
      next.removeEventListener('click', onClickCapture, true);
      next.removeEventListener('wheel', onWheel);
      next.removeEventListener('keydown', onKey);
    });
    apply();
    if (autoFit) settleFits();   // first layout may not be final: refit on the next frames until the user interacts
  };

  return {
    mount,
    fit,
    zoomBy,
    panBy,
    getState: () => ({ ...state }),
    setState,
    onChange: (fn: () => void) => {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    destroy: () => {
      clearListeners();
      listeners.clear();
      svg = null;
      content = null;
    },
  };
}
