/**
 * Getting somewhere round what is in the way (design: "As built (collision)"). A walker heads straight for where it
 * is going; when that is shut (a wall, a table, someone in the way) it picks a side and keeps the obstacle on that
 * hand, hugging it (a "bug" walker), until the way straight there is open again from somewhere nearer than where it
 * was stopped. Every step is pushed out of what it touches (collide.ts `pushOut`), so it slides along whatever it
 * meets. A pushed or rolled thing does not steer: it stops at what it hits. All of it is plain arithmetic on the
 * world as it stands, so a replay goes the same way.
 */
import type { Entity, Vec3 } from '../types';
import type { WorldModel } from './world';
import { pushOut, type MoverBody } from './collide';

/** A walker's step is open when nothing pushes it back by more than this share of it; a pushed thing's when at least
 *  `OPEN` of it goes the way it was meant (it slides along what it grazes). */
const CLEAR = 0.15;
const OPEN = 0.5;
/** Turns tried, in degrees from the heading, while going round something: toward it first, so it hugs it. */
const SWEEP = [-30, 0, 30, 60, 90, 120, 150, 180];
const PICK = [30, 60, 90, 120, 150];
/** Turning toward it this many steps in a row is a whole turn round nothing: there is nothing left to go round. */
const LOST = 360 / 30;
/** It gives up when in `STILL_S` seconds it got less than `STILL_K` of the way it tried to go. */
const STILL_S = 2;
const STILL_K = 0.15;

/** A walk going round things may take this many times as long as the straight way, and this many seconds more (out
 *  of a room by its door, round a house) before it stops trying. */
export const DETOUR = 4;
export const DETOUR_S = 8;

function turn(x: number, z: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  return [x * c - z * s, x * s + z * c];
}

export class Steer {
  /** Which hand the obstacle is kept on while going round it: 0 going straight, else 1 or -1. */
  private side = 0;
  /** How far from where it is going it was when the way was shut. */
  private hitDist = Infinity;
  private hx = 0;
  private hz = 0;
  /** Sharpest turns in a row: going round nothing, so there is nothing left to go round. */
  private sharp = 0;
  private clock = 0;
  /** How far it has tried to go, and where it stood, every half second. */
  private asked = 0;
  private readonly marks: Array<[number, number, number]> = [];
  /** The way straight on was shut on the last step. */
  blocked = false;
  /** It has had to go round something (or stop at it) on the way. */
  detoured = false;
  /** It has not got anywhere for a while. */
  stuck = false;
  /** What is near enough to touch this step (looked up once for all the headings it tries). */
  private near: readonly Entity[] = [];

  constructor(
    private readonly world: WorldModel,
    private readonly e: Entity,
    readonly body: MoverBody,
    /** `steer` goes round what is in the way; `stop` (a push, a roll) does not. */
    private readonly mode: 'steer' | 'stop' = 'steer',
  ) {}

  /** Where a step of `s` metres along (dx, dz) ends after pushing out, and whether it went the way it was meant. */
  private probe(dx: number, dz: number, s: number): { q: Vec3; open: boolean } {
    const p = this.e.pos;
    const q: Vec3 = [p[0] + dx * s, p[1], p[2] + dz * s];
    const push = pushOut(this.world, this.e, this.body, q, this.near);
    if (this.mode === 'steer') return { q, open: Math.hypot(push.x, push.z) <= CLEAR * s };
    const along = (q[0] - p[0]) * dx + (q[2] - p[2]) * dz;
    return { q, open: along >= OPEN * s };
  }

  /**
   * Move the thing toward (x, z) by up to `step` metres (its feet height is the caller's). Returns how far it went
   * in x and z. `blocked` says whether the way straight there was shut; `stuck` whether it has stopped getting
   * anywhere.
   */
  advance(x: number, z: number, step: number, dt: number): [number, number] {
    const p = this.e.pos;
    const dx = x - p[0], dz = z - p[2];
    const dist = Math.hypot(dx, dz);
    this.blocked = false;
    if (dist < 1e-6 || step <= 0) return [0, 0];
    const s = Math.min(step, dist);
    const wx = dx / dist, wz = dz / dist;
    this.near = this.world.grid.near(p[0], p[2], this.body.r + this.body.len + s);
    let to: Vec3 | null = null;
    if (this.mode === 'stop') {
      const d = this.probe(wx, wz, s);
      this.blocked = !d.open;
      to = d.q;
    } else {
      if (this.side) {
        // the way straight there is open again from nearer than where it was shut: leave the obstacle (from anywhere
        // else it could be the way back into a room it is finding the door out of)
        if (dist < this.hitDist - 0.05) {
          const d = this.probe(wx, wz, s);
          if (d.open) [to, this.side] = [d.q, 0];
        }
        if (!to) {
          this.blocked = true;
          to = this.follow(s) ?? this.probe(wx, wz, s).q;
        }
      } else {
        const d = this.probe(wx, wz, s);
        if (d.open) to = d.q;
        else {
          this.blocked = true;
          to = this.pick(wx, wz, s, dist, x, z) ?? d.q;
        }
      }
    }
    if (this.blocked) this.detoured = true;
    const mx = to[0] - p[0], mz = to[2] - p[2];
    p[0] = to[0];
    p[2] = to[2];
    this.asked += s;
    this.watch(dt);
    return [mx, mz];
  }

  /** The way is shut: choose the hand that turns least to get past (the nearer end of a tie, then the right). */
  private pick(wx: number, wz: number, s: number, dist: number, x: number, z: number): Vec3 | null {
    let best: { side: number; k: number; d: number; q: Vec3; h: [number, number] } | null = null;
    for (const side of [1, -1])
      for (let k = 0; k < PICK.length; k++) {
        const h = turn(wx, wz, side * PICK[k]);
        const d = this.probe(h[0], h[1], s);
        if (!d.open) continue;
        const left = Math.hypot(x - d.q[0], z - d.q[2]);
        if (!best || k < best.k || (k === best.k && left < best.d - 1e-9)) best = { side, k, d: left, q: d.q, h };
        break;
      }
    if (!best) return null;
    this.side = best.side;
    this.hitDist = dist;
    [this.hx, this.hz] = best.h;
    this.sharp = 0;
    return best.q;
  }

  /** Going round: the first open heading turning from toward the obstacle away from it. */
  private follow(s: number): Vec3 | null {
    for (let i = 0; i < SWEEP.length; i++) {
      const h = turn(this.hx, this.hz, this.side * SWEEP[i]);
      const d = this.probe(h[0], h[1], s);
      if (!d.open) continue;
      [this.hx, this.hz] = h;
      this.sharp = i === 0 ? this.sharp + 1 : 0;
      // turning hard round and round: nothing is there any more (it walked off, or it was gone round)
      if (this.sharp >= LOST) [this.side, this.hitDist] = [0, Infinity];
      return d.q;
    }
    return null;
  }

  /** Every half second, how far it got in the last two seconds against how far it tried to go. */
  private watch(dt: number): void {
    this.clock += dt;
    if (this.clock < 0.5 - 1e-9) return;
    this.clock -= 0.5;
    const p = this.e.pos;
    this.marks.push([p[0], p[2], this.asked]);
    if (this.marks.length <= STILL_S / 0.5) return;
    const [ox, oz, asked] = this.marks.shift()!;
    this.stuck = Math.hypot(p[0] - ox, p[2] - oz) < STILL_K * (this.asked - asked);
  }
}
