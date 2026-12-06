// Chat block surface (DESIGN.md §4.6): renders a D2Diagram(file|source) block
// emitted by the agent. Block args are model-written and therefore untrusted:
// the file path is validated by open(), the source is length-capped, and the
// title is plain text only.

import { connectHost } from '@openchamber/sdk';
import type { Actor } from '@shared/types';
import type { AppDeps, AppHandle, HostPort, SurfaceKind } from '@shared/contracts';
import type { D2BlockArgs } from '@shared/protocol';
import {
  createAnnotationStore,
  createChunkedStorage,
  createFileBackend,
  createHostPort,
  createProposalService,
  createSettingsStore,
  projKey,
} from '../store';
import { createInteraction } from '../interaction';
import { createRenderer } from '../render';
import { createApp, createBus } from './app';

interface Booted {
  app: AppHandle;
  hostPort: HostPort;
}

function boot(root: HTMLElement, host: unknown, surface: SurfaceKind): Booted {
  const hostPort = createHostPort(host);
  const bus = createBus();
  const settings = createSettingsStore(hostPort);
  const files = createFileBackend(hostPort);
  const storage = createChunkedStorage(hostPort);
  const actor: Actor = { kind: 'user' };
  const store = createAnnotationStore({
    files,
    storage,
    settings,
    bus,
    actor,
    projectKey: async () => (files.projectDir ? projKey(files.projectDir) : null),
  });
  const proposals = createProposalService({ files, store, bus, actor });
  const renderer = createRenderer({ host: hostPort, doc: document, bus });
  const deps: AppDeps & { root: HTMLElement } = {
    host: hostPort,
    bus,
    renderer,
    files,
    store,
    settings,
    proposals,
    createInteraction,
    surface,
    doc: document,
    root,
  };
  const app = createApp(deps);
  return { app, hostPort };
}

function openBlockArgs(app: AppHandle, args: D2BlockArgs | undefined): void {
  if (!args || typeof args !== 'object') return;
  const file = typeof args.file === 'string' ? args.file : undefined;
  const source = typeof args.source === 'string' ? args.source : undefined;
  const title = typeof args.title === 'string' ? args.title.slice(0, 200) : undefined;
  if (file !== undefined && file !== '') {
    void app.open(file);
  } else if (source !== undefined && source !== '') {
    void app.openSource(source, title);
  }
}

/**
 * Mount the block surface and render the D2Diagram args the host delivers.
 *
 * Lazy (optimize-render #2 + block-surface fallback): the renderer is created
 * up front but NOTHING renders and the D2 WASM engine is NOT initialised until
 * the block scrolls into view. With `IntersectionObserver` we defer opening
 * until the block is (nearly) visible; without it we render eagerly. The shared
 * engine asset (`@terrastruct/d2`) is fetched only on first render; if a shared
 * file cannot be loaded in the guest frame the in-page tier falls back to the
 * service tier. One engine instance is reused for the whole frame.
 */
export function mountBlock(root: HTMLElement, host: unknown): void {
  const { app, hostPort } = boot(root, host, 'block');
  const win = root.ownerDocument.defaultView;

  let latestArgs: D2BlockArgs | undefined;
  let hasBlock = false;
  let visible = true;
  let started = false;
  let visibilityObserver: IntersectionObserver | null = null;

  const start = (): void => {
    if (started || !hasBlock || !visible) return;
    started = true;
    visibilityObserver?.disconnect();
    visibilityObserver = null;
    openBlockArgs(app, latestArgs);
  };

  hostPort.onBlock((block) => {
    latestArgs = (block.args ?? undefined) as D2BlockArgs | undefined;
    hasBlock = true;
    start();
  });

  if (typeof IntersectionObserver !== 'undefined') {
    visible = false;
    try {
      visibilityObserver = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting || e.intersectionRatio > 0)) visible = true;
        else if (!started) visible = false;
        start();
      }, { rootMargin: '200px' });
      visibilityObserver.observe(root);
    } catch {
      visible = true;
      visibilityObserver = null;
      start();
    }
  }

  if (win) {
    win.addEventListener('pagehide', () => {
      visibilityObserver?.disconnect();
      app.destroy();
      hostPort.dispose();
    }, { once: true });
  }
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(() => {
      const height = Math.max(24, Math.min(960, Math.round(root.getBoundingClientRect().height)));
      try { hostPort.setHeight(height); } catch { /* block height is best-effort */ }
    });
    observer.observe(root);
  }
}

/** Alias used by ui/block.html's boot path. */
export function bootBlock(root: HTMLElement, host: unknown): void {
  mountBlock(root, host);
}

function showFatal(root: HTMLElement, err: unknown): void {
  const doc = root.ownerDocument;
  const box = doc.createElement('div');
  box.className = 'd2-fatal';
  box.setAttribute('role', 'alert');
  const title = doc.createElement('p');
  title.className = 'd2-fatal-title';
  title.textContent = 'D2 Diagram could not start';
  const message = doc.createElement('p');
  message.textContent = err instanceof Error ? err.message : String(err);
  box.append(title, message);
  root.replaceChildren(box);
}

function autoBoot(): void {
  const root = document.getElementById('app');
  if (!root) return;
  try {
    mountBlock(root, connectHost());
  } catch (err) {
    showFatal(root, err);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', autoBoot, { once: true });
} else {
  autoBoot();
}
