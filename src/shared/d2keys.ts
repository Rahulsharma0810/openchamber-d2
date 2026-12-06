// DESIGN.md §5.2 and §10.1 d2keys.ts: D2 key decoding and edge-path helpers. Browser + Node safe (no atob/Buffer needed).

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Standard or URL-safe base64, padding optional. Null on invalid input. */
function base64ToBytes(input: string): Uint8Array | null {
  let s = input.trim().replace(/-/g, '+').replace(/_/g, '/');
  s = s.replace(/={0,2}$/, '');
  if (!/^[A-Za-z0-9+/]*$/.test(s) || s.length % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < s.length; i++) {
    acc = (acc << 6) | B64.indexOf(s.charAt(i));
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 255;
      acc &= (1 << bits) - 1;
    }
  }
  return out.subarray(0, o);
}

/** Strict UTF-8 decode; null on malformed input. */
function utf8Decode(bytes: Uint8Array): string | null {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i] ?? 0;
    let cp: number;
    let need: number;
    let min: number;
    if (b0 < 0x80) { cp = b0; need = 0; min = 0; }
    else if (b0 >= 0xc2 && b0 <= 0xdf) { cp = b0 & 0x1f; need = 1; min = 0x80; }
    else if (b0 >= 0xe0 && b0 <= 0xef) { cp = b0 & 0x0f; need = 2; min = 0x800; }
    else if (b0 >= 0xf0 && b0 <= 0xf4) { cp = b0 & 0x07; need = 3; min = 0x10000; }
    else return null;
    for (let k = 1; k <= need; k++) {
      const b = bytes[i + k];
      if (b === undefined || (b & 0xc0) !== 0x80) return null;
      cp = (cp << 6) | (b & 0x3f);
    }
    if (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return null;
    out += String.fromCodePoint(cp);
    i += need + 1;
  }
  return out;
}

/** `&gt;` `&lt;` `&amp;` to `>` `<` `&` in one pass (so `&amp;gt;` becomes `&gt;`). */
export function unescapeD2Key(k: string): string {
  return k.replace(/&(gt|lt|amp);/g, (_m, name: string) => (name === 'gt' ? '>' : name === 'lt' ? '<' : '&'));
}

/** The SVG class that carries a key is base64 of the key (UTF-8), with `> < &` HTML-escaped (§5.2). Null if it does not decode. */
export function decodeKeyClass(className: string): string | null {
  if (typeof className !== 'string' || className.length === 0) return null;
  const bytes = base64ToBytes(className);
  if (!bytes || bytes.length === 0) return null;
  const text = utf8Decode(bytes);
  if (text === null || text.length === 0) return null;
  return unescapeD2Key(text);
}

// ---------------------------------------------------------------------------
// edge paths: "container.(src -> dst)[index]"
// ---------------------------------------------------------------------------

interface EdgeParts { container?: string; src: string; dst: string; arrow: string; index: number }

function splitArrow(inner: string): { src: string; arrow: string; dst: string } | null {
  let quote: string | null = null;
  for (let i = 0; i < inner.length; i++) {
    const c = inner.charAt(i);
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    for (const arrow of ['<->', '->', '<-', '--']) {
      if (inner.startsWith(arrow, i)) {
        const src = inner.slice(0, i).trim();
        const dst = inner.slice(i + arrow.length).trim();
        if (src === '' || dst === '') return null;
        return { src, arrow, dst };
      }
    }
  }
  return null;
}

function parseEdge(p: string): EdgeParts | null {
  if (typeof p !== 'string') return null;
  const m = /\[\s*(\d+)\s*\]\s*$/.exec(p.trim());
  if (!m) return null;
  const head = p.trim().slice(0, m.index).trimEnd();
  if (!head.endsWith(')')) return null;
  // find the "(" that matches the final ")"
  let depth = 0;
  let open = -1;
  for (let i = head.length - 1; i >= 0; i--) {
    const c = head.charAt(i);
    if (c === ')') depth++;
    else if (c === '(') {
      depth--;
      if (depth === 0) { open = i; break; }
    }
  }
  if (open < 0) return null;
  const inner = head.slice(open + 1, head.length - 1);
  const sides = splitArrow(inner);
  if (!sides) return null;
  let container = head.slice(0, open).trim();
  if (container.endsWith('.')) container = container.slice(0, -1).trimEnd();
  else if (container !== '') return null;   // text before "(" that is not a "container." prefix
  const index = Number(m[1]);
  if (!Number.isSafeInteger(index)) return null;
  const parts: EdgeParts = { src: sides.src, dst: sides.dst, arrow: sides.arrow, index };
  if (container !== '') parts.container = container;
  return parts;
}

export function parseEdgePath(p: string): { container?: string; src: string; dst: string; index: number } | null {
  const e = parseEdge(p);
  if (!e) return null;
  const out: { container?: string; src: string; dst: string; index: number } = { src: e.src, dst: e.dst, index: e.index };
  if (e.container !== undefined) out.container = e.container;
  return out;
}

export function isEdgePath(p: string): boolean {
  return parseEdge(p) !== null;
}

/** "(a->b)[0]" to "(a -> b)[0]"; non-edge strings are returned trimmed. */
export function normalizeEdgePath(p: string): string {
  const e = parseEdge(p);
  if (!e) return typeof p === 'string' ? p.trim() : p;
  return `${e.container !== undefined ? e.container + '.' : ''}(${e.src} ${e.arrow} ${e.dst})[${e.index}]`;
}
