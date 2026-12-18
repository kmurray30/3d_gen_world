/**
 * How a thing is held: a grip AND which way it points (design §1.3, "As built: held things point the right way").
 *
 * A held thing used to be placed by its grip alone: the grip went on the hand and the thing kept the way it stands
 * on a table. A sword stands on its point, so it hung point-down from every fist, through the holder's legs, and its
 * swing was a fist going up and down with a blade dangling under it. The rule now:
 *
 * - **grip**: where the hand closes (the handle's grip anchor, §1.4). A thing with no handle is still held at its
 *   middle, resting against the hand, as it stands (a ball, the cheese, a phone).
 * - **axis**: from the grip to the business end, worked out from the figure's parts: the far end of a handle that runs
 *   along the thing's length (a blade, a hammer's head, a torch's lamp, an umbrella's canopy).
 * - **style**, from what is at that end:
 *   - `up`: kept the way it stands, its axis to the sky: anything with an opening (a cup, a bottle, a bucket: open
 *     end up, nothing spills), a flame (a candle, a lantern), a canopy or a sail (an umbrella, a flag), a handle that
 *     is a loop or a bail rather than a rod (a lantern, a bag), a thing gripped in its middle;
 *   - `swing`: a blade or a tool head comes out of the thumb side of the fist, 30° on toward the knuckles, its edge or
 *     face along the forearm: forward and down from an arm hanging at the side, up and forward from a forearm held
 *     out, back over the shoulder in a wind-up. It turns with the hand, so a strike swings it;
 *   - `aim`: a lamp or a nozzle points where the forearm points (a torch's beam, a hose).
 *
 * In the first-person viewmodel's ready stance (a pose of its own, the forearms at whatever slope fits the screen)
 * a swung thing stands up out of the fist leaning 20° forward and an aimed one points into the view.
 *
 * Held at the chest (in both arms) or in a mouth, a swung or aimed thing lies across, its business end to the
 * holder's left; an `up` thing stands as it stands. Pure arithmetic of
 * the figure and the holder's posed frames: the engine places the thing by it (transform.ts) and every view draws
 * it so (the world, the player's third-person avatar, the first-person viewmodel), so they agree.
 */
import type { Vec3 } from './types';
import type { Figure } from './types';
import { apply, mul, transpose, type M3 } from './math';
import { anchorPosed, anchorRest, anchorsOf, type FigAnchor } from './anchors';
import { anchorWorld, framesOf, poseStateOf, restFacing, type PosedEntity } from './pose';
import { boxSize, kindOf, restGeometry } from './kinds';

export type HoldStyle = 'up' | 'swing' | 'aim';

export interface HoldSpec {
  style: HoldStyle;
  /** The handle's grip anchor: the hand closes here. */
  grip: FigAnchor;
  /** Unit, figure space: from the grip toward the business end. */
  axis: Vec3;
  /** Unit, figure space, square to `axis`: the edge of a blade, the face of a head, a lamp's top. */
  side: Vec3;
  /** The business end's rest point (figure space), or null for a thing held `up` as it stands. */
  end: Vec3 | null;
  /** Why it is held so (the audit prints it). */
  why: string;
}

/** The swing style's lean from the thumb side of the fist toward the knuckles (degrees). */
export const SWING_LEAN = 30;
/** In the first-person ready stance a swung thing stands up out of the fist leaning this far forward (degrees). */
export const READY_LEAN = 20;

const UP: Vec3 = [0, 1, 0];
const FRONT: Vec3 = [0, 0, 1];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 1, 0];
};
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const along = (a: Vec3, k: number, b: Vec3, m: number): Vec3 => [a[0] * k + b[0] * m, a[1] * k + b[1] * m, a[2] * k + b[2] * m];
/** `a` with its part along unit `d` taken out, made unit (or `fallback` when nothing is left). */
const square = (a: Vec3, d: Vec3, fallback: Vec3): Vec3 => {
  const r = along(a, 1, d, -dot(a, d));
  return Math.hypot(r[0], r[1], r[2]) > 1e-6 ? unit(r) : fallback;
};
/** A rotation about y by `deg` (the way toWorldAxes turns a figure to its facing). */
export function yawM(deg: number): M3 {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}
/** The rotation taking the frame (a, b, a × b) to (c, d, c × d); a ⟂ b and c ⟂ d, all unit. */
function frameTo(a: Vec3, b: Vec3, c: Vec3, d: Vec3): M3 {
  const A = [a, b, cross(a, b)], C = [c, d, cross(c, d)];
  // R = C · Aᵀ, with the frames as columns
  const R: M3 = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) R[i * 3 + j] += C[k][i] * A[k][j];
  return R;
}

const grips = new WeakMap<Figure, FigAnchor | null>();
/** The grip a thing is held by: a handle's or a held item's (none: it is held at its middle). A creature is held by
 *  its body, never by what it holds itself (a baby by its rattle). */
export function gripOf(fig: Figure): FigAnchor | undefined {
  let g = grips.get(fig);
  if (g === undefined) grips.set(fig, (g = fig.rig === 'prop' ? (anchorsOf(fig).list.find((a) => a.type === 'grip' && (a.kind === 'handle' || a.kind === 'held_item')) ?? null) : null));
  return g ?? undefined;
}

const specs = new WeakMap<Figure, HoldSpec | null>();

/** How a thing with a handle is held (null: it has none, and is held at its middle as it stands). */
export function holdSpec(fig: Figure): HoldSpec | null {
  let s = specs.get(fig);
  if (s === undefined) specs.set(fig, (s = deriveSpec(fig)));
  return s;
}

function deriveSpec(fig: Figure): HoldSpec | null {
  const grip = gripOf(fig);
  if (!grip) return rodSpec(fig);
  const up = (why: string): HoldSpec => ({ style: 'up', grip, axis: UP, side: FRONT, end: null, why });
  const opened = openEnded(fig);
  if (opened) return up(opened);
  const g = restGeometry(fig);
  const all = g.all;
  const k = longest(boxSize(all));
  // the handle must be a rod along the thing's length (a hilt, a haft), not a loop or a bail across its top
  const hb = grip.on ? g.world.get(grip.on) : undefined;
  if (!hb) return up('no handle part');
  const hs = boxSize(hb);
  const hk = longest(hs);
  const second = Math.max(...hs.filter((_, i) => i !== hk));
  if (hk !== k || hs[hk] < 1.8 * second) return up('a loop or a bail of a handle: hangs as it stands');
  const gp = anchorRest(fig, grip);
  const toLo = gp[k] - all.min[k], toHi = all.max[k] - gp[k];
  if (Math.max(toLo, toHi) < 1.5 * Math.min(toLo, toHi)) return up('gripped in its middle');
  return pointing(fig, grip, gp, k, toHi > toLo, '');
}

/** Why a thing is held as it stands whatever its shape: an opening (open end up) or a flame (flame up); else ''. */
function openEnded(fig: Figure): string {
  const list = anchorsOf(fig).list;
  if (list.some((a) => a.type === 'mouth' || a.type === 'inside' || a.type === 'slot')) return 'an opening: open end up';
  if (list.some((a) => (a.type === 'emit' || a.type === 'light') && a.kind === 'flame')) return 'a flame: flame up';
  return '';
}

const longest = (s: Vec3): 0 | 1 | 2 => (s[0] >= s[1] && s[0] >= s[2] ? 0 : s[1] >= s[2] ? 1 : 2);

/** A thing gripped at `gp` whose business end is the far end of its length (axis `k`, toward +k when `hi`): how
 *  it points, from what is at that end. */
function pointing(fig: Figure, grip: FigAnchor, gp: Vec3, k: 0 | 1 | 2, hi: boolean, rod: string): HoldSpec {
  const g = restGeometry(fig);
  const all = g.all;
  const size = boxSize(all);
  const axis: Vec3 = [0, 0, 0];
  axis[k] = hi ? 1 : -1;
  const end: Vec3 = [gp[0], gp[1], gp[2]];
  end[k] = hi ? all.max[k] : all.min[k];
  // its edge or face: the wider of its other two extents (front first on a tie)
  const others = [0, 1, 2].filter((i) => i !== k);
  const wide = size[others[0]] > size[others[1]] + 1e-6 ? others[0] : size[others[1]] > size[others[0]] + 1e-6 ? others[1] : others.includes(2) ? 2 : others[1];
  const side: Vec3 = [0, 0, 0];
  side[wide] = 1;
  // what is at the far end (the last part of its length) says how it points
  const reach = Math.abs(end[k] - gp[k]);
  const atEnd = new Set<string>();
  for (const p of fig.parts) {
    const b = g.world.get(p.name);
    const kind = kindOf(fig, p.name);
    if (!b || !kind) continue;
    const c = (b.min[k] + b.max[k]) / 2;
    if ((c - gp[k]) * axis[k] > reach * 0.6) atEnd.add(kind);
  }
  if (atEnd.has('sail') || atEnd.has('flap')) return { style: 'up', grip, axis, side, end, why: `${rod}a canopy or a sail: to the sky` };
  if (atEnd.has('lamp') || atEnd.has('nozzle') || atEnd.has('screen')) return { style: 'aim', grip, axis, side, end, why: `${rod}a lamp or a nozzle: where the forearm points` };
  return { style: 'swing', grip, axis, side, end, why: `${rod}a blade or a head: out of the top of the fist` };
}

/** How long a thing must be against its width (and at least how long, metres) to be held by one end as a tool. */
const ROD = 2.5;
const ROD_MIN = 0.15;
/** How far in from its end a rod is gripped at most (metres): a staff by its end, not a fifth of the way up. */
const GRIP_IN = 0.1;

/**
 * A long thin tool with no handle part (a hammer, a broom, a nail drawn as plain solids; a blade, a shaft, a
 * nozzle, a lamp or a tip among its parts, and no clothing, food, body or stand): held by the end away
 * from its business end, which is its tip if it has one, else its heavier end (the end whose cross-section is the
 * bigger: a hammer's head, a broom's bristles); the grip near the other end. Null for
 * anything else (held at its middle as it stands), and for a rod whose ends cannot be told apart.
 */
function rodSpec(fig: Figure): HoldSpec | null {
  if (fig.rig !== 'prop' || openEnded(fig)) return null;
  // a tool, a weapon or a stick: a blade, a shaft, a nozzle or a lamp, or a tip; never clothing or food
  const kinds = new Set(fig.parts.map((p) => kindOf(fig, p.name)));
  if (['garment', 'hat', 'shoe', 'food', 'liquid', 'body', 'surface', 'seat', 'base'].some((x) => kinds.has(x as never))) return null;
  if (!['blade', 'post', 'nozzle', 'lamp'].some((x) => kinds.has(x as never)) && !anchorsOf(fig).list.some((a) => a.type === 'tip')) return null;
  const g = restGeometry(fig);
  const all = g.all;
  const size = boxSize(all);
  const k = longest(size);
  const L = size[k];
  const second = Math.max(...size.filter((_, i) => i !== k));
  if (L < ROD * second || L < ROD_MIN) return null;
  const lo = all.min[k];
  // the biggest cross-section among the parts in each end third
  let aLo = 0, aHi = 0;
  for (const p of fig.parts) {
    const b = g.world.get(p.name);
    if (!b || p.scale === 0 || p.only === 'paper') continue;
    const s = boxSize(b);
    const area = s.reduce((m, v, i) => (i === k ? m : m * Math.max(v, 1e-4)), 1);
    const t = ((b.min[k] + b.max[k]) / 2 - lo) / L;
    if (t < 1 / 3) aLo = Math.max(aLo, area);
    if (t > 2 / 3) aHi = Math.max(aHi, area);
  }
  const tip = anchorsOf(fig).list.find((a) => a.type === 'tip');
  let hi: boolean;
  if (tip) hi = anchorRest(fig, tip)[k] > lo + L / 2;
  else if (Math.abs(aHi - aLo) > 0.25 * Math.max(aHi, aLo)) hi = aHi > aLo;
  else return null;
  // the grip: near the other end (a fifth of its length in, at most a hand's breadth), in the middle of what is there
  const back = Math.min(0.2 * L, GRIP_IN);
  const at = hi ? lo + back : lo + L - back;
  const near = { min: [Infinity, Infinity, Infinity] as Vec3, max: [-Infinity, -Infinity, -Infinity] as Vec3 };
  for (const p of fig.parts) {
    const b = g.world.get(p.name);
    if (!b || p.scale === 0 || b.min[k] > at + 0.1 * L || b.max[k] < at - 0.1 * L) continue;
    for (let i = 0; i < 3; i++) {
      near.min[i] = Math.min(near.min[i], b.min[i]);
      near.max[i] = Math.max(near.max[i], b.max[i]);
    }
  }
  const ctr = [0, 1, 2].map((i) => (all.min[i] + all.max[i]) / 2) as Vec3;
  const P: Vec3 = [0, 1, 2].map((i) => (i === k ? at : Number.isFinite(near.min[i]) ? (near.min[i] + near.max[i]) / 2 : ctr[i])) as Vec3;
  const u = [0, 1, 2].map((i) => (size[i] > 1e-9 ? (P[i] - ctr[i]) / size[i] : 0)) as Vec3;
  const grip: FigAnchor = { name: 'grip', type: 'grip', on: '', u, n: [0, 0, 1], src: 'derived' } as FigAnchor;
  return pointing(fig, grip, P, k, hi, 'a rod with no handle: ');
}

/** Holder anchor types a thing is held at by its grip (design §1.3). */
export const HOLDS = new Set(['hand', 'chest', 'mouth']);

export interface HeldPlacement {
  spec: HoldSpec;
  /** Where the grip is held, from the holder's feet, world axes (metres): the anchor's point (at the chest, out in
   *  front of it by the thing's depth). */
  at: Vec3;
  /** The thing's figure space to world axes (its facing included; unscaled). */
  R: M3;
  /** The grip's point in the thing's figure space (as posed): it goes on `at`. */
  grip: Vec3;
  /** The thing's feet point from the holder's feet, world axes. */
  feet: Vec3;
}

/**
 * Where a thing held by its handle is, and how it is turned: its grip on the holder's anchor `a` (a hand, the chest,
 * a mouth), pointing as its HoldSpec says from the holder's pose now. Null for a thing with no handle (held at its
 * middle as it stands) or an anchor that does not hold.
 */
export function heldPlacement(holder: PosedEntity, hfig: Figure, a: FigAnchor, child: PosedEntity, cfig: Figure, ready = false): HeldPlacement | null {
  if (!HOLDS.has(a.type)) return null;
  const spec = holdSpec(cfig);
  if (!spec) return null;
  const R = heldTurn(holder, hfig, a, child, cfig, spec, ready);
  const w = anchorWorld(holder, hfig, a);
  let at = w.at;
  const grip = anchorPosed(cfig, spec.grip, framesOf(child, cfig)).at;
  const k = child.scale;
  if (a.type === 'chest' && w.n) {
    // against the chest, not in it: out along its normal by as far as the thing reaches back from its grip
    const all = restGeometry(cfig).all;
    let back = 0;
    for (const x of [all.min[0], all.max[0]]) for (const y of [all.min[1], all.max[1]]) for (const z of [all.min[2], all.max[2]]) {
      back = Math.max(back, -dot(apply(R, [x - grip[0], y - grip[1], z - grip[2]]), w.n) * k);
    }
    at = along(at, 1, w.n, back);
  }
  const g = apply(R, grip);
  return { spec, at, R, grip, feet: [at[0] - g[0] * k, at[1] - g[1] * k, at[2] - g[2] * k] };
}

/** Where a thing held by its handle stands once let go (from the holder's feet, world axes): its grip left where
 *  the hand had it, the thing back the way it stands (so it does not jump to where its turned feet were). */
export function releasedFeet(p: HeldPlacement, child: PosedEntity, cfig: Figure): Vec3 {
  const g = apply(yawM(restFacing(child, cfig)), p.grip);
  const k = child.scale;
  return [p.at[0] - g[0] * k, p.at[1] - g[1] * k, p.at[2] - g[2] * k];
}

/** The holder's hand as posed, world axes: its palm's normal and the forearm's way (elbow to wrist), or null. */
export function handFrame(holder: PosedEntity, hfig: Figure, a: FigAnchor): { n: Vec3; f: Vec3 } | null {
  const n = anchorWorld(holder, hfig, a).n ?? [0, 0, 1];
  const part = a.on ? hfig.parts.find((p) => p.name === a.on) : undefined;
  if (!part?.parent) return null;
  const frames = framesOf(holder, hfig);
  const h = frames.get(part.name), e = frames.get(part.parent);
  if (!h || !e) return null;
  const d: Vec3 = [h.T[0] - e.T[0], h.T[1] - e.T[1], h.T[2] - e.T[2]];
  if (Math.hypot(d[0], d[1], d[2]) < 1e-6) return null;
  const F = yawM(restFacing(holder, hfig));
  return { n: unit(n), f: unit(apply(F, d)) };
}

/** The turn (figure space to world axes) of a thing held by its handle at anchor `a`, by its spec. */
export function heldTurn(holder: PosedEntity, hfig: Figure, a: FigAnchor, child: PosedEntity, cfig: Figure, spec: HoldSpec, ready = false): M3 {
  const own = yawM(restFacing(child, cfig));
  const front = apply(own, FRONT);
  const upright = (): M3 => frameTo(spec.axis, square(FRONT, spec.axis, spec.side), UP, square(front, UP, [0, 0, 1]));
  if (spec.style === 'up') return spec.axis === UP ? own : upright();
  if (a.type === 'chest' || a.type === 'mouth') {
    // across the arms or the mouth (a rifle carried in both arms, a dog's stick), its business end to the holder's
    // left, so the hand that takes it to swing has it by the handle
    const across = apply(yawM(restFacing(holder, hfig)), [1, 0, 0]);
    return frameTo(spec.axis, square(spec.side, spec.axis, FRONT), across, UP);
  }
  const hand = handFrame(holder, hfig, a);
  if (!hand) return upright();
  const { f } = hand;
  // swung freely (engine/swing.ts): it runs on along the swing's line from the shoulder, its edge in the plane of
  // the sweep, so the arm's arc is the blade's (a slash is a fan from the shoulder, a chop comes down over it)
  const swung = ready ? undefined : poseStateOf(holder)?.swing;
  if (swung) {
    const d = unit(apply(yawM(restFacing(holder, hfig)), swung));
    return frameTo(spec.axis, spec.side, d, square(cross(UP, d), d, square(front, d, [1, 0, 0])));
  }
  if (ready) {
    // the first-person ready stance: a blade straight up out of the fist leaning READY_LEAN forward, a lamp into the
    // view (the stance's forearms come in from the corners at whatever slope fits the screen; leaning a long thing
    // back from there would take it past the eye)
    const F = yawM(restFacing(holder, hfig));
    const fwd = apply(F, FRONT);
    if (spec.style === 'aim') return frameTo(spec.axis, spec.side, fwd, UP);
    const l = (READY_LEAN * Math.PI) / 180;
    const d = unit(along(UP, Math.cos(l), fwd, Math.sin(l)));
    return frameTo(spec.axis, spec.side, d, square(fwd, d, f));
  }
  if (spec.style === 'aim') return frameTo(spec.axis, spec.side, f, square(UP, f, front));
  const d = swingWay(f, apply(yawM(restFacing(holder, hfig)), [-1, 0, 0]));
  return frameTo(spec.axis, spec.side, d, square(f, d, front));
}

/**
 * The way a swung thing points out of a fist whose forearm runs along `f` (world axes), the holder's right being
 * `right`: the forearm turned a quarter up about the holder's right (an arm hanging: forward; a forearm held out:
 * up; an arm raised overhead: back over the shoulder, the wind-up), then SWING_LEAN on toward the knuckles. An arm
 * held straight out to the side has no such quarter turn: it points up. Not the hand's own roll, which a reach's IK
 * leaves as it falls (a fist overhead would point a blade sideways through the head).
 */
export function swingWay(f: Vec3, right: Vec3, leanDeg = SWING_LEAN): Vec3 {
  const q = cross(right, f);
  const m = Math.hypot(q[0], q[1], q[2]);
  const d0 = unit(along(q, 1, UP, Math.max(0, 0.5 - m)));
  const lean = (leanDeg * Math.PI) / 180;
  return unit(along(square(d0, f, d0), Math.cos(lean), f, Math.sin(lean)));
}

/**
 * The top of a fist (world axes): the way a thing held in it with no handle rests out of it (a ball, the cheese, a
 * bottle held by its middle), the swing's way with no lean: forward from an arm hanging, up from a forearm held out,
 * back from an arm raised overhead, never in toward the holder's head as the palm of a raised hand may face. Null for
 * a holder whose hand has no forearm.
 */
export function fistTop(holder: PosedEntity, hfig: Figure, a: FigAnchor): Vec3 | null {
  if (a.type !== 'hand') return null;
  // swung freely (engine/swing.ts): it leads the fist along the swing's line
  const swung = poseStateOf(holder)?.swing;
  if (swung) return unit(apply(yawM(restFacing(holder, hfig)), swung));
  const hand = handFrame(holder, hfig, a);
  return hand ? swingWay(hand.f, apply(yawM(restFacing(holder, hfig)), [-1, 0, 0]), 0) : null;
}

/**
 * A thrown thing in flight along `dir` (world axes): a swung or aimed thing turned to fly business end first (a
 * sword point first, its flat to the sky), or null for anything else (it flies as it stands). It turns about the
 * middle of its box (figure space), which the view puts where that middle is unturned.
 */
export function flightTurn(fig: Figure, dir: Vec3): { R: M3; pivot: Vec3 } | null {
  const spec = holdSpec(fig);
  if (!spec || spec.style === 'up' || Math.hypot(dir[0], dir[1], dir[2]) < 1e-6) return null;
  const d = unit(dir);
  const b = restGeometry(fig).all;
  const pivot: Vec3 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  return { R: frameTo(spec.axis, spec.side, d, square(UP, d, [1, 0, 0])), pivot };
}

/** A turn's inverse applied to a world direction (the thing's own axes of it). */
export function intoThing(R: M3, v: Vec3): Vec3 {
  return apply(transpose(R), v);
}

/** Compose two turns (a then b). */
export const thenTurn = (b: M3, a: M3): M3 => mul(b, a);
