// Task C (DESIGN.md §5.1 thread, §4.3 annotation.reply, §8.2 R reply, §10 Task C thread-view.ts).
// Comment thread view. Plain text only; never innerHTML. Native form; keyboard accessible.
// Thread messages from users AND agents are rendered as inert data (§6.1). 

import type { AnnotationStore } from '@shared/contracts';
import type { DiagramRef } from '@shared/contracts';
import type { Annotation, ThreadMessage } from '@shared/types';
import type { Actor } from '@shared/types';
import { MAX_THREAD_TEXT_CHARS } from '@shared/constants';
import { newId, nowIso } from '@shared/ids';
import { el, clear, ariaText } from './a11y';
import { button } from './popover';

export interface ThreadViewDeps {
  store: AnnotationStore;
  ref: DiagramRef;
  actor?: Actor;                 // default { kind: 'user' }
  doc?: Document;
  onChange?: () => void;         // called after a successful mutation
  readonly?: boolean;            // hide the reply form
  replyLabel?: string;
}

/**
 * Ids of messages this page posted in the current session. Only these are shown as "You": authorship in a
 * sidecar or host.storage is self-asserted (a repo can ship a sidecar claiming `author: "user"`), so anything
 * merged in from there is labelled as claimed provenance.
 */
const localMessageIds = new Set<string>();

export function renderThread(host: HTMLElement, annotation: Annotation, deps: ThreadViewDeps): void {
  const doc = deps.doc ?? host.ownerDocument ?? document;
  const actor: Actor = deps.actor ?? { kind: 'user' };
  clear(host);

  const section = el(doc, 'section', 'd2-thread');
  section.setAttribute('aria-label', `Comment thread (${annotation.thread.length} ${annotation.thread.length === 1 ? 'message' : 'messages'})`);

  const list = el(doc, 'ul', 'd2-thread-list');
  list.setAttribute('role', 'list');
  if (annotation.thread.length === 0) {
    const empty = el(doc, 'li', 'd2-thread-empty', 'No comments yet.');
    list.appendChild(empty);
  } else {
    // oldest first; cap display length defensively (already capped at MAX_THREAD_MESSAGES on write)
    for (const msg of annotation.thread) list.appendChild(renderMessage(doc, msg));
  }
  section.appendChild(list);

  if (!deps.readonly) {
    section.appendChild(renderReplyForm(doc, annotation, deps, actor));
  }

  host.appendChild(section);
}

function renderMessage(doc: Document, msg: ThreadMessage): HTMLElement {
  const li = el(doc, 'li', `d2-msg d2-msg--${msg.author === 'agent' ? 'agent' : 'user'}`);
  li.setAttribute('role', 'listitem');

  const head = el(doc, 'div', 'd2-msg-head');
  const author = el(doc, 'span', 'd2-msg-author');
  if (msg.author === 'agent') {
    author.textContent = 'Agent (claimed)';
  } else if (localMessageIds.has(msg.id)) {
    author.textContent = 'You';
  } else {
    author.textContent = 'User (stored, unverified)';
    li.classList.add('d2-msg--unverified');
  }
  // authorName is self-asserted data; show it as inert text after the role word.
  if (msg.authorName && msg.authorName !== '') {
    const name = el(doc, 'span', 'd2-msg-name');
    name.textContent = ` ${ariaText(msg.authorName, 80)}`;
    head.appendChild(author);
    head.appendChild(name);
  } else {
    head.appendChild(author);
  }
  const time = el(doc, 'time', 'd2-msg-time');
  time.textContent = formatTime(msg.createdAt);
  if (msg.createdAt) time.setAttribute('datetime', msg.createdAt);
  head.appendChild(time);
  if (msg.editedAt) {
    const edited = el(doc, 'span', 'd2-msg-edited', '(edited)');
    head.appendChild(edited);
  }

  const text = el(doc, 'p', 'd2-msg-text');
  text.textContent = msg.text;   // plain text; NEVER HTML
  li.appendChild(head);
  li.appendChild(text);
  return li;
}

function renderReplyForm(doc: Document, annotation: Annotation, deps: ThreadViewDeps, actor: Actor): HTMLElement {
  const form = el(doc, 'form', 'd2-thread-form');
  const label = el(doc, 'label', 'd2-label', deps.replyLabel ?? 'Reply');
  const id = `d2-reply-${annotation.id}`;
  label.setAttribute('for', id);
  const textarea = el(doc, 'textarea', 'd2-input');
  textarea.id = id;
  textarea.rows = 2;
  textarea.maxLength = MAX_THREAD_TEXT_CHARS;
  textarea.placeholder = 'Write a reply…';
  const btn = button(doc, 'Reply', { primary: true, type: 'submit', ariaLabel: 'Post reply' });
  const status = el(doc, 'p', 'd2-muted');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');

  form.appendChild(label);
  form.appendChild(textarea);
  const row = el(doc, 'div', 'd2-row');
  row.appendChild(btn);
  form.appendChild(row);
  form.appendChild(status);

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    void (async () => {
      const text = textarea.value.trim();
      if (text === '') { status.textContent = 'Reply is empty.'; return; }
      btn.disabled = true;
      status.textContent = 'Posting…';
      const message: ThreadMessage = {
        id: newId('m'),
        author: actor.kind,
        text: text.slice(0, MAX_THREAD_TEXT_CHARS),
        createdAt: nowIso(),
      };
      if (actor.name !== undefined && actor.name !== '') message.authorName = actor.name.slice(0, 80);
      try {
        await deps.store.mutate(deps.ref, { op: 'annotation.reply', annotationId: annotation.id, message });
        if (actor.kind === 'user') localMessageIds.add(message.id);
        textarea.value = '';
        status.textContent = 'Reply added.';
        deps.onChange?.();
      } catch (err) {
        status.textContent = `Could not post reply: ${err instanceof Error ? err.message : 'unknown error'}`;
      } finally {
        btn.disabled = false;
      }
    })();
  });

  return form;
}

function formatTime(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}
