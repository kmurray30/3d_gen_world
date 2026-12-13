import { afterEach, describe, expect, it, vi } from 'vitest';
import { WordIndex } from '../../src/client/anim/words';
import { LOOK, RatingStore } from '../../src/client/anim/ratings';
import { nextStop, type StepWorld } from '../../src/client/anim/step';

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

  type Body = { word: string; click?: number; score?: number | null; comment?: string };
  type Stored = { word: string; click: number; score: number | null; comment: string; updated_at: number };
  const res = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

  /** A server like the real one: a PUT changes only the fields it gives. `hold`: PUTs wait for `release`. */
  const fakeServer = (stored: Stored[] = [{ word: 'dog', click: 1, score: -1, comment: 'too stiff', updated_at: 5 }], storedLooks: Array<Omit<Stored, 'click'>> = []) => {
    const rows = new Map(stored.map((r) => [`${r.word}/${r.click}`, { ...r }]));
    const looks = new Map(storedLooks.map((r) => [r.word, { ...r, look_hash: 'aaaa0000' }]));
    const lookPuts: Body[] = [];
    const puts: Body[] = [];
    const inits: RequestInit[] = [];
    let getStatus = 200;
    let putStatus = 200;
    let hold = false;
    const waiting: Array<() => void> = [];
    const answer = (body: Body) => {
      if (putStatus !== 200) return res(putStatus, { error: 'nope' });
      const k = `${body.word}/${body.click}`;
      const was = rows.get(k);
      const r = { word: body.word, click: body.click ?? 0, score: body.score !== undefined ? body.score : (was?.score ?? null), comment: body.comment !== undefined ? body.comment.trim() : (was?.comment ?? ''), updated_at: 123 };
      if (r.score === null && !r.comment) rows.delete(k);
      else rows.set(k, r);
      return res(200, { ok: true, rating: rows.get(k) ?? null });
    };
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT' && url.endsWith('/look')) {
        const body = JSON.parse(String(init.body)) as Body;
        lookPuts.push(body);
        const was = looks.get(body.word);
        const r = { word: body.word, score: body.score !== undefined ? body.score : (was?.score ?? null), comment: body.comment !== undefined ? body.comment.trim() : (was?.comment ?? ''), updated_at: 77, look_hash: 'bbbb1111' };
        if (r.score === null && !r.comment) looks.delete(body.word);
        else looks.set(body.word, r);
        return res(200, { ok: true, look: looks.get(body.word) ?? null });
      }
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Body;
        puts.push(body);
        inits.push(init);
        if (hold) return new Promise((done) => waiting.push(() => done(answer(body))));
        return answer(body);
      }
      if (getStatus !== 200) return res(getStatus, {});
      return res(200, { count: rows.size, total_clicks: 42, total_words: 9, ratings: [...rows.values()], look_count: looks.size, looks: [...looks.values()] });
    });
    vi.stubGlobal('fetch', fetch);
    return {
      puts,
      lookPuts,
      looks,
      inits,
      rows,
      fetch,
      set: (o: { get?: number; put?: number; hold?: boolean }) => {
        getStatus = o.get ?? getStatus;
        putStatus = o.put ?? putStatus;
        hold = o.hold ?? hold;
      },
      release: () => waiting.splice(0).forEach((f) => f()),
    };
  };

  it('loads everything, saves scores at once and comments once typing pauses, each on its own', async () => {
    vi.useFakeTimers();
    const { puts } = fakeServer();
    const store = new RatingStore();
    await store.load();
    expect(store.totalClicks).toBe(42);
    expect(store.get('dog', 1)).toMatchObject({ score: -1, comment: 'too stiff' });
    expect(store.counts()).toMatchObject({ scored: 1, down: 1, commented: 1, words: 1 });

    // a score goes alone: it never touches the stored comment
    store.setScore('dog', 1, 1);
    expect(puts).toEqual([{ word: 'dog', click: 1, score: 1 }]);
    store.setScore('toaster', 0, 1);
    expect(puts.at(-1)).toEqual({ word: 'toaster', click: 0, score: 1 });
    await vi.runAllTimersAsync();

    store.setComment('toaster', 0, 'nice');
    store.setComment('toaster', 0, 'nice pop');
    expect(puts).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(puts.at(-1)).toEqual({ word: 'toaster', click: 0, comment: 'nice pop' });
    expect(puts).toHaveLength(3);

    // a comment alone, flushed by hand (Enter, leaving the word)
    store.setComment('cat', 0, 'tail?');
    store.flush();
    expect(puts.at(-1)).toEqual({ word: 'cat', click: 0, comment: 'tail?' });
    await vi.runAllTimersAsync();
    // nothing left: gone locally and on the server
    store.setComment('cat', 0, '');
    store.flush();
    expect(puts.at(-1)).toEqual({ word: 'cat', click: 0, comment: '' });
    expect(store.get('cat', 0)).toBeUndefined();
    await vi.runAllTimersAsync();
    expect(store.counts()).toMatchObject({ scored: 2, up: 2, down: 0, commented: 2, words: 2 });
    expect(store.pending).toBe(false);
  });

  it('sends nothing before the ratings load, and loads them again before the first save', async () => {
    vi.useFakeTimers();
    const server = fakeServer([{ word: 'toaster', click: 0, score: null, comment: 'keep me', updated_at: 5 }]);
    const store = new RatingStore();
    const saves: string[] = [];
    store.onSave = (s) => saves.push(s.state === 'error' ? s.msg : s.state);
    server.set({ get: 500 });
    await expect(store.load()).rejects.toThrow('500');
    // still failing: the score stays here, nothing is written, and the warning says so
    store.setScore('toaster', 0, 1);
    await vi.runAllTimersAsync();
    expect(server.puts).toEqual([]);
    expect(saves.at(-1)).toMatch(/will not be saved/);
    expect(saves).not.toContain('saved');
    expect(store.pending).toBe(true);
    // the next change finds the server back: the stored comment arrives, and the score goes on top of it, alone
    server.set({ get: 200 });
    store.setComment('toaster', 1, 'later');
    await vi.runAllTimersAsync();
    expect(store.get('toaster', 0)).toMatchObject({ score: 1, comment: 'keep me' });
    expect(server.puts).toContainEqual({ word: 'toaster', click: 0, score: 1 });
    expect(server.puts).toContainEqual({ word: 'toaster', click: 1, comment: 'later' });
    expect(server.rows.get('toaster/0')).toMatchObject({ score: 1, comment: 'keep me' });
    expect(saves.at(-1)).toBe('saved');
    expect(store.pending).toBe(false);
  });

  it('sends what is waiting, failed or changed again when the page goes, in requests that outlive it', async () => {
    vi.useFakeTimers();
    const server = fakeServer([]);
    const store = new RatingStore();
    await store.load();
    // a server error: kept to try again
    server.set({ put: 500 });
    store.setScore('c', 0, 0);
    await vi.advanceTimersByTimeAsync(10);
    server.set({ put: 200, hold: true });
    // one on its way, then changed again; and a comment still being typed
    store.setScore('a', 0, 1);
    store.setScore('a', 0, -1);
    store.setComment('b', 0, 'x');
    expect(server.puts).toEqual([{ word: 'c', click: 0, score: 0 }, { word: 'a', click: 0, score: 1 }]);
    expect(store.pending).toBe(true);

    store.flush(true);
    const leaving = server.puts.slice(2);
    expect(leaving).toEqual(expect.arrayContaining([{ word: 'a', click: 0, score: -1 }, { word: 'b', click: 0, comment: 'x' }, { word: 'c', click: 0, score: 0 }]));
    expect(leaving).toHaveLength(3);
    expect(server.inits.slice(2).every((i) => i.keepalive === true)).toBe(true);
    server.release();
    await vi.runAllTimersAsync();
    server.release();
    await vi.runAllTimersAsync();
    expect(store.pending).toBe(false);
    expect(server.rows.get('a/0')).toMatchObject({ score: -1 });
    expect(server.rows.get('b/0')).toMatchObject({ comment: 'x' });
    expect(server.rows.get('c/0')).toMatchObject({ score: 0 });
  });

  it('keeps the look vote of each word apart from its motion votes', async () => {
    vi.useFakeTimers();
    const server = fakeServer([{ word: 'dog', click: 0, score: 1, comment: '', updated_at: 5 }], [{ word: 'dog', score: -1, comment: 'ears too big', updated_at: 5 }]);
    const store = new RatingStore((w) => (w === 'dog' ? 2 : 1));
    await store.load();
    expect(store.totalWords).toBe(9);
    expect(store.look('dog')).toMatchObject({ score: -1, comment: 'ears too big' });
    expect(store.get('dog', LOOK)).toBe(store.look('dog'));
    // the look is not a click: motion counts, filters by click and the dots do not see it
    expect([...store.of('dog')!.keys()]).toEqual([0]);
    expect(store.counts()).toMatchObject({ scored: 1, up: 1, down: 0, commented: 0, words: 1, looks: { scored: 1, down: 1, commented: 1 } });

    store.setScore('dog', LOOK, 1);
    expect(server.lookPuts).toEqual([{ word: 'dog', score: 1 }]);
    store.setComment('cat', LOOK, 'too grey');
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.lookPuts.at(-1)).toEqual({ word: 'cat', comment: 'too grey' });
    expect(server.puts).toEqual([]);
    expect(server.looks.get('dog')).toMatchObject({ score: 1, comment: 'ears too big' });
    expect(store.look('dog')).toMatchObject({ score: 1, look_hash: 'bbbb1111', updated_at: 77 });
    // a motion vote on the same word goes to the motion votes only
    store.setScore('dog', 1, 0);
    expect(server.puts).toEqual([{ word: 'dog', click: 1, score: 0 }]);
    await vi.runAllTimersAsync();
    expect(store.counts()).toMatchObject({ scored: 2, looks: { scored: 1, up: 1, commented: 2 } });
    expect(store.pending).toBe(false);
  });

  it('leaves out stored ratings of clicks past the end of an act', async () => {
    fakeServer([
      { word: 'dog', click: 0, score: 1, comment: '', updated_at: 5 },
      { word: 'dog', click: 2, score: -1, comment: 'gone now', updated_at: 5 },
      { word: 'cat', click: 1, score: -1, comment: '', updated_at: 5 },
    ]);
    const store = new RatingStore((w) => (w === 'dog' ? 2 : 1));
    await store.load();
    expect(store.get('dog', 2)).toBeUndefined();
    expect(store.of('cat')).toBeUndefined();
    expect([...store.of('dog')!.keys()]).toEqual([0]);
    expect(store.counts()).toMatchObject({ scored: 1, up: 1, down: 0, commented: 0, words: 1 });
  });
});

describe('animation viewer: Space (the next animation the filter wants)', () => {
  /**
   * Words as [clicks, wanted clicks, wanted for the look]: a filter's view of them. `all` wants everything.
   */
  const world = (words: Array<[number, number[], boolean]>, all = false): StepWorld => ({
    size: words.length,
    clicks: (i) => words[i][0],
    clickWanted: (i, c) => all || words[i][1].includes(c),
    matches: (i) => all || words[i][2] || words[i][1].length > 0,
  });

  it('with no filter: every click of every word, wrapping round, the last click going back', () => {
    const w = world([[2, [], false], [3, [], false], [1, [], false]], true);
    expect(nextStop(w, 0, 0, 1)).toEqual({ idx: 0, click: 1 });
    expect(nextStop(w, 0, 1, 1)).toEqual({ idx: 1, click: 0 });
    expect(nextStop(w, 1, 0, -1)).toEqual({ idx: 0, click: 1 });
    expect(nextStop(w, 2, 0, 1)).toEqual({ idx: 0, click: 0 });
    expect(nextStop(w, 0, 0, -1)).toEqual({ idx: 2, click: 0 });
  });

  it('with a filter: only the clicks it is about, the first going on and the last going back', () => {
    const w = world([[3, [1, 2], false], [2, [], false], [4, [0, 3], false]]);
    expect(nextStop(w, 0, 0, 1)).toEqual({ idx: 0, click: 1 });
    expect(nextStop(w, 0, 2, 1)).toEqual({ idx: 2, click: 0 });
    expect(nextStop(w, 2, 0, 1)).toEqual({ idx: 2, click: 3 });
    expect(nextStop(w, 2, 3, 1)).toEqual({ idx: 0, click: 1 });
    expect(nextStop(w, 2, 0, -1)).toEqual({ idx: 0, click: 2 });
    expect(nextStop(w, 0, 1, -1)).toEqual({ idx: 2, click: 3 });
  });

  it('a word wanted for its look alone opens on its first click, going on or going back', () => {
    // the toaster (3 clicks) has a thumbs-down look and no thumbs-down motion; the dog a thumbs-down second click
    const w = world([[2, [1], false], [3, [], true], [1, [], false]]);
    expect(nextStop(w, 0, 1, 1)).toEqual({ idx: 1, click: 0 });
    // Shift+Space from the word after it: click 1 of the toaster, not its last
    const w2 = world([[3, [], true], [2, [1], false]]);
    expect(nextStop(w2, 1, 1, -1)).toEqual({ idx: 0, click: 0 });
    expect(nextStop(w, 0, 1, -1)).toEqual({ idx: 1, click: 0 });
    // and from it on to the dog's wanted click either way
    expect(nextStop(w, 1, 2, 1)).toEqual({ idx: 0, click: 1 });
    expect(nextStop(w, 1, 0, -1)).toEqual({ idx: 0, click: 1 });
  });

  it('stays put when the current word is the only one the filter wants', () => {
    // toaster 3/3, wanted for its look alone: Space and Shift+Space stay (not off to 1/3, and then stuck there)
    const look = world([[2, [], false], [3, [], true], [1, [], false]]);
    for (const c of [0, 1, 2]) for (const dir of [1, -1] as const) expect(nextStop(look, 1, c, dir)).toBeNull();
    // one wanted click and nothing else: stays
    const one = world([[2, [], false], [3, [1], false]]);
    expect(nextStop(one, 1, 1, 1)).toBeNull();
    expect(nextStop(one, 1, 1, -1)).toBeNull();
    // standing elsewhere on that word: round to its wanted click
    expect(nextStop(one, 1, 2, 1)).toEqual({ idx: 1, click: 1 });
    expect(nextStop(one, 1, 0, -1)).toEqual({ idx: 1, click: 1 });
    // two wanted clicks: round the word between them
    const two = world([[3, [0, 2], true], [1, [], false]]);
    expect(nextStop(two, 0, 2, 1)).toEqual({ idx: 0, click: 0 });
    expect(nextStop(two, 0, 0, -1)).toEqual({ idx: 0, click: 2 });
    // nothing wanted anywhere
    expect(nextStop(world([[2, [], false], [1, [], false]]), 0, 0, 1)).toBeNull();
  });
});
