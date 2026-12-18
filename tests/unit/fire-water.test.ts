/**
 * Fire and water are physical (universal rules 13 and 14; owner: "holding a candle to something close enough can
 * also light it on fire", "add a watering can so I can put stuff out; have it actually need to be filled and be
 * able to be emptied"). The kernel's flame heat lights what a flame is held against, by distance and time, and does
 * not light what is merely near (a candle on a table by a newspaper, a fireplace walked past, a candle carried
 * through a room); liquid containers fill at water, pour it out and are empty after, and water puts fires out.
 * Sweeps: every flame source in the catalog, every liquid container in the catalog.
 */
import { describe, expect, it } from 'vitest';
import { STEP_S, type Engine } from '../../src/shared/engine/index';
import { anchorsOf } from '../../src/shared/figure/anchors';
import { figureKeys, getFigure } from '../../src/shared/figure/items';
import { figureOfEntity, thingAnchorWorld } from '../../src/shared/engine/transform';
import { footprintRadius, renderHeight } from '../../src/shared/engine/sizing';
import { figureProps } from '../../src/shared/props/figureProps';
import type { Props } from '../../src/shared/props/schema';
import { planActions, runAction } from '../../src/shared/engine/player-actions';
import { flameEmit, flameLit } from '../../src/shared/sim/flame';
import { fillOf, isLiquidContainer } from '../../src/shared/sim/liquids';
import { moverOf } from '../../src/shared/engine/offers';
import { canLift } from '../../src/shared/program/rel';
import { boxSize, restGeometry } from '../../src/shared/figure/kinds';
import { FLAME_D0_MAX, FLAME_D0_MIN } from '../../src/shared/sim/materials';
import { demoWorld } from '../../src/shared/demo-world';
import { Engine as EngineClass } from '../../src/shared/engine/index';
import type { Vec3 } from '../../src/shared/types';
import type { Step2 } from '../../src/shared/program/schema';
import { run, settle, thing, world } from './program-helpers';

/** Step until `pred` holds (at most `limit` s); the seconds it took, or null. */
function until(e: Engine, pred: () => boolean, limit = 30): number | null {
  for (let t = 0; t < limit; t += STEP_S) {
    if (pred()) return t;
    e.step();
  }
  return pred() ? limit : null;
}
/** Start a command of v2 steps (it plays as the engine steps). */
function cmd(e: Engine, steps: Step2[]): void {
  const s = e.open(undefined, 'test');
  for (const st of steps) e.append(s, st);
  e.seal(s);
}
const onFire = (e: Engine, id: string) => e.world.get(id)?.state.on_fire === true;
const labels = (p: ReturnType<typeof planActions>) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v!.disabled ? `(${v!.label})` : v!.label]));

/** Where a thing's (first) flame is in the world. */
function flamePoint(e: Engine, id: string): Vec3 {
  const c = e.world.get(id)!;
  const fig = figureOfEntity(c)!;
  const em = flameEmit(e.props(c) as Props)!;
  const type = em.at.slice(1);
  const a = anchorsOf(fig).list.find((x) => x.type === type)!;
  const at = thingAnchorWorld(c, fig, a, (i) => e.world.get(i)).at;
  const p = e.world.worldPos(c);
  return [p[0] + at[0], p[1] + at[1], p[2] + at[2]];
}

/** Light a flame source: a candle or a lantern is set on fire, anything else has its flame's light turned on. */
function light(e: Engine, id: string): void {
  const c = e.world.get(id)!;
  const p = e.props(c) as Props;
  const em = flameEmit(p)!;
  if (em.when === 'on_fire') e.run([{ op: 'set', id, state: { on_fire: true } }]);
  else if (em.when?.startsWith('@')) {
    const fig = figureOfEntity(c)!;
    for (const a of anchorsOf(fig).list.filter((x) => x.type === em.when!.slice(1))) c.state[`op_${moverOf(c, fig, a).part}`] = true;
  }
  e.step();
}

/** Put a thing with its near edge `gap` metres from a point, level with it (its feet just under the point). */
function besidePoint(e: Engine, id: string, at: Vec3, gap: number, dir: Vec3 = [1, 0, 0]): void {
  const t = e.world.get(id)!;
  const r = footprintRadius(t);
  t.pos = [at[0] + dir[0] * (r + gap), at[1] - Math.min(0.01, renderHeight(t) / 2), at[2] + dir[2] * (r + gap)];
}

describe('fire is physical (universal rule 13)', () => {
  it('a flame held in paper lights it in about a second, a sofa in a few; 10 cm off, nothing catches', () => {
    const cases: Array<[string, number, number, number]> = [
      ['paper', -0.01, 0.4, 2],
      ['paper', 0.02, 0.8, 3.5],
      ['sofa', -0.01, 2, 8],
    ];
    for (const [word, gap, lo, hi] of cases) {
      const e = world(thing('c', 'candle', [0, 0, 0]), thing('t', word, [3, 0, 0]));
      light(e, 'c');
      besidePoint(e, 't', flamePoint(e, 'c'), gap);
      const s = until(e, () => onFire(e, 't'), 20);
      expect(s, `${word} at ${gap}`).not.toBeNull();
      expect(s!, `${word} at ${gap}`).toBeGreaterThan(lo);
      expect(s!, `${word} at ${gap}`).toBeLessThan(hi);
    }
    for (const word of ['paper', 'newspaper', 'sofa']) {
      const e = world(thing('c', 'candle', [0, 0, 0]), thing('t', word, [3, 0, 0]));
      light(e, 'c');
      besidePoint(e, 't', flamePoint(e, 'c'), 0.1);
      expect(until(e, () => onFire(e, 't'), 60), word).toBeNull();
      expect(e.world.get('t')!.sim?.temp ?? 20).toBeLessThan(120);
    }
  });

  it('does not light from normal use: a candle on a table 30 cm from a newspaper, a fireplace walked past, a lit candle carried through a room', () => {
    // a lit candle on a table, a newspaper 30 cm along it: a minute, and nothing
    const a = world(thing('tb', 'table', [0, 0, 0]), thing('c', 'candle', [-0.3, 0.76, 0]), thing('n', 'paper', [0.2, 0.76, 0]));
    light(a, 'c');
    expect(until(a, () => onFire(a, 'n') || onFire(a, 'tb'), 60)).toBeNull();
    expect(a.world.get('c')!.state.on_fire).toBe(true);
    // a lit fireplace, a man carrying a newspaper walking past it a metre off
    const b = world(thing('f', 'fireplace', [0, 0, 0]), thing('m', 'man', [-4, 0, 1.6]), thing('n', 'paper', [-4, 1, 1.6]));
    light(b, 'f');
    expect(flameLit(b.world.get('f')!, b.props(b.world.get('f')!) as Props)).toBe(true);
    b.run([{ op: 'attach', id: 'n', to: 'm', where: 'm@hand:r' } as never]);
    b.run([{ op: 'move', id: 'm', to: { rel: 'right', of: 'f', dist: 'far' } as never, style: 'walk' }]);
    settle(b, 20);
    run(b, 2);
    expect(onFire(b, 'n')).toBe(false);
    expect(b.world.get('m')!.state.burned).not.toBe(true);
    // the player carries a lit candle across a room of things that burn, at the height and reach they carry it
    const c = world(thing('c', 'candle', [0, 0, 6]), thing('s', 'sofa', [-1.4, 0, 2]), thing('ch', 'chair', [1.2, 0, 3]), thing('n', 'paper', [1.2, 0.45, 1]));
    c.world.player.pos = [0, 0, 6.6];
    light(c, 'c');
    c.hold('c');
    for (let z = 6.6; z > -2; z -= 0.05) {
      c.world.player.pos = [0, 0, z];
      c.step();
    }
    run(c, 2);
    for (const id of ['s', 'ch', 'n']) expect(onFire(c, id), id).toBe(false);
  });

  it('heat fades once the flame is taken away', () => {
    const e = world(thing('c', 'candle', [0, 0, 0]), thing('t', 'paper', [3, 0, 0]));
    light(e, 'c');
    besidePoint(e, 't', flamePoint(e, 'c'), -0.01);
    run(e, 0.4);
    const hot = e.world.get('t')!.sim!.temp!;
    expect(hot).toBeGreaterThan(80);
    expect(onFire(e, 't')).toBe(false);
    e.world.get('t')!.pos = [3, 0, 0];
    run(e, 4);
    expect(e.world.get('t')!.sim?.temp ?? 20).toBeLessThan(25);
  });

  it('the player holds a lit candle to a newspaper: "Light newspaper" lights it, and held against it, it lights by itself', () => {
    const e = world(thing('c', 'candle', [0.3, 0, 4.9]), thing('tb', 'table', [0, 0, 4.2]), thing('n', 'newspaper', [0, 0.76, 4.2]));
    e.world.player.pos = [0, 0, 4.75];
    run(e, 0.2);
    expect(e.world.get('c')!.state.on_fire).toBe(true);
    const atCandle = planActions(e, 'c');
    expect(atCandle.hold?.label).toBe('Pick up candle');
    runAction(e, atCandle.hold!.run!);
    run(e, 0.5);
    const at = planActions(e, 'n');
    expect(labels(at).use).toBe('Light newspaper');
    runAction(e, at.use!.run!);
    const s = until(e, () => onFire(e, 'n'), 10);
    expect(s).not.toBeNull();
    expect(s!).toBeLessThan(4);
    settle(e);
    expect(e.world.player.held).toBe('c');
    // too far from it: walk closer
    const f = world(thing('c', 'candle', [0.3, 0, 7]), thing('n', 'newspaper', [0, 0, 4.2]));
    f.world.player.pos = [0, 0, 7];
    run(f, 0.2);
    f.hold('c');
    run(f, 0.5);
    expect(Object.values(labels(planActions(f, 'n')))).not.toContain('Light newspaper');
    // carried straight into something as tall as the flame (a scarecrow's straw): it catches on its own
    const g = world(thing('c', 'candle', [0, 0, 6]), thing('n', 'scarecrow', [0, 0, 4.2]));
    g.world.player.pos = [0, 0, 6];
    run(g, 0.2);
    g.hold('c');
    g.world.player.pitch = -0.2;
    let caught: number | null = null;
    for (let z = 6; z > 4.4 && caught === null; z -= 0.02) {
      g.world.player.pos = [0, 0, z];
      g.step();
      if (onFire(g, 'n')) caught = z;
    }
    if (caught === null && until(g, () => onFire(g, 'n'), 10) !== null) caught = g.world.player.pos[2];
    expect(caught).not.toBeNull();
  });

  it('a person holding a candle lights a chair with it and is not heated by it; a candle is lit from a candle', () => {
    const e = world(thing('m', 'man', [0, 0, 0]), thing('c', 'candle', [0.4, 0, 0]), thing('ch', 'chair', [1.4, 0, 0]));
    light(e, 'c');
    cmd(e, [{ op: 'call', verb: 'ignite', roles: { self: 'm', target: 'ch', tool: 'c' } }]);
    expect(until(e, () => onFire(e, 'ch'), 20)).not.toBeNull();
    expect(e.world.get('c')!.parent).toBe('m');
    expect(e.world.get('m')!.sim?.temp ?? 20).toBeLessThan(45);
    // an unlit candle held to a lit one: its wick catches
    const k = world(thing('a', 'candle', [0, 0, 0]), thing('b', 'candle', [2, 0, 0], { state: { op_flame: false } }));
    light(k, 'a');
    expect(k.world.get('b')!.state.on_fire).not.toBe(true);
    besidePoint(k, 'b', flamePoint(k, 'a'), -0.02);
    expect(until(k, () => k.world.get('b')?.state.on_fire === true, 10)).not.toBeNull();
    expect(k.world.get('b')!.state.op_flame).toBe(true);
  });

  it('a lit candle is a flame, not a fire: water puts it out for good; a doused one does not light again by itself', () => {
    const e = world(thing('c', 'candle', [0, 0, 0]));
    light(e, 'c');
    e.run([{ op: 'effect', name: 'pour', id: 'c', dur: 1.5 }]);
    expect(until(e, () => !onFire(e, 'c'), 3)).not.toBeNull();
    run(e, 5);
    expect(onFire(e, 'c')).toBe(false);
    expect(flameLit(e.world.get('c')!, e.props(e.world.get('c')!) as Props)).toBe(false);
  });

  it('sweep: every flame source in the catalog lights paper held in its flame, and not paper at a normal distance', () => {
    const words = figureKeys().filter((w) => {
      const p = figureProps(w);
      return !!p && !!flameEmit(p) && !p.flags.includes('alive') && !!getFigure(w);
    });
    expect(words.length).toBeGreaterThan(20);
    const failed: string[] = [];
    for (const w of words) {
      const near = world(thing('s', w, [0, 0, 0]), thing('t', 'paper', [30, 0, 0]));
      light(near, 's');
      if (!flameLit(near.world.get('s')!, near.props(near.world.get('s')!) as Props)) {
        failed.push(`${w}: does not light`);
        continue;
      }
      besidePoint(near, 't', flamePoint(near, 's'), -0.01);
      if (until(near, () => onFire(near, 't'), 10) === null) failed.push(`${w}: paper in its flame did not catch`);
      // a normal distance: half a metre from a small flame, more from a big one (two flame sizes)
      const far = world(thing('s', w, [0, 0, 0]), thing('t', 'paper', [30, 0, 0]));
      light(far, 's');
      const fig = getFigure(w)!;
      const em = flameEmit(figureProps(w))!;
      const a = anchorsOf(fig).list.find((x) => x.type === em.at.slice(1));
      const b = a?.on ? restGeometry(fig).world.get(a.on) : undefined;
      const d0 = b ? Math.min(FLAME_D0_MAX, Math.max(FLAME_D0_MIN, 0.5 * Math.max(...boxSize(b)))) : FLAME_D0_MIN;
      besidePoint(far, 't', flamePoint(far, 's'), Math.max(0.5, 2 * d0));
      if (until(far, () => onFire(far, 't'), 30) !== null) failed.push(`${w}: paper half a metre off caught`);
    }
    expect(failed).toEqual([]);
  });
});

describe('liquids are physical (universal rule 14)', () => {
  it('the watering can: empty, filled at water, poured on a fire (steam, out), empty again', () => {
    const e = world(thing('w', 'watering can', [0.3, 0, 5], { state: { fill: 0 } }), thing('pd', 'puddle', [1.5, 0, 4]), thing('p', 'chair', [-1.2, 0, 4]));
    e.world.player.pos = [0, 0, 5];
    expect(fillOf(e.world.get('w')!)).toBe(0);
    runAction(e, planActions(e, 'w').hold!.run!);
    run(e, 0.5);
    // nothing looked at, empty, water near: fill it; it says it is empty too
    expect(labels(planActions(e, null))).toMatchObject({ use: 'Fill watering can at puddle', extra: 'Throw watering can' });
    const atPuddle = planActions(e, 'pd');
    expect(atPuddle.use?.label).toBe('Fill watering can at puddle');
    runAction(e, atPuddle.use!.run!);
    settle(e);
    expect(fillOf(e.world.get('w')!)).toBe(1);
    expect(e.world.player.held).toBe('w');
    e.run([{ op: 'set', id: 'p', state: { on_fire: true } }]);
    run(e, 0.3);
    const steam: string[] = [];
    e.on((ev) => {
      if (ev.type === 'effect' && ev.name === 'steam') steam.push(ev.id ?? '');
    });
    const at = planActions(e, 'p');
    expect(at.use?.label).toBe('Pour water on chair');
    runAction(e, at.use!.run!);
    expect(until(e, () => !onFire(e, 'p'), 6)).not.toBeNull();
    expect(steam).toContain('p');
    settle(e);
    expect(fillOf(e.world.get('w')!)).toBe(0);
    // empty, with no water in reach: it says so, and tipping it pours nothing
    e.world.get('pd')!.pos = [30, 0, 30];
    const empty = planActions(e, null);
    expect(empty.use?.label).toBe("It's empty");
    runAction(e, empty.use!.run!);
    settle(e);
    expect(fillOf(e.world.get('w')!)).toBe(0);
  });

  it('pouring soaks a person and waters a plant; pouring out on the ground leaves a puddle', () => {
    const e = world(thing('m', 'man', [0, 0, 0]), thing('b', 'bucket', [0.4, 0, 0]), thing('g', 'girl', [1.6, 0, 0]), thing('t', 'tree', [-3, 0, 0]));
    expect(fillOf(e.world.get('b')!)).toBe(1);
    const said: string[] = [];
    e.on((ev) => {
      if (ev.type === 'say' && ev.id === 'g') said.push(ev.text);
    });
    cmd(e, [{ op: 'call', verb: 'pour', roles: { self: 'm', item: 'b', target: 'g' } }]);
    settle(e);
    expect(e.world.get('g')!.sim?.wet ?? 0).toBeGreaterThan(0.3);
    expect(said.join(' ')).toMatch(/soaked/);
    expect(fillOf(e.world.get('b')!)).toBe(0);
    // the water drawn in the bucket is gone
    expect(e.world.get('b')!.pose?.water?.s).toBeLessThan(0.01);
    // pouring again: it is filled first; with no water anywhere, they say it is empty
    cmd(e, [{ op: 'call', verb: 'pour', roles: { self: 'm', item: 'b', target: 't' } }]);
    settle(e);
    expect(e.world.get('t')!.state.watered).not.toBe(true);
    e.world.add(thing('pd', 'puddle', [0, 0, 3]));
    cmd(e, [{ op: 'call', verb: 'pour', roles: { self: 'm', item: 'b', target: 't' } }]);
    settle(e, 40);
    expect(e.world.get('t')!.state.watered).toBe(true);
    expect(fillOf(e.world.get('b')!)).toBe(0);
    // filled at the puddle, poured out on the ground: a new puddle
    const before = e.world.list().filter((x) => x.word === 'puddle').length;
    cmd(e, [{ op: 'call', verb: 'fill', roles: { self: 'm', item: 'b', source: 'pd' } }]);
    settle(e, 30);
    expect(fillOf(e.world.get('b')!)).toBe(1);
    expect(e.world.get('b')!.pose?.water?.s).toBeUndefined();
    cmd(e, [{ op: 'call', verb: 'empty', roles: { self: 'm', item: 'b' } }]);
    settle(e);
    expect(e.world.list().filter((x) => x.word === 'puddle').length).toBe(before + 1);
    expect(fillOf(e.world.get('b')!)).toBe(0);
  });

  it('in the demo: the watering can by the well starts empty, fills at the well and puts out the newspaper', () => {
    const w = demoWorld('fw', () => null, () => null, 0);
    const e = new EngineClass(w);
    e.fixedStep = true;
    e.idle.enabled = false;
    const can = e.world.list().find((x) => x.word === 'watering can')!;
    const well = e.world.list().find((x) => x.structure && x.word === 'well')!;
    const paper = e.world.list().find((x) => x.word === 'newspaper')!;
    const candle = e.world.list().filter((x) => x.word === 'candle').sort((a, b) => Math.hypot(...e.world.worldPos(a).map((v, i) => v - e.world.worldPos(paper)[i])) - Math.hypot(...e.world.worldPos(b).map((v, i) => v - e.world.worldPos(paper)[i])))[0];
    expect(fillOf(can)).toBe(0);
    expect(can.pose?.water?.s).toBeLessThan(0.01);
    // the lit candle 45 cm from the newspaper never lights it
    run(e, 20);
    expect(candle.state.on_fire).toBe(true);
    expect(paper.state.on_fire).not.toBe(true);
    const cp = e.world.worldPos(can);
    e.world.player.pos = [cp[0] - 0.8, 0, cp[2] + 0.4];
    e.hold(can.id);
    run(e, 0.5);
    const atWell = planActions(e, well.id);
    expect(atWell.use?.label).toBe('Fill watering can at well');
    runAction(e, atWell.use!.run!);
    settle(e);
    expect(fillOf(e.world.get(can.id)!)).toBe(1);
    e.run([{ op: 'set', id: paper.id, state: { on_fire: true } }]);
    const pp = e.world.worldPos(paper);
    e.world.player.pos = [pp[0], 0, pp[2] + 1.1];
    run(e, 0.3);
    const at = planActions(e, paper.id);
    expect(at.use?.label).toBe('Pour water on newspaper');
    runAction(e, at.use!.run!);
    expect(until(e, () => paper.state.on_fire !== true, 6)).not.toBeNull();
    settle(e);
    expect(fillOf(e.world.get(can.id)!)).toBe(0);
  });

  it('sweep: every liquid container in the catalog fills at water, puts a fire out, and is empty after; empty, it cannot pour', () => {
    const words = figureKeys().filter((w) => {
      const f = getFigure(w);
      if (!f || f.rig !== 'prop') return false;
      const probe = world(thing('x', w, [0, 0, 0]));
      return isLiquidContainer(probe, probe.world.get('x')!);
    });
    expect(words.length).toBeGreaterThan(20);
    for (const w of ['bucket', 'watering can', 'cup', 'bottle', 'kettle', 'bowl', 'mug']) expect(words, w).toContain(w);
    const failed: string[] = [];
    for (const w of words) {
      const e = world(thing('m', 'man', [0, 0, 0]), thing('c', w, [0.5, 0, 0], { state: { fill: 0 } }), thing('pd', 'puddle', [0, 0, 2.5]), thing('ch', 'chair', [-1.6, 0, 0]));
      if (!canLift(e, e.world.get('m')!, e.world.get('c')!)) continue;
      // empty: the player's buttons say so (no water in reach)
      e.world.player.pos = [10, 0, 10];
      e.world.get('pd')!.pos = [0, 0, 2.5];
      e.run([{ op: 'set', id: 'ch', state: { on_fire: true } }]);
      cmd(e, [{ op: 'call', verb: 'extinguish', roles: { self: 'm', target: 'ch', tool: 'c' } }]);
      const out = until(e, () => !onFire(e, 'ch'), 40);
      settle(e, 20);
      if (out === null) failed.push(`${w}: the fire was not put out`);
      else if (fillOf(e.world.get('c')!) !== 0) failed.push(`${w}: not empty after pouring`);
    }
    expect(failed).toEqual([]);
    // the player, carrying an empty one with no water in reach: "It's empty"
    for (const w of ['bucket', 'cup', 'watering can']) {
      const e = world(thing('c', w, [0.3, 0, 5], { state: { fill: 0 } }), thing('ch', 'chair', [0, 0, 4]));
      e.world.player.pos = [0, 0, 5];
      e.hold('c');
      run(e, 0.5);
      expect(planActions(e, 'ch').use?.label, w).toBe("It's empty");
    }
  });
});
