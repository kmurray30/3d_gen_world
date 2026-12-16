/**
 * The arithmetic of the GPU particles (effects.ts), kept free of the renderer so it can be tested: how a source's
 * size sets its particles' size and rate, how one budget is shared among every source when many burn at once,
 * and where a particle is at an age (the same sum the vertex shader does).
 */

/** How big a source is drawn: its height, its width and its depth in metres. */
export interface SourceSize {
  h: number;
  w: number;
  d: number;
}

/**
 * How a source's size scales its particles (only for effects that grow with what makes them, like fire): `size`
 * multiplies each particle's size and `rate` how many it makes a second. A slice of bread burns with a small
 * flame, a person with a body of flames, a house from its whole front: sizes by the square root of the source's
 * face (its widest side times its height), rates by the face itself.
 */
export function sourceScale(s: SourceSize): { size: number; rate: number } {
  const face = Math.max(0, Math.max(s.w, s.d) * s.h);
  const side = Math.sqrt(face);
  return {
    size: clamp(0.35 + 0.4 * side, 0.3, 2.2),
    rate: clamp(0.4 + 0.25 * face, 0.4, 12),
  };
}

/**
 * The share of their wanted rate every source gets this frame. `demand` is how many particles all sources would
 * keep alive at their full rate (rate times mean life, summed); `capacity` is the ring's size. Under the budget
 * everyone gets all of it; over it, everyone gets the same fraction, so a town on fire thins out evenly instead
 * of some fires going out. (Each source also keeps a small minimum rate of its own: see `sourceRate`.)
 */
export function budgetShare(demand: number, capacity: number, headroom = 0.85): number {
  if (!(demand > 0)) return 1;
  return Math.min(1, (capacity * headroom) / demand);
}

/** A source's rate under the budget: its share of its full rate, never below a floor that keeps it drawn. */
export function sourceRate(full: number, share: number, floor: number): number {
  return Math.max(full * share, Math.min(full, floor));
}

/** Thinned out, particles grow a little to cover the same area (up to 1.8 times at a tenth of the rate). */
export function thinnedSize(share: number): number {
  return share >= 1 ? 1 : clamp(1 / Math.sqrt(Math.max(1e-3, share)), 1, 1.8);
}

export interface Motion {
  start: [number, number, number];
  vel: [number, number, number];
  gravity: number;
  drag: number;
  phase: number;
  sway: boolean;
  /** Stop at this height on the way down (rain and spray land on the ground); null to fall through. */
  floor: number | null;
}

/**
 * Where a particle is `age` seconds after its birth: its start, plus its velocity slowed by drag
 * ((1 − e^(−drag·t)) / drag; plain t without drag), minus gravity's ½·g·t², with a sideways sway for snow and
 * hearts, and resting on its floor. The vertex shader in effects.ts does exactly this.
 */
export function particleAt(m: Motion, age: number): [number, number, number] {
  const travel = m.drag > 0 ? (1 - Math.exp(-m.drag * age)) / m.drag : age;
  let x = m.start[0] + m.vel[0] * travel;
  let y = m.start[1] + m.vel[1] * travel - 0.5 * m.gravity * age * age;
  const z = m.start[2] + m.vel[2] * travel;
  if (m.sway) x += (Math.cos(m.phase) - Math.cos(age * 3 + m.phase)) * (0.4 / 3);
  if (m.floor !== null) y = Math.max(y, m.floor);
  return [x, y, z];
}

/** Opacity over a particle's life (t = age / life): whole for most of it, fading out over the last 30%. */
export function fadeAt(t: number): number {
  return t < 0.7 ? 1 : Math.max(0, 1 - (t - 0.7) / 0.3);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
