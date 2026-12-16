/**
 * The 1b changes players notice in whole-body moves and footprints (design §8.1): moves scale with the thing's
 * height h, turns wrap at the end of the script that made them, a thing is airborne above a quarter of its height,
 * footprints come from the figure's box, and lights switch in every look (§8.3).
 */
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { Engine } from '../../src/shared/engine/index';
import { bodyHeight, crownHeight, footprintRadius, renderWidth, spriteWidth } from '../../src/shared/engine/sizing';
import { getFigure, withFigures } from '../../src/shared/figure/items';
import { A, withAct } from '../../src/shared/figure/act';
import type { Step } from '../../src/shared/schema';
import type { Figure } from '../../src/shared/figure/types';
import type { Entity, World } from '../../src/shared/types';
import { ToonFigure } from '../../src/client/render/figure/toon';
import { PaperFigure } from '../../src/client/render/figure/paper';
import { airborneFrom } from '../../src/client/render/figure/view';

function thing(id: string, word: string, scale = 1, pos: [number, number, number] = [0, 0, 0]): Entity {
  const f = getFigure(word)!;
  return { id, word, label: word, sprite: { file: null, w: 1, h: 1 }, pos, flip: false, scale, heightM: f.heightM, tilt: 0, state: {}, effects: [], kind: 'object', solid: false, massClass: 'light', huge: false, createdAt: 0, yaw: 0 };
}

function engineWith(...entities: Entity[]): Engine {
  const w: World = { slug: 't', rev: 1, player: { pos: [0, 0, 30], yaw: 0, pitch: 0 }, entities, createdAt: 0 };
  const e = new Engine({ ...w, seed: 3 });
  e.idle.enabled = false;
  return e;
}

/** Play steps as the thing `id`'s own (as a click would). */
function play(e: Engine, id: string, steps: Step[]): void {
  e.run(e.prepareAct(e.world.get(id)!, steps));
}

const DT = 1 / 60;
/** Run for `s` seconds, sampling after every tick. */
function sample<T>(e: Engine, s: number, f: () => T): T[] {
  const out: T[] = [];
  for (let t = 0; t < s; t += DT) {
    e.update(DT);
    out.push(f());
  }
  return out;
}
const close = (a: number, b: number, tol = 0.02) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

describe('height h: the crown, else the box', () => {
  it('measures the top of the head at rest, not wings or a pitchfork', () => {
    expect(crownHeight(getFigure('man')!)).toBeCloseTo(1.754, 2);
    expect(crownHeight(getFigure('fairy')!)).toBeCloseTo(0.221, 2);
    const farmer = getFigure('farmer')!;
    expect(crownHeight(farmer)).toBeCloseTo(1.804, 2);
    expect(farmer.heightM).toBeGreaterThan(2.2);
    expect(crownHeight(getFigure('dog')!)).toBeCloseTo(0.581, 2);
    // a thing with no head is as tall as its box
    expect(crownHeight(getFigure('toaster')!)).toBe(getFigure('toaster')!.heightM);
  });

  it('a thing’s h is its figure’s, times its scale; a word without a figure uses its drawn height', () => {
    expect(bodyHeight(thing('m', 'man', 2))).toBeCloseTo(2 * 1.754, 2);
    const sprite = { ...thing('x', 'man'), word: 'no such figure', heightM: 1.3, scale: 2 };
    expect(bodyHeight(sprite)).toBeCloseTo(2.6, 6);
  });
});

describe('whole-body moves scale with h', () => {
  const peak = (word: string, name: 'hop' | 'shake' | 'bounce', axis: 0 | 1, scale = 1) => {
    const e = engineWith(thing('t', word, scale));
    play(e, 't', [A.anim(name, 1, 't')]);
    return { h: bodyHeight(e.world.get('t')!), max: Math.max(...sample(e, 0.7, () => Math.abs(e.world.trans('t').ofs[axis]))) };
  };

  it('a hop is 0.4 h, within 4 cm and 2.4 m', () => {
    const dog = peak('dog', 'hop', 1);
    expect(close(dog.max, 0.4 * dog.h)).toBe(true);
    const fairy = peak('fairy', 'hop', 1);
    expect(fairy.max).toBeCloseTo(0.088, 2);
    const dragon = peak('dragon', 'hop', 1);
    expect(dragon.max).toBeGreaterThan(1);
    expect(close(dragon.max, 0.4 * dragon.h)).toBe(true);
    expect(peak('dragon', 'hop', 1, 4).max).toBeCloseTo(2.4, 2);
    expect(peak('butterfly', 'hop', 1).max).toBeCloseTo(0.04, 3);
  });

  it('a shake is 0.06 h with no 15 cm cap; a bounce 0.03 h', () => {
    const big = peak('man', 'shake', 0, 3);
    expect(big.max).toBeGreaterThan(0.2);
    expect(big.max).toBeLessThanOrEqual(0.06 * big.h + 1e-9);
    expect(big.max).toBeGreaterThan(0.06 * big.h * 0.85);
    const dog = peak('dog', 'bounce', 1);
    expect(close(dog.max, 0.03 * dog.h)).toBe(true);
  });

  it('flying away rises 6 h; the fly bob is 0.08 h', () => {
    const e = engineWith(thing('d', 'dog'), thing('f', 'fairy', 1, [3, 0, 0]));
    const h = bodyHeight(e.world.get('d')!);
    play(e, 'd', [A.remove('d', 'fly_away')]);
    const ys = sample(e, 1.3, () => e.world.get('d')?.pos[1] ?? NaN).filter((y) => !Number.isNaN(y));
    expect(Math.max(...ys)).toBeGreaterThan(6 * h * 0.9);
    expect(Math.max(...ys)).toBeLessThanOrEqual(6 * h + 1e-9);
    const fh = bodyHeight(e.world.get('f')!);
    play(e, 'f', [A.move('f', { rel: 'near', of: 'player', dist: 'far' }, { speed: 'walk', style: 'fly' })]);
    const bob = Math.max(...sample(e, 2, () => Math.abs(e.world.trans('f').ofs[1])));
    expect(bob).toBeGreaterThan(0.08 * fh * 0.8);
    expect(bob).toBeLessThanOrEqual(0.08 * fh + 1e-9);
  });

  it('a figure is drawn airborne above a quarter of its height', () => {
    expect(airborneFrom(getFigure('fairy')!, 1)).toBeCloseTo(0.055, 3);
    expect(airborneFrom(getFigure('dragon')!, 1)).toBeCloseTo(0.649, 2);
    expect(airborneFrom(getFigure('dragon')!, 2)).toBeCloseTo(1.298, 2);
  });
});

describe('turns wrap at the end of the script that made them', () => {
  it("the kick scooter's wheels roll 980 degrees out and all the way back, with no jump", () => {
    const e = engineWith(thing('s', 'kick scooter'));
    e.act('s');
    const r = sample(e, 2.4, () => e.world.get('s')!.pose?.wheelF?.r?.[0] ?? 0);
    const top = r.indexOf(Math.max(...r));
    expect(r[top]).toBeCloseTo(980, 0);
    const back = r.slice(top);
    for (let i = 1; i < back.length; i++) expect(back[i]).toBeLessThanOrEqual(back[i - 1] + 1e-9);
    expect(Math.min(...back)).toBeGreaterThanOrEqual(0);
    expect(e.world.get('s')!.pose?.wheelF).toBeUndefined();
  });

  const spinner = (steps: Step[]): Figure => withAct({ ...getFigure('toaster')!, key: 'spin test' }, { click: [steps] });

  it('a part spun a whole turn is at rest when the click ends, so the next click spins it again', () => {
    const fig = spinner([A.pose('body', { rot: [0, 360, 0], dur: 1 })]);
    withFigures([fig], () => {
      const e = engineWith({ ...thing('t', 'toaster'), word: 'spin test' });
      for (let click = 0; click < 2; click++) {
        e.act('t');
        const y = sample(e, 1.2, () => e.world.get('t')!.pose?.body?.r?.[1] ?? 0);
        // from rest, all the way round
        expect(Math.min(...y.slice(0, 5))).toBeLessThan(30);
        expect(Math.max(...y)).toBeGreaterThan(300);
        expect(e.world.get('t')!.pose?.body).toBeUndefined();
      }
    });
  });

  it('a turn back to rest after whole turns does not unwind them', () => {
    const fig = spinner([A.pose('body', { rot: [360, 0, 0], dur: 0.5 }), A.pose('body', { rot: [0, 0, 0], move: [0, 0.1, 0], dur: 0.5 }), A.pose('body', { move: [0, 0, 0], dur: 0.2 })]);
    withFigures([fig], () => {
      const e = engineWith({ ...thing('t', 'toaster'), word: 'spin test' });
      e.act('t');
      const x = sample(e, 1.4, () => e.world.get('t')!.pose?.body?.r?.[0] ?? 0);
      const top = x.indexOf(Math.max(...x));
      expect(x[top]).toBeCloseTo(360, 0);
      // the next pose starts from rest: no sample after the loop goes backwards through it
      expect(x.slice(top + 1).every((v) => v === 0 || v === 360)).toBe(true);
      expect(e.world.get('t')!.pose?.body).toBeUndefined();
    });
  });
});

describe('footprints come from the figure’s box', () => {
  it('a lamp post stands on its base; a bus and a car are as long as they are; a man is a man', () => {
    const r = (word: string, scale = 1) => footprintRadius(thing('x', word, scale));
    expect(r('man')).toBeCloseTo(0.29, 1);
    expect(r('car')).toBeCloseTo(1.69, 1);
    expect(r('lamppost')).toBeLessThan(0.3);
    // no 4 m cap: a bus is longer than that
    expect(r('bus')).toBeGreaterThan(3.4);
    expect(r('man', 2)).toBeCloseTo(2 * r('man'), 6);
    const fig = getFigure('car')!;
    expect(renderWidth(thing('x', 'car'))).toBeCloseTo(2 * fig.halfW, 6);
  });

  it('a word without a figure keeps the picture’s width', () => {
    const e = { ...thing('x', 'man'), word: 'no such figure', heightM: 1, sprite: { file: null, w: 2, h: 1 } };
    expect(renderWidth(e)).toBe(spriteWidth(e));
    expect(footprintRadius(e)).toBeCloseTo(0.7, 6);
  });
});

/** Just enough of a 2D canvas for the paper look to draw into (node has none). */
function fakeDocument(): void {
  const any: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : any),
    apply: () => any,
    set: () => true,
  });
  (globalThis as { document?: unknown }).document = {
    createElement: () => ({ width: 0, height: 0, getContext: () => any, style: {} }),
  };
}

describe('lights switch in every look', () => {
  const material = (look: { pickables: Array<{ userData: object }> }, i: number) => (look.pickables[i] as unknown as { material: unknown }).material;

  it("the lamp's bulb lights and goes out in the 3D and origami looks", () => {
    const fig = getFigure('lamp')!;
    for (const mode of ['toon', 'origami'] as const) {
      const look = new ToonFigure(fig, 'l', mode);
      expect(look.lightParts).toEqual(['bulb']);
      const i = fig.parts.filter((p) => p.only !== 'paper').findIndex((p) => p.name === 'bulb');
      const lit = material(look, i);
      look.setLit('bulb', false);
      const unlit = material(look, i);
      expect(unlit).not.toBe(lit);
      look.setLit('bulb', true);
      expect(material(look, i)).toBe(lit);
      look.dispose();
    }
  });

  it("the lamp's bulb lights and goes out on paper", () => {
    fakeDocument();
    try {
      const fig = getFigure('lamp')!;
      const look = new PaperFigure(fig, 'l');
      expect(look.lightParts).toEqual(['bulb']);
      const i = fig.parts.filter((p) => p.only !== 'toon').findIndex((p) => p.name === 'bulb');
      const lit = material(look, i) as { color: { getHex(): number } };
      look.setLit('bulb', false);
      const unlit = material(look, i) as { color: { getHex(): number } };
      expect(unlit).not.toBe(lit);
      expect(unlit.color.getHex()).toBeLessThan(lit.color.getHex());
      look.setLit('bulb', true);
      expect(material(look, i)).toBe(lit);
    } finally {
      delete (globalThis as { document?: unknown }).document;
    }
  });
});
