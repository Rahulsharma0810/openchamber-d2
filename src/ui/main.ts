// UI entry (DESIGN.md §10 Task B): builds the host port, stores, renderer and
// interaction layer, then mounts the app. Runs as an IIFE bundle in the guest
// iframe; nothing leaves the page except documented host calls.

import { connectHost } from '@openchamber/sdk';
import type { Actor } from '@shared/types';
import type { AppDeps, AppHandle, HostPort, SurfaceKind } from '@shared/contracts';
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

/** Mount the full D2 Diagrams page or rail panel. */
export function mountApp(root: HTMLElement, host: unknown): AppHandle {
  const { app, hostPort } = boot(root, host, 'panel');
  const win = root.ownerDocument.defaultView;
  if (win) {
    win.addEventListener('pagehide', () => {
      app.destroy();
      hostPort.dispose();
    }, { once: true });
  }
  return app;
}

function showFatal(root: HTMLElement, err: unknown): void {
  const doc = root.ownerDocument;
  const box = doc.createElement('div');
  box.className = 'd2-fatal';
  box.setAttribute('role', 'alert');
  const title = doc.createElement('p');
  title.className = 'd2-fatal-title';
  title.textContent = 'D2 Diagrams could not start';
  const message = doc.createElement('p');
  message.textContent = err instanceof Error ? err.message : String(err);
  box.append(title, message);
  root.replaceChildren(box);
}

function autoBoot(): void {
  const root = document.getElementById('app');
  if (!root) return;
  try {
    mountApp(root, connectHost());
  } catch (err) {
    showFatal(root, err);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', autoBoot, { once: true });
} else {
  autoBoot();
}
