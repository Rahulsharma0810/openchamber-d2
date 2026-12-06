// DESIGN.md §6.1 rules 1-4 and §10.1 untrusted.ts: neutralising and fencing untrusted text for prompts and tool output.

import { NONCE_HEX_CHARS } from './constants';
import { fillRandom } from './ids';

/** Code points that become visible `\u{XXXX}` escapes. Design list (§6.1 rule 3) plus U+2028/2029, U+2060-2064, U+061C (UNCONFIRMED additions: same class of invisible/reordering chars). */
function mustEscape(cp: number): boolean {
  if (cp === 0x0a || cp === 0x09) return false;
  if (cp < 0x20 || cp === 0x7f) return true;                 // C0 + DEL
  if (cp >= 0x80 && cp <= 0x9f) return true;                 // C1
  if (cp >= 0x200b && cp <= 0x200f) return true;             // zero-width, LRM, RLM
  if (cp >= 0x202a && cp <= 0x202e) return true;             // bidi embeddings/overrides
  if (cp >= 0x2066 && cp <= 0x2069) return true;             // bidi isolates
  if (cp === 0xfeff) return true;                            // BOM / ZWNBSP
  if (cp === 0x2028 || cp === 0x2029) return true;
  if (cp >= 0x2060 && cp <= 0x2064) return true;
  if (cp === 0x061c) return true;
  if (cp >= 0xd800 && cp <= 0xdfff) return true;             // lone surrogate (pairs are combined before this check)
  return false;
}

function escapeCp(cp: number): string {
  return '\\u{' + cp.toString(16).toUpperCase().padStart(4, '0') + '}';
}

/**
 * Replace controls (except \n and \t), bidi and zero-width characters with visible `\u{XXXX}` escapes,
 * then cut to `maxLen` UTF-16 units (an ellipsis counts toward the limit; surrogate pairs are not split).
 */
export function neutralizeText(s: string, maxLen: number): { text: string; truncated: boolean } {
  const str = typeof s === 'string' ? s : String(s);
  const limit = Math.max(0, Math.floor(maxLen));
  let out = '';
  let truncated = false;
  let i = 0;
  while (i < str.length) {
    let cp = str.charCodeAt(i);
    let width = 1;
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
      const d = str.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { cp = 0x10000 + ((cp - 0xd800) << 10) + (d - 0xdc00); width = 2; }
    }
    const piece = mustEscape(cp) ? escapeCp(cp) : String.fromCodePoint(cp);
    // keep room for the ellipsis unless this is provably the last piece that fits
    if (out.length + piece.length > limit) { truncated = true; break; }
    out += piece;
    i += width;
  }
  if (!truncated) return { text: out, truncated: false };
  // Re-cut so that text + "…" fits in `limit`.
  if (limit === 0) return { text: '', truncated: true };
  let cut = out;
  while (cut.length + 1 > limit) {
    // drop whole code points (escapes are ASCII, so slicing an escape is avoided by backing up to its start)
    const lastEsc = cut.lastIndexOf('\\u{');
    if (lastEsc >= 0 && cut.endsWith('}') && lastEsc > cut.length - 12) cut = cut.slice(0, lastEsc);
    else {
      const last = cut.charCodeAt(cut.length - 1);
      cut = cut.slice(0, last >= 0xdc00 && last <= 0xdfff ? -2 : -1);
    }
    if (cut.length === 0) break;
  }
  return { text: cut + '…', truncated: true };
}

/** 16 hex chars from crypto.getRandomValues (§6.1 rule 1). */
export function newNonce(): string {
  const bytes = fillRandom(new Uint8Array(Math.ceil(NONCE_HEX_CHARS / 2)));
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  return hex.slice(0, NONCE_HEX_CHARS);
}

/** `<<<` inside data becomes `‹‹‹` (second line of defence, §6.1 rule 1). */
function defang(s: string): string {
  return s.split('<<<').join('‹‹‹');
}

/**
 * `[label line\n]<<<D2DATA nonce>>>\nbody\n<<<END nonce>>>`. `label` (UNCONFIRMED: the optional caption line shown before the
 * fence in §6.1's layout, e.g. "D2 source, lines 4-12 of 31:") is single-line and defanged; empty label means no caption.
 * `body` is defanged and any occurrence of the nonce in it is masked, so it cannot forge the closing marker.
 */
export function fenceData(label: string, body: string, nonce: string): string {
  const caption = defang(label.replace(/[\r\n]+/g, ' ').trim());
  let data = defang(body);
  if (nonce.length > 0) data = data.split(nonce).join('[nonce]');
  if (data.endsWith('\n')) data = data.slice(0, -1);
  return (caption === '' ? '' : caption + '\n') + `<<<D2DATA ${nonce}>>>\n${data}\n<<<END ${nonce}>>>`;
}

/** Non-ASCII invisible/reordering ranges (C1, ALM, zero-width, bidi, separators, word joiners, BOM). Built from code points to keep the source ASCII. */
const INVISIBLE_RE = new RegExp(
  '[' +
    ([[0x80, 0x9f], [0x61c, 0x61c], [0x200b, 0x200f], [0x2028, 0x2029], [0x202a, 0x202e], [0x2060, 0x2064], [0x2066, 0x2069], [0xfeff, 0xfeff]] as const)
      .map(([a, b]) => String.fromCharCode(a) + '-' + String.fromCharCode(b))
      .join('') +
    ']',
  'g',
);

/** JSON.stringify with `<<<` neutralised and bidi/zero-width characters turned into JSON `\uXXXX` escapes (still valid JSON). */
export function jsonForPrompt(value: unknown): string {
  const json = JSON.stringify(value) ?? 'null';
  return defang(json).replace(INVISIBLE_RE, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}
