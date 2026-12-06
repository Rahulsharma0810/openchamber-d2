// Host theme plumbing (DESIGN.md §8.1) and D2 theme selection.
// Every onReady snapshot is applied with the SDK's own applyHostReady, which
// writes the --oc-* variables the rest of the UI reads.

import { applyHostReady as sdkApplyHostReady, applyHostTheme as sdkApplyHostTheme } from '@openchamber/sdk/ui';
import type { HostTheme, GuestHostSurface } from '@openchamber/sdk';
import type { ReadyContext, Settings } from '@shared/contracts';

/** Apply one theme snapshot to a root element (usually document.documentElement). */
export function applyHostTheme(theme: ReadyContext['theme'], root: HTMLElement): void {
  sdkApplyHostTheme(theme as unknown as HostTheme, root);
}

/** Apply a full ready snapshot (theme + surface marker). */
export function applyHostReady(ctx: ReadyContext, root: HTMLElement): void {
  sdkApplyHostReady(
    { theme: ctx.theme as unknown as HostTheme, surface: ctx.surface as unknown as GuestHostSurface },
    root,
  );
}

/**
 * D2 theme ids for a host mode. The host mode decides the palette; we do not emit
 * D2's `prefers-color-scheme` media block because the OS preference can disagree
 * with the OpenChamber theme. Re-render on `theme:changed` instead.
 */
export function d2ThemeFor(settings: Settings, mode: 'light' | 'dark'): { themeID: number; darkThemeID: number | null } {
  return { themeID: mode === 'dark' ? settings.themeDark : settings.themeLight, darkThemeID: null };
}

/** Honour the reduced-motion user setting for viewport transitions. */
export function prefersReducedMotion(doc: Document): boolean {
  try {
    return doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    return false;
  }
}
