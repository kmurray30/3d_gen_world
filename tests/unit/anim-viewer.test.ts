import { afterEach, describe, expect, it, vi } from 'vitest';
import { WordIndex } from '../../src/client/anim/words';
import { RatingStore } from '../../src/client/anim/ratings';

describe('animation viewer: words', () => {
  const words = new WordIndex();

  it('knows every word with a figure, where it is filed, and its click entries', () => {
    expect(words.size).toBeGreaterThan(3000);
    expect(words.has('toaster')).toBe(true);
    expect(words.where('toaster')).toEqual({ district: 'Kitchen', group: 'appliances' });
    expect(words.where('dog').district).toBeTruthy();
    expect(words.clicks('toaster')).toBe(3);
    expect(words.indexOf(words.words[5])).toBe(5);
  });

  it('ranks exact, prefix and word-start matches first', () => {
    const hits = words.search('toaster');
    expect(hits[0]).toBe('toaster');
    expect(hits).toContain('toaster pastry');
    expect(words.search('TOAST ')[0]).toBe('toast');
    // a word inside a longer name counts before a match in the middle of a word
    const tree = words.search('tree', 200);
    expect(tree).toContain('pine tree');
    const lastWordStart = Math.max(...tree.map((w, i) => (/(^|[ (-])tree/.test(w) ? i : -1)));
    const firstMidWord = tree.findIndex((w) => !/(^|[ (-])tree/.test(w));
    if (firstMidWord >= 0) expect(lastWordStart).toBeLessThan(firstMidWord);
    expect(words.search('', 5)).toEqual([]);
    expect(words.search('zzzqqq')).toEqual([]);
    expect(words.search('a', 7)).toHaveLength(7);
  });
});

describe('animation viewer: ratings', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const fakeServer = () => {
    const puts: Array<{ word: string; click: number; score: number | null; comment: string }> = [];
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        puts.push(body);
        return { ok: true, status: 200, json: async () => ({ ok: true, rating: body.score === null && !body.comment ? null : { ...body, updated_at: 123 } }) };
      }
      return { ok: true, status: 200, json: async () => ({ count: 1, total_clicks: 42, ratings: [{ word: 'dog', click: 1, score: -1, comment: 'too stiff', updated_at: 5 }] }) };
    });
    vi.stubGlobal('fetch', fetch);
    return { puts, fetch };
  };

  it('loads everything, saves scores at once and comments once typing pauses', async () => {
    vi.useFakeTimers();
    const { puts } = fakeServer();
    const store = new RatingStore();
    await store.load();
    expect(store.totalClicks).toBe(42);
    expect(store.get('dog', 1)).toMatchObject({ score: -1, comment: 'too stiff' });
    expect(store.counts()).toMatchObject({ scored: 1, down: 1, commented: 1, words: 1 });

    store.setScore('toaster', 0, 1);
    expect(puts).toEqual([{ word: 'toaster', click: 0, score: 1, comment: '' }]);
    await vi.runAllTimersAsync();

    store.setComment('toaster', 0, 'nice');
    store.setComment('toaster', 0, 'nice pop');
    expect(puts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(puts.at(-1)).toEqual({ word: 'toaster', click: 0, score: 1, comment: 'nice pop' });
    expect(puts).toHaveLength(2);

    // a comment alone, flushed by hand (Enter, leaving the word)
    store.setComment('cat', 0, 'tail?');
    store.flush();
    expect(puts.at(-1)).toEqual({ word: 'cat', click: 0, score: null, comment: 'tail?' });
    await vi.runAllTimersAsync();
    // nothing left: gone locally and on the server
    store.setComment('cat', 0, '');
    store.flush();
    expect(puts.at(-1)).toEqual({ word: 'cat', click: 0, score: null, comment: '' });
    expect(store.get('cat', 0)).toBeUndefined();
    await vi.runAllTimersAsync();
    expect(store.counts()).toMatchObject({ scored: 2, up: 1, down: 1, commented: 2, words: 2 });
    expect(store.pending).toBe(false);
  });
});
