/**
 * Locomotion (design §7.5): strides sampled from the clips, walks whose planted feet stay put (in the clips, and in
 * the engine on every legged set rig at three scales, §9), Froude speeds,
 * gaits by body plan, wheels that turn by the distance travelled, wing clips for every winged figure, and the
 * NO_CLIP warning.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import type { Figure, Vec3 } from '../../src/shared/figure/types';
import type { EngineEvent } from '../../src/shared/engine/index';
import { figureFor } from '../../src/shared/figure/items';
import { anchorPosed, anchorsOf } from '../../src/shared/figure/anchors';
import { apply, solve } from '../../src/shared/figure/math';
import { Animator, CADENCE_MAX, chooseLocomotion, clipForGesture, clipsOf, samplePose, strideOf } from '../../src/shared/figure/anim';
import { gaitOf, legLength } from '../../src/shared/figure/gaits';
import { gaitSpeed } from '../../src/shared/engine/gait';
import { addWheelTurns, wheelsOf } from '../../src/shared/engine/wheels';
import { restGeometry } from '../../src/shared/figure/kinds';
import type { Entity } from '../../src/shared/types';
import { toWorldAxes } from '../../src/shared/figure/pose';
import type { Program } from '../../src/shared/program/schema';
import { emptyWorld, makeEngine, spawn, tick } from '../helpers';
import { thing, world } from './program-helpers';

const fig = (w: string): Figure => {
  const f = figureFor(w);
  if (!f) throw new Error(`no figure for ${w}`);
  return f;
};
const feetOf = (f: Figure) => anchorsOf(f).list.filter((a) => a.type === 'foot');

/** The biped walk as it was before 1b (anim.ts:85-94), kept to measure what the re-authoring fixed. */
const OLD_WALK = {
  dur: 1 / 1.7,
  fn: (t: number, H: number) => {
    const s = Math.sin(t * Math.PI * 2 * 1.7);
    const pos = (v: number) => Math.max(0, v);
    return {
      j: { legL: [-26 * s, 0, 0], legR: [26 * s, 0, 0], shinL: [32 * pos(-s), 0, 0], shinR: [32 * pos(s), 0, 0], footL: [-10 * s, 0, 0], footR: [10 * s, 0, 0] } as Record<string, Vec3>,
      root: [0, H * 0.018 * Math.abs(Math.cos(t * Math.PI * 2 * 1.7)), 0] as Vec3,
    };
  },
};

/** Share of a cycle in which the lowest foot moves forward relative to the hips (it should only ever go back). */
function forwardShare(f: Figure, pose: (t: number) => { j: Record<string, Vec3>; root: Vec3; t?: Record<string, Vec3> }, dur: number): number {
  const feet = feetOf(f);
  const N = 200;
  let prev: { i: number; z: number } | null = null;
  let fwd = 0;
  let n = 0;
  for (let k = 0; k <= N; k++) {
    const fr = solve(f, pose((k / N) * dur));
    let low = 0;
    let lowY = Infinity;
    let z = 0;
    feet.forEach((a, i) => {
      const at = anchorPosed(f, a, fr).at;
      if (at[1] < lowY) [lowY, low, z] = [at[1], i, at[2]];
    });
    if (prev && prev.i === low) {
      n++;
      if (z > prev.z + 1e-9) fwd++;
    }
    prev = { i: low, z };
  }
  return fwd / n;
}

/** Planted feet through a cycle with the body moving one stride per cycle: the worst world-space drift of a foot
 *  while it is down (within 1% of a leg of its lowest), as a share of the stride. */
function plantedSlip(f: Figure, name: string): number {
  const clip = clipsOf(f).get(name)!;
  const stride = strideOf(f, name);
  const feet = feetOf(f);
  const N = 240;
  const tol = 0.01 * legLength(f);
  const tracks = feet.map(() => [] as Vec3[]);
  for (let k = 0; k < N; k++) {
    const fr = solve(f, samplePose(f, name, (k / N) * clip.dur));
    feet.forEach((a, i) => {
      const at = anchorPosed(f, a, fr).at;
      tracks[i].push([at[0], at[1], at[2] + (k / N) * stride]);
    });
  }
  let worst = 0;
  for (const tr of tracks) {
    const low = Math.min(...tr.map((p) => p[1]));
    let run: Vec3[] = [];
    const flush = () => {
      if (run.length > 2) for (const i of [0, 2]) worst = Math.max(worst, Math.max(...run.map((p) => p[i])) - Math.min(...run.map((p) => p[i])));
      run = [];
    };
    for (const p of tr) {
      if (p[1] <= low + tol) run.push(p);
      else flush();
    }
    flush();
  }
  return worst / stride;
}

describe('strides sampled from the clips', () => {
  it('measures a cycle through solve(), caches it, and scales with the figure', () => {
    const man = fig('man');
    const walk = strideOf(man, 'walk');
    const run = strideOf(man, 'run');
    expect(walk).toBeGreaterThan(0.8);
    expect(walk).toBeLessThan(1.4);
    expect(run).toBeGreaterThan(walk);
    // a giant's stride is a man's times the ratio of their legs (the same clip on longer legs)
    const giant = fig('giant');
    expect(strideOf(giant, 'walk') / walk).toBeCloseTo(legLength(giant) / legLength(man), 1);
    // the second time it is a lookup; a figure with the same proportions shares the sample
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) strideOf(man, 'walk');
    expect(performance.now() - t0).toBeLessThan(5);
    const twin: Figure = { ...man, parts: man.parts.map((p) => ({ ...p })) };
    expect(strideOf(twin, 'walk')).toBe(walk);
    // no feet, nothing to sample
    expect(strideOf(fig('goldfish'), 'walk')).toBe(0);
  });
});

describe('walking without foot slide', () => {
  it('the re-authored biped walk never moves the lowest foot forward (the old one did half the time)', () => {
    const man = fig('man');
    const before = forwardShare(man, (t) => OLD_WALK.fn(t, man.heightM), OLD_WALK.dur);
    const after = forwardShare(man, (t) => samplePose(man, 'walk', t), clipsOf(man).get('walk')!.dur);
    // measured: 0.503 before, 0 after
    expect(before).toBeGreaterThan(0.45);
    expect(after).toBe(0);
  });

  it('a planted foot stays put on the ground through its stance', () => {
    for (const [w, name] of [['man', 'walk'], ['man', 'run'], ['girl', 'walk'], ['giant', 'walk'], ['dog', 'walk'], ['dog', 'run'], ['horse', 'walk'], ['tabby', 'walk'], ['duck', 'walk'], ['dragon', 'walk'], ['spider', 'walk']] as const) {
      // design §4.4: foot slip under 5% of the stride during stance
      expect(plantedSlip(fig(w), name), `${w} ${name}`).toBeLessThan(0.02);
    }
  });

  it('the man walking in the engine keeps his planted foot still on the ground', () => {
    const engine = makeEngine(emptyWorld());
    engine.run([spawn('m', 'man', { rel: 'front' }, {}, 'human', 1.78), { op: 'move', id: 'm', to: { rel: 'near', of: 'player' }, dest: [0, 0, 20] } as never]);
    tick(engine, 1.5);
    const e = engine.world.get('m')!;
    const man = fig('man');
    const feet = feetOf(man);
    const world = (): Vec3[] => {
      const c = engine.world.transient.get('m')!.clip!;
      const p = samplePose(man, c.name, c.phase * clipsOf(man).get(c.name)!.dur);
      const fr = solve(man, p);
      const yaw = ((e.yaw ?? 0) * Math.PI) / 180;
      return feet.map((a) => {
        const at = anchorPosed(man, a, fr).at;
        return [e.pos[0] + at[0] * Math.cos(yaw) + at[2] * Math.sin(yaw), at[1], e.pos[2] - at[0] * Math.sin(yaw) + at[2] * Math.cos(yaw)];
      });
    };
    expect(engine.world.transient.get('m')!.clip!.name).toBe('walk');
    let still = 0;
    let prev = world();
    for (let i = 0; i < 30; i++) {
      engine.step();
      const now = world();
      for (let k = 0; k < feet.length; k++) {
        if (now[k][1] > 0.005 || prev[k][1] > 0.005) continue;
        // a foot on the ground moves less than a millimetre a step while the man covers 4.7 cm
        expect(Math.hypot(now[k][0] - prev[k][0], now[k][2] - prev[k][2])).toBeLessThan(0.002);
        still++;
      }
      prev = now;
    }
    expect(still).toBeGreaterThan(20);
  });
});

describe('foot slip in the engine on every legged set rig (§9)', () => {
  /** The set's figures with two or more legs. */
  const LEGGED = (JSON.parse(fs.readFileSync(path.resolve('scripts/mvp-set.json'), 'utf8')) as Array<{ word: string; structure?: unknown }>)
    .filter((en) => !en.structure && figureFor(en.word))
    .map((en) => en.word)
    .filter((w) => (gaitOf(fig(w))?.legs.length ?? 0) >= 2);

  /** The worst drift of a planted foot (on the ground, within 1% of a leg) through one stance while the engine plays a
   *  stride clip, as a share of that clip's stride at the thing's scale, and how many stances it saw. Between logic
   *  steps the clip's phase and the body advance linearly, so the feet are sampled there too, often enough to see a
   *  skittering spider's 13 strides a second. */
  function engineSlip(w: string, speed: 'walk' | 'run', k: number): { slip: number; stances: number; clips: Set<string> } {
    const f = fig(w);
    const feet = feetOf(f);
    const e = world(thing('a', w, [0, 0, 0], { scale: k }));
    // the player stands off to the side, out of its way (a walker goes round them)
    e.world.player.pos = [-30, 0, 0];
    const go = { v: 2, class: 'shared', verb: 'go', roles: { self: {} }, steps: [{ op: 'move', id: 'self', by: [0, 0, { v: 40, u: 'h', of: 'self' }], style: 'walk', speed }] } as Program;
    e.runProgram(go, { self: 'a' });
    const clips = new Set<string>();
    const runs = feet.map(() => [] as Vec3[]);
    let worst = 0, stances = 0;
    const flush = (j: number, clip: string) => {
      const r = runs[j];
      if (r.length > 2) {
        stances++;
        const stride = strideOf(f, clip) * k;
        for (const c of [0, 2]) worst = Math.max(worst, (Math.max(...r.map((p) => p[c])) - Math.min(...r.map((p) => p[c]))) / stride);
      }
      runs[j] = [];
    };
    const tol = 0.01 * legLength(f) * k;
    let prev: { pos: Vec3; phase: number; clip: string } | null = null;
    for (let i = 0; i < 55; i++) {
      e.step();
      const ent = e.world.get('a')!;
      const c = e.world.trans('a').clip;
      const clip = c?.name ?? '';
      clips.add(clip);
      const now = { pos: [...ent.pos] as Vec3, phase: c?.phase ?? 0, clip };
      const stride = clip === 'walk' || clip === 'run';
      if (!prev || prev.clip !== clip || !stride || i < 10) {
        feet.forEach((_, j) => flush(j, prev?.clip ?? clip));
        prev = now;
        continue;
      }
      const dur = clipsOf(f).get(clip)!.dur;
      const n = Math.max(1, Math.ceil((now.phase - prev.phase) * 24));
      for (let s = 1; s <= n; s++) {
        const u = s / n;
        const phase = prev.phase + (now.phase - prev.phase) * u;
        const pos: Vec3 = [0, 1, 2].map((x) => prev!.pos[x] + (now.pos[x] - prev!.pos[x]) * u) as Vec3;
        const fr = solve(f, samplePose(f, clip, (phase % 1) * dur));
        feet.forEach((a, j) => {
          const p = toWorldAxes(ent, f, anchorPosed(f, a, fr).at);
          const at: Vec3 = [pos[0] + p[0], pos[1] + p[1], pos[2] + p[2]];
          if (at[1] <= tol) runs[j].push(at);
          else flush(j, clip);
        });
      }
      prev = now;
    }
    feet.forEach((_, j) => flush(j, prev?.clip ?? ''));
    return { slip: worst, stances, clips };
  }

  it('keeps every planted foot within 5% of the stride at walk and run speeds, at 0.25x, 1x and 3x', () => {
    expect(LEGGED.length).toBeGreaterThanOrEqual(19);
    let measured = 0;
    for (const w of LEGGED) {
      for (const speed of ['walk', 'run'] as const) {
        for (const k of [0.25, 1, 3]) {
          const r = engineSlip(w, speed, k);
          // a small walker past four steps a second hops or flutters instead (§7.5): no stance to measure
          for (const c of r.clips) expect(['', 'walk', 'run', 'hopping', 'fluttering', 'hover', 'fly'], `${w} ${speed} ${k}x plays ${c}`).toContain(c);
          if (r.stances) measured++;
          expect(r.slip, `${w} ${speed} at ${k}x`).toBeLessThan(0.05);
        }
      }
    }
    // the stride clips play on most of them: the bipeds and quadrupeds at 1x and 3x at least
    expect(measured).toBeGreaterThanOrEqual(60);
  });
});

describe('Froude speeds', () => {
  const ent = (word: string, kind: Entity['kind'], scale = 1) => ({ word, kind, scale, heightM: 1, pos: [0, 0, 0], state: {} }) as unknown as Entity;
  it('scale speed words by the leg: the man keeps 1.4 and 4 m/s, small walkers keep 0.6', () => {
    const man = ent('man', 'human');
    expect(gaitSpeed(man, 1.4)).toBeCloseTo(1.4, 2);
    expect(gaitSpeed(man, 4)).toBeCloseTo(4, 2);
    expect(gaitSpeed(ent('man', 'human', 0.25), 1.4)).toBeCloseTo(0.7, 2);
    expect(gaitSpeed(ent('man', 'human', 0.25), 4)).toBeCloseTo(2.0, 2);
    expect(gaitSpeed(ent('man', 'human', 3), 1.4)).toBeCloseTo(2.42, 2);
    expect(gaitSpeed(ent('man', 'human', 3), 4)).toBeCloseTo(6.93, 2);
    // the fairy: pure Froude would be 0.48 m/s; walking never drops below 0.6
    expect(1.4 * Math.sqrt(legLength(fig('fairy')) / legLength(fig('man')))).toBeCloseTo(0.48, 2);
    expect(gaitSpeed(ent('fairy', 'humanoid'), 1.4)).toBeCloseTo(0.6, 5);
    expect(gaitSpeed(ent('fairy', 'humanoid'), 4)).toBeCloseTo(1.36, 2);
    // a giant strides out
    expect(gaitSpeed(ent('giant', 'humanoid'), 1.4)).toBeCloseTo(1.4 * Math.sqrt(legLength(fig('giant')) / legLength(fig('man'))), 5);
    expect(gaitSpeed(ent('giant', 'humanoid'), 1.4)).toBeGreaterThan(2.5);
    // flying and things that are not alive keep the word's speed
    expect(gaitSpeed(ent('fairy', 'humanoid'), 3, 'fly')).toBe(3);
    expect(gaitSpeed(ent('car', 'object'), 4)).toBe(4);
  });

  it('switches walk to run past Froude 0.5, with hysteresis, and hops or flutters past 4 steps a second', () => {
    const man = fig('man');
    // at a man's size the switch is at 1.78 m/s
    expect(chooseLocomotion(man, 1, 1.7)).toBe('walk');
    expect(chooseLocomotion(man, 1, 1.85)).toBe('run');
    expect(chooseLocomotion(man, 1, 1.8, 'walk')).toBe('walk');
    expect(chooseLocomotion(man, 1, 1.8, 'run')).toBe('run');
    expect(chooseLocomotion(man, 1, 1.6, 'run')).toBe('walk');
    expect(chooseLocomotion(man, 1, 1.4)).toBe('walk');
    expect(chooseLocomotion(man, 1, 4)).toBe('run');
    expect(chooseLocomotion(man, 1, 0.05)).toBe('idle');
    // the fairy at her 0.6 m/s floor would step over 4 times a second: she flutters
    const fairy = fig('fairy');
    expect(0.6 / strideOf(fairy, 'walk')).toBeGreaterThan(CADENCE_MAX);
    expect(chooseLocomotion(fairy, 1, 0.6)).toBe('fluttering');
    // a tiny wingless man hops (at a tenth of his size 0.6 m/s is already a run, at 3.4 steps a second)
    expect(chooseLocomotion(man, 0.1, 0.6)).toBe('run');
    expect(chooseLocomotion(man, 0.05, 0.6)).toBe('hopping');
    // in the air anything with wings hovers or flies
    expect(chooseLocomotion(fairy, 1, 0, undefined, true)).toBe('hover');
    expect(chooseLocomotion(fig('angel'), 1, 3, undefined, true)).toBe('fly');
    expect(chooseLocomotion(man, 1, 3, undefined, true)).toBe('run');
  });
});

describe('gaits by body plan', () => {
  const speed = (w: string, kind: Entity['kind']) => gaitSpeed({ word: w, kind, scale: 1, heightM: 1, pos: [0, 0, 0], state: {} } as unknown as Entity, 1.4);
  it('trot, walk, hop, swim, slither, a tripod and a wave', () => {
    const plan = (w: string) => {
      const g = gaitOf(fig(w));
      return g ? `${g.plan}/${g.pattern}/${g.legs.length}` : null;
    };
    expect(plan('dog')).toBe('quad/diagonal/4');
    expect(plan('cat')).toBe('quad/diagonal/4');
    expect(plan('horse')).toBe('quad/diagonal/4');
    expect(plan('duck')).toBe('bird/alternate/2');
    expect(plan('snake')).toBe('snake/slither/0');
    expect(plan('goldfish')).toBe('fish/swim/0');
    expect(plan('spider')).toBe('octopod/wave/8');
    expect(plan('butterfly')).toBe('hexapod/tripod/6');
    // the ladybug is drawn as a thing with wings and no legs: it flaps, it does not walk
    expect(plan('ladybug')).toBe('wings/none/0');
    // diagonal pairs move together; a tripod is front and back on one side with the middle on the other
    const dog = gaitOf(fig('dog'))!;
    const ph = (side: string, order: number) => dog.legs.find((l) => l.side === side && l.order === order)!.phase;
    expect(ph('l', 0)).toBe(ph('r', 1));
    expect(ph('r', 0)).toBe(ph('l', 1));
    expect(ph('l', 0)).not.toBe(ph('r', 0));
    const bug = gaitOf(fig('butterfly'))!;
    const bp = (side: string, order: number) => bug.legs.find((l) => l.side === side && l.order === order)!.phase;
    expect(new Set([bp('l', 0), bp('l', 2), bp('r', 1)]).size).toBe(1);
    expect(bp('l', 0)).not.toBe(bp('l', 1));
    // a wave runs back to front, a quarter cycle apart
    const spider = gaitOf(fig('spider'))!;
    const sp = (order: number) => spider.legs.find((l) => l.side === 'l' && l.order === order)!.phase;
    expect([sp(3), sp(2), sp(1), sp(0)]).toEqual([0, 0.25, 0.5, 0.75]);
  });

  it('each walks the way its plan does at its own walking speed', () => {
    const at = (w: string, kind: Entity['kind']) => chooseLocomotion(fig(w), 1, speed(w, kind));
    expect(at('dog', 'animal')).toBe('walk');
    expect(at('cat', 'animal')).toBe('walk');
    expect(at('horse', 'animal')).toBe('walk');
    expect(at('duck', 'animal')).toBe('walk');
    expect(at('snake', 'animal')).toBe('walk');
    // a goldfish at the 0.6 m/s floor is past Froude 0.5 for its half-body "leg": it swims hard
    expect(at('goldfish', 'animal')).toBe('run');
    // the spider at the floor is past Froude 0.5 for its short legs: it scurries in its wave (duty 0.6) however
    // fast its legs go; the butterfly flutters
    expect(at('spider', 'animal')).toBe('run');
    expect(gaitOf(fig('spider'))!.pattern).toBe('wave');
    expect(at('butterfly', 'animal')).toBe('fluttering');
    // the quadruped's feet lift properly now (0.036 legs before 1b)
    const dog = fig('dog');
    const clip = clipsOf(dog).get('walk')!;
    const ys = feetOf(dog).map(() => [] as number[]);
    for (let k = 0; k < 64; k++) {
      const fr = solve(dog, samplePose(dog, 'walk', (k / 64) * clip.dur));
      feetOf(dog).forEach((a, i) => ys[i].push(anchorPosed(dog, a, fr).at[1]));
    }
    for (const y of ys) expect((Math.max(...y) - Math.min(...y)) / legLength(dog)).toBeGreaterThan(0.1);
    // a duck too small for its stride would hop, not flutter (birds hop)
    expect(chooseLocomotion(fig('duck'), 0.3, 0.6)).toBe('hopping');
  });

  it('walk clips address the legs by kind: the dog moves legFL, the bug leg0L, the duck its toes', () => {
    expect(samplePose(fig('dog'), 'walk', 0.1).j.legFL).toBeDefined();
    expect(samplePose(fig('butterfly'), 'walk', 0.1).j.leg0L).toBeDefined();
    expect(Object.keys(samplePose(fig('duck'), 'walk', 0.1).t ?? {})).toContain('capsule12');
  });
});

describe('wheels turn by the distance travelled', () => {
  /** The point at the bottom of a wheel, after a small turn, has moved back relative to the axle. */
  function rollsForward(f: Figure): void {
    const g = restGeometry(f);
    for (const w of wheelsOf(f)) {
      const frame = g.frames.get(w.on)!;
      const box = g.world.get(w.on)!;
      const bottom: Vec3 = [(box.min[0] + box.max[0]) / 2, box.min[1], (box.min[2] + box.max[2]) / 2];
      const local = apply([frame.R[0], frame.R[3], frame.R[6], frame.R[1], frame.R[4], frame.R[7], frame.R[2], frame.R[5], frame.R[8]], [bottom[0] - frame.T[0], bottom[1] - frame.T[1], bottom[2] - frame.T[2]]);
      const j: Record<string, Vec3> = {};
      addWheelTurns(f, { [w.name]: 0.1 }, j);
      const fr = solve(f, { j });
      const at = fr.get(w.on)!;
      const moved = apply(at.R, local)[2] + at.T[2] - bottom[2];
      expect(moved, `${f.key} ${w.name}`).toBeLessThan(0);
    }
  }

  it('a car driven 10 m turns each wheel 10 / r radians', () => {
    const car = fig('car');
    expect(wheelsOf(car).length).toBe(4);
    rollsForward(car);
    const engine = makeEngine(emptyWorld());
    engine.run([spawn('c', 'car', { rel: 'front' }, {}, 'object', 1.5)]);
    tick(engine, 1);
    const e = engine.world.get('c')!;
    const start = [...e.pos] as Vec3;
    const yaw = e.yaw ?? 0;
    // driving straight ahead (its facing), 10 m in 100 steps
    const f = (((car.view === 'side' ? yaw - 90 : yaw) * Math.PI) / 180);
    for (let i = 1; i <= 100; i++) engine.vehicle('c', [start[0] + Math.sin(f) * 0.1 * i, 0, start[2] + Math.cos(f) * 0.1 * i], yaw);
    const turns = engine.world.transient.get('c')!.wheels!;
    for (const w of wheelsOf(car)) expect(turns[w.name] / (10 / (w.r * e.scale))).toBeCloseTo(1, 2);
  });

  it('a kick scooter moved by a move task rolls its wheels by distance, at any scale', () => {
    const scooter = fig('kick scooter');
    expect(wheelsOf(scooter).map((w) => w.name).sort()).toEqual(['wheel', 'wheel2']);
    rollsForward(scooter);
    for (const scale of [1, 2]) {
      const engine = makeEngine(emptyWorld());
      engine.run([spawn('k', 'kick scooter', { rel: 'front' }, { scale }, 'object', 0.94)]);
      tick(engine, 1);
      const e = engine.world.get('k')!;
      const from = [...e.pos] as Vec3;
      const d = 1.23 * scale;
      engine.run([{ op: 'move', id: 'k', to: { rel: 'near', of: 'player' }, dest: [from[0] + d, 0, from[2]] } as never]);
      tick(engine, 3);
      const gone = Math.hypot(e.pos[0] - from[0], e.pos[2] - from[2]);
      expect(gone).toBeCloseTo(d, 3);
      // 1.23 m on 7 cm wheels: 17.57 radians (1007 degrees), the same at twice the size over twice the way
      for (const w of wheelsOf(scooter)) expect(engine.world.transient.get('k')!.wheels![w.name]).toBeCloseTo(1.23 / 0.07, 1);
    }
  });
});

describe('wings', () => {
  it('the fairy and the angel flap, hover and fly by their wing parts', () => {
    for (const w of ['fairy', 'angel']) {
      const f = fig(w);
      const wings = gaitOf(f)!.wings;
      expect(wings.length, w).toBe(2);
      expect(clipForGesture(f, 'flap')).toBe('flap');
      const range = (name: string) => {
        const seen: number[] = [];
        for (let t = 0; t < 1.2; t += 0.05) {
          const v = samplePose(f, name, t).j[wings[0].part];
          seen.push(v ? v[wings[0].flap.i] : 0);
        }
        return Math.max(...seen) - Math.min(...seen);
      };
      expect(range('flap'), w).toBeGreaterThan(40);
      expect(range('hover'), w).toBeGreaterThan(40);
      // left and right beat as mirror images
      const p = samplePose(f, 'flap', 0.4).j;
      const [l, r] = [wings.find((x) => x.side === 'l')!, wings.find((x) => x.side === 'r')!];
      expect(p[l.part][l.flap.i] * l.flap.sign).toBeCloseTo(-p[r.part][r.flap.i] * r.flap.sign, 5);
      const a = new Animator(f, () => 0.5);
      expect(a.play('flap')).toBe('flap');
      a.setAirborne(true);
      a.setSpeed(0);
      expect(a.locomotion).toBe('hover');
    }
    // a bird keeps its own flap; a dragon its own hover
    expect(clipsOf(fig('duck')).get('flap')!.dur).toBe(1.6);
    expect(clipsOf(fig('dragon')).get('hover')!.dur).toBe(1);
    // a wingless person flaps their arms (a penguin costume's flippers)
    const man = fig('man');
    expect(clipForGesture(man, 'flap')).toBe('flap');
    expect(samplePose(man, 'flap', 0.8).j.armL[2]).toBeGreaterThan(40);
  });
});

describe('NO_CLIP', () => {
  it('warns for a gesture whose clip the figure lacks, never for the whole-body moves', () => {
    const engine = makeEngine(emptyWorld());
    const events: EngineEvent[] = [];
    engine.on((e) => events.push(e));
    engine.run([spawn('d', 'dog', { rel: 'front' }, {}, 'animal', 0.6), spawn('m', 'man', { rel: 'left' }, {}, 'human', 1.78), spawn('f', 'fairy', { rel: 'right' }, {}, 'humanoid', 0.25)]);
    tick(engine, 1);
    const noClip = () => events.filter((e) => e.type === 'warn' && e.code === 'NO_CLIP');
    for (const name of ['hop', 'wobble', 'shake', 'spin', 'bounce', 'fall_over', 'pulse']) engine.run([{ op: 'anim', id: 'd', name } as never]);
    engine.run([{ op: 'anim', id: 'm', name: 'wave' } as never, { op: 'anim', id: 'f', name: 'flap' } as never, { op: 'anim', id: 'm', name: 'flap' } as never, { op: 'anim', id: 'd', name: 'wag' } as never]);
    tick(engine, 3);
    expect(noClip()).toEqual([]);
    // a dog cannot clap
    engine.run([{ op: 'anim', id: 'd', name: 'clap' } as never]);
    tick(engine, 0.2);
    expect(noClip().length).toBe(1);
    expect((noClip()[0] as { msg: string }).msg).toContain('clap');
  });
});

describe('the engine clip', () => {
  it('a move keeps the walk clip in the transient, its phase advanced by distance over the sampled stride', () => {
    const engine = makeEngine(emptyWorld());
    engine.run([spawn('m', 'man', { rel: 'front' }, {}, 'human', 1.78)]);
    tick(engine, 1);
    const e = engine.world.get('m')!;
    const from = [...e.pos] as Vec3;
    engine.run([{ op: 'move', id: 'm', to: { rel: 'near', of: 'player' }, dest: [from[0], 0, from[2] + 6] } as never]);
    tick(engine, 2);
    const c = engine.world.transient.get('m')!.clip!;
    expect(c.name).toBe('walk');
    const gone = Math.hypot(e.pos[0] - from[0], e.pos[2] - from[2]);
    expect(c.phase).toBeCloseTo(gone / strideOf(fig('man'), 'walk'), 2);
    expect(c.rate).toBeCloseTo(1.4 / strideOf(fig('man'), 'walk'), 3);
    tick(engine, 4);
    // arrived: the clip is gone, and the view stands again
    expect(engine.world.transient.get('m')!.clip).toBeUndefined();
  });

  it('the animator follows the engine clip, cross-fading from where it stood', () => {
    const man = fig('man');
    const a = new Animator(man, () => 0.5);
    expect(a.follow({ name: 'walk', phase: 0.25 })).toBe(true);
    a.update(0.5);
    expect(a.locomotion).toBe('walk');
    const want = samplePose(man, 'walk', 0.25 * clipsOf(man).get('walk')!.dur).j.legL!;
    expect(a.pose().j.legL![0]).toBeCloseTo(want[0], 5);
    expect(a.follow(null)).toBe(false);
    a.setSpeed(0);
    expect(a.locomotion).toBe('idle');
  });
});

describe('warming gaits', () => {
  it('works out each living figure once, a little at a time, without touching the world', async () => {
    const { warmGaits } = await import('../../src/shared/engine/gait');
    const { Engine } = await import('../../src/shared/engine/index');
    const { presetWorld } = await import('../../src/shared/engine/presets');
    const { digest } = await import('../../src/shared/engine/digest');
    const e = new Engine(presetWorld('village', 'warm-gaits', () => null, () => null, undefined, 0));
    const before = digest(e.world);
    let total = 0;
    for (let i = 0; i < 200; i++) total += warmGaits(e, 0);
    expect(total).toBeGreaterThan(0);
    expect(warmGaits(e, 5)).toBe(0);
    expect(digest(e.world)).toBe(before);
  });
});
