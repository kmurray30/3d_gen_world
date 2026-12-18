/**
 * Two-person acts with the player (design: "As built (two-person acts with the player)"): someone shaking hands
 * with, hugging or taking a thing from the player's rooted body comes to a comfortable spot in front of them, in
 * their view, and stops there; the player never moves or turns; the hands reach as far as they go and the act goes
 * on (close enough is close enough); a hand reaching across the body bends round the chest, never through it; and
 * the same handshake between two people still comes off.
 */
import { describe, expect, it } from 'vitest';
import type { Engine } from '../../src/shared/engine/index';
import type { Vec3 } from '../../src/shared/types';
import { CommandLog, replay } from '../../src/shared/engine/log';
import { digest } from '../../src/shared/engine/digest';
import { PLAYER_BODY, partBoxes } from '../../src/shared/engine/body';
import { planActions, runAction } from '../../src/shared/engine/player-actions';
import { armThroughTorso, planReach, runReach } from '../../src/shared/engine/ik';
import { armReach } from '../../src/shared/engine/subscript';
import { anchorByName } from '../../src/shared/figure/anchors';
import { anchorWorld, restFacing } from '../../src/shared/figure/pose';
import { kindOf } from '../../src/shared/figure/kinds';
import { figureOfEntity } from '../../src/shared/engine/transform';
import { fig, run, settle, thing, warnings, world } from './program-helpers';

const START: Vec3 = [0, 0, 6];
const ARM_KINDS = new Set(['upper_arm', 'forearm', 'hand']);

/** The player at START looking down -z, a woman at `at` facing `yaw` degrees. */
function room(at: Vec3, yaw = 0): Engine {
  const e = world(thing('w', 'woman', at));
  e.world.get('w')!.yaw = yaw;
  e.world.player.pos = [...START];
  e.world.player.yaw = 0;
  e.world.player.pitch = -0.1;
  return e;
}

/** Where a body's palm is in the world. */
function palm(e: Engine, id: string, side: 'L' | 'R' = 'R'): Vec3 {
  const x = e.world.get(id)!;
  const f = figureOfEntity(x)!;
  const p = anchorWorld(x, f, anchorByName(f, `hand${side}`)!).at;
  const b = e.world.worldPos(x);
  return [b[0] + p[0], b[1] + p[1], b[2] + p[2]];
}

/** The first-person eye: over the body's feet at its eye height (app's camera rig). */
function eye(e: Engine): Vec3 {
  const b = e.world.get(PLAYER_BODY)!;
  const p = e.world.worldPos(b);
  return [p[0], p[1] + 0.92 * b.heightM * b.scale, p[2]];
}

/** How near a box comes to a point. */
const boxDist = (b: [Vec3, Vec3], p: Vec3) => Math.hypot(...[0, 1, 2].map((k) => Math.max(b[0][k] - p[k], 0, p[k] - b[1][k])));

/** The nearest the woman's body (all but her arms, which reach out to the player) comes to the eye. */
function bodyToEye(e: Engine, id: string): number {
  const x = e.world.get(id)!;
  const f = figureOfEntity(x)!;
  const names = f.parts.filter((p) => p.scale !== 0).map((p) => p.name);
  const boxes = partBoxes(x, e.world.worldPos(x));
  const at = eye(e);
  let low = Infinity;
  boxes.forEach((b, i) => {
    if (!ARM_KINDS.has(kindOf(f, names[i]!) ?? '')) low = Math.min(low, boxDist(b, at));
  });
  return low;
}

interface Watch {
  nearest: number;
  palms: number;
  end: Vec3;
  bearing: number;
  dist: number;
}

/** Run a command of the player's on the woman, watching every step: the player's place and view never change. */
function watch(e: Engine, seconds: number): Watch {
  let nearest = Infinity;
  let palms = Infinity;
  for (let t = 0; t < seconds; t += 1 / 30) {
    run(e, 1 / 30);
    expect(e.world.player.pos).toEqual(START);
    expect(e.world.player.yaw).toBe(0);
    expect(e.world.player.pitch).toBe(-0.1);
    if (!e.world.has(PLAYER_BODY)) continue;
    // the body never turns away from where the player looks
    const b = e.world.get(PLAYER_BODY)!;
    expect(Math.abs(((restFacing(b, figureOfEntity(b)!) % 360) + 360) % 360 - 180)).toBeLessThan(1e-6);
    nearest = Math.min(nearest, bodyToEye(e, 'w'));
    palms = Math.min(palms, Math.hypot(...[0, 1, 2].map((k) => palm(e, 'w')[k] - palm(e, PLAYER_BODY)[k])));
  }
  const w = e.world.worldPos(e.world.get('w')!);
  const dx = w[0] - START[0], dz = w[2] - START[2];
  // the player looks down -z: the woman's bearing off that, degrees
  return { nearest, palms, end: w, bearing: Math.abs(Math.atan2(dx, -dz)) * (180 / Math.PI), dist: Math.hypot(dx, dz) };
}

const reachOf = (e: Engine) => (armReach(e, e.world.get('w')!) + armReach(e, e.world.get(PLAYER_BODY)!)) / 2;

describe('a handshake with the player', () => {
  for (const [name, at, yaw] of [
    ['straight ahead', [0, 0, 3.5], 0],
    ['ahead and to the left, facing across', [-1.4, 0, 3.8], 90],
    ['off to the right, well round to the side', [1.6, 0, 5.2], -70],
  ] as Array<[string, Vec3, number]>) {
    it(`"Shake hands with woman" (${name}): she comes to stand in front, hands meet, the player never moves`, () => {
      const e = room(at, yaw);
      const W = warnings(e);
      const a = planActions(e, 'w').interact;
      expect(a.label).toBe('Shake hands with woman');
      runAction(e, a.run!);
      run(e, 1 / 30);
      const R = reachOf(e);
      const w = watch(e, 4);
      // in front of the player, within their view (never round to their side), at a comfortable handshake gap:
      // 0.8 to 1.4 of the reach of their two arms together (paper people's arms are short: 0.45 m), and no more
      // than a metre
      expect(w.bearing).toBeLessThan(37);
      expect(w.dist / (2 * R)).toBeGreaterThan(0.8);
      expect(w.dist / (2 * R)).toBeLessThan(1.4);
      expect(w.dist).toBeLessThan(1.05);
      // she faces the player
      const wf = restFacing(e.world.get('w')!, fig('woman'));
      const toPlayer = Math.atan2(START[0] - w.end[0], START[2] - w.end[2]) * (180 / Math.PI);
      expect(Math.abs(((((wf - toPlayer) % 360) + 540) % 360) - 180)).toBeLessThan(5);
      // her body (her arms aside) never within 0.6 m of the player's eye
      expect(w.nearest).toBeGreaterThan(0.6);
      // the palms meet (or come within a hand's breadth)
      expect(w.palms).toBeLessThan(0.08);
      settle(e, 6);
      expect(e.body).toBeUndefined();
      expect(W.codes().filter((c) => c !== 'EMPTY')).toEqual([]);
    });
  }

  it('a hug from the player: she comes in front, reaches for them, and her face stays out of their eye', () => {
    const e = room([0.8, 0, 3.4], 0);
    runAction(e, { kind: 'steps', text: 'i hug the woman', steps: [{ op: 'call', verb: 'hug', roles: { self: 'player', other: 'w' } }] });
    run(e, 1 / 30);
    const w = watch(e, 4.5);
    expect(w.bearing).toBeLessThan(37);
    expect(w.nearest).toBeGreaterThan(0.6);
    expect(w.dist).toBeLessThan(1.05);
  });

  it('giving the player\'s piggy bank to the woman: she comes in front and takes it from their hand without walking into them', () => {
    const e = world(thing('w', 'woman', [-1, 0, 3.6]), thing('pb', 'piggy bank', [0.3, 0, 5.6]));
    e.world.player.pos = [...START];
    e.world.player.yaw = 0;
    e.world.player.pitch = -0.1;
    runAction(e, planActions(e, 'pb').hold!.run!);
    run(e, 0.6);
    const a = planActions(e, 'w').hold;
    expect(a.label).toBe('Give piggy bank to woman');
    runAction(e, a.run!);
    run(e, 1 / 30);
    const w = watch(e, 5);
    expect(w.bearing).toBeLessThan(37);
    expect(w.nearest).toBeGreaterThan(0.6);
    settle(e, 6);
    expect(e.world.get('pb')!.parent).toBe('w');
  });
});

describe('reaching across the body', () => {
  it('a right hand to a point left of the chest bends round in front of it; a free left hand takes a far-left point instead', () => {
    const e = world(thing('m', 'man', [0, 0, 0]));
    const f = fig('man');
    // just left of the chest, well within the right arm's reach: the right hand crosses over
    const near: Vec3 = [0.12, 1.1, 0.25];
    const p1 = planReach(e, { actor: 'm', hand: 'R', target: near });
    expect(p1.kind).toBe('direct');
    expect(p1.hand ?? 'R').toBe('R');
    expect(armThroughTorso(f, p1.pose!, 'R')).toBe(false);
    // a reach run and held there: the palm on the point, the arm clear of the chest
    const t = runReach(e, { actor: 'm', hand: 'R', target: near, hold: 0.2 });
    run(e, 0.8);
    expect(t.plan?.kind).toBe('direct');
    const hold = e.world.transient.get('m')!.ik!.pose;
    expect(armThroughTorso(f, hold, 'R')).toBe(false);
    const pr = palm(e, 'm');
    expect(Math.hypot(pr[0] - near[0], pr[1] - near[1], pr[2] - near[2])).toBeLessThan(0.03);
    // right against the chest's far side: kept out in front of it, the arm still clear
    const tight: Vec3 = [0.1, 1.1, 0.05];
    const p2 = planReach(e, { actor: 'm', hand: 'R', target: tight });
    expect(armThroughTorso(f, p2.pose!, 'R')).toBe(false);
    // out past the left shoulder, too far for the right hand: the left one, the body not moving
    const far: Vec3 = [0.55, 1.1, 0.2];
    const p3 = planReach(e, { actor: 'm', hand: 'R', target: far });
    expect(p3.hand).toBe('L');
    expect(p3.spot).toBeUndefined();
    expect(armThroughTorso(f, p3.pose!, 'L')).toBe(false);
  });

  it('a handshake keeps the right hand, crossing over to a partner\'s right hand on the other side', () => {
    const e = world(thing('m', 'man', [0, 0, 0]), thing('w', 'woman', [0, 0, 0.75]));
    e.world.get('w')!.yaw = 180;
    // she holds her right hand out on his left, a little left of his chest: he takes it with his right
    runReach(e, { actor: 'w', hand: 'R', target: [0.07, 1.12, 0.28], hold: 0.1 });
    run(e, 0.6);
    const her = palm(e, 'w');
    expect(her[0]).toBeGreaterThan(0.05);
    const t = runReach(e, { actor: 'm', hand: 'R', target: 'w.handR', lean: true, hold: 0.2 });
    run(e, 0.6);
    expect(t.plan?.hand ?? 'R').toBe('R');
    expect(t.plan?.spot).toBeUndefined();
    expect(armThroughTorso(fig('man'), e.world.transient.get('m')!.ik!.pose, 'R')).toBe(false);
    const his = palm(e, 'm');
    expect(Math.hypot(his[0] - her[0], his[1] - her[1], his[2] - her[2])).toBeLessThan(0.05);
  });
});

describe('a handshake between two people', () => {
  it('the man walks up to the woman, they face each other, and the right hands meet', () => {
    const e = world(thing('m', 'man', [1.5, 0, 0]), thing('w', 'woman', [-1, 0, 2]));
    e.world.get('w')!.yaw = 90;
    const W = warnings(e);
    const s = e.open(undefined, 'the man shakes hands with the woman');
    e.append(s, { op: 'call', verb: 'handshake', roles: { self: 'm', other: 'w' } });
    e.seal(s);
    let palms = Infinity;
    for (let t = 0; t < 8 && e.busy; t += 1 / 30) {
      run(e, 1 / 30);
      palms = Math.min(palms, Math.hypot(...[0, 1, 2].map((k) => palm(e, 'w')[k] - palm(e, 'm')[k])));
    }
    expect(e.busy).toBe(false);
    expect(palms).toBeLessThan(0.08);
    const m = e.world.worldPos(e.world.get('m')!), w = e.world.worldPos(e.world.get('w')!);
    const gap = Math.hypot(m[0] - w[0], m[2] - w[2]);
    const R = (armReach(e, e.world.get('m')!) + armReach(e, e.world.get('w')!)) / 2;
    // the handshake's gap (1.6 of an arm's reach): the hands meet halfway, elbows bent, no contortion
    expect(gap).toBeGreaterThan(1.4 * R);
    expect(gap).toBeLessThan(1.8 * R);
    expect(W.codes().filter((c) => c !== 'EMPTY')).toEqual([]);
  });
});

describe('replays', () => {
  it('a handshake and a hug with the player replay to the same digest', () => {
    const live = room([-1.2, 0, 3.6], 60);
    const w0 = live.snapshot();
    live.startLog(new CommandLog());
    runAction(live, planActions(live, 'w').interact.run!);
    run(live, 5);
    runAction(live, { kind: 'steps', text: 'i hug the woman', steps: [{ op: 'call', verb: 'hug', roles: { self: 'player', other: 'w' } }] });
    run(live, 5);
    const want = digest(live.world);
    const a = replay(w0, live.log!, { idle: false });
    const b = replay(w0, CommandLog.from(JSON.parse(JSON.stringify(live.log!))), { idle: false });
    expect(digest(a.world)).toBe(want);
    expect(digest(b.world)).toBe(want);
  });
});
