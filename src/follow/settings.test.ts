import { describe, expect, it } from 'vitest';
import { normalizeFollowSettings } from './settings';

describe('follow settings read from disk', () => {
  it('start empty when there is nothing', () => {
    expect(normalizeFollowSettings(null)).toEqual({ tokens: {}, following: null });
    expect(normalizeFollowSettings('nonsense')).toEqual({ tokens: {}, following: null });
  });

  it('keep tokens that are text for an id, and drop the rest', () => {
    expect(
      normalizeFollowSettings({ tokens: { a: 'abc', b: 42, '': 'x', c: '' }, following: null }),
    ).toEqual({ tokens: { a: 'abc' }, following: null });
  });

  it('keep a following only when it has an id and a name', () => {
    expect(normalizeFollowSettings({ following: { id: 'm1', name: 'FOH' } }).following).toEqual({
      id: 'm1',
      name: 'FOH',
    });
    expect(normalizeFollowSettings({ following: { id: 'm1' } }).following).toBeNull();
    expect(normalizeFollowSettings({ following: { id: '', name: 'FOH' } }).following).toBeNull();
  });

  it('are not changed through the object they were read into', () => {
    const raw = { tokens: { a: 'abc' }, following: null };
    const read = normalizeFollowSettings(raw);
    read.tokens.a = 'changed';
    expect(raw.tokens.a).toBe('abc');
  });
});
