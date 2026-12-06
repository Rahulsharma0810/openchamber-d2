// Settings persisted through host.storage key `d2.v1.settings` (DESIGN.md §4.1, §10 Task D).
//
// `get()` is synchronous and always returns a valid `Settings` (defaults until the stored value has loaded;
// `ready` resolves when it has). Whatever is stored or patched is sanitised field by field: an unknown or
// out-of-range value falls back to the default for that field only. `allowExternalImages` is always `false`
// in v1 (DESIGN.md §7.1). Storage failures (`NOT_GRANTED`, quota) keep the setting in memory for the session.

import type { HostPort, JsonValue, Settings, SettingsStore } from '@shared/contracts';
import {
  POLL_MS_DEFAULT,
  POLL_MS_MAX,
  POLL_MS_MIN,
  SERVICE_PAD_MAX,
  SERVICE_THEME_ID_MAX,
  STORAGE_KEY_SETTINGS,
} from '@shared/constants';

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  layout: 'dagre',
  sketch: false,
  pad: 100,                 // D2's own default padding
  themeLight: 0,
  themeDark: 200,
  askMode: 'compose',
  sidecar: 'ask',
  pollMs: POLL_MS_DEFAULT,
  allowExternalImages: false,
  pngScale: 2,
  exportTransparent: false,
  playground: false,
} satisfies Settings);

function int(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.round(v)));
}

/** Validate an untrusted value (storage, patch) into a full `Settings`; `base` supplies per-field fallbacks. */
export function sanitizeSettings(raw: unknown, base: Settings = DEFAULT_SETTINGS): Settings {
  const r: Record<string, unknown> = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
    typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
  return {
    layout: pick(r.layout, ['dagre', 'elk'] as const, base.layout),
    sketch: typeof r.sketch === 'boolean' ? r.sketch : base.sketch,
    pad: int(r.pad, 0, SERVICE_PAD_MAX, base.pad),
    themeLight: int(r.themeLight, 0, SERVICE_THEME_ID_MAX, base.themeLight),
    themeDark: int(r.themeDark, 0, SERVICE_THEME_ID_MAX, base.themeDark),
    askMode: pick(r.askMode, ['compose', 'send'] as const, base.askMode),
    sidecar: pick(r.sidecar, ['off', 'ask', 'auto'] as const, base.sidecar),
    pollMs: int(r.pollMs, POLL_MS_MIN, POLL_MS_MAX, base.pollMs),
    allowExternalImages: false,
    pngScale: r.pngScale === 1 || r.pngScale === 2 || r.pngScale === 3 ? r.pngScale : base.pngScale,
    exportTransparent: typeof r.exportTransparent === 'boolean' ? r.exportTransparent : base.exportTransparent,
    playground: typeof r.playground === 'boolean' ? r.playground : base.playground,
  };
}

function same(a: Settings, b: Settings): boolean {
  return (Object.keys(a) as Array<keyof Settings>).every((k) => a[k] === b[k]);
}

export function createSettingsStore(host: HostPort): SettingsStore & { ready: Promise<void> } {
  let current: Settings = { ...DEFAULT_SETTINGS };
  const listeners = new Set<(s: Settings) => void>();

  function notify(): void {
    for (const fn of [...listeners]) {
      try {
        fn({ ...current });
      } catch {
        /* a throwing subscriber must not break the others */
      }
    }
  }

  const ready = (async () => {
    try {
      const raw = await host.storage.get(STORAGE_KEY_SETTINGS);
      if (raw !== undefined) {
        const loaded = sanitizeSettings(raw);
        if (!same(loaded, current)) {
          current = loaded;
          notify();
        }
      }
    } catch {
      /* storage unavailable: defaults for this session */
    }
  })();

  let writes: Promise<void> = Promise.resolve();

  return {
    ready,
    get: () => ({ ...current }),
    async set(patch) {
      await ready;                               // the stored value is loaded first, then the patch applies on top
      const next = sanitizeSettings({ ...current, ...patch }, current);
      const changed = !same(next, current);
      current = next;
      if (changed) notify();
      const snapshot = { ...next } as unknown as JsonValue;
      writes = writes.then(() => host.storage.set(STORAGE_KEY_SETTINGS, snapshot)).catch(() => undefined);
      await writes;
      return { ...current };
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}
