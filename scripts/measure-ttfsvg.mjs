// Time-to-first-rendered-SVG harness (docs/perf.md "Render").
//
// Headless Node/Bun measurement, no browser. Builds ONE renderer (engine init
// happens lazily on first render inside @terrastruct/d2), renders each example
// source through the real `createRenderer` pipeline (compile + render + SVG
// sanitise + DiagramView construction over a happy-dom document), and reports:
//   - engine-init time (first render minus warm steady-state render),
//   - time to first rendered SVG (total, first call, per source),
//   - steady-state warm render time,
//   - rendered SVG size,
//   - whether the second identical render is served from cache (TTFSVG cache).
//
// Usage: bun scripts/measure-ttfsvg.mjs [--json]
// Sources: examples/architecture.d2, examples/large.d2 (paths may follow `--`).
import { performance } from 'node:perf_hooks';
import { readFile } from 'node:fs/promises';
import { Window } from 'happy-dom';
import { createRenderer } from '../src/render/engine.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const args = process.argv.slice(2);
const jsonOut = args.includes('--json');
const rest = args.filter((a) => a !== '--json' && a !== '--');
const SOURCES = rest.length > 0 ? rest : ['examples/architecture.d2', 'examples/large.d2'];

const SETTINGS = {
  layout: 'dagre',
  sketch: false,
  pad: 100,
  themeLight: 0,
  themeDark: 200,
  askMode: 'compose',
  sidecar: 'ask',
  pollMs: 2000,
  allowExternalImages: false,
  pngScale: 2,
  exportTransparent: false,
  playground: false,
};

const window = new Window({ url: 'http://localhost/' });
const doc = window.document;
// sanitize.ts uses the global DOMParser; expose happy-dom's.
if (typeof globalThis.DOMParser === 'undefined') {
  globalThis.DOMParser = window.DOMParser;
}
if (typeof globalThis.XMLSerializer === 'undefined') {
  globalThis.XMLSerializer = window.XMLSerializer;
}

const bus = { on: () => () => {}, emit: () => {} };
const host = {
  serviceRequest: async () => { throw new Error('service disabled in measurement'); },
  serviceStatus: async () => 'stopped',
  capabilities: () => ({ prompt: false, files: false, service: false, blocks: false }),
};

async function timeRender(renderer, req) {
  const t0 = performance.now();
  const outcome = await renderer.render(req);
  const ms = performance.now() - t0;
  return { outcome, ms };
}

async function main() {
  const sources = [];
  for (const rel of SOURCES) {
    const path = rel.startsWith('/') ? rel : ROOT + rel;
    sources.push({ rel, source: await readFile(path, 'utf8') });
  }

  const results = [];

  // Single shared renderer: one engine instance per frame.
  const renderer = createRenderer({ host, doc, bus });

  // Engine init: first render of a trivial source in a scratch renderer.
  // Measure with a fresh renderer so init is attributed correctly.
  const initProbe = createRenderer({ host, doc, bus });
  const initStart = performance.now();
  const initOutcome = await initProbe.render({
    diagramId: 'init-probe',
    source: 'a -> b',
    settings: SETTINGS,
    mode: 'light',
  });
  const engineInitMs = performance.now() - initStart;
  await initProbe.dispose();

  for (const { rel, source } of sources) {
    const req = { diagramId: `measure:${rel}`, source, settings: SETTINGS, mode: 'light' };

    // Time to first rendered SVG (includes lazy engine init on first call).
    const first = await timeRender(renderer, req);
    // Warm steady-state (identical source again; cache may serve it).
    const warm = await timeRender(renderer, req);
    // A second identical call to observe cache behaviour.
    const cached = await timeRender(renderer, req);

    const svg = first.outcome.ok ? first.outcome.view.svg.outerHTML : '';
    results.push({
      source: rel,
      sourceBytes: Buffer.byteLength(source, 'utf8'),
      ok: first.outcome.ok,
      engine: first.outcome.ok ? first.outcome.view.engine : null,
      ttfsvgMs: round(first.ms),
      warmMs: round(warm.ms),
      secondIdenticalMs: round(cached.ms),
      svgBytes: Buffer.byteLength(svg, 'utf8'),
      elements: first.outcome.ok ? first.outcome.view.elements.size : 0,
      diagnostics: first.outcome.ok ? [] : first.outcome.diagnostics,
    });
  }

  await renderer.dispose();

  const report = {
    engineInitMs: round(engineInitMs),
    engineInitOk: initOutcome.ok,
    results,
    node: process.version,
    bun: typeof Bun !== 'undefined' ? Bun.version : null,
  };

  if (jsonOut) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`engine init (first trivial render): ${report.engineInitMs} ms (ok=${report.engineInitOk})`);
    for (const r of results) {
      console.log(
        `${r.source}: TTFSVG ${r.ttfsvgMs} ms | warm ${r.warmMs} ms | 2nd identical ${r.secondIdenticalMs} ms | ` +
          `ok=${r.ok} engine=${r.engine} source=${r.sourceBytes}B svg=${r.svgBytes}B elements=${r.elements}`,
      );
      if (!r.ok) console.log(`  diagnostics: ${JSON.stringify(r.diagnostics)}`);
    }
  }
}

function round(n) {
  return Math.round(n * 100) / 100;
}

// Top-level await: Bun (and Node) drain the event loop; a pending promise alone
// does not keep the process alive, and worker teardown must finish.
await main().catch((err) => {
  console.error(err);
  process.exit(1);
});
