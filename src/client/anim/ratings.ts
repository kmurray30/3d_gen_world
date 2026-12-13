/**
 * The animation viewer's ratings: all of them loaded at start, every change saved to the server (scores at once,
 * comments a moment after typing stops), one request per entry at a time with the latest state winning.
 */
export type Score = -1 | 0 | 1;

export interface Rating {
  word: string;
  /** Click entry, from 0. */
  click: number;
  /** null: only a comment. */
  score: Score | null;
  comment: string;
  updated_at?: number;
}

export type SaveState = { state: 'idle' | 'saving' | 'saved' } | { state: 'error'; msg: string };

const API = '/api/anim-ratings';
const COMMENT_DELAY_MS = 700;

export class RatingStore {
  private readonly byWord = new Map<string, Map<number, Rating>>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly inflight = new Set<string>();
  private readonly again = new Set<string>();
  private readonly failed = new Set<string>();
  private retry: ReturnType<typeof setTimeout> | null = null;
  /** Save progress, for the "saved" line. */
  onSave: (s: SaveState) => void = () => undefined;
  /** Something changed (counts, filters). */
  onChange: () => void = () => undefined;
  /** How many click entries there are to rate across every word (from the server), once loaded. */
  totalClicks: number | null = null;

  /** Fetch every rating. Throws with the status on failure (401: the passcode is needed). */
  async load(): Promise<void> {
    const r = await fetch(API, { cache: 'no-store' });
    if (!r.ok) throw Object.assign(new Error(`could not load ratings (${r.status})`), { status: r.status });
    const body = (await r.json()) as { ratings: Rating[]; total_clicks?: number };
    this.totalClicks = typeof body.total_clicks === 'number' ? body.total_clicks : null;
    this.byWord.clear();
    for (const x of body.ratings) this.put(x);
    this.onChange();
  }

  get(word: string, click: number): Rating | undefined {
    return this.byWord.get(word)?.get(click);
  }

  /** Every rating of a word, by click. */
  of(word: string): ReadonlyMap<number, Rating> | undefined {
    return this.byWord.get(word);
  }

  all(): Rating[] {
    return [...this.byWord.values()].flatMap((m) => [...m.values()]);
  }

  counts(): { scored: number; up: number; mid: number; down: number; commented: number; words: number } {
    const c = { scored: 0, up: 0, mid: 0, down: 0, commented: 0, words: 0 };
    for (const m of this.byWord.values()) {
      let any = false;
      for (const r of m.values()) {
        if (r.score !== null) {
          any = true;
          c.scored++;
          if (r.score > 0) c.up++;
          else if (r.score < 0) c.down++;
          else c.mid++;
        }
        if (r.comment) c.commented++;
      }
      if (any) c.words++;
    }
    return c;
  }

  setScore(word: string, click: number, score: Score | null): void {
    const r = this.get(word, click);
    if (r?.score === score) return;
    this.put({ word, click, score, comment: r?.comment ?? '' });
    this.onChange();
    this.send(keyOf(word, click));
  }

  /** Typing in the comment box: saved once typing pauses (or at `flush`). */
  setComment(word: string, click: number, comment: string): void {
    const r = this.get(word, click);
    if ((r?.comment ?? '') === comment) return;
    this.put({ word, click, score: r?.score ?? null, comment });
    this.onChange();
    const key = keyOf(word, click);
    const t = this.timers.get(key);
    if (t) clearTimeout(t);
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        this.send(key);
      }, COMMENT_DELAY_MS),
    );
  }

  /** Send whatever is waiting now (leaving a word, Enter in the comment box, the page closing). */
  flush(leaving = false): void {
    for (const [key, t] of this.timers) {
      clearTimeout(t);
      this.timers.delete(key);
      this.send(key, leaving);
    }
  }

  get pending(): boolean {
    return this.timers.size > 0 || this.inflight.size > 0 || this.failed.size > 0;
  }

  private put(r: Rating): void {
    let m = this.byWord.get(r.word);
    if (r.score === null && !r.comment) {
      m?.delete(r.click);
      if (m && !m.size) this.byWord.delete(r.word);
      return;
    }
    if (!m) this.byWord.set(r.word, (m = new Map()));
    m.set(r.click, { word: r.word, click: r.click, score: r.score, comment: r.comment, updated_at: r.updated_at });
  }

  private send(key: string, keepalive = false): void {
    if (this.inflight.has(key) && !keepalive) {
      this.again.add(key);
      return;
    }
    const [word, clickStr] = key.split('\n');
    const click = Number(clickStr);
    const r = this.get(word, click);
    const body = JSON.stringify({ word, click, score: r?.score ?? null, comment: r?.comment ?? '' });
    this.inflight.add(key);
    this.onSave({ state: 'saving' });
    let ok = false;
    fetch(API, { method: 'PUT', headers: { 'content-type': 'application/json' }, body, keepalive })
      .then(async (res) => {
        if (!res.ok) {
          const msg = ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `${res.status}`;
          // a refusal (bad input, no passcode) will not get better by asking again; a server error might
          throw Object.assign(new Error(res.status === 401 ? 'the passcode is needed again: reload the page' : msg), { retry: res.status >= 500 });
        }
        this.failed.delete(key);
        ok = true;
        const saved = ((await res.json()) as { rating: Rating | null }).rating;
        // keep what the server stamped, unless the entry changed again meanwhile
        const now = this.get(word, click);
        if (saved && now && now.score === saved.score && now.comment.trim() === saved.comment) now.updated_at = saved.updated_at;
      })
      .catch((e: Error & { retry?: boolean }) => {
        this.onSave({ state: 'error', msg: `Not saved: ${e.message}` });
        if (e.retry === false) return;
        // try again in a while (a flaky connection)
        this.failed.add(key);
        if (!this.retry)
          this.retry = setTimeout(() => {
            this.retry = null;
            for (const k of [...this.failed]) this.send(k);
          }, 4000);
      })
      .finally(() => {
        this.inflight.delete(key);
        if (this.again.delete(key)) this.send(key);
        else if (ok && !this.inflight.size && !this.failed.size) this.onSave({ state: 'saved' });
      });
  }
}

function keyOf(word: string, click: number): string {
  return `${word}\n${click}`;
}
