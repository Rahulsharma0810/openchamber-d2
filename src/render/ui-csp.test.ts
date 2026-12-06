import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// fix-render #1: no CSP-blocked inline scripts, no strict meta CSP blocking
// WASM/blob workers in the guest frame, and no separate worker URL.
describe('ui/index.html', () => {
  const html = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../ui/index.html'), 'utf8');

  it('contains no inline <script> blocks (only an external `src` script)', () => {
    // no <script ...>...</script> with a body; only `<script src=...>`
    const inline = html.match(/<script\b(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/gi);
    expect(inline ?? []).toEqual([]);
    const external = html.match(/<script\b[^>]*\bsrc=["'][^"']+["'][^>]*>\s*<\/script>/i);
    expect(external).not.toBeNull();
  });

  it('does not impose a CSP meta that blocks WASM / blob workers / host-injected scripts', () => {
    expect(html).not.toMatch(/http-equiv=["']Content-Security-Policy["']/i);
  });

  it('references no separate worker script / no CDN', () => {
    expect(html).not.toContain('d2-worker.js');
    expect(html).not.toMatch(/https?:\/\/(cdn|unpkg|jsdelivr)/i);
  });
});

// fix-perf: block.html must NOT impose a strict meta CSP; OC applies its own guest-frame CSP.
describe('ui/block.html', () => {
  const html = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../ui/block.html'), 'utf8');
  it('contains no inline <script> blocks (only an external `src` script)', () => {
    const inline = html.match(/<script\b(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/gi);
    expect(inline ?? []).toEqual([]);
    const external = html.match(/<script\b[^>]*\bsrc=["'][^"']+["'][^>]*>\s*<\/script>/i);
    expect(external).not.toBeNull();
  });
  it('does not impose a CSP meta that blocks WASM / blob workers / host-injected scripts', () => {
    expect(html).not.toMatch(/http-equiv=["']Content-Security-Policy["']/i);
  });
});
