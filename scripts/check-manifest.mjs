// Manifest check (Task A, DESIGN.md §2). Validates package.json's `openchamber`
// block and that every declared entry exists on disk (run after `npm run build`).
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];
const fail = (msg) => errors.push(msg);

const abs = (rel) => path.join(root, rel);

async function exists(rel) {
  try {
    await stat(abs(rel));
    return true;
  } catch {
    return false;
  }
}

async function isDir(rel) {
  try {
    return (await stat(abs(rel))).isDirectory();
  } catch {
    return false;
  }
}

function safeRel(p) {
  return (
    typeof p === 'string' &&
    p.length > 0 &&
    !p.startsWith('/') &&
    !p.startsWith('~') &&
    !p.includes('\\') &&
    !p.split('/').includes('..') &&
    !/^[a-z]+:/i.test(p)
  );
}

// Authoritative schema check with the SDK's own parser (same one the host uses).
try {
  const { parseManifestJson } = await import('@openchamber/sdk/schemas');
  const parsed = parseManifestJson(await readFile(abs('package.json'), 'utf8'));
  if (parsed && parsed.ok === false) fail(`SDK schema: ${parsed.code}: ${parsed.message}`);
} catch (e) {
  fail(`SDK schema check could not run: ${e?.message ?? e}`);
}

const pkg = JSON.parse(await readFile(abs('package.json'), 'utf8'));
const oc = pkg.openchamber;

if (typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+/.test(pkg.version)) fail('package.json version must be semver');
if (pkg.type !== 'module') fail('package.json type must be "module"');

if (!oc || typeof oc !== 'object') {
  fail('package.json has no `openchamber` block');
} else {
  if (oc.apiVersion !== 1) fail(`openchamber.apiVersion must be 1 (got ${JSON.stringify(oc.apiVersion)})`);
  for (const key of ['id', 'name', 'icon']) {
    if (typeof oc[key] !== 'string' || oc[key] === '') fail(`openchamber.${key} is required`);
  }
  if (typeof oc.id === 'string' && !/^[a-z][a-z0-9-]*$/.test(oc.id)) fail(`openchamber.id is not kebab-case: ${oc.id}`);
  const range = oc.engines?.openchamber;
  if (typeof range !== 'string' || range === '') fail('openchamber.engines.openchamber is required');
  else {
    const m = /(\d+)\.(\d+)\.(\d+)/.exec(range);
    if (!m || Number(m[1]) < 2 || (Number(m[1]) === 2 && Number(m[2]) < 9)) {
      fail(`openchamber.engines.openchamber floor must be >= 2.9.0 (got ${range})`);
    }
  }
  if (typeof oc.icon === 'string' && !(await exists(oc.icon))) fail(`icon file missing: ${oc.icon}`);

  const c = oc.contributes ?? {};

  const caps = Array.isArray(c.capabilities) ? [...c.capabilities].sort() : null;
  if (!caps || caps.length !== 2 || caps[0] !== 'files' || caps[1] !== 'prompt') {
    fail(`contributes.capabilities must be exactly ["files","prompt"] (got ${JSON.stringify(c.capabilities)})`);
  }
  for (const forbidden of ['filesystem', 'integration', 'origins']) {
    if (forbidden in c) fail(`manifest must not declare \`${forbidden}\` (offline, project-relative only)`);
  }

  const entries = [];
  if (!c.panel?.entry) fail('contributes.panel.entry is required');
  else entries.push(['panel.entry', c.panel.entry]);
  if (c.panel?.mobile !== undefined && c.panel.mobile !== true) fail('contributes.panel.mobile must be true when present');
  if (!c.page?.entry) fail('contributes.page.entry is required');
  else entries.push(['page.entry', c.page.entry]);
  if (c.page?.title !== 'D2 Diagrams') fail('contributes.page.title must be "D2 Diagrams"');

  const blocks = Array.isArray(c.blocks) ? c.blocks : [];
  if (blocks.length === 0 || blocks.length > 4) fail(`contributes.blocks must have 1..4 entries (got ${blocks.length})`);
  blocks.forEach((b, i) => {
    if (!b?.name) fail(`contributes.blocks[${i}].name is required`);
    if (!b?.entry) fail(`contributes.blocks[${i}].entry is required`);
    else entries.push([`blocks[${i}].entry`, b.entry]);
    if (!Array.isArray(b?.args) || b.args.length === 0 || b.args.length > 8) fail(`contributes.blocks[${i}].args must have 1..8 entries`);
    if (typeof b?.height === 'number' && (b.height < 24 || b.height > 960)) fail(`contributes.blocks[${i}].height must be 24..960`);
  });

  if (!c.service?.entry) fail('contributes.service.entry is required');
  else entries.push(['service.entry', c.service.entry]);
  if (c.service && c.service.runtime !== 'host') fail('contributes.service.runtime must be "host"');
  // SDK 2.9.0 schema only accepts keepRunning: true; omitting it gives the same
  // default idle-stop behaviour DESIGN.md wants, so false is not allowed here.
  if (c.service && c.service.keepRunning !== undefined && c.service.keepRunning !== true) {
    fail('contributes.service.keepRunning may only be true or omitted (SDK 2.9.0 schema)');
  }
  const perms = c.service?.permissions ?? {};
  for (const k of ['exec', 'sockets']) {
    if (perms[k] !== undefined && (!Array.isArray(perms[k]) || perms[k].length > 0)) {
      fail(`contributes.service.permissions.${k} must be empty (offline, no subprocesses)`);
    }
  }

  if (c.instructions !== true) fail('contributes.instructions must be true');
  if (c.instructions === true && !c.service) fail('contributes.instructions needs a service');

  if (typeof c.opencodePlugin !== 'string' || c.opencodePlugin === '') {
    fail('contributes.opencodePlugin is required (folder containing index.js)');
  } else if (!safeRel(c.opencodePlugin)) {
    fail(`contributes.opencodePlugin must be package-relative (got ${c.opencodePlugin})`);
  } else if (!(await isDir(c.opencodePlugin))) {
    fail(`opencodePlugin folder missing: ${c.opencodePlugin}`);
  } else if (!(await exists(path.join(c.opencodePlugin, 'index.js')))) {
    fail(`opencodePlugin folder has no index.js: ${c.opencodePlugin}/index.js`);
  }

  if (typeof c.skills !== 'string' || c.skills === '') fail('contributes.skills is required');
  else if (!safeRel(c.skills)) fail(`contributes.skills must be package-relative (got ${c.skills})`);
  else if (!(await isDir(c.skills))) fail(`skills folder missing: ${c.skills}`);

  const tools = Array.isArray(c.tools) ? c.tools : [];
  if (tools.length > 16) fail(`contributes.tools has ${tools.length} entries; the maximum is 16`);
  if (!tools.some((t) => typeof t?.match === 'string' && t.match.startsWith('d2_'))) fail('contributes.tools must style the d2_* tools');

  for (const [label, rel] of entries) {
    if (!safeRel(rel)) {
      fail(`${label} must be package-relative without .. or a URL (got ${rel})`);
      continue;
    }
    if (!(await exists(rel))) fail(`${label} missing on disk (run \`npm run build\`): ${rel}`);
  }
}

if (errors.length > 0) {
  for (const e of errors) console.error(`manifest check FAILED: ${e}`);
  process.exit(1);
}
console.log('manifest OK');
