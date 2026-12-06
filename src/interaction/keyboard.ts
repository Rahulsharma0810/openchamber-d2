// Task C (DESIGN.md §8.2 keyboard map, §10 Task C keyboard.ts).
// Pure key classification + target checks. No DOM mutation here.
//
// Element navigation keys (my layer). Pan/zoom keys (+/-/0/F/arrows-pan on non-element focus)
// belong to the render layer's viewport (Task B); my handler stops propagation when it acts,
// and it only acts on keyed diagram elements / my own controls, never while typing.

/** Keyboard actions produced for a keyed diagram element or my popover. */
export type DiagramKeyAction =
  | { type: 'next' }
  | { type: 'prev' }
  | { type: 'first' }
  | { type: 'last' }
  | { type: 'next-group' }   // ']'
  | { type: 'prev-group' }   // '['
  | { type: 'open' }         // Enter / Space
  | { type: 'close' }        // Escape
  | { type: 'ask' }          // A
  | { type: 'annotate' }     // N
  | { type: 'reply' }        // R
  | { type: 'colour' }       // C
  | { type: 'status' }       // S
  | { type: 'resolve' }      // X
  | { type: 'edit-source' }; // E

/** True when the event target is a text-entry control; diagram keys must not fire while typing. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== 'string') return false;
  const elm = target as HTMLElement;
  const tag = elm.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (elm.isContentEditable) return true;
  // contenteditable anywhere up the chain
  let node: HTMLElement | null = elm;
  while (node) {
    if (node.isContentEditable) return true;
    node = node.parentElement;
  }
  return false;
}

/** True when the event originates inside my popover or inspector (not on a keyed diagram element). */
export function isInsideInteractionUi(target: EventTarget | null): boolean {
  let node: (HTMLElement | SVGElement | null) = target as HTMLElement | SVGElement | null;
  while (node) {
    const cls = node.getAttribute?.('class') ?? '';
    if (/\bd2-popover\b/.test(cls) || /\bd2-inspector\b/.test(cls)) return true;
    node = (node.parentElement ?? null) as HTMLElement | SVGElement | null;
  }
  return false;
}

/**
 * Classify a KeyboardEvent into a DiagramKeyAction.
 * `allowSingleLetter` = false disables A/N/R/C/S/X/E (e.g. inside my UI) — navigation keys still work.
 */
export function keyToAction(ev: KeyboardEvent, allowSingleLetter = true): DiagramKeyAction | null {
  // Never steal keys while the user is typing in a field.
  if (isTypingTarget(ev.target)) return null;
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return null;

  const key = ev.key;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return { type: 'next' };
    case 'ArrowLeft':
    case 'ArrowUp':
      return { type: 'prev' };
    case 'Home':
      return { type: 'first' };
    case 'End':
      return { type: 'last' };
    case ']':
      return { type: 'next-group' };
    case '[':
      return { type: 'prev-group' };
    case 'Enter':
    case ' ':
    case 'Spacebar':   // legacy
      return { type: 'open' };
    case 'Escape':
    case 'Esc':        // legacy
      return { type: 'close' };
    default:
      break;
  }

  if (!allowSingleLetter || ev.shiftKey) return null;
  switch (key.toLowerCase()) {
    case 'a': return { type: 'ask' };
    case 'n': return { type: 'annotate' };
    case 'r': return { type: 'reply' };
    case 'c': return { type: 'colour' };
    case 's': return { type: 'status' };
    case 'x': return { type: 'resolve' };
    case 'e': return { type: 'edit-source' };
    default: return null;
  }
}
