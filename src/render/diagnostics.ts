// Normalise D2 diagnostics for the error panel (DESIGN.md §8.5).
//
// Two engine shapes are handled:
//  - `d2.validate()` report: {valid, diagnostics:[{severity,file,line,column,end_line,end_column,message,code}]}
//    (1-based lines/columns, UTF-16 columns)
//  - `renderSVG`/`compile` rejection: Error whose message is a JSON array of
//    [{range:"index,0:0:0-0:4:4", errmsg:"index:1:1: connection missing destination"}]
//    (range lines are 0-based, errmsg is 1-based).
// Anything unparseable becomes one readable Diagnostic instead of being lost.

import type { Diagnostic } from '@shared/contracts';

const MAX_DIAGNOSTICS = 100;
const MAX_MESSAGE = 2000;

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function asInt(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : undefined;
}

function clampMessage(message: string): string {
  const m = message.replace(/\s+$/, '');
  return m.length > MAX_MESSAGE ? `${m.slice(0, MAX_MESSAGE - 1)}…` : m;
}

function fromStructured(report: Record<string, unknown>): Diagnostic[] {
  const raw = report.diagnostics;
  if (!Array.isArray(raw)) return [];
  const out: Diagnostic[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const d = item as Record<string, unknown>;
    const message = asString(d.message) ?? asString(d.errmsg);
    if (!message) continue;
    const diag: Diagnostic = {
      severity: d.severity === 'warning' ? 'warning' : 'error',
      message: clampMessage(message),
    };
    const line = asInt(d.line);
    const column = asInt(d.column);
    const endLine = asInt(d.end_line);
    const endColumn = asInt(d.end_column);
    const code = asString(d.code);
    const file = asString(d.file);
    if (line !== undefined) diag.line = line;
    if (column !== undefined) diag.column = column;
    if (endLine !== undefined) diag.endLine = endLine;
    if (endColumn !== undefined) diag.endColumn = endColumn;
    if (code !== undefined) diag.code = code;
    if (file !== undefined) diag.file = file;
    out.push(diag);
  }
  return out;
}

/** Parse one `{range, errmsg}` item from a render rejection. */
function fromRangeItem(item: Record<string, unknown>): Diagnostic | null {
  const errmsg = asString(item.errmsg);
  if (!errmsg) return null;
  const m = /^([^:]*):(\d+):(\d+):\s*([\s\S]*)$/.exec(errmsg);
  const diag: Diagnostic = {
    severity: 'error',
    message: clampMessage(m?.[4] ?? errmsg),
  };
  if (m) {
    diag.line = Number(m[2]);
    diag.column = Number(m[3]);
  } else {
    diag.message = clampMessage(errmsg);
  }
  const range = asString(item.range);
  if (range) {
    const r = /^[^,]*,\d+:\d+:\d+-(\d+):(\d+):(\d+)$/.exec(range);
    if (r) {
      const endLine = Number(r[1]) + 1; // range lines are 0-based
      if (diag.line === undefined || endLine >= diag.line) diag.endLine = endLine;
    }
  }
  return diag;
}

function fromUnknown(value: unknown): Diagnostic[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) {
    const out: Diagnostic[] = [];
    for (const item of value) {
      if (item && typeof item === 'object') {
        const diag = fromRangeItem(item as Record<string, unknown>);
        if (diag) out.push(diag);
      }
    }
    return out;
  }
  if (value instanceof Error) return fromUnknown(value.message);
  if (typeof value === 'string') {
    const text = value.trim();
    if (text.startsWith('[') || text.startsWith('{')) {
      try {
        const parsed: unknown = JSON.parse(text);
        const out = fromUnknown(parsed);
        if (out.length > 0) return out;
      } catch {
        // fall through to plain-text handling
      }
    }
    const m = /^(?:[^:]*):(\d+):(\d+):\s*([\s\S]*)$/.exec(text);
    if (m) {
      return [{ severity: 'error', line: Number(m[1]), column: Number(m[2]), message: clampMessage(m[3] ?? text) }];
    }
    if (text.length > 0) return [{ severity: 'error', message: clampMessage(text) }];
    return [];
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const structured = fromStructured(obj);
    if (structured.length > 0) return structured;
    const inner = obj.error ?? obj.message;
    if (typeof inner === 'string' || inner instanceof Error) return fromUnknown(inner);
  }
  return [];
}

function dedupeSort(list: Diagnostic[]): Diagnostic[] {
  const seen = new Set<string>();
  const out: Diagnostic[] = [];
  for (const d of list) {
    const k = `${d.line ?? ''}:${d.column ?? ''}:${d.message}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(d);
  }
  out.sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0));
  return out.slice(0, MAX_DIAGNOSTICS);
}

/** Map any D2 error/report shape to readable, bounded Diagnostics. Never throws. */
export function mapDiagnostics(report: unknown): Diagnostic[] {
  try {
    return dedupeSort(fromUnknown(report));
  } catch {
    return [{ severity: 'error', message: 'D2 reported an error that could not be read' }];
  }
}
