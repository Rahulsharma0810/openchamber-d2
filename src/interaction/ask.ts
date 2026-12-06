// Task C (DESIGN.md §4.2 C1, §6, §8.2 keyboard, §10 Task C ask.ts).
// "Ask about this" flow. Builds an AskContext, renders an untrusted-fenced prompt via
// buildAskPrompt, and delivers it through the host API (DESIGN §4.0/§4.2):
//   - default mode 'compose' -> host.compose({text, mode:'append'})
//   - mode 'send'            -> host.prompt({text, send:true})   (needs `prompt` capability)
//   - fallback: NOT_GRANTED / NO_SESSION / SESSION_BUSY / sent:false -> compose
//   - block surface          -> host.answerBlock(text)
// `askMode` setting honoured. host.toast on success/failure. Never throws.
//
// These are exported standalone per §10 Task C AND wired by createInteraction. The standalone
// forms need a host; it is supplied via `configureAskEnv` (called by createInteraction) or,
// for convenience, a standalone call resolves nothing and returns {ok:false}. 

import type { HostPort, SurfaceKind, SourceRange, DiagramView, Settings, ElementInfo } from '@shared/contracts';
import type { AnnotationStore } from '@shared/contracts';
import type { AskContext, AskOutcome, StateOp } from '@shared/protocol';
import type { Annotation, ThreadMessage } from '@shared/types';
import {
  ASK_HASH_CHARS,
  ASK_NEIGHBOURS_MAX,
  ASK_THREAD_MAX,
  EXCERPT_CONTEXT_LINES,
  EXCERPT_LINE_MAX_CHARS,
  EXCERPT_MAX_CHARS,
  EXCERPT_MAX_LINES,
  EXCERPT_UNKNOWN_LINES,
} from '@shared/constants';
import { infoFor, makeTarget } from './selection';
import { buildAskPrompt, boundExcerptText } from './prompt';
import { createPopover, button, labeledTextarea, labeledSelect } from './popover';
import { el } from './a11y';
import { clear } from './a11y';

export interface AskOptions {
  mode?: 'compose' | 'send';
  send?: boolean;                 // convenience alias; `mode` wins
  includeAnnotation?: boolean;    // default true when an annotation exists on this element
}

// ---- ambient environment (host + store + settings) ----

export interface AskEnv {
  host: Pick<HostPort, 'compose' | 'prompt' | 'toast' | 'answerBlock' | 'capabilities'>;
  surface: SurfaceKind;
  store?: AnnotationStore;
  getSettings?: () => Settings;
  agentToolsAvailable?: () => boolean;
  sessionId?: string | null;
}

let env: AskEnv | null = null;

/** Called by createInteraction; standalone ask* functions use this. */
export function configureAskEnv(e: AskEnv | null): void { env = e; }

export const DEFAULT_ASK_QUESTION = 'Explain this element and how it fits in the diagram.';

// ===========================================================================
// askAboutElement
// ===========================================================================

export async function askAboutElement(
  view: DiagramView,
  key: string,
  question: string,
  opts?: AskOptions,
): Promise<AskOutcome> {
  const e = env;
  const host = e?.host;
  const text = buildAskPromptFor(view, key, question, opts, e);

  if (!host) return { ok: false, reason: 'no host configured' };

  const mode: 'compose' | 'send' =
    opts?.mode ??
    (opts?.send === true ? 'send' : opts?.send === false ? 'compose' : undefined) ??
    e?.getSettings?.().askMode ??
    'compose';

  const surface = e?.surface ?? 'panel';

  try {
    // Block surface: answer the block rather than touching a session (§4.2).
    if (surface === 'block' && typeof host.answerBlock === 'function') {
      await host.answerBlock(text);
      toast(host, 'success', 'Answer sent for this block');
      return { ok: true, delivered: 'block' };
    }

    if (mode === 'send') {
      const sent = await trySend(host, text);
      if (sent) {
        toast(host, 'success', 'Sent to the current session');
        return { ok: true, delivered: 'session' };
      }
      // fall through to compose fallback
    }

    await host.compose({ text, mode: 'append' });
    toast(host, mode === 'send' ? 'info' : 'success', mode === 'send' ? 'Could not send; added to composer' : 'Added to composer');
    return { ok: true, delivered: 'composer' };
  } catch (err) {
    const reason = errMessage(err);
    toast(host, 'error', `Could not ask about this element: ${reason}`);
    return { ok: false, reason };
  }
}

async function trySend(host: Pick<HostPort, 'prompt' | 'capabilities'>, text: string): Promise<boolean> {
  // `prompt` needs the `prompt` capability; NOT_GRANTED -> compose fallback (§4.2, §11 U8).
  try {
    const caps = safeCaps(host);
    if (caps && caps.prompt === false) return false;
  } catch { /* ignore */ }
  try {
    const r = await host.prompt({ text, send: true });
    if (r && r.sent === false) return false;
    return true;
  } catch (err) {
    const code = errorCode(err);
    // NOT_GRANTED -> compose; NO_SESSION / SESSION_BUSY -> compose (§6.1 rule 8); also no model/unsupported.
    if (code === 'NOT_GRANTED' || code === 'NO_SESSION' || code === 'SESSION_BUSY' ||
        code === 'NO_MODEL' || code === 'MODEL_FAILED' || code === 'UNSUPPORTED' ||
        code === 'NOT_SUPPORTED' || code === 'HOST_UNAVAILABLE' || code === 'DISABLED' ||
        code === 'HOST_REJECTED' || code === 'NO_DIRECTORY') {
      return false;
    }
    throw err;
  }
}

function safeCaps(host: Pick<HostPort, 'capabilities'>): { prompt: boolean } | null {
  if (typeof host.capabilities !== 'function') return null;
  const c = host.capabilities();
  return { prompt: c.prompt };
}

// ===========================================================================
// keyboard + popover wrappers
// ===========================================================================

export async function askFromKeyboard(view: DiagramView, key: string, question?: string): Promise<AskOutcome> {
  return askAboutElement(view, key, question ?? DEFAULT_ASK_QUESTION, {});
}

/**
 * Open an actions popover in `slots.popoverHost` with an "Ask about this" form.
 * Returns once the popover is open (the ask itself is async inside). §10 signature preserved.
 */
export async function openAskPopover(
  view: DiagramView,
  key: string,
  slots: { popoverHost: HTMLElement },
): Promise<void> {
  const e = env;
  const doc = slots.popoverHost.ownerDocument ?? document;
  const info = infoFor(view, key);
  const popoverHost = slots.popoverHost;

  const pop = createPopover({
    host: popoverHost,
    doc,
    label: info ? `Actions for ${info.kind} ${labelFor(info)}` : 'Element actions',
    returnFocus: info?.element ?? null,
    anchor: info?.element ?? null,
  });

  const body = pop.body;
  clear(body);

  // element summary (untrusted label -> textContent only)
  const summary = el(doc, 'p', 'd2-muted');
  summary.textContent = info ? `${info.kind} · ${labelFor(info)} · ${key}` : key;
  body.appendChild(summary);

  // ---- Ask about this ----
  const askSection = el(doc, 'div', 'd2-pop-section');
  const q = labeledTextarea(doc, {
    label: 'Ask about this',
    id: 'd2-ask-question',
    placeholder: 'What would you like to know?',
    rows: 3,
    maxLength: 4000,
  });
  askSection.appendChild(q.wrap);

  const mode = labeledSelect(doc, {
    label: 'Send mode',
    id: 'd2-ask-mode',
    value: e?.getSettings?.().askMode ?? 'compose',
    options: [
      { value: 'compose', label: 'Add to composer' },
      { value: 'send', label: 'Send to session' },
    ],
  });
  askSection.appendChild(mode.wrap);

  const askBtn = button(doc, 'Ask', { primary: true, ariaLabel: 'Ask about this element' });
  const status = el(doc, 'p', 'd2-muted');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const askRow = el(doc, 'div', 'd2-row');
  askRow.appendChild(askBtn);
  askSection.appendChild(askRow);
  askSection.appendChild(status);
  body.appendChild(askSection);

  askBtn.addEventListener('click', () => {
    void (async () => {
      const question = q.input.value.trim() || DEFAULT_ASK_QUESTION;
      askBtn.disabled = true;
      status.textContent = 'Working…';
      const outcome = await askAboutElement(view, key, question, {
        mode: mode.select.value === 'send' ? 'send' : 'compose',
      });
      askBtn.disabled = false;
      if (outcome.ok) {
        status.textContent = outcome.delivered === 'session' ? 'Sent to session.' : outcome.delivered === 'block' ? 'Answered.' : 'Added to composer.';
        pop.close('asked');
      } else {
        status.textContent = `Could not ask: ${outcome.reason}`;
      }
    })();
  });

  pop.focusFirst();
}

// ===========================================================================
// AskContext construction
// ===========================================================================

export function buildAskPromptFor(
  view: DiagramView,
  key: string,
  question: string,
  opts: AskOptions | undefined,
  e: AskEnv | null,
): string {
  return buildAskPrompt(makeAskContext(view, key, question, opts, e));
}

export function makeAskContext(
  view: DiagramView,
  key: string,
  question: string,
  opts: AskOptions | undefined,
  e: AskEnv | null,
): AskContext {
  const info = infoFor(view, key);
  const element = {
    key,
    kind: info?.kind ?? 'node',
    label: resolveLabel(info),
    src: info?.src,
    dst: info?.dst,
    parentKey: info?.parentKey,
  };

  const sourceRange = info?.sourceRange ?? null;
  const excerpt = buildSourceExcerpt(view.source, sourceRange, key);

  let neighbours = { in: [] as string[], out: [] as string[] };
  try { neighbours = view.neighbours(key); } catch { /* ignore */ }
  // Merge with neighbours computed directly from edge elements in `view.elements`.
  // The render layer can under-report (e.g. empty compiled edges / key mismatch);
  // edges always carry src/dst, so derive in/out from them and union.
  const computed = computeNeighbours(view, key);
  neighbours = {
    in: uniq([...(neighbours.in ?? []), ...computed.in]).slice(0, ASK_NEIGHBOURS_MAX),
    out: uniq([...(neighbours.out ?? []), ...computed.out]).slice(0, ASK_NEIGHBOURS_MAX),
  };

  const ctx: AskContext = {
    question,
    file: view.file,
    diagramId: view.diagramId,
    element,
    neighbours,
    sourceExcerpt: excerpt,
    sourceHash: shortHash(view.sourceHash),
    agentToolsAvailable: e?.agentToolsAvailable?.() === true,
  };

  // annotation context (last ASK_THREAD_MAX); `includeAnnotation` default true when one exists.
  const includeAnnotation = opts?.includeAnnotation !== false;
  if (includeAnnotation && e?.store) {
    const ref = { diagramId: view.diagramId, file: view.file };
    try {
      const state = e.store.get(ref);
      const ann = findAnnotationForKey(state.annotations, key);
      if (ann) {
        ctx.annotation = {
          id: ann.id,
          note: ann.note,
          status: ann.status,
          recentThread: ann.thread.slice(-ASK_THREAD_MAX),
        };
      }
    } catch { /* store optional */ }
  }

  return ctx;
}

// ---- label + neighbour resolution (fix #3) ----

/** Label from the element index, falling back to SVG text content inside the keyed group. */
function resolveLabel(info: { label?: string; element?: Element } | null): string {
  if (!info) return '';
  const direct = (info.label ?? '').trim();
  if (direct !== '') return direct;
  const fromSvg = svgLabelText(info.element);
  return fromSvg;
}

/** Collect human text from <text>/<tspan> (and aria-label fallback) inside an SVG element. */
function svgLabelText(elm: Element | undefined | null): string {
  if (!elm) return '';
  try {
    const parts: string[] = [];
    const texts = elm.querySelectorAll ? Array.from(elm.querySelectorAll('text, tspan')) : [];
    // Dedupe nested <text><tspan> pairs: prefer outermost <text>.
    const seen = new Set<Element>();
    for (const t of texts) {
      if (t.localName === 'tspan') {
        const parent = t.parentElement;
        if (parent && parent.localName === 'text' && texts.includes(parent)) continue;
      }
      const s = (t.textContent ?? '').trim();
      if (s !== '' && !seen.has(t)) { parts.push(s); seen.add(t); }
    }
    let text = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (text === '' && elm.localName === 'text') text = (elm.textContent ?? '').trim();
    if (text === '') {
      const aria = elm.getAttribute?.('aria-label') ?? '';
      // keyedAriaLabel appends "D2 path ..."; strip that noise if present.
      text = aria.replace(/,\s*D2 path .*$/, '').replace(/^(node|edge|container),\s*/, '').trim();
    }
    return text;
  } catch { return ''; }
}

/** Compute in/out neighbours for `key` from edge elements in `view.elements`. */
function computeNeighbours(view: DiagramView, key: string): { in: string[]; out: string[] } {
  const ins = new Set<string>();
  const outs = new Set<string>();
  const keyNorm = normalizeKeyForMatch(key);
  let edges: ElementInfo[] = [];
  try { edges = Array.from(view.elements.values()).filter((i) => i.kind === 'edge'); } catch { edges = []; }
  const self = keyNorm;
  for (const e of edges) {
    const src = e.src ? normalizeKeyForMatch(e.src) : '';
    const dst = e.dst ? normalizeKeyForMatch(e.dst) : '';
    if (src !== '' && keysMatch(src, self) && dst !== '') outs.add(e.dst ?? dst);
    if (dst !== '' && keysMatch(dst, self) && src !== '') ins.add(e.src ?? src);
  }
  // If key itself is an edge, its endpoints are in/out (matches render layer).
  let selfInfo: ElementInfo | null = null;
  try { selfInfo = infoFor(view, key); } catch { selfInfo = null; }
  if (selfInfo && selfInfo.kind === 'edge') {
    if (selfInfo.src) ins.add(selfInfo.src);
    if (selfInfo.dst) outs.add(selfInfo.dst);
  }
  return { in: [...ins], out: [...outs] };
}

function normalizeKeyForMatch(k: string): string {
  return (k ?? '').trim();
}

/** Loose key equality: exact, or same last dot-segment (container-prefix tolerant). */
function keysMatch(a: string, b: string): boolean {
  if (a === b) return true;
  return lastSeg(a) === lastSeg(b) && lastSeg(a) !== '';
}

function lastSeg(k: string): string {
  const i = k.lastIndexOf('.');
  return i >= 0 ? k.slice(i + 1) : k;
}

function uniq(arr: string[]): string[] {
  return [...new Set(arr.filter((s) => typeof s === 'string' && s !== ''))];
}

function findAnnotationForKey(annotations: Annotation[], key: string): Annotation | undefined {
  return annotations.find((a) => !a.deleted && !a.orphaned && a.target.path === key);
}

// ---- source excerpt (§6.1 rule 4) ----

export function buildSourceExcerpt(
  source: string,
  range: SourceRange | null,
  key: string,
): AskContext['sourceExcerpt'] {
  if (typeof source !== 'string' || source === '') return null;
  const normalized = source.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const total = lines.length;
  if (total === 0) return null;

  let fromLine: number;
  let toLine: number;

  if (range && range.fromLine >= 1 && range.toLine >= range.fromLine) {
    fromLine = Math.max(1, range.fromLine - EXCERPT_CONTEXT_LINES);
    toLine = Math.min(total, range.toLine + EXCERPT_CONTEXT_LINES);
  } else {
    const located = locateKeyFallback(normalized, key);
    if (located) {
      fromLine = Math.max(1, located.fromLine - EXCERPT_CONTEXT_LINES);
      toLine = Math.min(total, located.toLine + EXCERPT_CONTEXT_LINES);
    } else {
      fromLine = 1;
      toLine = Math.min(total, EXCERPT_UNKNOWN_LINES);
    }
  }

  // Bound line count.
  if (toLine - fromLine + 1 > EXCERPT_MAX_LINES) toLine = fromLine + EXCERPT_MAX_LINES - 1;
  toLine = Math.min(toLine, total);

  const slice = lines.slice(fromLine - 1, toLine).join('\n');
  const bounded = boundExcerptText(slice, EXCERPT_MAX_LINES, EXCERPT_MAX_CHARS, EXCERPT_LINE_MAX_CHARS);
  return { fromLine, toLine, text: bounded.text };
}

/** Best-effort local key location when the render layer hasn't supplied a sourceRange. */
export function locateKeyFallback(source: string, key: string): SourceRange | null {
  if (key === '') return null;
  const lines = source.split('\n');
  // D2 keys are dot-separated; match the last segment or full key on a line.
  const lastSeg = key.includes('.') ? key.slice(key.lastIndexOf('.') + 1) : key;
  // strip edge syntax: container.(src -> dst)[n]
  const edgeMatch = /^(?:(.*)\.)?\((.*) -> (.*)\)\[\d+\]$/.exec(key);
  const needles = new Set<string>([key]);
  if (lastSeg && lastSeg !== key) needles.add(lastSeg);
  if (edgeMatch) {
    if (edgeMatch[1]) needles.add(edgeMatch[1]);
    if (edgeMatch[2]) needles.add(edgeMatch[2]);
    if (edgeMatch[3]) needles.add(edgeMatch[3]);
  }
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i] ?? '';
    for (const n of needles) {
      if (n !== '' && ln.includes(n)) return { fromLine: i + 1, toLine: i + 1 };
    }
  }
  return null;
}

// ===========================================================================
// small helpers
// ===========================================================================

function shortHash(h: string | null | undefined): string | null {
  if (typeof h !== 'string' || h === '') return null;
  return h.replace(/^sha256:/, '').slice(0, ASK_HASH_CHARS);
}

function labelFor(info: { label: string; key: string }): string {
  return info.label && info.label !== '' ? info.label : info.key;
}

function toast(host: Pick<HostPort, 'toast'>, kind: 'info' | 'success' | 'error', message: string): void {
  try { host.toast({ kind, message }); } catch { /* ignore */ }
}

function errorCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err) {
    const c = (err as { code?: unknown }).code;
    return typeof c === 'string' ? c : undefined;
  }
  return undefined;
}

function errMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return 'unknown error';
}

// re-export makeTarget for callers building annotations from selections
export { makeTarget };
// StateOp re-export convenience
export type { StateOp };
