/**
 * The animation viewer's ratings, two kinds of vote: the motion of each click entry of a word's act (click 0, 1,
 * ...) and the look of each word's model (click LOOK: one per word, the same on every click). All of them loaded at
 * start, every change saved to the server (scores at once,
 * comments a moment after typing stops). A request carries only the fields changed here, so saving a score never
 * touches the stored comment and the other way round; and nothing is sent before the stored ratings have loaded,
 * so nothing is overwritten unseen.
 */
export type Score = -1 | 0 | 1;
/** The `click` of a word's look vote (how its model looks), next to its motion votes 0, 1, ... */
export const LOOK = -1;
type Field = 'score' | 'comment';

export interface Rating {
  word: string;
  /** Click entry, from 0; LOOK for the look vote. */
  click: number;
  /** null: only a comment. */
  score: Score | null;
  comment: string;
  updated_at?: number;
  /** A short hash of the act when the rating was last changed (from the server). */
  act_hash?: string;
  /** Look votes: a short hash of the model when it was last changed (from the server). */
  look_hash?: string;
}

export interface Tally {
  scored: number;
  up: number;
  mid: number;
  down: number;
  commented: number;
}

export type SaveState = { state: 'idle' | 'saving' | 'saved' } | { state: 'error'; msg: string };

const API = '/api/anim-ratings';
const COMMENT_DELAY_MS = 700;

export class RatingStore {
  /** Motion votes, by word and click. */
  private readonly byWord = new Map<string, Map<number, Rating>>();
  /** Look votes, by word. */
  private readonly looks = new Map<string, Rating>();
  /** Fields changed here and not sent yet, by entry. */
  private readonly dirty = new Map<string, Set<Field>>();
  /** Requests on their way, by entry: the fields each one carries. */
  private readonly inflight = new Map<string, Set<Field>[]>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Entries changed again while a request for them was on its way. */
  private readonly again = new Set<string>();
  /** Entries whose last request failed in a way that may pass (a flaky connection, a server error). */
  private readonly failed = new Set<string>();
  private retry: ReturnType<typeof setTimeout> | null = null;
  private loading: Promise<void> | null = null;
  /** Whether the stored ratings have loaded. Until then changes are kept here and nothing is sent. */
  loaded = false;
  /** Save progress, for the "saved" line. */
  onSave: (s: SaveState) => void = () => undefined;
  /** Something changed (counts, filters). */
  onChange: () => void = () => undefined;
  /** How many click entries there are to rate across every word (from the server), once loaded. */
  totalClicks: number | null = null;
  /** How many words (models) there are to rate the look of (from the server), once loaded. */
  totalWords: number | null = null;

  /** @param clicksOf how many click entries a word's act has now: stored ratings of clicks past that are ignored. */
  constructor(private readonly clicksOf: (word: string) => number = () => Infinity) {}

  /**
   * Fetch every rating. Throws with the status on failure (401: the passcode is needed). Changes made while the
   * ratings were not loaded stay on top of what was stored, and are sent once this succeeds.
   */
  load(): Promise<void> {
    return (this.loading ??= this.fetchAll().finally(() => (this.loading = null)));
  }

  private async fetchAll(): Promise<void> {
    const r = await fetch(API, { cache: 'no-store' });
    if (!r.ok) throw Object.assign(new Error(`could not load ratings (${r.status})`), { status: r.status });
    const body = (await r.json()) as { ratings: Rating[]; looks?: Array<Omit<Rating, 'click'>>; total_clicks?: number; total_words?: number };
    this.totalClicks = typeof body.total_clicks === 'number' ? body.total_clicks : null;
    this.totalWords = typeof body.total_words === 'number' ? body.total_words : null;
    const mine = [...this.dirty].map(([key, fields]) => ({ key, fields, r: this.get(...parseKey(key)) }));
    this.byWord.clear();
    this.looks.clear();
    for (const x of body.ratings) if (x.click >= 0 && x.click < this.clicksOf(x.word)) this.put(x);
    for (const x of body.looks ?? []) this.put({ ...x, click: LOOK });
    for (const { key, fields, r } of mine) {
      const [word, click] = parseKey(key);
      const was = this.get(word, click);
      this.put({
        ...was,
        word,
        click,
        score: fields.has('score') ? (r?.score ?? null) : (was?.score ?? null),
        comment: fields.has('comment') ? (r?.comment ?? '') : (was?.comment ?? ''),
      });
    }
    this.loaded = true;
    this.onChange();
    for (const { key } of mine) if (!this.timers.has(key)) this.send(key);
  }

  /** A motion vote (click 0, 1, ...) or the look vote (LOOK). */
  get(word: string, click: number): Rating | undefined {
    return click === LOOK ? this.looks.get(word) : this.byWord.get(word)?.get(click);
  }

  /** A word's look vote. */
  look(word: string): Rating | undefined {
    return this.looks.get(word);
  }

  /** Every motion vote of a word, by click. */
  of(word: string): ReadonlyMap<number, Rating> | undefined {
    return this.byWord.get(word);
  }

  /** Every motion vote. */
  all(): Rating[] {
    return [...this.byWord.values()].flatMap((m) => [...m.values()]);
  }

  /** Every look vote. */
  allLooks(): Rating[] {
    return [...this.looks.values()];
  }

  /** The motion votes (and in how many words), and the look votes apart. */
  counts(): Tally & { words: number; looks: Tally } {
    const c = { ...tally(), words: 0, looks: tally() };
    for (const m of this.byWord.values()) {
      let any = false;
      for (const r of m.values()) any = count(c, r) || any;
      if (any) c.words++;
    }
    for (const r of this.looks.values()) count(c.looks, r);
    return c;
  }

  setScore(word: string, click: number, score: Score | null): void {
    const r = this.get(word, click);
    if ((r?.score ?? null) === score) return;
    this.put({ ...r, word, click, score, comment: r?.comment ?? '' });
    const key = keyOf(word, click);
    this.mark(key, 'score');
    this.onChange();
    this.send(key);
  }

  /** Typing in the comment box: saved once typing pauses (or at `flush`). */
  setComment(word: string, click: number, comment: string): void {
    const r = this.get(word, click);
    if ((r?.comment ?? '') === comment) return;
    this.put({ ...r, word, click, score: r?.score ?? null, comment });
    const key = keyOf(word, click);
    this.mark(key, 'comment');
    this.onChange();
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

  /**
   * Send whatever is waiting now (leaving a word, Enter in the comment box). `leaving`: the page is going, so
   * everything not known to be saved (waiting, failed, changed again, or on its way in a request the page may cut
   * off) goes now, in requests that outlive the page.
   */
  flush(leaving = false): void {
    const keys = new Set(this.timers.keys());
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    if (leaving) for (const k of [...this.again, ...this.failed, ...this.inflight.keys()]) keys.add(k);
    for (const k of keys) this.send(k, leaving);
  }

  /** Changes not known to be saved yet (for a warning before the page closes). */
  get pending(): boolean {
    return this.dirty.size > 0 || this.inflight.size > 0;
  }

  private put(r: Rating): void {
    if (r.click === LOOK) {
      if (r.score === null && !r.comment) this.looks.delete(r.word);
      else this.looks.set(r.word, { word: r.word, click: LOOK, score: r.score, comment: r.comment, updated_at: r.updated_at, look_hash: r.look_hash });
      return;
    }
    let m = this.byWord.get(r.word);
    if (r.score === null && !r.comment) {
      m?.delete(r.click);
      if (m && !m.size) this.byWord.delete(r.word);
      return;
    }
    if (!m) this.byWord.set(r.word, (m = new Map()));
    m.set(r.click, { word: r.word, click: r.click, score: r.score, comment: r.comment, updated_at: r.updated_at, act_hash: r.act_hash });
  }

  private mark(key: string, ...fields: Field[]): void {
    let s = this.dirty.get(key);
    if (!s) this.dirty.set(key, (s = new Set()));
    for (const f of fields) s.add(f);
  }

  private send(key: string, keepalive = false): void {
    if (!this.loaded) {
      // never write over ratings this page has not seen: load them first (which then sends what is waiting)
      if (!keepalive) this.load().catch((e: Error) => this.onSave({ state: 'error', msg: `Not saved: ${e.message}. Ratings will not be saved.` }));
      return;
    }
    const going = this.inflight.get(key) ?? [];
    if (going.length && !keepalive) {
      this.again.add(key);
      return;
    }
    const fields = new Set(this.dirty.get(key));
    if (keepalive) for (const s of going) for (const f of s) fields.add(f);
    if (!fields.size) return;
    this.dirty.delete(key);
    this.again.delete(key);
    this.failed.delete(key);
    const [word, click] = parseKey(key);
    const r = this.get(word, click);
    const look = click === LOOK;
    const body: { word: string; click?: number; score?: Score | null; comment?: string } = look ? { word } : { word, click };
    if (fields.has('score')) body.score = r?.score ?? null;
    if (fields.has('comment')) body.comment = r?.comment ?? '';
    this.inflight.set(key, [...going, fields]);
    this.onSave({ state: 'saving' });
    let ok = false;
    fetch(look ? `${API}/look` : API, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), keepalive })
      .then(async (res) => {
        if (!res.ok) {
          const msg = ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `${res.status}`;
          // a refusal (bad input, no passcode) will not get better by asking again; a server error might
          throw Object.assign(new Error(res.status === 401 ? 'the passcode is needed again: reload the page' : msg), { retry: res.status >= 500 });
        }
        ok = true;
        const got = (await res.json()) as { rating?: Rating | null; look?: Rating | null };
        const saved = (look ? got.look : got.rating) ?? null;
        // keep what the server stamped, unless the entry changed again meanwhile
        const now = this.get(word, click);
        if (saved && now && now.score === saved.score && now.comment.trim() === saved.comment) {
          now.updated_at = saved.updated_at;
          if (look) now.look_hash = saved.look_hash;
          else now.act_hash = saved.act_hash;
        }
      })
      .catch((e: Error & { retry?: boolean }) => {
        this.onSave({ state: 'error', msg: `Not saved: ${e.message}` });
        if (e.retry === false) return;
        // a flaky connection: these fields go again in a while (as they are by then)
        this.mark(key, ...fields);
        this.failed.add(key);
        if (!this.retry)
          this.retry = setTimeout(() => {
            this.retry = null;
            for (const k of [...this.failed]) this.send(k);
          }, 4000);
      })
      .finally(() => {
        const left = (this.inflight.get(key) ?? []).filter((s) => s !== fields);
        if (left.length) this.inflight.set(key, left);
        else this.inflight.delete(key);
        if (!left.length && this.again.delete(key)) this.send(key);
        else if (ok && !this.inflight.size && !this.failed.size && !this.dirty.size) this.onSave({ state: 'saved' });
      });
  }
}

function tally(): Tally {
  return { scored: 0, up: 0, mid: 0, down: 0, commented: 0 };
}

/** Count one vote in; whether it has a score. */
function count(t: Tally, r: Rating): boolean {
  if (r.comment) t.commented++;
  if (r.score === null) return false;
  t.scored++;
  if (r.score > 0) t.up++;
  else if (r.score < 0) t.down++;
  else t.mid++;
  return true;
}

function keyOf(word: string, click: number): string {
  return `${word}\n${click}`;
}

function parseKey(key: string): [string, number] {
  const i = key.lastIndexOf('\n');
  return [key.slice(0, i), Number(key.slice(i + 1))];
}
