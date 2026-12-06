// DESIGN.md §10.1 ids.ts.

import type { ISODate } from './types';

// RFC 4648 base32 alphabet, lowercased (UNCONFIRMED: design examples such as "a_k3m9q2x7v1ab" are lowercase; no padding).
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

interface RandomSource { getRandomValues?<T extends ArrayBufferView>(a: T): T }

/** Fill `bytes` with random values: crypto.getRandomValues, else Math.random (the plugin runtime may lack crypto; ids are not secrets). */
export function fillRandom(bytes: Uint8Array): Uint8Array {
  const c = (globalThis as { crypto?: RandomSource }).crypto;
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(bytes);
    return bytes;
  }
  for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return bytes;
}

/** `prefix_` + 12 base32 chars (60 random bits). */
export function newId(prefix: 'a' | 'm' | 'h' | 'p'): string {
  const bytes = fillRandom(new Uint8Array(12));
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += BASE32.charAt((bytes[i] ?? 0) & 31);   // 256 % 32 === 0: unbiased
  return prefix + '_' + s;
}

export function nowIso(): ISODate {
  return new Date().toISOString();
}
