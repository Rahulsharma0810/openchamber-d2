// Settings panel (DESIGN.md §8, §10 Task B): render and annotation preferences,
// persisted through the SettingsStore. Native labelled controls only.

import type { Settings, SettingsStore } from '@shared/contracts';
import { POLL_MS_DEFAULT, POLL_MS_MAX, POLL_MS_MIN, SERVICE_PAD_MAX, SERVICE_THEME_ID_MAX } from '@shared/constants';

export interface SettingsPanelDeps {
  settings: SettingsStore;
  onChange?(settings: Settings): void;
}

export interface SettingsPanel {
  el: HTMLElement;
  open(): void;
  close(): void;
  toggle(): void;
  isOpen(): boolean;
  refresh(): void;
  setEngine(engine?: string): void;
}

function field(doc: Document, label: string, control: HTMLElement): HTMLLabelElement {
  const wrap = doc.createElement('label');
  wrap.className = 'd2-field';
  const text = doc.createElement('span');
  text.className = 'd2-field-label';
  text.textContent = label;
  wrap.append(text, control);
  return wrap;
}

export function createSettingsPanel(doc: Document, deps: SettingsPanelDeps): SettingsPanel {
  const el = doc.createElement('div');
  el.className = 'd2-settings';
  el.hidden = true;

  const head = doc.createElement('div');
  head.className = 'd2-settings-head';
  const heading = doc.createElement('h2');
  heading.className = 'd2-settings-title';
  heading.textContent = 'Diagram settings';
  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'd2-btn d2-btn-quiet';
  closeBtn.textContent = 'Close';
  closeBtn.title = 'Close settings';
  head.append(heading, closeBtn);

  const layout = doc.createElement('select');
  layout.className = 'd2-input';
  for (const value of ['dagre', 'elk']) {
    const option = doc.createElement('option');
    option.value = value;
    option.textContent = value;
    layout.appendChild(option);
  }

  const sketch = doc.createElement('input');
  sketch.type = 'checkbox';

  const pad = doc.createElement('input');
  pad.type = 'number';
  pad.min = '0';
  pad.max = String(SERVICE_PAD_MAX);
  pad.step = '10';
  pad.className = 'd2-input';

  const themeLight = doc.createElement('input');
  themeLight.type = 'number';
  themeLight.min = '0';
  themeLight.max = String(SERVICE_THEME_ID_MAX);
  themeLight.className = 'd2-input';

  const themeDark = doc.createElement('input');
  themeDark.type = 'number';
  themeDark.min = '0';
  themeDark.max = String(SERVICE_THEME_ID_MAX);
  themeDark.className = 'd2-input';

  const askMode = doc.createElement('select');
  askMode.className = 'd2-input';
  for (const value of ['compose', 'send']) {
    const option = doc.createElement('option');
    option.value = value;
    option.textContent = value === 'compose' ? 'Insert into composer' : 'Send to session';
    askMode.appendChild(option);
  }

  const sidecar = doc.createElement('select');
  sidecar.className = 'd2-input';
  for (const value of ['off', 'ask', 'auto']) {
    const option = doc.createElement('option');
    option.value = value;
    option.textContent = value;
    sidecar.appendChild(option);
  }

  const pollMs = doc.createElement('input');
  pollMs.type = 'number';
  pollMs.min = String(POLL_MS_MIN);
  pollMs.max = String(POLL_MS_MAX);
  pollMs.step = '500';
  pollMs.className = 'd2-input';

  const pngScale = doc.createElement('select');
  pngScale.className = 'd2-input';
  for (const value of ['1', '2', '3']) {
    const option = doc.createElement('option');
    option.value = value;
    option.textContent = `${value}×`;
    pngScale.appendChild(option);
  }

  const transparent = doc.createElement('input');
  transparent.type = 'checkbox';

  const playground = doc.createElement('input');
  playground.type = 'checkbox';

  // Engine badge removed from the floating chrome; it lives here + a tooltip.
  const engineNote = doc.createElement('p');
  engineNote.className = 'd2-settings-status d2-engine-note';
  engineNote.textContent = 'Engine: unknown';
  engineNote.title = 'Rendering engine';

  const status = doc.createElement('p');
  status.className = 'd2-settings-status';
  status.setAttribute('role', 'status');

  el.append(
    head,
    field(doc, 'Layout engine', layout),
    field(doc, 'Sketch style', sketch),
    field(doc, 'Padding', pad),
    field(doc, 'Light theme id', themeLight),
    field(doc, 'Dark theme id', themeDark),
    field(doc, 'Ask mode', askMode),
    field(doc, 'Annotations sidecar', sidecar),
    field(doc, 'Sidecar poll (ms)', pollMs),
    field(doc, 'PNG scale', pngScale),
    field(doc, 'Transparent PNG', transparent),
    field(doc, 'Playground mode', playground),
    engineNote,
    status,
  );

  let saving = false;
  const save = async (patch: Partial<Settings>): Promise<void> => {
    if (saving) return;
    saving = true;
    status.textContent = 'Saving…';
    try {
      const next = await deps.settings.set(patch);
      status.textContent = 'Saved';
      deps.onChange?.(next);
      refresh(next);
    } catch (err) {
      status.textContent = `Could not save: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      saving = false;
    }
  };

  const refresh = (value?: Settings): void => {
    let s: Settings;
    try {
      s = value ?? deps.settings.get();
    } catch (err) {
      status.textContent = `Settings unavailable: ${err instanceof Error ? err.message : String(err)}`;
      return;
    }
    layout.value = s.layout;
    sketch.checked = s.sketch;
    pad.value = String(s.pad);
    themeLight.value = String(s.themeLight);
    themeDark.value = String(s.themeDark);
    askMode.value = s.askMode;
    sidecar.value = s.sidecar;
    pollMs.value = String(s.pollMs ?? POLL_MS_DEFAULT);
    pngScale.value = String(s.pngScale);
    transparent.checked = s.exportTransparent;
    playground.checked = s.playground;
  };

  layout.addEventListener('change', () => { void save({ layout: layout.value === 'elk' ? 'elk' : 'dagre' }); });
  sketch.addEventListener('change', () => { void save({ sketch: sketch.checked }); });
  pad.addEventListener('change', () => { void save({ pad: Math.max(0, Math.min(SERVICE_PAD_MAX, Number(pad.value) || 0)) }); });
  themeLight.addEventListener('change', () => { void save({ themeLight: Math.max(0, Math.min(SERVICE_THEME_ID_MAX, Number(themeLight.value) || 0)) }); });
  themeDark.addEventListener('change', () => { void save({ themeDark: Math.max(0, Math.min(SERVICE_THEME_ID_MAX, Number(themeDark.value) || 0)) }); });
  askMode.addEventListener('change', () => { void save({ askMode: askMode.value === 'send' ? 'send' : 'compose' }); });
  sidecar.addEventListener('change', () => {
    const v = sidecar.value;
    void save({ sidecar: v === 'off' || v === 'auto' ? v : 'ask' });
  });
  pollMs.addEventListener('change', () => {
    const n = Number(pollMs.value) || POLL_MS_DEFAULT;
    void save({ pollMs: Math.max(POLL_MS_MIN, Math.min(POLL_MS_MAX, n)) });
  });
  pngScale.addEventListener('change', () => {
    const n = Number(pngScale.value);
    void save({ pngScale: n === 3 ? 3 : n === 1 ? 1 : 2 });
  });
  transparent.addEventListener('change', () => { void save({ exportTransparent: transparent.checked }); });
  playground.addEventListener('change', () => { void save({ playground: playground.checked }); });

  const open = (): void => {
    el.hidden = false;
    refresh();
  };
  const close = (): void => { el.hidden = true; };
  closeBtn.addEventListener('click', close);

  return {
    el,
    open,
    close,
    toggle: () => { if (el.hidden) open(); else close(); },
    isOpen: () => !el.hidden,
    refresh: () => refresh(),
    setEngine(engine?: string): void {
      engineNote.textContent = engine ? `Engine: ${engine}` : 'Engine: not rendered yet';
      engineNote.title = engine ? `Rendering engine: ${engine}` : 'Rendering engine';
    },
  };
}
