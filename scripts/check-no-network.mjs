// Offline check (DESIGN.md §7.3). Scans src/**/*.{ts,tsx,mts} and ui/*.html
// (when present) for runtime network use. Fails (exit 1) on any hit.
//
// Flagged (outside comments):
//   fetch(            XMLHttpRequest     WebSocket       EventSource
//   navigator.sendBeacon                 import("http(s)://...")
//   `//cdn` and `https://` / `http://` / protocol-relative `//host` URLs in code.
//
// Allow-list (never flagged):
//   - anything inside // line comments, /* block comments */ and HTML comments;
//   - the extension id `openchamber-d2`;
//   - `127.0.0.1` / `localhost` loopback URLs (the service client talks to the
//     local service only);
//   - XML/SVG namespace URIs `http://www.w3.org/...` (identifiers, not requests);
//   - a line carrying `// offline-ok: <reason>` (use sparingly, reviewed in code review).
// The built bundles (ui/main.js etc.) are NOT scanned: D2.js and the SDK
// transport are third-party and inspected separately (§7.3).
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const API_RULES = [
  [/\bfetch\s*\(/, 'fetch('],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
  [/\bWebSocket\b/, 'WebSocket'],
  [/\bEventSource\b/, 'EventSource'],
  [/\bnavigator\s*\.\s*sendBeacon\b/, 'navigator.sendBeacon'],
  [/\bimport\s*\(\s*["'`]https?:\/\//, 'import() from http(s)'],
  [/\bimportScripts\s*\(/, 'importScripts('],
];
const URL_RULES = [
  [/\/\/cdn\b/i, '//cdn reference'],
  [/https?:\/\/(?!(?:127\.0\.0\.1|localhost)(?:[:/]|$))(?!www\.w3\.org\/)[^\s"'`)]+/i, 'external URL literal'],
  [/(["'`])\/\/[a-z0-9][\w.-]*\.[a-z]{2,}/i, 'protocol-relative URL literal'],
];

async function* walk(dir, filter) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p, filter);
    else if (filter(p)) yield p;
  }
}

// Replace comments with spaces (keeping newlines) so line numbers stay correct.
function stripComments(text, isHtml) {
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  let out = text;
  if (isHtml) {
    out = out.replace(/<!--[\s\S]*?-->/g, blank);
  }
  out = out.replace(/\/\*[\s\S]*?\*\//g, blank);
  // Line comments: only when `//` is not part of a URL (preceded by `:`) and not inside quotes (best effort).
  out = out
    .split('\n')
    .map((line) => {
      let quote = null;
      for (let i = 0; i < line.length - 1; i += 1) {
        const c = line[i];
        if (quote) {
          if (c === '\\') i += 1;
          else if (c === quote) quote = null;
        } else if (c === '"' || c === "'" || c === '`') quote = c;
        else if (c === '/' && line[i + 1] === '/' && line[i - 1] !== ':') {
          return line.slice(0, i) + ' '.repeat(line.length - i);
        }
      }
      return line;
    })
    .join('\n');
  return out;
}

const files = [];
for await (const f of walk(path.join(root, 'src'), (p) => /\.(ts|tsx|mts)$/.test(p))) files.push(f);
for await (const f of walk(path.join(root, 'ui'), (p) => p.endsWith('.html'))) files.push(f);

const hits = [];
for (const file of files) {
  const raw = await readFile(file, 'utf8');
  const rawLines = raw.split('\n');
  const isHtml = file.endsWith('.html');
  const lines = stripComments(raw, isHtml).split('\n');
  lines.forEach((line, i) => {
    if (/offline-ok:/.test(rawLines[i] ?? '')) return;
    const scrubbed = line.replace(/openchamber-d2/g, '');
    for (const [re, label] of [...API_RULES, ...URL_RULES]) {
      if (re.test(scrubbed)) {
        hits.push(`${path.relative(root, file)}:${i + 1}: ${label}: ${(rawLines[i] ?? '').trim()}`);
        break;
      }
    }
  });
}

if (hits.length > 0) {
  for (const h of hits) console.error(`offline check FAILED: ${h}`);
  process.exit(1);
}
console.log(`offline OK (${files.length} files scanned)`);
