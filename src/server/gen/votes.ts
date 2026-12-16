/**
 * Votes, retirement, regeneration and A/B (design §4.5). Two kinds of voter: `owner` (a request with the owner
 * cookie, auth.ts) and `dev:<id>` (anyone else, by the random device id the client keeps). One vote per voter per
 * program or model: up = 1, meh = 0.5, down = 0.
 *
 * Programs:
 *  - the owner's vote is a veto: down retires the program at once and queues a regeneration; up pins it (and puts a
 *    retired one back), so crowd votes never retire it; meh unpins it.
 *  - crowd votes retire and regenerate an unpinned program once it has at least 3 and the 95% Wilson upper bound
 *    of their mean is below 0.6 (three downs give 0.56, one up in eight 0.47).
 *  - a regeneration is a rung-4 job for the same key (Ladder.regenerate); the new program enters as a challenger
 *    (traffic 0.5, `parent` the old hash). When a key holds several live programs and each has at least 5 crowd
 *    votes, the highest Wilson lower bound wins (traffic 1) and the others retire, unless pinned.
 *  - a builtin (library) program is never deleted from source: retiring it marks its row (kept across restarts while
 *    its source is unchanged), rung 0 skips it, and the ladder serves the regenerated challenger instead.
 *
 * Models (generated, `gen_models`), voted on under their hash: the same crowd rule and owner veto (down retires the
 * row and queues a fresh model job for the word); an owner up makes a trial live and pins it, and crowd votes
 * whose Wilson lower bound reaches 0.5 make a trial live (§4.6). Retired models are not sent to clients.
 */
import { CONTRACT } from '../../shared/program/schema';
import type { Db, VoteTarget } from '../db';
import type { Ladder } from './ladder';
import type { ModelService } from './models';

export type VoteWord = 'up' | 'meh' | 'down';
export const VOTE_VALUE: Record<VoteWord, number> = { up: 1, meh: 0.5, down: 0 };

/** Crowd rules (§4.5): at least this many votes before the crowd can retire anything. */
export const CROWD_MIN = 3;
/** Retired when the Wilson upper bound of the crowd's mean drops below this. */
export const RETIRE_BELOW = 0.6;
/** An A/B is decided once every live program on the key has this many crowd votes. */
export const AB_MIN = 5;
/** A trial model goes live when the crowd's Wilson lower bound reaches this (§4.6: four ups and no downs, 0.51). */
export const PROMOTE_AT = 0.5;

/**
 * The 95% Wilson score interval (z = 1.96) of a mean of n votes in [0, 1], fractional votes included (a meh is 0.5):
 * the standard interval with p the mean. No votes give [0, 1].
 */
export function wilson(mean: number, n: number, z = 1.96): { lo: number; hi: number } {
  if (n <= 0) return { lo: 0, hi: 1 };
  const z2 = z * z;
  const centre = mean + z2 / (2 * n);
  const spread = z * Math.sqrt((mean * (1 - mean)) / n + z2 / (4 * n * n));
  const d = 1 + z2 / n;
  return { lo: Math.max(0, (centre - spread) / d), hi: Math.min(1, (centre + spread) / d) };
}

export interface Tally {
  /** Crowd votes only (the owner's is a veto, shown as pinned or retired). */
  n: number;
  up: number;
  meh: number;
  down: number;
  /** The 95% Wilson interval of their mean. */
  lo: number;
  hi: number;
}

export function tallyOf(votes: ReadonlyArray<{ voter: string; vote: number }>): Tally {
  const crowd = votes.filter((v) => v.voter.startsWith('dev:'));
  const up = crowd.filter((v) => v.vote >= 0.75).length;
  const down = crowd.filter((v) => v.vote <= 0.25).length;
  const n = crowd.length;
  const mean = n ? crowd.reduce((s, v) => s + v.vote, 0) / n : 0;
  const { lo, hi } = wilson(mean, n);
  return { n, up, meh: n - up - down, down, lo: round(lo), hi: round(hi) };
}

const round = (x: number) => Math.round(x * 1e4) / 1e4;
const wordOf = (v: number | undefined): VoteWord | null => (v === undefined ? null : v >= 0.75 ? 'up' : v <= 0.25 ? 'down' : 'meh');

export interface VoteState {
  tally: Tally;
  mine: VoteWord | null;
  pinned: boolean;
  retired: boolean;
  /** A regeneration job of it is running. */
  regenerating: boolean;
}

export class VoteService {
  constructor(
    private readonly db: Db,
    private readonly ladder: Ladder,
    private readonly models: ModelService,
    private readonly log: (msg: string) => void = () => undefined,
  ) {}

  /** Whether a program or model by this hash exists. */
  exists(target: VoteTarget, hash: string): boolean {
    return target === 'program' ? !!this.db.programInfo(hash) : !!this.db.genModel(hash);
  }

  /** What a voter sees of a program or model. */
  state(target: VoteTarget, hash: string, voter: string | null): VoteState | null {
    const votes = this.db.votesOn(target, hash);
    const mine = voter ? wordOf(votes.find((v) => v.voter === voter)?.vote) : null;
    if (target === 'program') {
      const p = this.db.programInfo(hash);
      if (!p) return null;
      return { tally: tallyOf(votes), mine, pinned: p.pinned, retired: p.retired, regenerating: !!this.ladder.regenerating(hash) };
    }
    const m = this.db.genModel(hash);
    if (!m) return null;
    const pinned = votes.some((v) => v.voter === 'owner' && v.vote >= 0.75);
    return { tally: tallyOf(votes), mine, pinned, retired: m.status === 'retired', regenerating: !!this.models.regenerating(hash) };
  }

  /** Record a vote and apply the rules; returns the new state (null for an unknown hash). */
  vote(voter: string, target: VoteTarget, hash: string, v: VoteWord): VoteState | null {
    if (!this.exists(target, hash)) return null;
    this.db.putVote({ voter, target, hash, vote: VOTE_VALUE[v] });
    if (target === 'program') this.afterProgramVote(voter, hash, v);
    else this.afterModelVote(voter, hash, v);
    return this.state(target, hash, voter);
  }

  /** Retire and queue a regeneration (the owner's regenerate action, an owner down, a crowd retirement). */
  regenerate(target: VoteTarget, hash: string): { job: string } | { error: string } {
    if (target === 'model') {
      const r = this.models.regenerate(hash);
      if ('error' in r) return r;
      this.log(`[votes] model ${hash} retired, regenerating (${r.jobId})`);
      return { job: r.jobId };
    }
    if (!this.db.programInfo(hash)) return { error: `no program ${hash}` };
    this.db.setProgramFlags(hash, { retired: true, pinned: false });
    this.ladder.invalidate();
    const r = this.ladder.regenerate(hash);
    if ('error' in r) {
      this.log(`[votes] program ${hash} retired, not regenerated: ${r.error}`);
      return r;
    }
    this.log(`[votes] program ${hash} retired, regenerating (${r.jobId})`);
    return { job: r.jobId };
  }

  private afterProgramVote(voter: string, hash: string, v: VoteWord): void {
    const p = this.db.programInfo(hash)!;
    if (voter === 'owner') {
      if (v === 'down') this.regenerate('program', hash);
      else if (v === 'up') {
        this.db.setProgramFlags(hash, { pinned: true, retired: false });
        this.ladder.invalidate();
      } else this.db.setProgramFlags(hash, { pinned: false });
      return;
    }
    if (p.retired) return;
    const t = tallyOf(this.db.votesOn('program', hash));
    if (!p.pinned && t.n >= CROWD_MIN && t.hi < RETIRE_BELOW) {
      this.regenerate('program', hash);
      return;
    }
    for (const { key } of this.db.keysOf(hash)) this.decideAb(key);
  }

  /** The A/B on a key (§4.5): once every live program there has enough crowd votes, the best lower bound wins. */
  private decideAb(key: string): void {
    const live = this.db.liveOnKey(key, CONTRACT);
    if (live.length < 2) return;
    const scored = live.map((l) => ({ ...l, t: tallyOf(this.db.votesOn('program', l.hash)) }));
    if (scored.some((s) => s.t.n < AB_MIN)) return;
    const best = [...scored].sort((a, b) => b.t.lo - a.t.lo || b.traffic - a.traffic || a.created_at - b.created_at)[0];
    this.db.putProgramKeyTraffic(key, best.hash, 1, best.rank);
    for (const s of scored) if (s !== best && !s.pinned) this.db.setProgramFlags(s.hash, { retired: true });
    this.ladder.invalidate();
    this.log(`[votes] A/B on ${key}: ${best.hash} wins (lower bound ${best.t.lo})`);
  }

  private afterModelVote(voter: string, hash: string, v: VoteWord): void {
    const m = this.db.genModel(hash)!;
    if (voter === 'owner') {
      if (v === 'down') this.regenerate('model', hash);
      else if (v === 'up' && m.status !== 'live') this.models.setStatus(hash, 'live');
      return;
    }
    if (m.status === 'retired') return;
    const votes = this.db.votesOn('model', hash);
    const pinned = votes.some((x) => x.voter === 'owner' && x.vote >= 0.75);
    const t = tallyOf(votes);
    if (!pinned && t.n >= CROWD_MIN && t.hi < RETIRE_BELOW) this.regenerate('model', hash);
    else if (m.status === 'trial' && t.lo >= PROMOTE_AT) this.models.setStatus(hash, 'live');
  }
}
