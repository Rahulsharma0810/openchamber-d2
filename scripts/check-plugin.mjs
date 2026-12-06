// Fails unless plugin/index.js exists, has no `import` statement, and has a default export.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'plugin/index.js');

let text;
try {
  text = await readFile(file, 'utf8');
} catch {
  console.error('plugin check FAILED: plugin/index.js does not exist (run `npm run build`)');
  process.exit(1);
}

const problems = [];
// Static `import x from`, `import {`, `import * as`, `import "x"`, and dynamic `import(`.
if (/(?:^|[;}\n])\s*import\s*[\w{*"'`]/.test(text) || /\bimport\s*\(/.test(text)) {
  problems.push('contains an `import` statement; the plugin must be self-contained');
}
if (!/\bexport\s+default\b|\bexport\s*\{[^}]*\bas\s+default\b[^}]*\}/.test(text)) {
  problems.push('contains no `export default`');
}

if (problems.length > 0) {
  for (const p of problems) console.error(`plugin check FAILED: plugin/index.js ${p}`);
  process.exit(1);
}
console.log('plugin OK');
