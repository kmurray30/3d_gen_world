/**
 * Wheels turn wherever a thing moves (design §7.5): every metre a thing travels adds distance ÷ (r × scale)
 * radians to each of its `wheel` anchors' spin, accumulated and never wrapped, so a wheel rolls exactly as far as
 * the thing goes. Every move calls `turnWheels` once per step with the distance it moved (signed: backing up
 * turns them back): move tasks, rolls, the traffic cars and the player's driving. The view adds the turns to the
 * wheel parts (`addWheelTurns`), on top of whatever else poses them.
 */
import type { Figure, Vec3 } from '../figure/types';
import { anchorsOf } from '../figure/anchors';
import { restGeometry } from '../figure/kinds';
import { turnAbout } from '../figure/gaits';
import { apply } from '../figure/math';
import type { WorldModel } from './world';

const DEG = 180 / Math.PI;

export interface WheelSpin {
  /** The wheel anchor's name: the key of its turn in `Transient.wheels`. */
  name: string;
  /** Its host part, turned by the spin. */
  on: string;
  /** Radius at scale 1, metres. */
  r: number;
  /** The host's Euler angle that turns it about its axle, signed so a positive spin rolls it forward (+z). */
  i: 0 | 1 | 2;
  sign: 1 | -1;
}

const memo = new WeakMap<Figure, WheelSpin[]>();

/** A figure's wheels that roll it forward: axles across its length (a caster turned sideways does not count). */
export function wheelsOf(fig: Figure): WheelSpin[] {
  let list = memo.get(fig);
  if (list) return list;
  list = [];
  const g = restGeometry(fig);
  for (const a of anchorsOf(fig).list) {
    if (a.type !== 'wheel' || !a.on) continue;
    const f = g.frames.get(a.on);
    if (!f) continue;
    const axle = a.n ? apply(f.R, a.n) : ([1, 0, 0] as Vec3);
    // rolling forward turns a wheel about up × forward = +x (its contact point stays still on the ground)
    if (Math.abs(axle[0]) < 0.5) continue;
    const t = turnAbout(fig, a.on, axle[0] >= 0 ? axle : [-axle[0], -axle[1], -axle[2]]);
    if (t.fit < 0.7) continue;
    list.push({ name: a.name, on: a.on, r: Math.max(0.005, a.m?.r ?? 0.1), i: t.i, sign: t.sign });
  }
  memo.set(fig, list);
  return list;
}

/** Turn an entity's wheels for `dist` metres travelled forward (negative: backward) at `scale`. */
export function turnWheels(world: WorldModel, id: string, fig: Figure | null | undefined, dist: number, scale = 1): void {
  if (!fig || !dist || !Number.isFinite(dist)) return;
  const list = wheelsOf(fig);
  if (!list.length) return;
  const tr = world.trans(id);
  const turns = (tr.wheels ??= {});
  const s = Math.max(1e-3, scale);
  for (const w of list) turns[w.name] = (turns[w.name] ?? 0) + dist / (w.r * s);
}

/** Add wheel turns (radians, by anchor name) to a pose's joint turns, copying each turn it changes. */
export function addWheelTurns(fig: Figure, turns: Readonly<Record<string, number>> | undefined, j: Record<string, Vec3>): void {
  if (!turns) return;
  for (const w of wheelsOf(fig)) {
    const rad = turns[w.name];
    if (!rad) continue;
    const v: Vec3 = j[w.on] ? [...j[w.on]] : [0, 0, 0];
    v[w.i] += w.sign * rad * DEG;
    j[w.on] = v;
  }
}
