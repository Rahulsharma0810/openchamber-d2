import { describe, expect, it } from 'vitest';
import { createLruCache } from './cache';

describe('createLruCache', () => {
  it('stores and returns values', () => {
    const c = createLruCache<string, number>(2);
    c.set('a', 1);
    expect(c.get('a')).toBe(1);
    expect(c.has('a')).toBe(true);
    expect(c.has('b')).toBe(false);
    expect(c.get('missing')).toBeUndefined();
    expect(c.size).toBe(1);
  });

  it('evicts the oldest entry when bound is exceeded', () => {
    const c = createLruCache<string, number>(2);
    c.set('a', 1);
    c.set('b', 2);
    c.set('c', 3); // evicts 'a'
    expect(c.has('a')).toBe(false);
    expect(c.has('b')).toBe(true);
    expect(c.has('c')).toBe(true);
    expect(c.size).toBe(2);
    expect(c.keys()).toEqual(['b', 'c']);
  });

  it('marks a key most-recently-used on get (recency, not insertion order)', () => {
    const c = createLruCache<string, number>(2);
    c.set('a', 1);
    c.set('b', 2);
    expect(c.get('a')).toBe(1); // touch 'a'
    c.set('c', 3); // evicts least-recently-used 'b'
    expect(c.has('a')).toBe(true);
    expect(c.has('b')).toBe(false);
    expect(c.has('c')).toBe(true);
  });

  it('updating an existing key refreshes recency and does not grow', () => {
    const c = createLruCache<string, number>(2);
    c.set('a', 1);
    c.set('b', 2);
    c.set('a', 9); // refresh 'a'
    c.set('c', 3); // evicts 'b'
    expect(c.get('a')).toBe(9);
    expect(c.has('b')).toBe(false);
    expect(c.size).toBe(2);
  });

  it('delete and clear', () => {
    const c = createLruCache<string, number>(3);
    c.set('a', 1);
    c.set('b', 2);
    expect(c.delete('a')).toBe(true);
    expect(c.delete('a')).toBe(false);
    c.clear();
    expect(c.size).toBe(0);
  });

  it('capacity at least 1', () => {
    const c = createLruCache<string, number>(0);
    c.set('a', 1);
    c.set('b', 2);
    expect(c.size).toBe(1);
    expect(c.has('b')).toBe(true);
  });
});
