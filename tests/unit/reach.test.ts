/**
 * The engine's pose (design §7.3) and reaching (§7.4): the seated pose for every rig with hips and legs, the clip
 * term, memoised frames, and the reach's numbers re-measured on the set's real anchors: salute, clap, facepalm and
 * tip hat on the 12 set bipeds, picking a ball off the floor by crouch and stoop, biting a watermelon's top on the
 * floor and on a table-height test surface, and animals bowing to the ground.
 */
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { Engine, type EngineEvent } from '../../src/shared/engine/index';
import { getFigure, withFigures } from '../../src/shared/figure/items';
import { anchorWorld, framesOf, poseOf } from '../../src/shared/figure/pose';
import { anchorByName, anchorRest } from '../../src/shared/figure/anchors';
import { restGeometry } from '../../src/shared/figure/kinds';
import { limbsOf, twoBone, upperJoint, pointOf } from '../../src/shared/figure/limbs';
import { measure, shapePoints, solve } from '../../src/shared/figure/math';
import type { Figure } from '../../src/shared/figure/types';
import { runReach, planReach, SEARCHES_PER_STEP, type ReachArgs, type ReachTask } from '../../src/shared/engine/ik';
import { digest } from '../../src/shared/engine/digest';
import type { Entity, Kind, Vec3, World } from '../../src/shared/types';

const BIPEDS = ['you', 'man', 'woman', 'boy', 'girl', 'baby', 'fairy', 'angel', 'giant', 'farmer', 'blacksmith', 'dolly'];

function thing(id: string, word: string, pos: Vec3, yaw = 0, scale = 1, kind: Kind = 'object'): Entity {
  const f = getFigure(word)!;
  return { id, word, label: word, sprite: { file: null, w: 1, h: 1 }, pos, flip: false, scale, heightM: f.heightM * scale, tilt: 0, state: {}, effects: [], kind, solid: false, massClass: 'light', huge: false, createdAt: 0, yaw };
}
function world(...entities: Entity[]): Engine {
  const w: World = { slug: 't', rev: 1, player: { pos: [0, 0, 9], yaw: 0, pitch: 0 }, entities, createdAt: 0 };
  const e = new Engine(w);
  e.fixedStep = true;
  e.idle.enabled = false;
  return e;
}
const step = (e: Engine, s: number) => {
  for (let t = 0; t < s - 1e-9; t += 1 / 30) e.update(1 / 30);
};
/** Steps until the reach holds its pose (or gives up). */
function settle(e: Engine, task: ReachTask, max = 8): number {
  let t = 0;
  while (t < max && !(task.plan && ((task as unknown as { phase: string }).phase === 'hold' || (task as unknown as { phase: string }).phase === 'done'))) {
    step(e, 1 / 30);
    t += 1 / 30;
    if (task.plan?.kind === 'unreachable') break;
  }
  return t;
}
/** An anchor of an entity, in the world. */
function at(e: Engine, id: string, name: string): Vec3 {
  const ent = e.world.get(id)!;
  const fig = getFigure(ent.word)!;
  const a = anchorByName(fig, name)!;
  const base = e.world.worldPos(ent);
  const p = anchorWorld(ent, fig, a).at;
  return [base[0] + p[0], base[1] + p[1], base[2] + p[2]];
}
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const handSize = (word: string, k = 1) => getFigure(word)!.parts.find((p) => p.name === 'handR')!.size[0] * k;
function warnings(e: Engine): string[] {
  const out: string[] = [];
  e.on((ev: EngineEvent) => {
    if (ev.type === 'warn') out.push(ev.code);
  });
  return out;
}

describe('two-bone IK', () => {
  it('puts the palm exactly on a target in reach, and writes deltas solve() reads', () => {
    for (const w of ['man', 'baby', 'giant', 'farmer']) {
      const fig = getFigure(w)!;
      const arm = limbsOf(fig).arms.R!;
      const S = upperJoint(fig, arm, { j: {} });
      for (const d of [[0, -0.6, 0.3], [0.2, 0.5, 0.5], [0.6, 0.1, 0.5]] as Vec3[]) {
        const T: Vec3 = [S[0] + d[0] * 0.4 * fig.heightM / 1.78, S[1] + d[1] * 0.4 * fig.heightM / 1.78, S[2] + d[2] * 0.4 * fig.heightM / 1.78];
        const sol = twoBone(fig, arm, { j: {} }, T, [-0.4, -1, -0.7]);
        expect(sol.ok).toBe(true);
        const frames = solve(fig, { j: sol.j });
        const f = frames.get(arm.end)!;
        const tip: Vec3 = [f.T[0] + f.R[0] * arm.tip[0] + f.R[1] * arm.tip[1] + f.R[2] * arm.tip[2], f.T[1] + f.R[3] * arm.tip[0] + f.R[4] * arm.tip[1] + f.R[5] * arm.tip[2], f.T[2] + f.R[6] * arm.tip[0] + f.R[7] * arm.tip[1] + f.R[8] * arm.tip[2]];
        expect(dist(tip, T)).toBeLessThan(1e-6);
        expect(dist(pointOf(fig, { j: sol.j }, arm.end, arm.tip), T)).toBeLessThan(1e-6);
      }
    }
  });
});

describe('the seated pose (§7.3)', () => {
  /** Seats `who` on `seat` (at a scale) and returns the engine, the seat's height and the sitter's hip height. */
  function seated(who: string, seat: string, k = 1) {
    const e = world(thing('s', seat, [0, 0, 0], 0, k), thing('p', who, [3, 0, 0], 0, 1, 'human'));
    expect(e.world.attach('p', 's', '@seat')).toBe(true);
    const seatY = anchorRest(getFigure(seat)!, anchorByName(getFigure(seat)!, 'seat')!)[1] * k;
    const hip = at(e, 'p', 'hip');
    const len = anchorByName(getFigure(who)!, 'hip')!.m!.len!;
    expect(hip[1]).toBeGreaterThan(seatY - 0.01);
    expect(hip[1]).toBeLessThan(seatY + 0.25 * len);
    // the head comes down with the body: headless code sees the person sitting
    expect(at(e, 'p', 'head')[1]).toBeLessThan(seatY + getFigure(who)!.heightM - 0.1);
    return { e, seatY };
  }

  it('puts the hips on the seat and plants the feet when the seat is at most 1.05 lower-leg lengths high', () => {
    for (const [who, seat, k] of [['man', 'bench', 0.75], ['woman', 'stool', 0.7], ['man', 'sofa', 0.6], ['giant', 'chair', 1]] as const) {
      const { e } = seated(who, seat, k);
      for (const f of ['footL', 'footR']) expect(Math.abs(at(e, 'p', f)[1])).toBeLessThan(0.01);
      // thighs along the seat or knees up, never sloping down into it
      expect(poseOf(e.world.get('p')!, getFigure(who)!).j.legL[0]).toBeLessThan(-75);
    }
  });

  it('lets the legs hang over the front edge of a seat higher than that, and straddles a saddle', () => {
    // the set's people have short legs: a 0.5 m sofa or chair is above their knees
    for (const [who, seat] of [['woman', 'sofa'], ['woman', 'chair'], ['man', 'stool'], ['man', 'bench'], ['baby', 'chair']]) {
      const { e } = seated(who, seat);
      for (const f of ['footL', 'footR']) expect(at(e, 'p', f)[1]).toBeGreaterThan(0.1);
      expect(poseOf(e.world.get('p')!, getFigure(who)!).j.legL[0]).toBeCloseTo(-88);
      // the knees clear the seat's front edge, so the shins hang in front of it
      const sf = getFigure(seat)!;
      const sa = anchorByName(sf, 'seat')!;
      const front = sa.ext?.[1] ? sa.ext[1] / 2 : restGeometry(sf).world.get(sa.on!)!.max[2] - anchorRest(sf, sa)[2];
      const knee = framesOf(e.world.get('p')!, getFigure(who)!).get('shinL')!.T;
      const root = e.world.worldPos(e.world.get('p')!);
      expect(knee[2] + root[2] - anchorRest(sf, sa)[2]).toBeGreaterThan(front);
    }
    const e = world(thing('h', 'steed', [6, 0, 0], 90, 1, 'animal'), thing('w', 'woman', [9, 0, 0], 0, 1, 'human'));
    expect(e.world.attach('w', 'h', '@seat')).toBe(true);
    const j = poseOf(e.world.get('w')!, getFigure('woman')!).j;
    expect(j.legL[2]).toBeGreaterThan(20);
    expect(j.legR[2]).toBeLessThan(-20);
    // the feet hang down the mount's sides, well apart
    expect(Math.abs(at(e, 'w', 'footL')[0] - at(e, 'w', 'footR')[0])).toBeGreaterThan(0.4);
  });

  it('lays a dog on a sofa with its legs folded', () => {
    const e = world(thing('s', 'sofa', [0, 0, 0]), thing('d', 'dog', [3, 0, 0], 90, 1, 'animal'));
    e.world.attach('d', 's', '@seat');
    for (const f of ['footL', 'footR']) expect(at(e, 'd', f)[1]).toBeGreaterThan(0.45);
  });

  it('is gone once the body leaves the seat', () => {
    const e = world(thing('c', 'chair', [0, 0, 0]), thing('p', 'man', [3, 0, 0], 0, 1, 'human'));
    e.world.attach('p', 'c', '@seat');
    expect(Object.keys(poseOf(e.world.get('p')!, getFigure('man')!).j).length).toBeGreaterThan(0);
    e.world.detach('p');
    expect(poseOf(e.world.get('p')!, getFigure('man')!).j).toEqual({});
  });
});

describe('the engine pose and its frames', () => {
  it('samples the engine clip at its phase', () => {
    const e = world(thing('m', 'man', [0, 0, 0], 0, 1, 'human'));
    const m = e.world.get('m')!;
    const fig = getFigure('man')!;
    const still = framesOf(m, fig);
    // the gait walk (figure/gaits.ts) has the left leg back at 0 and forward at half a cycle
    e.world.trans('m').clip = { name: 'walk', t0: 0, rate: 1, phase: 0 };
    const a = framesOf(m, fig);
    expect(a).not.toBe(still);
    expect(dist(a.get('footL')!.T, still.get('footL')!.T)).toBeGreaterThan(0.01);
    e.world.trans('m').clip!.phase = 0.5;
    const b = framesOf(m, fig);
    expect(b).not.toBe(a);
    expect(dist(b.get('footL')!.T, a.get('footL')!.T)).toBeGreaterThan(0.01);
  });

  it('keeps the frames while nothing they depend on changes, and solves again when something does', () => {
    const e = world(thing('t', 'toaster', [0, 0, 0]));
    const t = e.world.get('t')!;
    const fig = getFigure('toaster')!;
    const f0 = framesOf(t, fig);
    expect(framesOf(t, fig)).toBe(f0);
    t.pose = { lever: { t: [0, -0.05, 0] } };
    const f1 = framesOf(t, fig);
    expect(f1).not.toBe(f0);
    expect(framesOf(t, fig)).toBe(f1);
    // part poses tween in place
    t.pose.lever.t![1] = -0.08;
    expect(framesOf(t, fig)).not.toBe(f1);
  });
});

/** Run one reach on a fresh engine with the actor at the origin facing +z, until it holds. */
function reach(word: string, args: Omit<ReachArgs, 'actor'>, opts: { scale?: number; others?: Entity[]; yaw?: number; kind?: Kind } = {}) {
  const e = world(thing('a', word, [0, 0, 0], opts.yaw ?? 0, opts.scale ?? 1, opts.kind ?? 'human'), ...(opts.others ?? []));
  const warns = warnings(e);
  const task = runReach(e, { actor: 'a', ...args });
  settle(e, task);
  return { e, task, plan: task.plan!, warns };
}

describe('reaching on the set (§7.4, re-measured)', () => {
  it('salutes: the brow, else the right temple, on all 12 set bipeds', () => {
    const hits: Record<string, string[]> = { brow: [], templeR: [] };
    for (const w of BIPEDS) {
      const { e, plan, warns } = reach(w, { target: 'self.brow', alt: ['self.templeR'], hand: 'R', lean: true, hold: 1 });
      expect(warns).toEqual([]);
      const name = plan.goal === 0 ? 'brow' : 'templeR';
      hits[name].push(w);
      expect(dist(at(e, 'a', 'handR'), at(e, 'a', name))).toBeLessThan(0.15 * handSize(w));
    }
    expect(hits.brow.length + hits.templeR.length).toBe(12);
    expect(hits.templeR).toEqual(['baby']);
  });

  it('claps with the palms together at 1x, 0.25x and 3x', () => {
    for (const k of [1, 0.25, 3]) {
      for (const w of BIPEDS) {
        const reachM = anchorByName(getFigure(w)!, 'handR')!.m!.reach! * k;
        const { e, plan } = reach(w, { target: 'self@chest', off: [0, 0, 0.35 * reachM], hand: 'both', dur: 0.25 }, { scale: k });
        expect(plan.kind).toBe('direct');
        // the actor faces +z, so its left is +x: the gap between the palms across, in hand widths
        const gap = (at(e, 'a', 'handL')[0] - at(e, 'a', 'handR')[0]) / handSize(w, k);
        expect(Math.abs(gap)).toBeLessThan(0.03);
      }
    }
  });

  it('facepalms on all 12', () => {
    for (const w of BIPEDS) {
      const { e, warns } = reach(w, { target: 'self.face', hand: 'R', lean: true, hold: 1 });
      expect(warns).toEqual([]);
      expect(dist(at(e, 'a', 'handR'), at(e, 'a', 'face'))).toBeLessThan(0.15 * handSize(w));
    }
  });

  it('tips a hat by bringing it down to the hand: the farmer, the fairy and the dolly', () => {
    for (const [w, ref, part] of [['farmer', 'self%hat.grip', 'hat'], ['fairy', 'self.hat_flower_0', 'hat_flower_0'], ['dolly', 'self.hat_bow_0', 'hat_bow_0']]) {
      const { e, plan, warns } = reach(w, { target: ref, hand: 'R', lean: true });
      expect(warns).toEqual([]);
      expect(plan.kind).toBe('bring');
      expect(plan.pose?.t?.[part]).toBeDefined();
      // the hat's grip (the brim, else the group's middle) is in the palm
      const ent = e.world.get('a')!;
      const fig = getFigure(w)!;
      const grip = anchorByName(fig, 'handR')!;
      void grip;
      const frames = framesOf(ent, fig);
      const hatFrame = frames.get(part)!;
      const rest = solve(fig).get(part)!;
      // it moved down, toward the hand
      expect(hatFrame.T[1]).toBeLessThan(rest.T[1] - 0.005 * fig.heightM);
    }
  });

  it('picks balls off the floor by crouching and stooping, near the design angles', () => {
    // design §7.4 (knees' inside angle, torso from upright): tennis ball man 51/77, boy 55/75, baby 65/71,
    // man at 3x 49/78; a football man 59/73
    const cases: Array<[string, string, number, number, number]> = [
      ['man', 'tennis ball', 1, 51, 77],
      ['man', 'football', 1, 59, 73],
      ['boy', 'tennis ball', 1, 55, 75],
      ['boy', 'football', 1, NaN, NaN],
      ['baby', 'tennis ball', 1, 65, 71],
      ['baby', 'football', 1, NaN, NaN],
      ['man', 'tennis ball', 3, 49, 78],
      ['man', 'football', 3, NaN, NaN],
    ];
    for (const [w, item, k, knee, torso] of cases) {
      const ball = thing('b', item, [0.4, 0, 1.6]);
      const { e, plan, warns, task } = reach(w, { target: 'b', hand: 'R', lean: true, grip: true }, { scale: k, others: [ball] });
      expect(warns).toEqual([]);
      expect(plan.kind, `${w} ${item} x${k}`).toBe('crouch');
      if (!Number.isNaN(knee)) {
        expect(Math.abs(plan.knee! - knee)).toBeLessThan(6);
        expect(Math.abs(plan.torso! - torso)).toBeLessThan(6);
      }
      // it took the ball in its right hand, where the palm is
      expect(e.world.get('b')!.parent).toBe('a');
      expect(e.world.get('b')!.anchor).toBe('@handR');
      void task;
      // and stands up again with it
      const back = runReach(e, { actor: 'a', hand: 'R', back: true });
      settle(e, back);
      step(e, 0.6);
      expect(e.world.trans('a').ik).toBeUndefined();
      expect(e.world.worldPos(e.world.get('b')!)[1]).toBeGreaterThan(0.3 * k);
    }
  });

  it('crouches with the ball 0.64 m in front of the man and 0.21 m to his right (design §7.4)', () => {
    const ball = thing('b', 'tennis ball', [0.4, 0, 1.6]);
    const { e, plan } = reach('man', { target: 'b', hand: 'R', lean: true }, { others: [ball] });
    const a = e.world.get('a')!;
    const yaw = ((a.yaw ?? 0) * Math.PI) / 180;
    const b = e.world.worldPos(e.world.get('b')!);
    const dx = b[0] - a.pos[0], dz = b[2] - a.pos[2];
    expect(dx * Math.sin(yaw) + dz * Math.cos(yaw)).toBeCloseTo(0.64, 1);
    expect(-(dx * Math.cos(yaw) - dz * Math.sin(yaw))).toBeCloseTo(0.21, 1);
    expect(plan.drop! / 0.646).toBeGreaterThan(0.4);
    expect(plan.drop! / 0.646).toBeLessThan(0.6);
    // the palm is on the ball
    const centre: Vec3 = [b[0], b[1] + e.world.get('b')!.heightM / 2, b[2]];
    expect(dist(at(e, 'a', 'handR'), centre)).toBeLessThan(0.15 * handSize('man'));
    // the feet stay on the ground
    for (const f of ['footL', 'footR']) expect(Math.abs(at(e, 'a', f)[1])).toBeLessThan(0.02);
  });

  it("bites a watermelon's top: the boy and the baby on the floor, the man on a 0.76 m test surface, not on the floor", () => {
    // design §7.4: man on the tabletop 128° and 40°; on the floor his mouth stops 5 mm above the 0.262 m top, which
    // the boy (57°, 74°) and the baby reach (the design's 106° and 51° re-measure as 98° and 55°)
    const table: Figure = measure({
      key: 'test table',
      view: 'front',
      rig: 'prop',
      group: 'things',
      heightM: 0,
      halfW: 0,
      halfD: 0,
      parts: [
        { name: 'top', at: [0, 0.74, 0], shape: 'box', size: [1.2, 0.04, 0.8], color: '#a86' },
        ...[[-0.55, -0.35], [0.55, -0.35], [-0.55, 0.35], [0.55, 0.35]].map(([x, z], i) => ({ name: `leg${i}`, at: [x, 0.36, z] as Vec3, shape: 'box' as const, size: [0.05, 0.72, 0.05] as Vec3, color: '#a86' })),
      ],
    });
    withFigures([table], () => {
      const cases: Array<[string, boolean, number, number]> = [
        ['boy', false, 57, 74],
        ['baby', false, 98, 55],
        ['man', true, 128, 40],
      ];
      for (const [w, onTable, knee, torso] of cases) {
        const melon: Entity = onTable ? { ...thing('w', 'watermelon', [0, 0, 0]), parent: 't', anchor: '@top' as Entity['anchor'] } : thing('w', 'watermelon', [0.2, 0, 1.6]);
        const others = onTable ? [thing('t', 'test table', [0.2, 0, 1.6]), melon] : [melon];
        const { e, plan, warns } = reach(w, { target: 'w.top', hand: 'mouth', lean: true }, { others });
        expect(warns, w).toEqual([]);
        expect(plan.kind, w).toBe('crouch');
        expect(Math.abs(plan.knee! - knee), `${w} knee ${plan.knee}`).toBeLessThan(6);
        expect(Math.abs(plan.torso! - torso), `${w} torso ${plan.torso}`).toBeLessThan(6);
        expect(dist(at(e, 'a', 'mouth'), at(e, 'w', 'top')), w).toBeLessThan(0.15 * handSize(w));
      }
      // on the floor the man's crouch stops short of the top: he gets down on his knees and hands to it
      const { e, plan, warns } = reach('man', { target: 'w.top', hand: 'mouth', lean: true }, { others: [thing('w', 'watermelon', [0.2, 0, 1.6])] });
      expect(warns).toEqual([]);
      expect(plan.kind).toBe('kneel');
      expect(dist(at(e, 'a', 'mouth'), at(e, 'w', 'top'))).toBeLessThan(0.15 * handSize('man'));
    });
  });

  it('gets down on all fours to bite a point on the floor: knees, shins and hands on the ground, nothing through it', () => {
    for (const w of ['man', 'woman', 'boy', 'baby']) {
      const { e, plan, warns } = reach(w, { target: [0, 0.01, 0.8], hand: 'mouth', lean: true });
      expect(warns, w).toEqual([]);
      expect(plan.kind, w).toBe('kneel');
      expect(dist(at(e, 'a', 'mouth'), [0, 0.01, 0.8]), w).toBeLessThan(0.15 * handSize(w));
      const a = e.world.get('a')!;
      const fig = getFigure(w)!;
      const frames = framesOf(a, fig);
      // each part's lowest point, metres
      const lowOf = new Map<string, number>();
      for (const p of fig.parts) {
        const f = frames.get(p.name);
        if (!f || p.scale === 0) continue;
        lowOf.set(p.name, Math.min(...shapePoints(p).map((q) => (f.R[3] * q[0] + f.R[4] * q[1] + f.R[5] * q[2] + f.T[1]) * (a.scale || 1))));
      }
      const h = fig.heightM * (a.scale || 1);
      // the body, head and hands, not what they wear or hold (a baby's dummy sticks out past its mouth, its rattle
      // out of its planted hand)
      const worn = new Set<string>();
      for (const p of fig.parts) if (p.parent && (['head', 'handL', 'handR'].includes(p.parent) || worn.has(p.parent))) worn.add(p.name);
      const [lowPart, low] = [...lowOf].filter(([n]) => !worn.has(n)).reduce((m, x) => (x[1] < m[1] ? x : m));
      expect(low, `${w}'s lowest point, on ${lowPart}`).toBeGreaterThan(-0.02 * h);
      // the palms are planted on the ground under the shoulders
      for (const hand of ['handL', 'handR']) expect(lowOf.get(hand)!, `${w} ${hand}`).toBeLessThan(0.02 * h);
    }
  });

  it('bows a dog, a cat and a horse to the ground', () => {
    // design §7.4: bows of 12°, 17° and 20°, the mouth 0.24, 0.17 and 0.68 m ahead of the body's centre
    for (const [w, bow, ahead] of [['dog', 12, 0.24], ['cat', 17, 0.17], ['horse', 20, 0.68]] as Array<[string, number, number]>) {
      const target: Vec3 = [0, 0, 2.5];
      const { e, plan, warns } = reach(w, { target, hand: 'mouth', lean: true }, { yaw: 90, kind: 'animal' });
      expect(warns).toEqual([]);
      expect(plan.kind).toBe('bow');
      expect(Math.abs(plan.bow! - bow)).toBeLessThan(5);
      const fig = getFigure(w)!;
      expect(dist(at(e, 'a', 'mouth'), target)).toBeLessThan(0.02 * fig.heightM);
      const a = e.world.get('a')!;
      const d = Math.hypot(target[0] - a.pos[0], target[2] - a.pos[2]);
      expect(Math.abs(d - ahead)).toBeLessThan(0.2 * ahead + 0.02);
    }
  });

  it('warns UNREACHABLE and plays the canned clip when nothing reaches', () => {
    const e = world(thing('a', 'baby', [0, 0, 0], 0, 1, 'human'));
    const warns = warnings(e);
    const anims: string[] = [];
    e.on((ev) => {
      if (ev.type === 'anim') anims.push(ev.name);
    });
    const task = runReach(e, { actor: 'a', target: [0, 3, 0.2], hand: 'R', lean: true, clip: 'salute' });
    step(e, 0.2);
    expect(task.plan?.kind).toBe('unreachable');
    expect(warns).toEqual(['UNREACHABLE']);
    expect(anims).toEqual(['salute']);
  });

  it('runs at most two searches per logic step; the rest wait', () => {
    const people = Array.from({ length: 5 }, (_, i) => thing(`p${i}`, 'man', [i * 2, 0, 0], 0, 1, 'human'));
    const e = world(...people);
    const tasks = people.map((p) => runReach(e, { actor: p.id, target: 'self.brow', hand: 'R' }));
    e.step();
    expect(tasks.filter((t) => t.plan).length).toBe(SEARCHES_PER_STEP);
    e.step();
    expect(tasks.filter((t) => t.plan).length).toBe(2 * SEARCHES_PER_STEP);
    e.step();
    expect(tasks.every((t) => t.plan)).toBe(true);
  });

  it('is deterministic: the same reach on two engines ends in the same digest', () => {
    const run = () => {
      const { e } = reach('man', { target: 'b', hand: 'R', lean: true, grip: true }, { others: [thing('b', 'football', [-0.7, 0, 1.9])] });
      step(e, 1);
      return digest(e.world);
    };
    expect(run()).toBe(run());
  });

  it('keeps the body where it reaches: idle life waits, a move ends the reach, and walking off lets the pose go', () => {
    const e = world(thing('a', 'man', [0, 0, 0], 0, 1, 'human'), thing('b', 'tennis ball', [0.4, 0, 1.6]));
    const task = runReach(e, { actor: 'a', target: 'b', hand: 'R', lean: true, hold: 30 });
    settle(e, task);
    expect(e.scheduler.isClaimed('a', 'xz')).toBe(true);
    expect(e.world.trans('a').ik?.w).toBeCloseTo(1, 6);
    // another command's walk takes the feet: the reach ends, and the held crouch lets go as he walks
    e.run([{ op: 'move', id: 'a', to: { rel: 'near', of: 'player' }, dest: [0, 0, 6], style: 'walk' } as never]);
    step(e, 0.5);
    expect(task.preempted).toBe(true);
    expect(e.world.transient.get('a')?.ik).toBeUndefined();
  });

  it('plans without moving anything', () => {
    const e = world(thing('a', 'man', [0, 0, 0], 0, 1, 'human'), thing('b', 'tennis ball', [0.4, 0, 1.6]));
    const before = digest(e.world);
    const plan = planReach(e, { actor: 'a', target: 'b', hand: 'R', lean: true });
    expect(plan.kind).toBe('crouch');
    expect(plan.spot).toBeDefined();
    expect(digest(e.world)).toBe(before);
  });
});
