// Strict SVG sanitiser (DESIGN.md §7.1). D2 output is trusted by origin but never
// inserted blindly: allowlist elements and attributes, strip scripts/handlers/external
// refs, and confine CSS to the diagram before anything reaches the DOM. Never throws:
// a rejected diagram is returned as an empty string plus readable SvgIssues.

import {
  SANITIZE_MAX_BYTES,
  SANITIZE_MAX_DEPTH,
  SANITIZE_MAX_ELEMENTS,
} from '@shared/constants';

export interface SvgIssue {
  path: string;
  reason: string;
}

/** Elements the sanitiser lets through (DESIGN §7.1 allowlist). `image` only with `allowImages`. */
const ALLOWED = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'defs', 'use', 'mask', 'clippath', 'lineargradient',
  'radialgradient', 'stop', 'marker', 'pattern', 'title', 'desc', 'style',
  'symbol', 'image',
]);

/** Attributes always dropped, whatever their value. */
const DROPPED_ATTRS = new Set([
  'target', 'ping', 'formaction', 'background', 'cursor', 'src', 'srcset',
  'action', 'poster', 'data', 'codebase', 'archive', 'classid', 'manifest',
]);

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

/** Class put on the root `<svg>`; every `<style>` selector is confined to its descendants. */
export const SCOPE_CLASS = 'd2-scope';

/** CSS that must never reach the DOM: imports, script URLs, legacy binding tricks. */
const BAD_CSS = /(@import|javascript\s*:|expression\s*\(|-moz-binding|behavior\s*:|<)/i;
/** CSS functions that can fetch or embed external content. */
const BAD_FN = /(?:^|[^\w])(?:image-set|cross-fade|image|element|paint|src)\s*\(/i;

/** `url(...)` targets: `#fragment` and inline `data:` fonts / raster images only. */
const URL_RE = /url\(\s*(['"]?)([^'")]*)\1\s*\)/gi;
const SAFE_URL = /^(#[\w:.-]+|data:font\/[\w.+-]+;base64,[A-Za-z0-9+/=]+|data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+)$/i;

/** Declaration properties a diagram stylesheet / `style` attribute may set (plus any `--custom`). */
const ALLOWED_PROPS = new Set([
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
  'stroke-dasharray', 'stroke-dashoffset', 'stroke-opacity', 'stroke-miterlimit', 'opacity', 'color',
  'font', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-variant', 'font-stretch',
  'letter-spacing', 'word-spacing', 'text-anchor', 'text-decoration', 'text-rendering', 'dominant-baseline',
  'alignment-baseline', 'baseline-shift', 'shape-rendering', 'image-rendering', 'paint-order', 'vector-effect',
  'mix-blend-mode', 'filter', 'transform', 'transform-origin', 'transform-box', 'visibility', 'display',
  'stop-color', 'stop-opacity', 'clip-path', 'clip-rule', 'mask', 'marker', 'marker-start', 'marker-mid',
  'marker-end', 'white-space', 'animation', 'animation-name', 'animation-duration', 'animation-timing-function',
  'animation-delay', 'animation-iteration-count', 'animation-direction', 'animation-fill-mode',
  'animation-play-state',
]);
const FONT_FACE_PROPS = new Set(['font-family', 'src', 'font-weight', 'font-style', 'font-display', 'unicode-range']);

type Dropped = (reason: string) => void;

function propAllowed(prop: string, allow: Set<string>): boolean {
  return allow.has(prop) || /^--[\w-]+$/.test(prop);
}

/** True when a CSS value is safe: no external url(), no escapes, no fetching functions. */
function valueSafe(value: string): boolean {
  if (value.includes('\\') || BAD_CSS.test(value) || BAD_FN.test(value)) return false;
  const calls = value.match(/url\s*\(/gi)?.length ?? 0;
  let ok = 0;
  for (const m of value.matchAll(URL_RE)) {
    if (!SAFE_URL.test(String(m[2]).trim())) return false;
    ok++;
  }
  return calls === ok;
}

/** Split on a delimiter at paren/quote depth 0. */
function splitTop(text: string, delim: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === delim && depth === 0) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

/** Keep the allowed, safe declarations of a declaration list. Reports what it dropped. */
function sanitizeDecls(body: string, allow: Set<string>, dropped: Dropped): string {
  const kept: string[] = [];
  for (const raw of splitTop(body, ';')) {
    const decl = raw.trim();
    if (decl === '') continue;
    const i = decl.indexOf(':');
    if (i <= 0) {
      dropped('malformed declaration');
      continue;
    }
    const prop = decl.slice(0, i).trim().toLowerCase();
    const value = decl.slice(i + 1).trim();
    if (!propAllowed(prop, allow)) {
      dropped(`property "${prop.slice(0, 40)}" not allowed`);
      continue;
    }
    if (!valueSafe(value)) {
      dropped(`unsafe value for "${prop}"`);
      continue;
    }
    kept.push(`${prop}:${value}`);
  }
  return kept.join(';');
}

const SELECTOR_OK = /^[\w\s.#>+~:*()[\]="'^$|%-]+$/;
const ALREADY_SCOPED = new RegExp(`^\\.${SCOPE_CLASS}\\s+\\S`);

/** Confine one selector to descendants of the scoped root (idempotent). Null when invalid. */
function scopeSelector(sel: string): string | null {
  const s = sel.trim();
  if (s === '' || !SELECTOR_OK.test(s)) return null;
  let depth = 0;
  for (const ch of s) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (depth < 0) return null;
  }
  if (depth !== 0) return null;
  if (ALREADY_SCOPED.test(s)) return s;
  return `.${SCOPE_CLASS} ${s}`;
}

/** Read `prelude{body}` blocks at one level. Null on unbalanced braces or bare statements (`@import ...;`). */
function readBlocks(css: string): Array<{ prelude: string; body: string }> | null {
  const out: Array<{ prelude: string; body: string }> = [];
  let i = 0;
  while (i < css.length) {
    let prelude = '';
    let quote = '';
    while (i < css.length) {
      const ch = css[i] as string;
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '{') break;
      else if (ch === ';' || ch === '}') return null;
      prelude += ch;
      i++;
    }
    if (prelude.trim() === '' && i >= css.length) break;
    if (i >= css.length) return null;
    let depth = 0;
    let j = i;
    let q = '';
    for (; j < css.length; j++) {
      const ch = css[j] as string;
      if (q) {
        if (ch === q) q = '';
      } else if (ch === '"' || ch === "'") q = ch;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) break;
      }
    }
    if (depth !== 0) return null;
    out.push({ prelude: prelude.trim(), body: css.slice(i + 1, j) });
    i = j + 1;
  }
  return out;
}

function sanitizeRules(css: string, level: number, dropped: Dropped): string | null {
  const blocks = readBlocks(css);
  if (!blocks) return null;
  const out: string[] = [];
  for (const { prelude, body } of blocks) {
    if (prelude.startsWith('@')) {
      const m = /^@([\w-]+)\s*([\s\S]*)$/.exec(prelude);
      const name = (m?.[1] ?? '').toLowerCase();
      const rest = (m?.[2] ?? '').trim();
      if (name === 'media' && level < 2 && /^[\w\s():,./-]*$/.test(rest)) {
        const inner = sanitizeRules(body, level + 1, dropped);
        if (inner) out.push(`@media ${rest}{${inner}}`);
        else dropped('dropped empty or invalid @media');
      } else if (name === 'keyframes' && /^[\w-]+$/.test(rest)) {
        const kept: string[] = [];
        for (const f of readBlocks(body) ?? []) {
          if (!/^(?:from|to|[\d.]+%)(?:\s*,\s*(?:from|to|[\d.]+%))*$/i.test(f.prelude)) continue;
          kept.push(`${f.prelude}{${sanitizeDecls(f.body, ALLOWED_PROPS, dropped)}}`);
        }
        out.push(`@keyframes ${rest}{${kept.join('')}}`);
      } else if (name === 'font-face' && rest === '') {
        const decls = sanitizeDecls(body, FONT_FACE_PROPS, dropped);
        const fam = /font-family:\s*["']?([\w-]+)/i.exec(decls)?.[1] ?? '';
        if (/^d2-[\w-]+$/.test(fam) && /src:url\(/.test(decls)) out.push(`@font-face{${decls}}`);
        else dropped('dropped @font-face (not a d2- family with a data: src)');
      } else {
        dropped(`dropped @${name.slice(0, 30)} rule`);
      }
      continue;
    }
    const selectors = splitTop(prelude, ',').map(scopeSelector);
    if (selectors.some((s) => s === null)) {
      dropped(`dropped rule with unsupported selector "${prelude.slice(0, 60)}"`);
      continue;
    }
    const decls = sanitizeDecls(body, ALLOWED_PROPS, dropped);
    if (decls !== '') out.push(`${selectors.join(',')}{${decls}}`);
  }
  return out.join('');
}

/** Sanitise `<style>` element content: scoped, allowlisted rules only. Null when nothing survives. */
function sanitizeSheet(css: string, dropped: Dropped): string | null {
  if (css.trim() === '') return null;
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, '');
  if (flat.includes('\\')) {
    dropped('stylesheet contains CSS escapes');
    return null;
  }
  const out = sanitizeRules(flat, 0, dropped);
  return out === null || out === '' ? null : out;
}

/** Sanitise a `style` attribute value (allowlisted, safe declarations). */
function sanitizeStyleAttr(css: string, dropped: Dropped): string {
  if (css.includes('\\') || css.includes('/*')) {
    dropped('style attribute contains escapes or comments');
    return '';
  }
  return sanitizeDecls(css, ALLOWED_PROPS, dropped);
}

/** True for a reference value we accept: a same-document fragment. */
function isFragmentRef(value: string): boolean {
  return /^#[\w:.-]+$/.test(value.trim());
}

function attrName(attr: Attr): string {
  return (attr.localName || attr.name).toLowerCase();
}

function isSafeId(id: string): boolean {
  return /^[A-Za-z_][\w:.-]*$/.test(id);
}

interface WalkState {
  issues: SvgIssue[];
  count: number;
  allowImages: boolean;
  stopped: boolean;
}

function issue(state: WalkState, path: string, reason: string): void {
  if (state.issues.length < 100) state.issues.push({ path, reason });
}

function cleanAttributes(el: Element, path: string, state: WalkState): void {
  const attrs = Array.from(el.attributes);
  const dropped: Dropped = (reason) => issue(state, path, reason);
  for (const attr of attrs) {
    const full = attr.name;
    const name = attrName(attr);
    const value = attr.value;
    const drop = (why: string): void => {
      el.removeAttributeNode(attr);
      issue(state, path, why);
    };

    // Namespace declarations: only the two namespaces SVG itself needs.
    if (full === 'xmlns' || full.startsWith('xmlns:')) {
      if (value !== SVG_NS && value !== XLINK_NS) drop(`dropped namespace declaration "${full}"`);
      continue;
    }
    // Attributes in other namespaces (xml:base, xml:*, foreign) are never needed; xlink:href is fragment-only.
    const ns = attr.namespaceURI ?? '';
    if (full === 'xlink:href' || (ns === XLINK_NS && name === 'href')) {
      if (!isFragmentRef(value)) drop('dropped non-fragment xlink:href');
      continue;
    }
    if (full.includes(':') || ns !== '') {
      drop(`dropped namespaced attribute "${full}"`);
      continue;
    }
    // CSS escapes in presentation attributes can spell `url(` — nothing legitimate needs a backslash.
    if (value.includes('\\')) {
      drop(`dropped attribute "${full}" containing a backslash`);
      continue;
    }
    if (name.startsWith('on')) {
      drop(`dropped event handler attribute "${full}"`);
      continue;
    }
    if (DROPPED_ATTRS.has(name)) {
      drop(`dropped attribute "${full}"`);
      continue;
    }
    if (name === 'href') {
      if (!isFragmentRef(value)) drop('dropped non-fragment href');
      continue;
    }
    if (name === 'style') {
      const css = sanitizeStyleAttr(value, dropped);
      if (css === '') el.removeAttributeNode(attr);
      else if (css !== value) el.setAttribute('style', css);
      continue;
    }
    if (name === 'id') {
      if (!isSafeId(value)) drop('dropped unsafe id');
      continue;
    }
    if (name.startsWith('data-') && name !== 'data-d2-version') {
      el.removeAttributeNode(attr);
      continue;
    }
    if (name === 'filter' && value.trim() !== '' && !isFragmentRef(value.replace(/^\s*url\(|\)\s*$/gi, ''))) {
      drop('dropped external filter reference');
      continue;
    }
    // Any attribute may carry a CSS url() (fill, stroke, mask, marker-*, clip-path...), in any letter case.
    if (/url\s*\(|image-set|expression/i.test(value) && !valueSafe(value)) {
      drop(`dropped unsafe url() in "${full}"`);
    }
  }
}

function cleanStyleElement(el: Element, path: string, state: WalkState): void {
  const css = sanitizeSheet(el.textContent ?? '', (reason) => issue(state, path, reason));
  if (css === null) {
    el.parentNode?.removeChild(el);
    issue(state, path, 'dropped empty or unsafe <style> content');
    return;
  }
  el.textContent = css;
}

/**
 * Sanitise an SVG document string. Returns an empty `svg` when the input cannot
 * be parsed or violates the structural limits; every rejection is an SvgIssue.
 */
export function sanitizeSvg(input: string, opts?: { allowImages?: boolean }): { svg: string; issues: SvgIssue[] } {
  const state: WalkState = { issues: [], count: 0, allowImages: opts?.allowImages === true, stopped: false };
  if (typeof input !== 'string' || input.trim() === '') {
    return { svg: '', issues: [{ path: '', reason: 'empty SVG input' }] };
  }
  if (input.length > SANITIZE_MAX_BYTES) {
    return { svg: '', issues: [{ path: '', reason: `SVG input is larger than ${SANITIZE_MAX_BYTES} bytes` }] };
  }
  // Drop doctype/entity declarations before parsing: no external DTD, no entities.
  const text = input
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!ENTITY[\s\S]*?>/gi, '');
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  } catch (err) {
    return { svg: '', issues: [{ path: '', reason: `SVG parse failed: ${err instanceof Error ? err.message : String(err)}` }] };
  }
  const parseError = doc.getElementsByTagName('parsererror')[0];
  const root = doc.documentElement as unknown as Element | null;
  if (!root || parseError) {
    return { svg: '', issues: [{ path: '', reason: 'SVG is not well-formed XML' }] };
  }
  if (root.localName.toLowerCase() !== 'svg' || root.namespaceURI !== SVG_NS) {
    return { svg: '', issues: [{ path: '', reason: 'root element is not an SVG <svg>' }] };
  }

  const walk = (el: Element, depth: number, path: string): void => {
    if (state.stopped) return;
    state.count++;
    if (state.count > SANITIZE_MAX_ELEMENTS) {
      state.stopped = true;
      issue(state, path, `more than ${SANITIZE_MAX_ELEMENTS} elements`);
      el.parentNode?.removeChild(el);
      return;
    }
    if (depth > SANITIZE_MAX_DEPTH) {
      issue(state, path, `deeper than ${SANITIZE_MAX_DEPTH} levels`);
      el.parentNode?.removeChild(el);
      return;
    }
    const name = el.localName.toLowerCase();
    if (el.namespaceURI !== SVG_NS || !ALLOWED.has(name) || (name === 'image' && !state.allowImages)) {
      issue(state, path, `dropped element <${el.localName}>`);
      el.parentNode?.removeChild(el);
      return;
    }
    const here = path === '' ? el.localName : `${path}>${el.localName}`;
    cleanAttributes(el, here, state);
    if (name === 'style') {
      cleanStyleElement(el, here, state);
      return;
    }
    // Only elements and text survive: comments, processing instructions and the like are removed.
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType === 1) walk(node as Element, depth + 1, here);
      else if (node.nodeType !== 3 && node.nodeType !== 4) el.removeChild(node);
    }
  };

  walk(root, 0, '');
  if (state.stopped || state.issues.some((i) => i.reason.startsWith('dropped element <svg>'))) {
    return { svg: '', issues: state.issues };
  }
  // Namespace hygiene + the scope every stylesheet selector is confined to.
  root.setAttribute('xmlns', SVG_NS);
  const classes = (root.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
  if (!classes.includes(SCOPE_CLASS)) root.setAttribute('class', [...classes, SCOPE_CLASS].join(' '));
  let svg = '';
  try {
    svg = new XMLSerializer().serializeToString(root);
  } catch (err) {
    return { svg: '', issues: [...state.issues, { path: '', reason: `SVG serialise failed: ${err instanceof Error ? err.message : String(err)}` }] };
  }
  if (/<script[\s>]/i.test(svg)) {
    return { svg: '', issues: [...state.issues, { path: '', reason: 'script survived sanitising' }] };
  }
  return { svg, issues: state.issues };
}
