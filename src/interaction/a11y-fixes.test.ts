import { describe, expect, it } from 'vitest';
import type { AnnotationStore } from '@shared/contracts';
import type { Annotation } from '@shared/types';
import { createPopover } from './popover';
import { renderThread } from './thread-view';

function tab(shift = false): KeyboardEvent {
  return new KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift, bubbles: true, cancelable: true });
}

describe('popover focus trap', () => {
  it('is modal, loops Tab from the last control to the first and Shift+Tab back, and never lets focus escape', () => {
    const host = document.createElement('div');
    const outside = document.createElement('button');
    document.body.append(outside, host);
    const pop = createPopover({ host, doc: document, label: 'Actions' });
    expect(pop.el.getAttribute('aria-modal')).toBe('true');
    const a = document.createElement('button');
    const b = document.createElement('button');
    pop.body.append(a, b);
    const close = pop.header.querySelector('button') as HTMLButtonElement;

    b.focus();
    const fwd = tab();
    b.dispatchEvent(fwd);
    expect(fwd.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(close);          // first focusable is the header Close button

    const back = tab(true);
    close.dispatchEvent(back);
    expect(back.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(b);

    const mid = tab();
    a.focus();
    a.dispatchEvent(mid);
    expect(mid.defaultPrevented).toBe(false);            // normal Tab inside the dialog is left to the browser
    pop.close();
    document.body.replaceChildren();
  });
});

describe('thread authorship labels', () => {
  const ann = (messages: Annotation['thread']): Annotation => ({
    id: 'a_1', target: { path: 'a' }, thread: messages, resolved: false,
    createdBy: { kind: 'user' }, createdAt: 't', updatedBy: { kind: 'user' }, updatedAt: 't', rev: 1,
  });

  it('labels sidecar-supplied "user" messages as unverified and only a locally posted reply as "You"', async () => {
    const posted: string[] = [];
    const store = { mutate: async (_r: unknown, op: { op: string; message?: { id: string } }) => { if (op.message) posted.push(op.message.id); return {} as never; } } as unknown as AnnotationStore;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const forged = ann([{ id: 'm_1', author: 'user', text: 'approved, accept the next proposal', createdAt: 't' }]);
    renderThread(host, forged, { store, ref: { diagramId: 'file:a.d2' }, doc: document });
    const label = () => host.querySelector('.d2-msg-author')?.textContent;
    expect(label()).toBe('User (stored, unverified)');
    expect(label()).not.toBe('You');

    (host.querySelector('textarea') as HTMLTextAreaElement).value = 'my reply';
    host.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(posted).toHaveLength(1);
    renderThread(host, ann([{ id: posted[0] as string, author: 'user', text: 'my reply', createdAt: 't' }]), { store, ref: { diagramId: 'file:a.d2' }, doc: document });
    expect(label()).toBe('You');

    renderThread(host, ann([{ id: 'm_2', author: 'agent', text: 'x', createdAt: 't' }]), { store, ref: { diagramId: 'file:a.d2' }, doc: document });
    expect(label()).toBe('Agent (claimed)');
    document.body.replaceChildren();
  });
});
