/**
 * Universal rule 22: moving toward someone tracks where they are now, not where they were. Every approach toward a
 * thing that can move re-aims as it moves: someone coming over to the player for a two-person act or a hand-over
 * (subscript.ts ComeBeforeTask), someone walking up to another body (ApproachTask), and every move to a place by
 * someone or something that can move (tasks.ts MoveTask: called over, chasing, fleeing). When both approach each
 * other they meet in between, neither walking past the other, and the act goes on. All of it as before otherwise
 * (rules 3 and 4: round furniture, comfortably in front, close enough is close enough), and it replays the same.
 */
import { describe, expect, it } from 'vitest';
import type { Engine } from '../../src/shared/engine/index';
import type { Vec3 } from '../../src/shared/types';
import type { Step2 } from '../../src/shared/program/schema';
import { CommandLog, replay } from '../../src/shared/engine/log';
import { digest } from '../../src/shared/engine/digest';
import { PLAYER_BODY } from '../../src/shared/engine/body';
import { COMES_OVER } from '../../src/shared/engine/approach';
import { armReach } from '../../src/shared/engine/subscript';
import { anchorByName } from '../../src/shared/figure/anchors';
import { anchorWorld } from '../../src/shared/figure/pose';
import { figureOfEntity } from '../../src/shared/engine/transform';
import { STEP_S } from '../../src/shared/engine/index';
import { run, thing, warnings, world } from './program-helpers';

const START: Vec3 = [0, 0, 6];
const flat = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[2] - b[2]);

/** The player at START looking down -z; the things given. */
function room(...things: Parameters<typeof world>): Engine {
  const e = world(...things);
  e.world.player.pos = [...START];
  e.world.player.yaw = 0;
  e.world.player.pitch = -0.1;
  return e;
}

function play(e: Engine, steps: Step2[], text: string, actor = 'player'): void {
  const s = e.open(undefined, text, { actor, verb: 'command' });
  for (const st of steps) e.append(s, st);
  e.seal(s);
}

/** Step until nothing plays (at most `limit` s), moving the player by `walk(t)` metres a second while it says to
 *  (stepping, still looking where they looked); returns where the player ended. */
function walkWhile(e: Engine, walk: (t: number) => Vec3 | null, limit = 20, also?: (t: number) => void): Vec3 {
  let t = 0;
  while ((e.busy || t < 0.1) && t < limit) {
    const v = walk(t);
    if (v) {
      const p = e.world.player.pos;
      e.world.player.pos = [p[0] + v[0] * STEP_S, p[1], p[2] + v[2] * STEP_S];
    }
    also?.(t);
    e.step();
    t += STEP_S;
  }
  expect(t, 'it finishes').toBeLessThan(limit);
  return [...e.world.player.pos] as Vec3;
}

/** Where someone stands from the player: how far, and how far round from where the player looks (degrees). */
function fromPlayer(e: Engine, id: string): { dist: number; bearing: number } {
  const p = e.world.player.pos;
  const w = e.world.worldPos(e.world.get(id)!);
  const fx = -Math.sin(e.world.player.yaw), fz = -Math.cos(e.world.player.yaw);
  const dx = w[0] - p[0], dz = w[2] - p[2];
  const d = Math.hypot(dx, dz);
  const cos = (dx * fx + dz * fz) / (d || 1);
  return { dist: d, bearing: (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI };
}

/** Where a body's palm is. */
function palm(e: Engine, id: string): Vec3 {
  const x = e.world.get(id)!;
  const f = figureOfEntity(x)!;
  const p = anchorWorld(x, f, anchorByName(f, 'handR')!).at;
  const b = e.world.worldPos(x);
  return [b[0] + p[0], b[1] + p[1], b[2] + p[2]];
}

/** The two-person acts and hand-overs the player does with someone who comes over (approach.ts COMES_OVER) that the
 *  library has, as the player's command. */
const ACTS: Array<{ verb: string; steps: (w: string) => Step2[]; holds?: string }> = [
  { verb: 'handshake', steps: (w) => [{ op: 'call', verb: 'handshake', roles: { self: 'player', other: w } }] },
  { verb: 'hug', steps: (w) => [{ op: 'call', verb: 'hug', roles: { self: 'player', other: w } }] },
  { verb: 'give', holds: 'tennis ball', steps: (w) => [{ op: 'call', verb: 'give', roles: { self: 'player', item: 'it', target: w } }] },
];

describe('universal rule 22: someone coming over to the player goes to where the player is now', () => {
  it('covers every two-person act and hand-over the library has', () => {
    expect(ACTS.map((a) => a.verb).every((v) => COMES_OVER.has(v))).toBe(true);
  });

  for (const a of ACTS) {
    it(`${a.verb}: the player steps aside while she comes; she ends in front of where they are now, and it is done`, () => {
      const e = room(thing('w', 'woman', [0, 0, 2.5]), ...(a.holds ? [thing('it', a.holds, [0.4, 0, 5.6])] : []));
      if (a.holds) {
        expect(e.hold('it')).toBe(true);
        run(e, 0.2);
      }
      const W = warnings(e);
      play(e, a.steps('w'), `i ${a.verb} the woman`);
      // a second and a half sideways (to the player's right), still looking down -z
      const end = walkWhile(e, (t) => (t < 1.5 ? [1.2, 0, 0] : null));
      expect(flat(end, START)).toBeGreaterThan(1.7);
      const f = fromPlayer(e, 'w');
      // in front of where the player is now, comfortably, never where they were
      expect(f.bearing, `${a.verb} bearing`).toBeLessThan(40);
      expect(f.dist).toBeGreaterThan(0.5);
      expect(f.dist).toBeLessThan(1.3);
      expect(flat(e.world.worldPos(e.world.get('w')!), START)).toBeGreaterThan(1);
      if (a.holds) expect(e.world.player.held).toBeUndefined();
      expect(W.codes().filter((c) => c !== 'EMPTY')).toEqual([]);
    });
  }

  it('both come toward each other: they meet in between, she never walks past, and the hands meet', () => {
    const e = room(thing('w', 'woman', [0, 0, 0.5]));
    const W = warnings(e);
    play(e, ACTS[0].steps('w'), 'i shake hands with the woman');
    let far = -Infinity;
    let palms = Infinity;
    const end = walkWhile(
      e,
      (t) => (t < 1.5 ? [0, 0, -1.2] : null),
      20,
      () => {
        const z = e.world.worldPos(e.world.get('w')!)[2];
        far = Math.max(far, z);
        if (e.world.has(PLAYER_BODY)) palms = Math.min(palms, Math.hypot(...[0, 1, 2].map((k) => palm(e, 'w')[k] - palm(e, PLAYER_BODY)[k])));
      },
    );
    const w = e.world.worldPos(e.world.get('w')!);
    // the player walked 1.8 m of the 5.5; she came the rest of the way less the gap, and stopped there
    expect(end[2]).toBeCloseTo(START[2] - 1.8, 1);
    expect(w[2]).toBeGreaterThan(0.5 + 0.5);
    expect(w[2]).toBeLessThan(end[2]);
    expect(far - w[2], 'she never went past where she stopped').toBeLessThan(0.05);
    const R = (armReach(e, e.world.get('w')!) + 0.45) / 2;
    expect(end[2] - w[2]).toBeGreaterThan(0.8 * 2 * R);
    expect(end[2] - w[2]).toBeLessThan(1.4 * 2 * R);
    expect(palms).toBeLessThan(0.1);
    expect(W.codes().filter((c) => c !== 'EMPTY')).toEqual([]);
  });

  it('replays the same: the player\u2019s walk is logged, and she goes the same way', () => {
    const live = room(thing('w', 'woman', [0, 0, 2.5]));
    const w0 = live.snapshot();
    live.startLog(new CommandLog());
    play(live, ACTS[0].steps('w'), 'i shake hands with the woman');
    walkWhile(live, (t) => (t < 1.5 ? [1.2, 0, 0] : null));
    run(live, 1);
    const want = digest(live.world);
    expect(digest(replay(w0, live.log!, { idle: false }).world)).toBe(want);
  });
});

describe('universal rule 22: every other approach toward something that moves', () => {
  it('called over: the dog comes to where the player is now', () => {
    const e = room(thing('d', 'dog', [0, 0, 1]));
    play(e, [{ op: 'move', id: 'd', to: { rel: 'near', of: 'player', dist: 'close' }, style: 'walk' }], 'dog comes here');
    const end = walkWhile(e, (t) => (t < 1.5 ? [-1.5, 0, 0] : null));
    const d = e.world.worldPos(e.world.get('d')!);
    // as near the player as a call brings it (DIST_M close and its own size), where they are now
    expect(flat(d, end)).toBeLessThan(2);
    expect(flat(d, end)).toBeLessThan(flat(d, START) - 1);
  });

  it('fleeing: one running away from the player keeps away from where the player is now', () => {
    const e = room(thing('d', 'dog', [0, 0, 4.5]));
    play(e, [{ op: 'move', id: 'd', to: { rel: 'away', of: 'player', dist: 'near' }, speed: 'run' }], 'the dog runs away');
    const end = walkWhile(e, (t) => (t < 1 ? [0, 0, -2] : null));
    const d = e.world.worldPos(e.world.get('d')!);
    expect(flat(d, end)).toBeGreaterThan(2.5);
  });

  it('a chase: one going up to someone who walks off ends beside where they are now', () => {
    const e = room(thing('m', 'man', [-3, 0, 0]), thing('w', 'woman', [3, 0, 0]));
    play(e, [{ op: 'move', id: 'm', to: { rel: 'near', of: 'w', dist: 'close' }, style: 'walk' }], 'the man goes to the woman', 'm');
    walkWhile(e, () => null, 20, (t) => {
      // she walks off along z for two seconds (pushed by something else: no command of hers)
      if (t < 2) e.world.get('w')!.pos[2] += 1.2 * STEP_S;
    });
    const m = e.world.worldPos(e.world.get('m')!), w = e.world.worldPos(e.world.get('w')!);
    expect(w[2]).toBeGreaterThan(2.3);
    expect(flat(m, w)).toBeLessThan(1.5);
  });

  it('a handshake between two people: she steps away while he comes, he ends in front of her new place, hands meet', () => {
    const e = world(thing('m', 'man', [-2.5, 0, 0]), thing('w', 'woman', [1, 0, 0.5]));
    e.world.get('w')!.yaw = -90;
    const W = warnings(e);
    play(e, [{ op: 'call', verb: 'handshake', roles: { self: 'm', other: 'w' } }], 'the man shakes hands with the woman', 'm');
    let palms = Infinity;
    walkWhile(e, () => null, 20, (t) => {
      if (t < 1.2) e.world.get('w')!.pos[2] += 1.2 * STEP_S;
      palms = Math.min(palms, Math.hypot(...[0, 1, 2].map((k) => palm(e, 'w')[k] - palm(e, 'm')[k])));
    });
    const m = e.world.worldPos(e.world.get('m')!), w = e.world.worldPos(e.world.get('w')!);
    expect(w[2]).toBeGreaterThan(1.8);
    const R = (armReach(e, e.world.get('m')!) + armReach(e, e.world.get('w')!)) / 2;
    expect(flat(m, w)).toBeGreaterThan(1.3 * R);
    expect(flat(m, w)).toBeLessThan(1.9 * R);
    // in front of her (she faces -x)
    expect(m[0]).toBeLessThan(w[0]);
    expect(Math.abs(m[2] - w[2])).toBeLessThan(0.6);
    expect(palms).toBeLessThan(0.1);
    expect(W.codes().filter((c) => c !== 'EMPTY')).toEqual([]);
  });
});
