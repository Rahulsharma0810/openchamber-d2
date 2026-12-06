// Map a D2 key back to the source lines that declare it (DESIGN.md §6.1, §8.5).
// A small indentation-aware walk over the D2 source: containers open with `{`,
// edges are `src -> dst`, and property blocks (style/label/vars/...) are skipped
// so their contents are never mistaken for shapes.

import type { SourceRange } from '@shared/contracts';
import { parseEdgePath } from '@shared/d2keys';

/** Split a D2 key on dots that are outside quotes and parentheses. */
export function splitKeySegments(key: string): string[] {
  const out: string[] = [];
  let current = '';
  let quote: string | null = null;
  let depth = 0;
  for (let i = 0; i < key.length; i++) {
    const c = key.charAt(i);
    if (quote) {
      current += c;
      if (c === '\\') {
        const next = key.charAt(i + 1);
        if (next) { current += next; i++; }
      } else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; current += c; continue; }
    if (c === '(') { depth++; current += c; continue; }
    if (c === ')') { depth = Math.max(0, depth - 1); current += c; continue; }
    if (c === '.' && depth === 0) {
      if (current !== '') out.push(current);
      current = '';
      continue;
    }
    current += c;
  }
  if (current !== '') out.push(current);
  return out;
}

function unquote(s: string): string {
  const t = s.trim();
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
    return t.slice(1, -1);
  }
  return t;
}

/** Remove a `#` comment that is outside quotes. */
function stripComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line.charAt(i);
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '#') return line.slice(0, i);
  }
  return line;
}

/** Read a key token (quoted or bare) at the start of `text`. */
function readToken(text: string): { token: string; rest: string } {
  const t = text.trimStart();
  if (t.startsWith('"') || t.startsWith("'")) {
    const quote = t.charAt(0);
    let i = 1;
    while (i < t.length) {
      const c = t.charAt(i);
      if (c === '\\') { i += 2; continue; }
      if (c === quote) { i++; break; }
      i++;
    }
    return { token: unquote(t.slice(0, i)), rest: t.slice(i) };
  }
  const m = /^[^\s:{}()]+/.exec(t);
  if (!m) return { token: '', rest: t };
  return { token: m[0], rest: t.slice(m[0].length) };
}

const ARROWS = ['<->', '->', '<-', '--'] as const;

const PROPERTY_KEYS = new Set([
  'direction', 'shape', 'style', 'class', 'classes', 'label', 'icon', 'width',
  'height', 'near', 'vars', 'layers', 'steps', 'scenarios', 'grid', 'link',
  'tooltip', 'shadow', '3d', 'multiple', 'double-border', 'fill', 'stroke',
  'font', 'bold', 'italic', 'underline', 'animated', 'sketch', 'constraint',
  'source-arrowhead', 'target-arrowhead', 'label-position', 'opacity',
  'border-radius', 'stroke-width', 'stroke-dash', 'fill-pattern', 'top',
  'left', 'code', 'language', 'header', 'sql', 'column', 'columns', 'key',
  'primary', 'foreign', 'unique', 'method', 'return', 'type', 'note',
]);

interface Frame {
  indent: number;
  name: string;
  prop?: boolean;
}

interface Decl {
  line: number;          // 0-based
  path: string;
  open: boolean;
}

interface EdgeDecl {
  line: number;
  container: string;
  src: string;
  dst: string;
}

interface ParsedSource {
  decls: Decl[];
  edges: EdgeDecl[];
  lines: string[];
}

function parseSource(source: string): ParsedSource {
  const lines = source.split('\n');
  const stack: Frame[] = [];
  const decls: Decl[] = [];
  const edges: EdgeDecl[] = [];
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index] ?? '';
    const withoutComment = stripComment(raw);
    const text = withoutComment.trimEnd();
    if (text.trim() === '') continue;
    const indent = text.length - text.trimStart().length;
    while (stack.length > 0 && (stack[stack.length - 1]?.indent ?? -1) >= indent) stack.pop();
    if (stack.some((f) => f.prop)) continue;
    const body = text.trimStart();
    if (body.startsWith('...')) continue;

    const { token, rest } = readToken(body);
    if (token === '') continue;
    const after = rest.trimStart();

    // edge: src -> dst[: label]
    const arrow = ARROWS.find((a) => after.startsWith(a));
    if (arrow) {
      const target = readToken(after.slice(arrow.length));
      if (target.token !== '') {
        const container = stack.map((f) => f.name).join('.');
        const src = [...stack.map((f) => f.name), token].join('.');
        const dst = [...stack.map((f) => f.name), target.token].join('.');
        edges.push({ line: index, container, src, dst });
      }
      continue;
    }

    const isProp = PROPERTY_KEYS.has(token);
    const opens = after.endsWith('{') || after === '{';
    const path = [...stack.map((f) => f.name), token].join('.');
    if (!isProp) {
      decls.push({ line: index, path, open: opens || after.startsWith(':') && after.trimEnd().endsWith('{') });
    }
    if (opens) {
      stack.push({ indent, name: token, ...(isProp ? { prop: true } : {}) });
    } else if (after.startsWith(':')) {
      // `name: |` markdown label blocks and other multi-line properties
      if (/^\|\s*$/.test(after.slice(1).trim())) stack.push({ indent, name: token, prop: true });
    }
  }
  return { decls, edges, lines };
}

function blockEnd(lines: string[], startLine: number, indent: number): number {
  for (let i = startLine + 1; i < lines.length; i++) {
    const raw = lines[i] ?? '';
    if (raw.trim() === '') continue;
    const ind = raw.length - raw.trimStart().length;
    if (ind <= indent) return i; // closing brace or next sibling
  }
  return lines.length;
}

function declRange(parsed: ParsedSource, decl: Decl): SourceRange {
  const from = decl.line + 1;
  if (!decl.open) return { fromLine: from, toLine: from };
  const raw = parsed.lines[decl.line] ?? '';
  const indent = raw.length - raw.trimStart().length;
  const end = blockEnd(parsed.lines, decl.line, indent);
  return { fromLine: from, toLine: Math.max(from, end) };
}

function matchEdge(edge: EdgeDecl, want: { container?: string; src: string; dst: string }): boolean {
  const container = edge.container;
  if ((want.container ?? '') !== container) return false;
  const resolve = (name: string): string => (container !== '' && !name.startsWith(`${container}.`) ? `${container}.${name}` : name);
  const wantSrc = resolve(want.src);
  const wantDst = resolve(want.dst);
  return (edge.src === wantSrc && edge.dst === wantDst) || (edge.src === wantDst && edge.dst === wantSrc);
}

/** First line that declares `key` (shape/container path or edge path), else null. */
export function locateKey(source: string, key: string): SourceRange | null {
  if (typeof source !== 'string' || typeof key !== 'string' || key === '') return null;
  let parsed: ParsedSource;
  try {
    parsed = parseSource(source);
  } catch {
    return null;
  }

  const edge = parseEdgePath(key);
  if (edge) {
    let seen = 0;
    for (const e of parsed.edges) {
      if (!matchEdge(e, edge)) continue;
      if (seen === edge.index) {
        const from = e.line + 1;
        return { fromLine: from, toLine: from };
      }
      seen++;
    }
  }

  const exact = parsed.decls.find((d) => d.path === key);
  if (exact) return declRange(parsed, exact);

  // Quoted names can hide dots; fall back to a suffix match on the last segment.
  const segments = splitKeySegments(key);
  const last = segments[segments.length - 1];
  if (last) {
    const suffix = parsed.decls.filter((d) => d.path === last || d.path.endsWith(`.${last}`));
    const hit = suffix[suffix.length - 1];
    if (hit) return declRange(parsed, hit);
  }
  return null;
}
