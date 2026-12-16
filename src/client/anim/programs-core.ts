/**
 * The viewer's programs and models modes without the DOM (design §2.6, §4.5, §8.4 1f): the queue of things to rate
 * (every offer on the set, as `GET /api/offers/:word?actor=` serves them), what can be rated, the filters, the
 * progress line, who plays which role on the stage, and where the two things stand. Kept apart from programs.ts
 * so it can be tested on its own.
 */

export type ActorWord = 'man' | 'dog';
/** The standard actors, one per kind of body the offers are asked for. */
export const ACTORS: readonly ActorWord[] = ['man', 'dog'];
/** One rating takes about this long (play, one key, next): the owner's hours (§12). */
export const SECONDS_PER_RATING = 5;

/** One offer as the offers API serves it. */
export interface ApiOffer {
  verb: string;
  cls: 'act' | 'interact' | 'evil';
  roles: Record<string, string>;
  hash: string | null;
  body: object | null;
  rung: number;
  validated: boolean;
  problems?: string[];
}

/** The votes a hash has (the votes API). */
export interface VoteInfo {
  tally: { n: number; up: number; meh: number; down: number; lo: number; hi: number };
  mine: 'up' | 'meh' | 'down' | null;
  pinned: boolean;
  retired: boolean;
}

/** One thing to look at and rate: an offer of a set word, as made to one standard actor. */
export interface Item {
  /** `word|actor|verb|n` (n tells apart offers of one verb with different roles). */
  key: string;
  word: string;
  actor: ActorWord;
  offer: ApiOffer;
}

/** A program can be rated when it has a hash and a body and passed validation. */
export function rateable(it: Item): boolean {
  return !!it.offer.hash && !!it.offer.body && it.offer.validated;
}

/** Why an item cannot be rated (or null when it can). */
export function blocked(it: Item): string | null {
  if (!it.offer.hash || !it.offer.body) return 'no program yet';
  if (!it.offer.validated) return `not validated${it.offer.problems?.length ? `: ${it.offer.problems.slice(0, 2).join('; ')}` : ''}`;
  return null;
}

/** The items of one word's offers to one actor, in the order served, keys stable. */
export function itemsOf(word: string, actor: ActorWord, offers: readonly ApiOffer[]): Item[] {
  const seen = new Map<string, number>();
  return offers.map((offer) => {
    const k = `${word}|${actor}|${offer.verb}`;
    const n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    return { key: `${k}|${n}`, word, actor, offer };
  });
}

export type ProgramFilter = 'unrated' | 'failing' | 'all';

/**
 * Whether the filter wants an item: `unrated` the rateable ones with no vote of mine (on their hash), `failing`
 * those that cannot be rated (no program, or not validated), `all` everything; with `word`, that word's only.
 */
export function wanted(it: Item, f: ProgramFilter, votes: ReadonlyMap<string, VoteInfo>, word?: string | null): boolean {
  if (word && it.word !== word) return false;
  if (f === 'failing') return !rateable(it);
  if (f === 'unrated') return rateable(it) && !votes.get(it.offer.hash!)?.mine && !votes.get(it.offer.hash!)?.retired;
  return true;
}

/**
 * The next index from `from` in `dir` that the filter wants, wrapping round; null when there is no other. From
 * outside the list (-1), the first (or last) wanted one.
 */
export function nextIndex(items: readonly Item[], from: number, dir: 1 | -1, want: (it: Item) => boolean): number | null {
  const n = items.length;
  if (from < 0 || from >= n) {
    for (let k = 0; k < n; k++) {
      const i = dir > 0 ? k : n - 1 - k;
      if (want(items[i])) return i;
    }
    return null;
  }
  for (let k = 1; k < n; k++) {
    const i = (((from + dir * k) % n) + n) % n;
    if (want(items[i])) return i;
  }
  return null;
}

/** The progress line's numbers: distinct rateable programs, how many have my vote, and the minutes left. */
export function progress(items: readonly Item[], votes: ReadonlyMap<string, VoteInfo>): { total: number; rated: number; blocked: number; offers: number; minutesLeft: number } {
  const hashes = new Set<string>();
  let blockedN = 0;
  for (const it of items) {
    if (rateable(it)) hashes.add(it.offer.hash!);
    else blockedN++;
  }
  let rated = 0;
  for (const h of hashes) if (votes.get(h)?.mine) rated++;
  return { total: hashes.size, rated, blocked: blockedN, offers: items.length, minutesLeft: Math.ceil(((hashes.size - rated) * SECONDS_PER_RATING) / 60) };
}

/** Which of the two staged things plays a role, or another word to stand beside them. */
export type Cast = 'actor' | 'thing' | { word: string };

/**
 * Who plays each role of an offer on the stage: the role's value names the actor (`actor`, `player`, the actor's
 * word), the thing (`thing`, `target`, the offered word), or another word (spawned beside them). When a value is
 * both words (a man offered a handshake with a man), `self` is the actor and every other role the thing.
 */
export function castOf(roles: Record<string, string>, word: string, actor: string): Record<string, Cast> {
  const out: Record<string, Cast> = {};
  for (const [role, v] of Object.entries(roles)) {
    const isActor = v === 'actor' || v === 'player' || v === actor;
    const isThing = v === 'thing' || v === 'target' || v === word;
    if (isActor && isThing) out[role] = role === 'self' ? 'actor' : 'thing';
    else if (isActor) out[role] = 'actor';
    else if (isThing) out[role] = 'thing';
    else out[role] = { word: v };
  }
  return out;
}

/**
 * Where the two stand (as the pairing harness has them, gen/pairing.ts): the actor at the origin facing +z, the
 * thing in front of it facing back, apart by their ground radii and a little more.
 */
export function stagePositions(actorRadius: number, thingRadius: number): { actor: [number, number, number]; thing: [number, number, number]; thingYaw: number } {
  return { actor: [0, 0, 0], thing: [0, 0, actorRadius + thingRadius + 0.6], thingYaw: 180 };
}

/** A tally as a short line: `👍 3 😐 1 👎 0 (lo 0.42)`. */
export function tallyText(v: VoteInfo | undefined): string {
  if (!v || !v.tally.n) return 'No votes yet';
  const t = v.tally;
  return `👍 ${t.up}  😐 ${t.meh}  👎 ${t.down}  (${t.n} vote${t.n === 1 ? '' : 's'}, ${t.lo.toFixed(2)}–${t.hi.toFixed(2)})${v.pinned ? ' 📌' : ''}${v.retired ? ' retired' : ''}`;
}
