// Task C (DESIGN.md §5.1 ProposedEdit, §4.3 proposal.decide, §8.4/8.5, §10 Task C proposal-view.ts).
// Diff view to accept/reject agent-proposed edits. Unified diff rendered readable (no innerHTML);
// accept -> ProposalService.accept (re-checks baseHash + re-reads + verifies, writes .d2); reject -> reject.
// applyProposalPreview(view, source|null): non-destructive preview marker + forward to previewSource.

import type { DiagramView, DiagramRef, ProposalService } from '@shared/contracts';
import type { ProposedEdit } from '@shared/types';
import { el, clear, ariaText } from './a11y';
import { button } from './popover';
import { parseUnifiedDiff } from '@shared/diff';
import type { Hunk } from '@shared/diff';

const PREVIEW_ATTR = 'data-d2-proposal-preview';
const PREVIEW_CLASS = 'd2-proposal-preview';

// ---- ambient preview sink (createInteraction wires deps.previewSource) ----
let previewSink: ((source: string | null) => void) | null = null;
export function configureProposalPreview(fn: ((source: string | null) => void) | null): void { previewSink = fn; }

/**
 * Preview a proposed D2 source on `view`, or restore with null. Non-destructive:
 * marks the svg + forwards to the render layer's previewSource (which re-renders `origin:'proposal-preview'`,
 * DESIGN §8.5) when wired. Does NOT mutate the file. Never innerHTML.
 */
export function applyProposalPreview(view: DiagramView, source: string | null): void {
  const svg = view.svg;
  if (source === null) {
    svg.classList.remove(PREVIEW_CLASS);
    svg.removeAttribute(PREVIEW_ATTR);
    previewSink?.(null);
  } else {
    svg.classList.add(PREVIEW_CLASS);
    svg.setAttribute(PREVIEW_ATTR, 'active');
    previewSink?.(source);
  }
}

// ===========================================================================

export interface ProposalViewDeps {
  proposals: ProposalService;
  ref: DiagramRef;
  doc?: Document;
  view?: DiagramView;                 // for applyProposalPreview wiring
  onChange?: () => void;              // called after accept/reject
  previewSource?: (source: string | null) => void;   // render-layer preview
  previewOnSelect?: boolean;          // preview applied source on open
}

// ===========================================================================

export function renderProposal(host: HTMLElement, proposal: ProposedEdit, deps: ProposalViewDeps): void {
  const doc = deps.doc ?? host.ownerDocument ?? document;
  clear(host);

  const article = el(doc, 'article', `d2-proposal${proposal.conflict ? ' d2-proposal--conflict' : ''}`);
  article.setAttribute('aria-label', `Proposed edit: ${ariaText(proposal.title, 200)}`);

  // header
  const title = el(doc, 'h3', 'd2-proposal-title', proposal.title);
  article.appendChild(title);

  const meta = el(doc, 'p', 'd2-panel-sub');
  meta.textContent = `${proposal.status}${proposal.conflict ? ' · conflict' : ''} · by ${proposal.createdBy.kind}${proposal.createdBy.name ? ' ' + ariaText(proposal.createdBy.name, 80) : ''} (claimed in the sidecar)`;
  article.appendChild(meta);

  if (proposal.rationale) {
    const r = el(doc, 'p', 'd2-proposal-rationale');
    r.textContent = proposal.rationale;   // untrusted; plain text
    article.appendChild(r);
  }

  // diff view
  const diff = el(doc, 'div', 'd2-diff');
  diff.setAttribute('role', 'group');
  diff.setAttribute('aria-label', 'Proposed change, unified diff');
  diff.tabIndex = 0;
  renderDiffInto(diff, proposal.diff);
  article.appendChild(diff);

  // baseHash + applies info
  const hash = el(doc, 'p', 'd2-muted');
  hash.textContent = `base ${shortHash(proposal.baseHash)}`;
  article.appendChild(hash);

  const status = el(doc, 'p', 'd2-muted');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');

  // ---- accept / reject ----
  if (proposal.status === 'pending') {
    const row = el(doc, 'div', 'd2-row d2-proposal-actions');

    const acceptBtn = button(doc, 'Accept', { primary: true, ariaLabel: 'Accept proposed edit' });
    acceptBtn.addEventListener('click', () => {
      void (async () => {
        acceptBtn.disabled = true; rejectBtn.disabled = true;
        status.textContent = 'Applying…';
        try {
          // restore preview before applying
          if (deps.view) applyProposalPreview(deps.view, null);
          else { previewSink?.(null); deps.previewSource?.(null); }
          const r = await deps.proposals.accept(deps.ref, proposal.id);
          if (r.ok) { status.textContent = 'Accepted; applied.'; deps.onChange?.(); }
          else { status.textContent = `Could not accept: ${r.reason}${r.conflict ? ' (conflict)' : ''}`; acceptBtn.disabled = false; rejectBtn.disabled = false; }
        } catch (err) {
          status.textContent = `Could not accept: ${err instanceof Error ? err.message : 'unknown error'}`;
          acceptBtn.disabled = false; rejectBtn.disabled = false;
        }
      })();
    });
    // optional rejection note
    const rejectRow = el(doc, 'div', 'd2-row d2-reject-row');
    const reason = el(doc, 'input', 'd2-input');
    reason.type = 'text';
    reason.maxLength = 500;
    reason.placeholder = 'Rejection note (optional)';
    reason.setAttribute('aria-label', 'Rejection note');

    const rejectBtn = button(doc, 'Reject', { danger: true, ariaLabel: 'Reject proposed edit' });
    rejectBtn.addEventListener('click', () => {
      void (async () => {
        acceptBtn.disabled = true; rejectBtn.disabled = true;
        status.textContent = 'Rejecting…';
        try {
          if (deps.view) applyProposalPreview(deps.view, null);
          else { previewSink?.(null); deps.previewSource?.(null); }
          const note = reason.value.trim() === '' ? undefined : reason.value.trim().slice(0, 500);
          await deps.proposals.reject(deps.ref, proposal.id, note);
          status.textContent = 'Rejected.';
          deps.onChange?.();
        } catch (err) {
          status.textContent = `Could not reject: ${err instanceof Error ? err.message : 'unknown error'}`;
          acceptBtn.disabled = false; rejectBtn.disabled = false;
        }
      })();
    });

    row.appendChild(acceptBtn);
    article.appendChild(row);
    rejectRow.appendChild(reason);
    rejectRow.appendChild(rejectBtn);
    article.appendChild(rejectRow);

    // ---- preview ----
    if (deps.view || deps.previewSource) {
      const previewBtn = button(doc, 'Preview', { className: 'd2-btn--small', ariaLabel: 'Preview proposed source' });
      let previewing = false;
      previewBtn.addEventListener('click', () => {
        void (async () => {
          previewing = !previewing;
          previewBtn.setAttribute('aria-pressed', previewing ? 'true' : 'false');
          if (previewing) {
            try {
              const p = await deps.proposals.preview(deps.ref, proposal.id);
              if (p.ok) {
                if (deps.view) applyProposalPreview(deps.view, p.newSource);
                else { previewSink?.(p.newSource); deps.previewSource?.(p.newSource); }
                status.textContent = `Previewing proposed source (${p.hunks} hunk${p.hunks === 1 ? '' : 's'})${p.baseHashMatches ? '' : '; base has changed'}.`;
              } else { status.textContent = `Cannot preview: ${p.reason}`; previewing = false; previewBtn.setAttribute('aria-pressed', 'false'); }
            } catch (err) { status.textContent = `Cannot preview: ${err instanceof Error ? err.message : 'unknown error'}`; previewing = false; previewBtn.setAttribute('aria-pressed', 'false'); }
          } else {
            if (deps.view) applyProposalPreview(deps.view, null);
            else { previewSink?.(null); deps.previewSource?.(null); }
            status.textContent = '';
          }
        })();
      });
      article.appendChild(previewBtn);
    }
  } else {
    // decided
    const decided = el(doc, 'p', 'd2-proposal-decided');
    decided.textContent =
      proposal.status === 'accepted'
        ? `Accepted${proposal.appliedHash ? ` · applied ${shortHash(proposal.appliedHash)}` : ''}`
        : `Rejected${proposal.reason ? ` · ${proposal.reason}` : ''}`;
    article.appendChild(decided);
  }

  article.appendChild(status);
  host.appendChild(article);
}

// ===========================================================================
// unified diff rendering (no innerHTML; line classes)
// ===========================================================================

function renderDiffInto(host: HTMLElement, diffText: string): void {
  const doc = host.ownerDocument ?? document;
  clear(host);
  const raw = typeof diffText === 'string' ? diffText : '';
  const parsed = parseUnifiedDiff(raw);

  if (!parsed.ok) {
    // fallback: raw lines, still no HTML
    for (const line of raw.split('\n')) host.appendChild(diffLine(doc, line, 'd2-diff-meta'));
    return;
  }

  // file header lines before first hunk are captured by parseUnifiedDiff names; re-scan raw for leading meta.
  const value = parsed.value;
  if (value.oldName !== undefined || value.newName !== undefined) {
    if (value.oldName !== undefined) host.appendChild(diffLine(doc, `--- ${value.oldName}`, 'd2-diff-file'));
    if (value.newName !== undefined) host.appendChild(diffLine(doc, `+++ ${value.newName}`, 'd2-diff-file'));
  }

  if (value.hunks.length === 0) {
    // no hunks parsed; show raw
    for (const line of raw.split('\n')) host.appendChild(diffLine(doc, line, classifyRaw(line)));
    return;
  }

  for (const h of value.hunks) renderHunk(host, h);
}

function renderHunk(host: HTMLElement, h: Hunk): void {
  const doc = host.ownerDocument ?? document;
  host.appendChild(diffLine(doc, `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`, 'd2-diff-hunk'));
  for (const line of h.lines) host.appendChild(diffLine(doc, line, classifyRaw(line)));
}

function classifyRaw(line: string): string {
  if (line.startsWith('+++') || line.startsWith('---')) return 'd2-diff-file';
  if (line.startsWith('@@')) return 'd2-diff-hunk';
  if (line.startsWith('+')) return 'd2-diff-add';
  if (line.startsWith('-')) return 'd2-diff-del';
  if (line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('new file') || line.startsWith('deleted file') || line.startsWith('\\')) return 'd2-diff-meta';
  return 'd2-diff-ctx';
}

function diffLine(doc: Document, text: string, className: string): HTMLElement {
  const span = el(doc, 'span', `d2-diff-line ${className}`);
  span.textContent = text;   // untrusted; plain text
  return span;
}

function shortHash(h: string): string {
  return h.replace(/^sha256:/, '').slice(0, 12);
}

