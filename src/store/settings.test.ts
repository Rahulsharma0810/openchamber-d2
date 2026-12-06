import { describe, expect, it } from 'vitest';
import type { Settings } from '@shared/contracts';
import { createSettingsStore, DEFAULT_SETTINGS, sanitizeSettings } from './settings';
import { createMemoryHost } from './test-support';

describe('sanitizeSettings', () => {
  it('returns defaults for garbage', () => {
    expect(sanitizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings('x')).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings([1])).toEqual(DEFAULT_SETTINGS);
  });

  it('clamps numbers and rejects unknown enums per field', () => {
    const s = sanitizeSettings({ layout: 'tala', pad: 9999, themeLight: -5, themeDark: 5000, askMode: 'shout', sidecar: 'sometimes', pollMs: 5, pngScale: 4, sketch: 'yes' });
    expect(s).toMatchObject({ layout: 'dagre', pad: 500, themeLight: 0, themeDark: 999, askMode: 'compose', sidecar: 'ask', pollMs: 1000, pngScale: 2, sketch: false });
    expect(sanitizeSettings({ pollMs: 99_999 }).pollMs).toBe(10_000);
  });

  it('allowExternalImages is always false', () => {
    expect(sanitizeSettings({ allowExternalImages: true }).allowExternalImages).toBe(false);
  });

  it('accepts valid values', () => {
    const v: Settings = { layout: 'elk', sketch: true, pad: 10, themeLight: 1, themeDark: 201, askMode: 'send', sidecar: 'auto', pollMs: 3000, allowExternalImages: false, pngScale: 3, exportTransparent: true, playground: true };
    expect(sanitizeSettings(v)).toEqual(v);
  });
});

describe('settings store', () => {
  it('starts with defaults and loads the stored value (sanitised), notifying subscribers', async () => {
    const host = createMemoryHost();
    host.storageData.set('d2.v1.settings', { layout: 'elk', pad: 12, askMode: 'bogus' });
    const store = createSettingsStore(host);
    expect(store.get()).toEqual(DEFAULT_SETTINGS);
    const seen: Settings[] = [];
    store.subscribe((s) => seen.push(s));
    await store.ready;
    expect(store.get()).toMatchObject({ layout: 'elk', pad: 12, askMode: 'compose' });
    expect(seen).toHaveLength(1);
  });

  it('set merges a patch, persists under d2.v1.settings and returns the result', async () => {
    const host = createMemoryHost();
    const store = createSettingsStore(host);
    const r = await store.set({ sketch: true, pollMs: 4000 });
    expect(r).toMatchObject({ sketch: true, pollMs: 4000 });
    expect(host.storageData.get('d2.v1.settings')).toMatchObject({ sketch: true, pollMs: 4000 });
    const again = createSettingsStore(host);
    await again.ready;
    expect(again.get()).toMatchObject({ sketch: true, pollMs: 4000 });
  });

  it('a patch applies on top of the stored value, not over defaults', async () => {
    const host = createMemoryHost();
    host.storageData.set('d2.v1.settings', { layout: 'elk' });
    const store = createSettingsStore(host);
    await store.set({ sketch: true });                 // called before the load finished
    expect(store.get()).toMatchObject({ layout: 'elk', sketch: true });
  });

  it('sanitises patches and ignores allowExternalImages', async () => {
    const store = createSettingsStore(createMemoryHost());
    const r = await store.set({ pad: -3, allowExternalImages: true } as unknown as Partial<Settings>);
    expect(r.pad).toBe(0);
    expect(r.allowExternalImages).toBe(false);
  });

  it('notifies only on change; unsubscribe works', async () => {
    const store = createSettingsStore(createMemoryHost());
    await store.ready;
    let n = 0;
    const off = store.subscribe(() => n++);
    await store.set({ sketch: true });
    await store.set({ sketch: true });
    expect(n).toBe(1);
    off();
    await store.set({ sketch: false });
    expect(n).toBe(1);
  });

  it('keeps working in memory when host.storage is unavailable', async () => {
    const host = createMemoryHost();
    host.failStorage = 'NOT_GRANTED';
    const store = createSettingsStore(host);
    const r = await store.set({ layout: 'elk' });
    expect(r.layout).toBe('elk');
    expect(store.get().layout).toBe('elk');
  });

  it('get() returns a copy (mutation cannot corrupt the store)', () => {
    const store = createSettingsStore(createMemoryHost());
    const s = store.get();
    s.layout = 'elk';
    expect(store.get().layout).toBe('dagre');
  });
});
