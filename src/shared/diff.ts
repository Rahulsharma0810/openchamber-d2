// DESIGN.md §10.1 diff.ts: unified diff parse, create and apply. Pure, no dependencies.

import { DIFF_DEFAULT_CONTEXT } from './constants';
import { normalizeNewlines } from './hash';

export interface Hunk { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }
export interface ParsedDiff { hunks: Hunk[]; oldName?: string; newName?: string }

export type ApplyResult =
  | { ok: true; text: string; hunks: number }
  | { ok: false; reason: string; failedHunk?: number };

const NO_EOL_MARKER = '\\ No newline at end of file';
const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const GIT_HEADER_RE = /^(diff |index |new file mode|deleted file mode|old mode|new mode|similarity index|dissimilarity index|rename from|rename to|copy from|copy to|Binary files)/;

// ---------------------------------------------------------------------------
// parse
// ---------------------------------------------------------------------------

function headerName(line: string): string {
  const rest = line.slice(4);
  const tab = rest.indexOf('\t');
  return (tab >= 0 ? rest.slice(0, tab) : rest).trim();
}

export function parseUnifiedDiff(diff: string): { ok: true; value: ParsedDiff } | { ok: false; reason: string } {
  if (typeof diff !== 'string') return { ok: false, reason: 'diff must be a string' };
  const raw = diff.split(/\r\n|\r|\n/);   // tolerate CRLF
  if (raw.length > 0 && raw[raw.length - 1] === '') raw.pop();
  const n = raw.length;
  let i = 0;
  let oldName: string | undefined;
  let newName: string | undefined;

  while (i < n && !(raw[i] ?? '').startsWith('@@')) {
    const l = raw[i] ?? '';
    if (l.startsWith('--- ')) oldName = headerName(l);
    else if (l.startsWith('+++ ')) newName = headerName(l);
    else if (l.trim() === '' || GIT_HEADER_RE.test(l)) { /* ignorable header noise */ }
    else return { ok: false, reason: `unexpected line before first hunk (line ${i + 1})` };
    i++;
  }
  if (i >= n) return { ok: false, reason: 'no hunks found' };

  const hunks: Hunk[] = [];
  while (i < n) {
    const header = raw[i] ?? '';
    const m = HUNK_RE.exec(header);
    if (!m) return { ok: false, reason: `invalid hunk header at line ${i + 1}` };
    const oldStart = Number(m[1]);
    const oldLines = m[2] === undefined ? 1 : Number(m[2]);
    const newStart = Number(m[3]);
    const newLines = m[4] === undefined ? 1 : Number(m[4]);
    const hn = hunks.length + 1;
    i++;

    const lines: string[] = [];
    let oldSeen = 0;
    let newSeen = 0;
    while (i < n && (oldSeen < oldLines || newSeen < newLines)) {
      const l = raw[i] ?? '';
      if (l.startsWith('@@')) break;
      const c = l.charAt(0);
      if (l === '') { lines.push(' '); oldSeen++; newSeen++; }            // blank line = empty context line
      else if (c === ' ') { lines.push(l); oldSeen++; newSeen++; }
      else if (c === '-') { lines.push(l); oldSeen++; }
      else if (c === '+') { lines.push(l); newSeen++; }
      else if (c === '\\') {
        if (lines.length === 0) return { ok: false, reason: `hunk ${hn}: "no newline" marker without a line` };
        lines.push(l);
      } else return { ok: false, reason: `hunk ${hn}: invalid line prefix at line ${i + 1}` };
      if (oldSeen > oldLines || newSeen > newLines) {
        return { ok: false, reason: `hunk ${hn}: body is longer than header counts -${oldStart},${oldLines} +${newStart},${newLines}` };
      }
      i++;
    }
    if (oldSeen !== oldLines || newSeen !== newLines) {
      return { ok: false, reason: `hunk ${hn}: header says -${oldStart},${oldLines} +${newStart},${newLines} but body has -${oldSeen} +${newSeen}` };
    }
    while (i < n && (raw[i] ?? '').startsWith('\\')) { lines.push(raw[i] ?? ''); i++; }
    while (i < n && (raw[i] ?? '') === '') i++;
    if (i < n && !(raw[i] ?? '').startsWith('@@')) {
      const l = raw[i] ?? '';
      if (l.startsWith('--- ') || GIT_HEADER_RE.test(l)) return { ok: false, reason: 'multiple files in one diff are not supported' };
      return { ok: false, reason: `unexpected content after hunk ${hn} (line ${i + 1}); hunk header counts may be wrong` };
    }
    const prev = hunks[hunks.length - 1];
    if (prev && oldStart <= prev.oldStart) return { ok: false, reason: `hunk ${hn} is out of order` };
    hunks.push({ oldStart, oldLines, newStart, newLines, lines });
  }

  const value: ParsedDiff = { hunks };
  if (oldName !== undefined) value.oldName = oldName;
  if (newName !== undefined) value.newName = newName;
  return { ok: true, value };
}

// ---------------------------------------------------------------------------
// line splitting
// ---------------------------------------------------------------------------

interface Split { lines: string[]; eol: boolean }   // eol: text ends with "\n" (true for empty text)

function splitLines(text: string): Split {
  if (text === '') return { lines: [], eol: true };
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') { lines.pop(); return { lines, eol: true }; }
  return { lines, eol: false };
}

function joinLines(lines: string[], eol: boolean): string {
  if (lines.length === 0) return '';
  return lines.join('\n') + (eol ? '\n' : '');
}

// ---------------------------------------------------------------------------
// create (Myers diff on lines)
// ---------------------------------------------------------------------------

type OpType = ' ' | '-' | '+';
interface Op { t: OpType; text: string; oldIdx: number; newIdx: number; noEol: boolean }

const MYERS_MAX_D = 2000;   // beyond this edit distance fall back to replace-all (still a valid diff)

/** Edit script between two id arrays as a string of ' ', '-', '+'; null if the edit distance exceeds MYERS_MAX_D. */
function myers(a: number[], b: number[]): OpType[] | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, MYERS_MAX_D);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && (v[off + k - 1] ?? 0) < (v[off + k + 1] ?? 0))) x = v[off + k + 1] ?? 0;
      else x = (v[off + k - 1] ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) {
        // backtrack
        const out: OpType[] = [];
        let cx = n;
        let cy = m;
        for (let dd = d; dd > 0; dd--) {
          const snap = trace[dd - 1];
          if (!snap) return null;
          const at = (kk: number): number => snap[kk + (dd - 1)] ?? 0;
          const ck = cx - cy;
          let prevK: number;
          if (ck === -dd || (ck !== dd && at(ck - 1) < at(ck + 1))) prevK = ck + 1;
          else prevK = ck - 1;
          const prevX = at(prevK);
          const prevY = prevX - prevK;
          while (cx > prevX && cy > prevY) { out.push(' '); cx--; cy--; }
          if (cx === prevX) { out.push('+'); cy--; }
          else { out.push('-'); cx--; }
        }
        while (cx > 0 && cy > 0) { out.push(' '); cx--; cy--; }
        out.reverse();
        return out;
      }
    }
    trace.push(v.slice(off - d, off + d + 1));
  }
  return null;
}

export function createUnifiedDiff(oldText: string, newText: string, opts?: { name?: string; context?: number }): string {
  const context = Math.max(0, Math.floor(opts?.context ?? DIFF_DEFAULT_CONTEXT));
  const o = splitLines(normalizeNewlines(oldText));
  const nw = splitLines(normalizeNewlines(newText));

  // Token keys: a final line without newline is a different token from the same text with newline.
  const keyOf = (s: Split, i: number): string => (i === s.lines.length - 1 && !s.eol ? '\n' + (s.lines[i] ?? '') : (s.lines[i] ?? ''));
  const ids = new Map<string, number>();
  const idOf = (k: string): number => {
    let id = ids.get(k);
    if (id === undefined) { id = ids.size; ids.set(k, id); }
    return id;
  };
  const a = o.lines.map((_, i) => idOf(keyOf(o, i)));
  const b = nw.lines.map((_, i) => idOf(keyOf(nw, i)));

  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);

  let mid: OpType[];
  if (am.length === 0) mid = bm.map((): OpType => '+');
  else if (bm.length === 0) mid = am.map((): OpType => '-');
  else mid = myers(am, bm) ?? [...am.map((): OpType => '-'), ...bm.map((): OpType => '+')];
  const types: OpType[] = [...new Array<OpType>(pre).fill(' '), ...mid, ...new Array<OpType>(suf).fill(' ')];

  const ops: Op[] = [];
  let oi = 0;
  let ni = 0;
  for (const t of types) {
    if (t === ' ') {
      ops.push({ t, text: o.lines[oi] ?? '', oldIdx: oi, newIdx: ni, noEol: !o.eol && oi === o.lines.length - 1 });
      oi++; ni++;
    } else if (t === '-') {
      ops.push({ t, text: o.lines[oi] ?? '', oldIdx: oi, newIdx: ni, noEol: !o.eol && oi === o.lines.length - 1 });
      oi++;
    } else {
      ops.push({ t, text: nw.lines[ni] ?? '', oldIdx: oi, newIdx: ni, noEol: !nw.eol && ni === nw.lines.length - 1 });
      ni++;
    }
  }

  const changes: number[] = [];
  ops.forEach((op, idx) => { if (op.t !== ' ') changes.push(idx); });
  if (changes.length === 0) return '';

  const groups: Array<[number, number]> = [];
  let gs = changes[0] ?? 0;
  let ge = gs;
  for (let k = 1; k < changes.length; k++) {
    const c = changes[k] ?? 0;
    if (c - ge - 1 <= 2 * context) ge = c;
    else { groups.push([gs, ge]); gs = c; ge = c; }
  }
  groups.push([gs, ge]);

  const name = opts?.name;
  let out = name !== undefined ? `--- a/${name}\n+++ b/${name}\n` : '--- a\n+++ b\n';
  for (const [s, e] of groups) {
    const from = Math.max(0, s - context);
    const to = Math.min(ops.length - 1, e + context);
    const slice = ops.slice(from, to + 1);
    const oldLines = slice.filter((x) => x.t !== '+').length;
    const newLines = slice.filter((x) => x.t !== '-').length;
    const first = ops[from];
    const oldPos = first ? first.oldIdx : 0;
    const newPos = first ? first.newIdx : 0;
    const oldStart = oldLines > 0 ? oldPos + 1 : oldPos;
    const newStart = newLines > 0 ? newPos + 1 : newPos;
    const fmt = (st: number, ct: number): string => (ct === 1 ? `${st}` : `${st},${ct}`);
    out += `@@ -${fmt(oldStart, oldLines)} +${fmt(newStart, newLines)} @@\n`;
    for (const op of slice) {
      out += op.t + op.text + '\n';
      if (op.noEol) out += NO_EOL_MARKER + '\n';
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// apply
// ---------------------------------------------------------------------------

interface Entry { kind: OpType; text: string; noEol: boolean }

function toEntries(h: Hunk): Entry[] {
  const entries: Entry[] = [];
  for (const l of h.lines) {
    if (l.startsWith('\\')) {
      const last = entries[entries.length - 1];
      if (last) last.noEol = true;
      continue;
    }
    const c = l.charAt(0);
    const kind: OpType = c === '-' ? '-' : c === '+' ? '+' : ' ';
    entries.push({ kind, text: l.slice(1), noEol: false });
  }
  return entries;
}

/**
 * Apply a unified diff to `base`.
 * - fuzz 0 (default): each hunk must match exactly at its stated line (plus the shift caused by earlier hunks); any drift is rejected.
 * - fuzz 1: additionally the hunk may match at a different line offset (nearest to the stated line wins), and up to 1 outer context line per end may mismatch.
 * - fuzz 2: same, up to 2 outer context lines per end may mismatch.
 * Removed ('-') and added ('+') lines must always match exactly. CRLF bases are applied as LF and restored to CRLF.
 */
export function applyUnifiedDiff(base: string, diff: string, opts?: { fuzz?: 0 | 1 | 2 }): ApplyResult {
  const fuzz = opts?.fuzz ?? 0;
  const parsed = parseUnifiedDiff(diff);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };

  const crlf = (base.match(/\r\n/g)?.length ?? 0) > (base.replace(/\r\n/g, '').match(/\n/g)?.length ?? 0);
  const sp = splitLines(normalizeNewlines(base));
  const lines = sp.lines;
  let eof = sp.eol;
  let delta = 0;
  let minPos = 0;
  let applied = 0;

  for (let hi = 0; hi < parsed.value.hunks.length; hi++) {
    const h = parsed.value.hunks[hi];
    if (!h) continue;
    const entries = toEntries(h);
    const nEntries = entries.length;
    let lead = 0;
    while (lead < nEntries && entries[lead]?.kind === ' ') lead++;
    let trail = 0;
    while (trail < nEntries - lead && entries[nEntries - 1 - trail]?.kind === ' ') trail++;
    const stated = (h.oldLines > 0 ? h.oldStart - 1 : h.oldStart) + delta;

    let matchedAt = -1;
    let used: Entry[] = [];
    for (let t = 0; t <= fuzz && matchedAt < 0; t++) {
      const dl = Math.min(t, lead);
      const dt = Math.min(t, trail);
      const eff = entries.slice(dl, nEntries - dt);
      const oldSeq = eff.filter((e) => e.kind !== '+');
      const wanted = stated + dl;
      const matches = (pos: number): boolean => {
        if (pos < minPos || pos < 0 || pos + oldSeq.length > lines.length) return false;
        for (let k = 0; k < oldSeq.length; k++) {
          if (lines[pos + k] !== oldSeq[k]?.text) return false;
        }
        const atEof = pos + oldSeq.length === lines.length;
        // 'no newline' flags: only legitimate on the last file line, and must agree with the base
        for (let k = 0; k < oldSeq.length; k++) {
          const flagged = oldSeq[k]?.noEol === true;
          const isLast = k === oldSeq.length - 1;
          if (flagged && !(isLast && atEof && !eof)) return false;
          if (!flagged && isLast && atEof && !eof) return false;
        }
        const newSeq = eff.filter((e) => e.kind !== '-');
        const lastNew = newSeq[newSeq.length - 1];
        if (lastNew?.noEol && pos + oldSeq.length !== lines.length) return false;
        return true;
      };
      let found = -1;
      if (fuzz === 0) {
        if (matches(wanted)) found = wanted;
      } else {
        const limit = lines.length + 1;
        for (let dist = 0; dist <= limit && found < 0; dist++) {
          if (matches(wanted + dist)) found = wanted + dist;
          else if (dist > 0 && matches(wanted - dist)) found = wanted - dist;
        }
      }
      if (found >= 0) { matchedAt = found; used = eff; }
    }
    if (matchedAt < 0) {
      return { ok: false, reason: `hunk ${hi + 1} does not apply at line ${h.oldStart}${fuzz === 0 ? ' (fuzz 0: context must match exactly)' : ''}`, failedHunk: hi + 1 };
    }

    const oldSeq = used.filter((e) => e.kind !== '+');
    const newSeq = used.filter((e) => e.kind !== '-');
    const atEof = matchedAt + oldSeq.length === lines.length;
    lines.splice(matchedAt, oldSeq.length, ...newSeq.map((e) => e.text));
    if (atEof) {
      const lastNew = newSeq[newSeq.length - 1];
      eof = lastNew ? !lastNew.noEol : true;
    }
    delta += newSeq.length - oldSeq.length;
    minPos = matchedAt + newSeq.length;
    applied++;
  }

  let text = joinLines(lines, eof);
  if (crlf) text = text.replace(/\n/g, '\r\n');
  return { ok: true, text, hunks: applied };
}
