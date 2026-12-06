// Service render tier (DESIGN.md §1 F1, §4.4): POST /render through the host
// service proxy. Used only when in-page WASM cannot initialise.

import type { Diagnostic, RendererDeps } from '@shared/contracts';
import type { ServiceRenderRequest, ServiceRenderResponse } from '@shared/protocol';
import { SERVICE_RENDER_TIMEOUT_MS, SERVICE_SOURCE_MAX_CHARS } from '@shared/constants';
import { mapDiagnostics } from './diagnostics';

type ServiceHost = RendererDeps['host'];

let serviceHost: ServiceHost | null = null;

/** Give the renderer the host used for the fallback tier (called by createRenderer). */
export function configureServiceRender(host: ServiceHost): void {
  serviceHost = host;
}

function fail(code: 'D2_NOT_FOUND' | 'D2_INVALID' | 'D2_TIMEOUT' | 'TOO_LARGE', message: string, diagnostics: Diagnostic[] = []): ServiceRenderResponse {
  return { ok: false, code, message, diagnostics };
}

function normalize(value: unknown): ServiceRenderResponse {
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    if (o.ok === true && typeof o.svg === 'string') {
      return {
        ok: true,
        svg: o.svg,
        engine: 'service',
        d2Version: typeof o.d2Version === 'string' ? o.d2Version : '',
      };
    }
    if (o.ok === false) {
      const code = o.code === 'D2_NOT_FOUND' || o.code === 'D2_TIMEOUT' || o.code === 'TOO_LARGE' ? o.code : 'D2_INVALID';
      const diagnostics = Array.isArray(o.diagnostics) ? mapDiagnostics(o.diagnostics) : [];
      return {
        ok: false,
        code,
        message: typeof o.message === 'string' && o.message !== '' ? o.message : 'The D2 service could not render this diagram.',
        diagnostics,
      };
    }
  }
  return fail('D2_INVALID', 'The D2 service returned an unexpected response.');
}

/** Render through the contributed service, bounded by SERVICE_RENDER_TIMEOUT_MS. */
export async function renderService(req: ServiceRenderRequest): Promise<ServiceRenderResponse> {
  const host = serviceHost;
  if (!host) return fail('D2_NOT_FOUND', 'The D2 render service is not available.');
  if (req.source.length > SERVICE_SOURCE_MAX_CHARS) {
    return fail('TOO_LARGE', `D2 source is ${req.source.length} characters; the service accepts at most ${SERVICE_SOURCE_MAX_CHARS}.`);
  }
  let caps: ReturnType<ServiceHost['capabilities']> | null = null;
  try { caps = host.capabilities(); } catch { caps = null; }
  if (caps && !caps.service) return fail('D2_NOT_FOUND', 'The extension was not granted the service capability.');

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`D2 service render timed out after ${SERVICE_RENDER_TIMEOUT_MS} ms`));
      }, SERVICE_RENDER_TIMEOUT_MS);
    });
    const response = await Promise.race([
      host.serviceRequest({ method: 'POST', path: '/render', body: req }),
      timeout,
    ]);
    if (response.status < 200 || response.status >= 300) {
      return fail('D2_INVALID', `The D2 service responded with HTTP ${response.status}.`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(response.body);
    } catch {
      return fail('D2_INVALID', 'The D2 service returned malformed JSON.');
    }
    return normalize(parsed);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = /timed out/.test(message) ? 'D2_TIMEOUT' : 'D2_NOT_FOUND';
    return fail(code, message);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
