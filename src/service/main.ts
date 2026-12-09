// Guest service process entry (DESIGN.md §4.4). Built to `service/main.js` (ESM, Node >= 22).
//
// Contract with OpenChamber (sdk GUEST_SERVICES): env OPENCHAMBER_SERVICE_PORT + OPENCHAMBER_SERVICE_TOKEN
// (required), OPENCHAMBER_HOST_CALLBACK_URL (optional, used by `createServiceHost`); bind 127.0.0.1 ONLY; every
// request carries `Authorization: Bearer <token>`; `GET /health` -> 200 within 15 s. The process refuses to start
// without a token. It never logs the token, makes no outbound requests of its own (the only client call is the
// SDK's loopback callback to OpenChamber for `setInstructions` / `emit`), and reads or writes nothing except,
// read-only, the sidecar files under the project directory the host names in `/instructions/refresh`, plus the
// short-lived pending-open record the plugin leaves in the OS temp dir (`/pending-open`: read + delete).

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createServiceHost } from '@openchamber/sdk';
import { createServiceHandler, type ServiceRenderer } from './http';
import { applyInstructions } from './instructions';
import { createProjectRootGuard } from './project-root';
import { createWasmRenderer } from './render';
import { SIDECAR_CHANGED_TOPIC, watchSidecars, type SidecarWatcher } from './watch';

export const SERVICE_NAME = 'openchamber-d2-service';
export const SERVICE_VERSION = '1.0.0';

/** The slice of the SDK service host used here (`emit`, `setInstructions`). */
export interface ServiceHostLike {
  emit(topic: string, data?: never): Promise<unknown>;
  setInstructions?(directory: string | null, text: string): Promise<unknown>;
}

export interface StartOptions {
  env: Record<string, string | undefined>;
  renderer?: ServiceRenderer;
  /** Defaults to the SDK `createServiceHost({env})`. Injectable for tests. */
  host?: unknown;
  /** Log sink; defaults to stderr. Never receives the token. */
  log?: (line: string) => void;
  /** Disable the sidecar watcher (tests). */
  watch?: boolean;
  watchIntervalMs?: number;
  /** Canonical project root the service may watch; default: the first directory `/instructions/refresh` names. */
  projectRoot?: string | null;
}

export interface RunningService {
  port: number;
  close(): Promise<void>;
}

function readBody(req: http.IncomingMessage, limit: number): Promise<{ ok: true; body: string } | { ok: false }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (c: Buffer) => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        done = true;
        resolve({ ok: false });       // the caller answers 413 and then drops the connection
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!done) {
        done = true;
        resolve({ ok: true, body: Buffer.concat(chunks).toString('utf8') });
      }
    });
    req.on('error', () => {
      if (!done) {
        done = true;
        resolve({ ok: false });
      }
    });
  });
}

export async function startService(opts: StartOptions): Promise<RunningService> {
  const log = opts.log ?? ((l: string) => process.stderr.write(`[d2-service] ${l}\n`));
  const token = opts.env.OPENCHAMBER_SERVICE_TOKEN;
  if (!token) throw new Error('OPENCHAMBER_SERVICE_TOKEN is not set; refusing to start without a token');
  const portText = opts.env.OPENCHAMBER_SERVICE_PORT;
  const port = Number(portText);
  if (portText === undefined || portText === '' || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('OPENCHAMBER_SERVICE_PORT is not a valid port');
  }

  const renderer = opts.renderer ?? createWasmRenderer();
  const host = (opts.host ?? createServiceHost({ env: opts.env })) as ServiceHostLike;
  const projectRoot = createProjectRootGuard({
    projectRoot:
      opts.projectRoot ??
      opts.env.OPENCHAMBER_PROJECT_DIR ??
      opts.env.OPENCHAMBER_SERVICE_PROJECT_DIR ??
      null,
  });
  let watcher: SidecarWatcher | null = null;
  let watchedRoot: string | null = null;

  function startWatching(directory: string): void {
    if (opts.watch === false || watchedRoot === directory) return;
    watcher?.();
    watchedRoot = directory;
    const wo: Parameters<typeof watchSidecars>[0] = {
      root: directory,
      emit: (topic, data) => host.emit(topic, data as never),
      onError: (m) => log(m),
    };
    if (opts.watchIntervalMs !== undefined) wo.intervalMs = opts.watchIntervalMs;
    watcher = watchSidecars(wo);
  }

  const handle = createServiceHandler({
    token,
    renderer,
    version: { service: SERVICE_NAME },
    refreshInstructions: async (directory) => {
      // Only the project root or a path inside it may (re)target the read-only sidecar watcher.
      if (directory !== null) startWatching(await projectRoot.allow(directory));
      return applyInstructions(host, directory);
    },
  });

  const server = http.createServer((req, res) => {
    void (async () => {
      const body = await readBody(req, 2_100_000);
      if (!body.ok) {
        res.writeHead(413, { 'Content-Type': 'application/json', Connection: 'close' });
        res.end(JSON.stringify({ error: 'request body too large' }), () => req.destroy());
        return;
      }
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
      const out = await handle({ method: req.method ?? 'GET', path: req.url ?? '/', headers, body: body.body });
      res.writeHead(out.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(out.body);
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal error' }));
    });
  });
  server.requestTimeout = 30_000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const boundPort = (server.address() as AddressInfo).port;
  log(`listening on 127.0.0.1:${boundPort}`);

  // Fire-and-forget: both calls are best-effort and the host may not answer (not started by OpenChamber).
  // The Node WASM engine is intentionally not loaded here: `d2.service-ready` reports `d2: null` and the
  // engine (a worker thread plus WASM) starts on the first `/render` or `/version` request only.
  void (async () => {
    try {
      await host.emit('d2.service-ready', { service: SERVICE_NAME, d2: null, d2Found: false } as never);
    } catch {
      /* the page also asks /version */
    }
    await applyInstructions(host, null);
  })();

  return {
    port: boundPort,
    async close() {
      watcher?.();
      watcher = null;
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      await renderer.dispose?.();
    },
  };
}

export { SIDECAR_CHANGED_TOPIC };

// Started by OpenChamber as `node service/main.js` with the contract env set. Not started under the test runner.
if (process.env.OPENCHAMBER_SERVICE_PORT !== undefined && process.env.VITEST === undefined) {
  startService({ env: process.env })
    .then((svc) => {
      const stop = (): void => {
        void svc.close().finally(() => process.exit(0));
      };
      process.once('SIGTERM', stop);
      process.once('SIGINT', stop);
    })
    .catch((e: unknown) => {
      process.stderr.write(`[d2-service] failed to start: ${e instanceof Error ? e.message : String(e)}\n`);
      process.exit(1);
    });
}
