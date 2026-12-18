/**
 * First-person arms are always sane (universal rule 16, "my arms still do crazy things in 1st person"): the arms the
 * client draws (engine/viewmodel.ts, drawn by render/first-person.ts) are recorded frame by frame at the fixed step
 * over the player's acts in the Phase 1 demo, on a phone held upright and on a laptop (scripts/lib/fp-arms.ts; the
 * report is `npx tsx scripts/fp-arms-audit.ts out.md`), and none of them may:
 *
 * - stretch an arm past its length, or snap (a hand crossing more than an eighth of the screen in a frame at 30 fps);
 * - put an elbow or a hand at or behind the eye, a shoulder in the view, or an elbow above the shoulder-wrist line;
 * - reach further than a metre ahead (drawn over everything, an arm must stay an arm's length from the eye), draw a
 *   hand taller than 40% of the screen, or cover more than 30% of it;
 * - show an empty hand that does nothing (at rest the hands are out of sight; a hand holding something is low at
 *   its side), or keep a hand that does something out of the view;
 * - let what the hands hold come loose of the hand, point the wrong way, or cover more than 45% of the screen.
 *
 * And what is done with a thing held, or to the player, shows: a lit candle held to the newspaper, the watering can
 * filled, poured and tipped empty (tipping in the hand), a fork pushed into the toaster (the zap jolts the hands).
 */
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { ACT_LINGER, ArmsViewmodel, actingHands, joltOf } from '../../src/shared/engine/viewmodel';
import { armsFigure, stanceHold } from '../../src/shared/figure/arm-stance';
import { apply } from '../../src/shared/figure/math';
import { getFigure } from '../../src/shared/figure/items';
import { STEP_S } from '../../src/shared/engine/index';
import { FP_LENSES, LIMITS, crazies, ndc, recordActs, stanceFor, summary, viewmodelArms, worst, type ActRow } from '../../scripts/lib/fp-arms';
import { demoTargets } from '../../scripts/lib/animated';
import type { Vec3 } from '../../src/shared/types';
import { thing, world } from './program-helpers';

/** The acts with anything crazy, as lines (empty when all are sane). */
const crazy = (rows: ActRow[]) =>
  rows.flatMap((r) =>
    Object.entries(r.tallies)
      .map(([lens, t]) => [lens, crazies(t)] as const)
      .filter(([, c]) => Object.keys(c).length)
      .map(([lens, c]) => `${r.kind}: ${r.what}${r.held ? ` [carrying ${r.held}]` : ''} (${lens}): ${JSON.stringify(c)}`),
  );

/** Each piece in turn, letting the worker's messages through between them. */
async function piecewise<T>(list: readonly T[], fn: (x: T) => ActRow[]): Promise<ActRow[]> {
  const rows: ActRow[] = [];
  for (const x of list) {
    rows.push(...fn(x));
    await new Promise((r) => setImmediate(r));
  }
  return rows;
}

const man = getFigure('man')!;
const phone = FP_LENSES[0];

describe('first-person arms: the viewmodel', () => {
  it('rests empty hands out of sight, and holds the hand that holds something exactly in the stance', () => {
    for (const lens of FP_LENSES) {
      const stance = stanceFor(man, lens);
      const vm = new ArmsViewmodel();
      let now = vm.step(stance, lens, {}, { L: false, R: false }, STEP_S);
      for (const s of ['L', 'R'] as const) expect(ndc(now.joints[s].hand, lens)![1], `${lens.name} ${s}`).toBeLessThan(-1.1);
      for (let i = 0; i < 30; i++) now = vm.step(stance, lens, {}, { L: false, R: true }, STEP_S);
      expect(now.hands.R.qGoal).toEqual([...stance.q.R, 0]);
      now.hands.R.q.slice(0, 3).forEach((v, k) => expect(v).toBeCloseTo(stance.q.R[k], 0));
      expect(ndc(now.joints.L.hand, lens)![1]).toBeLessThan(-1.1);
    }
  });

  it("brings a hand the body points with up into the view smoothly, keeps it there while it does, and lowers it after", () => {
    const e = world(thing('m', 'man'));
    const s = e.open(undefined, 'point');
    e.append(s, { op: 'anim', id: 'm', name: 'point' });
    e.seal(s);
    const vm = new ArmsViewmodel();
    const stance = stanceFor(man, phone);
    let prev: Vec3 | null = null;
    let seenAt = -1;
    let busy = 0;
    for (let i = 0; i < 90; i++) {
      e.step();
      const acting = actingHands(e.world.get('m')!);
      if (acting.R) busy = i;
      const now = vm.step(stance, phone, acting, { L: false, R: false }, STEP_S);
      const q = ndc(now.joints.R.hand, phone);
      if (q && seenAt < 0 && Math.abs(q[0]) < 0.95 && Math.abs(q[1]) < 0.95) seenAt = i;
      if (prev && q) {
        const p = ndc(prev, phone)!;
        expect(Math.hypot(q[0] - p[0], q[1] - p[1]) / 2).toBeLessThan(LIMITS.snap);
      }
      prev = now.joints.R.hand;
    }
    expect(busy).toBeGreaterThan(5);
    // in the view within a third of a second of starting
    expect(seenAt).toBeGreaterThanOrEqual(0);
    expect(seenAt).toBeLessThan(12);
    // and out of it again once the point is over (and its linger)
    expect(ndc(prev!, phone)![1]).toBeLessThan(-1);
    expect(busy + ACT_LINGER / STEP_S).toBeLessThan(90);
  });

  it('keeps a hand that does something in bursts up, rather than bobbing in and out of the view', () => {
    const vm = new ArmsViewmodel();
    const stance = stanceFor(man, phone);
    const up: Vec3 = [0, 0.1, 0.6];
    const ys: number[] = [];
    for (let i = 0; i < 90; i++) ys.push(ndc(vm.step(stance, phone, i >= 10 && i % 9 < 3 ? { R: up } : {}, { L: false, R: false }, STEP_S).joints.R.hand, phone)![1]);
    // once up, it stays in the view
    const first = ys.findIndex((y) => y > -0.9);
    expect(first).toBeGreaterThan(0);
    expect(Math.min(...ys.slice(first + 10))).toBeGreaterThan(-0.95);
  });
});

describe('first-person arms: what is done with a thing held, or to the player', () => {
  it('jolts both hands up into the view and shakes them when the player themselves is zapped, then lowers them', () => {
    expect(joltOf({ type: 'anim', id: 'player', name: 'shake', times: 3 })).toBeGreaterThan(0.5);
    expect(joltOf({ type: 'anim', id: 'woman_1', name: 'shake', times: 3 })).toBe(0);
    const stance = stanceFor(man, phone);
    const vm = new ArmsViewmodel();
    vm.step(stance, phone, {}, { L: false, R: false }, STEP_S);
    vm.jolt(joltOf({ type: 'anim', id: 'player', name: 'shake', times: 3 }));
    const ys: number[] = [];
    const rs: number[] = [];
    for (let i = 0; i < 60; i++) {
      const now = vm.step(stance, phone, {}, { L: false, R: false }, STEP_S);
      ys.push(Math.min(ndc(now.joints.L.hand, phone)![1], ndc(now.joints.R.hand, phone)![1]));
      rs.push(ndc(now.joints.R.hand, phone)![1]);
    }
    // both up in the view within a third of a second, shaking while the jolt lasts (never by an eighth of the
    // screen in a frame), down out of sight after
    expect(Math.min(...ys.slice(10, 25))).toBeGreaterThan(-0.95);
    const shook = rs.slice(10, 25).slice(1).map((y, i) => y - rs[10 + i]);
    expect(shook.some((d) => d > 0.02) && shook.some((d) => d < -0.02)).toBe(true);
    expect(Math.max(...shook.map(Math.abs))).toBeLessThan(2 * LIMITS.snap);
    expect(ys[59]).toBeLessThan(-1.1);
  });

  it('tips what a hand holds with the hand when it turns of its own (a pour), its top away from the eye', () => {
    const arms = armsFigure(man);
    const stance = stanceFor(man, phone);
    const armsE = { ...thing('arms', 'man'), word: arms.key, pose: stance.pose };
    for (const word of ['cup', 'watering can', 'bucket']) {
      const fig = getFigure(word)!;
      const item = { ...thing('x', word), scale: 1 / stance.scale };
      const flat = stanceHold(armsE, arms, item, fig, false, stance.scale, 0);
      const tipped = stanceHold(armsE, arms, item, fig, false, stance.scale, 75);
      expect(tipped.turn, word).not.toBeNull();
      const up = apply(tipped.turn!.R, [0, 1, 0]);
      const was = flat.turn ? apply(flat.turn.R, [0, 1, 0]) : [0, 1, 0];
      // up has turned toward the front (+z in the arms figure: ahead of the eye) by about the tip
      expect(up[2] - was[2], word).toBeGreaterThan(0.8);
      expect(up[1], word).toBeLessThan(0.4);
    }
  });
});

describe('first-person arms over every act in the demo (phone and laptop)', () => {
  for (const avatar of ['man', 'boy']) {
    it(`idling, looking up, down and round, a walk of their own, sitting, picking up and carrying each holdable (${avatar})`, () => {
      const rows = recordActs(() => viewmodelArms(), { targets: [], probes: ['sword', 'cup'], avatar });
      expect(rows.length).toBeGreaterThan(60);
      expect(crazy(rows)).toEqual([]);
      // what is done with fire, water and a live slot is seen being done
      for (const what of ['light the newspaper', 'fill the watering can at the well', 'pour water on the chair', 'push a fork into the toaster (zapped)']) {
        const row = rows.find((r) => r.what === what);
        expect(row, what).toBeDefined();
        for (const lens of FP_LENSES) expect(row!.tallies[lens.name].busy && row!.tallies[lens.name].seen, `${what} (${lens.name})`).toBe(true);
      }
    }, 300000);
  }

  for (const held of [undefined, 'sword', 'cup']) {
    it(`every button, ${held ? `carrying a ${held}` : 'empty-handed'}`, async () => {
      const rows = await piecewise(demoTargets(), (t) => recordActs(() => viewmodelArms(), { basics: false, carry: false, empty: !held, probes: held ? [held] : [], targets: [t] }));
      // (empty-handed there are fewer than there were: a thing's tool acts wait until it is held, universal rule 18)
      expect(rows.length).toBeGreaterThan(held ? 150 : 200);
      expect(crazy(rows)).toEqual([]);
      const w = worst(rows);
      for (const lens of FP_LENSES) {
        expect(w[lens.name].stretch).toBeLessThan(LIMITS.stretch);
        expect(w[lens.name].snap).toBeLessThan(LIMITS.snap);
        expect(w[lens.name].far).toBeLessThan(LIMITS.far);
        expect(w[lens.name].cover).toBeLessThan(LIMITS.cover);
      }
      expect(Object.keys(summary(rows))).toEqual([]);
    }, 300000);
  }
});
