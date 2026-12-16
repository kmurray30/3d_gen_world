/**
 * Locomotion clips built per figure from its body plan (design §7.5): which parts are legs and wings comes from
 * part kinds, sides and the body-plan anchors (feet), never from part names, so a gait plays on any figure of a
 * plan, a renamed or re-proportioned one included; the body's own motion on top (arms, chest, head, tail)
 * addresses joints through the joint map (kinds.ts).
 *
 * Every legged walk has a linear stance: while a foot is down it sweeps straight back under the body at one speed,
 * so a body moving at stride ÷ cycle time leaves that foot where it is (no foot slide). Knees bend only in swing.
 * Bipeds keep the planted sole on the ground by letting the body vault over the straight stance leg (the hips are
 * lowest at the ends of a step); other plans keep the body level and slide each stance leg's top joint down by what
 * its tilt lifts the foot. Legs splayed out to the side (a spider's) swing about the vertical instead, which keeps
 * their feet at one height.
 *
 * Patterns by leg count: two legs alternate, four trot (diagonal pairs together), six walk in tripods, eight (and
 * any other count) in a wave from back to front, each side half a cycle behind the other. Fish swim and snakes
 * slither, with no feet. Wings, by kind and side, give every winged figure a flap, a hover and a flight, and a
 * fluttering run for a walker too small to step fast enough (decision 4).
 *
 * A clip's time is seconds of its nominal cycle (`dur`); the engine drives it by distance (engine/gait.ts).
 */
import type { Figure, Vec3 } from './types';
import type { Clip, Pose } from './anim';
import { anchorRest, anchorsOf } from './anchors';
import { familyOf, jointMap, partKinds, restGeometry, type PartKind } from './kinds';
import { apply, euler, mul, transpose } from './math';

const PI2 = Math.PI * 2;
const DEG = 180 / Math.PI;
const S = Math.sin;
const frac = (v: number): number => v - Math.floor(v);
const wrapPi = (v: number): number => v - PI2 * Math.round(v / PI2);
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const smooth = (a: number, b: number, v: number): number => {
  const x = clamp((v - a) / (b - a), 0, 1);
  return x * x * (3 - 2 * x);
};
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export type BodyPlan = 'biped' | 'quad' | 'bird' | 'hexapod' | 'octopod' | 'legs' | 'fish' | 'snake' | 'wings';
/** How the legs take turns. */
export type GaitPattern = 'alternate' | 'diagonal' | 'tripod' | 'wave' | 'swim' | 'slither' | 'none';

/** One Euler angle of a joint (x, y or z) and which way round it turns for the motion meant. */
export interface Turn {
  i: 0 | 1 | 2;
  sign: 1 | -1;
}

export interface Leg {
  /** The leg's top joint: it swings. */
  root: string;
  /** A joint between the root and the foot (a knee), bent in swing. */
  knee?: string;
  kneeTurn?: Turn;
  /** The ankle (a foot-kind joint): a biped's turns back so the sole stays flat. */
  ankle?: string;
  side: 'l' | 'r';
  /** 0 is the front leg on its side. */
  order: number;
  /** How the root turns to carry the foot forward (+z). */
  swing: Turn;
  /** How far the foot moves forward per radian of swing at rest, metres. */
  lever: number;
  /** Swung about the vertical (a splayed leg): the foot stays level and `lift` raises it. */
  yaw: boolean;
  lift?: Turn;
  /** World up in the root's parent frame: a level body slides its stance legs' tops down along it. */
  up: Vec3;
  /** Rest drop from the root joint to the sole, metres. */
  len: number;
  /** A level body's leg with no knee: the parts at its bottom (a paw, a duck's toes) stay level and follow the
   *  point under the hip at sole height (`pivot`, in the root's frame) as the leg turns about `axis` (its swing
   *  axis in the root's frame, forward sense). */
  feet?: Array<{ part: string; at: Vec3; turn: Turn }>;
  pivot?: Vec3;
  axis?: Vec3;
  /** A splayed leg: its sole's rest offset from the hip across (x) and along (z) the body, the sign of its swing
   *  axis's up component, and figure x in the root's parent frame (the hip slides along it so the foot does not
   *  skid sideways as the leg turns). */
  splay?: { hx: number; hz: number; ey: 1 | -1; lat: Vec3 };
  /** Where in the cycle its stance starts. */
  phase: number;
}

export interface Wing {
  part: string;
  side: 'l' | 'r';
  /** The turn about the spine (the vertical for an upright body, the long axis for a level one) that raises a left
   *  wing's tip or sweeps it back; a right wing turns the other way. */
  flap: Turn;
}

export interface Gait {
  plan: BodyPlan;
  pattern: GaitPattern;
  legs: Leg[];
  wings: Wing[];
  /** Leg length (hip to sole) at scale 1; half the body's length for legless rigs (§7.5). */
  len: number;
  /** Body length at scale 1, metres: fish and snakes measure their cycles by it. */
  body: number;
  /** A snake's segments, in chain order. */
  spine: string[];
}

const LEG_KINDS: ReadonlySet<PartKind> = new Set<PartKind>(['thigh', 'shin', 'foot']);
const memo = new WeakMap<Figure, Gait | null>();

/** The axes a joint's three Euler angles turn it about, in figure space at rest (R = Rx Ry Rz: x is the parent's
 *  x axis, y the parent's y after the turn about x, z the parent's z after both). */
export function eulerAxes(fig: Figure, part: string): [Vec3, Vec3, Vec3] {
  const g = restGeometry(fig);
  const p = fig.parts.find((q) => q.name === part);
  const pr = p?.parent ? g.frames.get(p.parent)!.R : euler(undefined);
  const r = p?.rot ?? [0, 0, 0];
  return [apply(pr, [1, 0, 0]), apply(mul(pr, euler([r[0], 0, 0])), [0, 1, 0]), apply(mul(pr, euler([r[0], r[1], 0])), [0, 0, 1])];
}

/** The joint angle whose axis lies nearest `axis` (figure space), signed so a positive turn goes about `axis`;
 *  `fit` is how well they line up (1 exactly). */
export function turnAbout(fig: Figure, part: string, axis: Vec3): Turn & { fit: number } {
  const ax = eulerAxes(fig, part);
  let best: Turn & { fit: number } = { i: 0, sign: 1, fit: -1 };
  for (const i of [0, 1, 2] as const) {
    const d = dot(ax[i], axis);
    if (Math.abs(d) > best.fit) best = { i, sign: d >= 0 ? 1 : -1, fit: Math.abs(d) };
  }
  return best;
}

/** A figure's legs, wings and pattern, worked out once per figure (null: nothing about it walks, swims or flies). */
export function gaitOf(fig: Figure): Gait | null {
  if (memo.has(fig)) return memo.get(fig)!;
  const g = deriveGait(fig);
  memo.set(fig, g);
  return g;
}

/** The Euler angle of `part` that moves point `p` most along axis `k` of figure space, signed to move it + (or −
 *  with `neg`); `reach` is metres moved per radian. */
function bestTurn(fig: Figure, part: string, p: Vec3, k: 0 | 1 | 2, skip = -1, neg = false): (Turn & { reach: number }) | undefined {
  const at = restGeometry(fig).frames.get(part)!.T;
  const ax = eulerAxes(fig, part);
  let best: (Turn & { reach: number }) | undefined;
  for (const i of [0, 1, 2] as const) {
    if (i === skip) continue;
    const c = cross(ax[i], sub(p, at))[k];
    if (Math.abs(c) > (best?.reach ?? 1e-6)) best = { i, sign: c >= 0 !== neg ? 1 : -1, reach: Math.abs(c) };
  }
  return best;
}

function deriveGait(fig: Figure): Gait | null {
  const kinds = partKinds(fig);
  const kind = (n: string | undefined): PartKind | undefined => (n ? kinds.get(n)?.kind : undefined);
  const isLeg = (n: string | undefined): boolean => {
    const k = kind(n);
    return !!k && LEG_KINDS.has(k);
  };
  const parent = new Map(fig.parts.map((p) => [p.name, p.parent]));
  const geo = restGeometry(fig);
  const set = anchorsOf(fig);
  const biped = fig.rig === 'biped';
  const legs: Leg[] = [];
  for (const a of set.list) {
    if (a.type !== 'foot') continue;
    // from the foot's part up to its first leg part (past a shoe on it), then up through leg parts and parts of no
    // kind hung among them to the topmost leg part: the hip
    let cur: string | undefined = a.on;
    while (cur && !isLeg(cur)) {
      const k = kind(cur);
      if (k && familyOf(k) === 'body') break;
      cur = parent.get(cur);
    }
    if (!cur || !isLeg(cur)) continue;
    const chain: string[] = [];
    let root = cur;
    for (; cur; cur = parent.get(cur)) {
      const k = kind(cur);
      if (k && !LEG_KINDS.has(k)) break;
      if (k) root = cur;
      chain.push(cur);
    }
    const below = chain.slice(0, chain.indexOf(root));
    const ankle = below.find((n) => kind(n) === 'foot');
    const knee = [...below].reverse().find((n) => n !== ankle && (kind(n) === 'shin' || kind(n) === 'thigh'));
    const hip = geo.frames.get(root)!.T;
    const sole = anchorRest(fig, a);
    const first = bestTurn(fig, root, sole, 2);
    if (!first) continue;
    const yaw = Math.abs(eulerAxes(fig, root)[first.i][1]) > 0.7;
    // a splayed leg swings its sole round the vertical; an upright one swings the point under the hip at sole
    // height (a biped's ankle) round the hip, and the foot follows that point
    const under: Vec3 = biped && ankle ? geo.frames.get(ankle)!.T : [hip[0], sole[1], hip[2]];
    const swing = yaw ? first : bestTurn(fig, root, under, 2);
    if (!swing) continue;
    const lift = yaw ? bestTurn(fig, root, sole, 1, swing.i) : undefined;
    // a knee folds the foot back as it bends
    const kt = knee && !yaw ? bestTurn(fig, knee, sole, 2, -1, true) : undefined;
    const p = fig.parts.find((q) => q.name === root)!;
    const pr = p.parent ? geo.frames.get(p.parent)!.R : euler(undefined);
    let feet: Leg['feet'];
    let pivot: Vec3 | undefined;
    let axis: Vec3 | undefined;
    if (!yaw && !biped && !(knee && kt)) {
      // the parts at the bottom of the leg (short, and near the ground) are its foot
      const Rt = transpose(geo.frames.get(root)!.R);
      const e = eulerAxes(fig, root)[swing.i];
      const fwd: Vec3 = [e[0] * swing.sign, e[1] * swing.sign, e[2] * swing.sign];
      const len = hip[1] - sole[1];
      feet = fig.parts
        .filter((c) => {
          if (c.parent !== root) return false;
          const b = geo.world.get(c.name)!;
          return b.max[1] - b.min[1] <= 0.35 * len && b.max[1] <= sole[1] + 0.4 * len;
        })
        .map((c) => {
          const t = turnAbout(fig, c.name, fwd);
          return { part: c.name, at: [...c.at] as Vec3, turn: { i: t.i, sign: t.sign } };
        });
      pivot = apply(Rt, sub(under, hip));
      axis = apply(Rt, fwd);
    }
    const splay = yaw ? { hx: sole[0] - hip[0], hz: sole[2] - hip[2], ey: (eulerAxes(fig, root)[swing.i][1] >= 0 ? 1 : -1) as 1 | -1, lat: apply(transpose(pr), [1, 0, 0]) } : undefined;
    legs.push({
      root,
      ...(splay ? { splay } : {}),
      ...(knee && kt ? { knee, kneeTurn: { i: kt.i, sign: kt.sign } } : {}),
      ...(biped && ankle ? { ankle } : {}),
      side: a.name.startsWith('footL') ? 'l' : 'r',
      order: 0,
      swing: { i: swing.i, sign: swing.sign },
      lever: swing.reach,
      yaw,
      ...(lift ? { lift: { i: lift.i, sign: lift.sign } } : {}),
      up: apply(transpose(pr), [0, 1, 0]),
      len: Math.max(1e-4, hip[1] - sole[1]),
      ...(feet?.length ? { feet, pivot, axis } : {}),
      phase: 0,
    });
  }
  // two foot anchors on one leg count once
  const seen = new Set<string>();
  const uniq = legs.filter((l) => (seen.has(l.root) ? false : (seen.add(l.root), true)));
  for (const side of ['l', 'r'] as const) {
    const list = uniq.filter((l) => l.side === side).sort((a, b) => geo.frames.get(b.root)!.T[2] - geo.frames.get(a.root)!.T[2]);
    list.forEach((l, i) => (l.order = i));
  }
  const n = uniq.length;
  const wings = wingsOf(fig);
  const all = geo.all;
  const body = Math.max(all.max[0] - all.min[0], all.max[2] - all.min[2], 1e-3);
  const hipLen = set.list.find((a) => a.type === 'hip')?.m?.len;
  const len = n >= 2 ? (hipLen ?? uniq.reduce((s, l) => s + l.len, 0) / n) : 0.5 * body;
  const spine = fig.rig === 'snake' ? fig.parts.filter((p) => kind(p.name) === 'segment').map((p) => p.name) : [];
  let plan: BodyPlan;
  let pattern: GaitPattern;
  if (fig.rig === 'fish') [plan, pattern] = ['fish', 'swim'];
  else if (fig.rig === 'snake' && spine.length) [plan, pattern] = ['snake', 'slither'];
  else if (n < 2) {
    if (!wings.length) return null;
    [plan, pattern] = ['wings', 'none'];
  } else if (n === 2) [plan, pattern] = [biped ? 'biped' : fig.rig === 'bird' ? 'bird' : 'legs', 'alternate'];
  else if (n === 4) [plan, pattern] = ['quad', 'diagonal'];
  else if (n === 6) [plan, pattern] = ['hexapod', 'tripod'];
  else [plan, pattern] = [n === 8 ? 'octopod' : 'legs', 'wave'];
  if (n < 2) uniq.length = 0;
  for (const l of uniq) l.phase = legPhase(l, pattern, uniq);
  return { plan, pattern, legs: uniq, wings, len, body, spine };
}

/** Where each leg's stance starts in the cycle. */
function legPhase(l: Leg, pattern: GaitPattern, legs: Leg[]): number {
  const half = l.side === 'l' ? 0 : 0.5;
  if (pattern === 'alternate') return half;
  // a trot: left front with right hind; a tripod: front and back on one side with the middle on the other
  if (pattern === 'diagonal' || pattern === 'tripod') return frac(half + (l.order % 2) * 0.5);
  // a wave: back to front along each side
  const k = legs.filter((x) => x.side === l.side).length;
  return frac(half + (k - 1 - l.order) / Math.max(1, k));
}

/** Wing-kind parts on the creature's own body (not on a hat), with the turn that flaps them. */
function wingsOf(fig: Figure): Wing[] {
  const kinds = partKinds(fig);
  const isWing = (n: string | undefined) => !!n && kinds.get(n)?.kind === 'wing';
  const geo = restGeometry(fig);
  const spine: Vec3 = fig.rig === 'biped' ? [0, 1, 0] : [0, 0, 1];
  const out: Wing[] = [];
  for (const p of fig.parts) {
    if (!isWing(p.name) || isWing(p.parent)) continue;
    const pk = p.parent ? kinds.get(p.parent)?.kind : undefined;
    if (pk && familyOf(pk) === 'wear') continue;
    const b = geo.world.get(p.name)!;
    const t = turnAbout(fig, p.name, spine);
    if (t.fit < 0.5) continue;
    out.push({ part: p.name, side: b.min[0] + b.max[0] >= 0 ? 'l' : 'r', flap: { i: t.i, sign: t.sign } });
  }
  return out;
}

/* ----- the clips ----- */

interface LegParams {
  /** Stance share of the cycle. */
  duty: number;
  /** Swing amplitude, degrees: the shortest leg's foot sweeps lever · sin(amp) either side of rest. */
  amp: number;
  /** Knee bend at mid swing, degrees. */
  knee: number;
  /** Foot lift at mid swing, leg lengths, for legs with no knee. */
  lift: number;
  /** Extra hip flex at mid swing, degrees (raises a biped's knee). */
  flex: number;
}

type Kind = 'walk' | 'run';
function paramsFor(g: Gait, kind: Kind): LegParams {
  const run = kind === 'run';
  if (g.plan === 'biped') return run ? { duty: 0.36, amp: 36, knee: 100, lift: 0, flex: 30 } : { duty: 0.5, amp: 28, knee: 62, lift: 0, flex: 14 };
  if (g.plan === 'quad') return run ? { duty: 0.4, amp: 30, knee: 70, lift: 0.2, flex: 0 } : { duty: 0.5, amp: 22, knee: 45, lift: 0.14, flex: 0 };
  if (g.pattern === 'alternate') return run ? { duty: 0.4, amp: 36, knee: 60, lift: 0.3, flex: 0 } : { duty: 0.5, amp: 30, knee: 45, lift: 0.25, flex: 0 };
  const wave = g.pattern === 'wave';
  return run ? { duty: wave ? 0.6 : 0.45, amp: 30, knee: 40, lift: 0.3, flex: 0 } : { duty: wave ? 0.75 : 0.5, amp: 25, knee: 30, lift: 0.25, flex: 0 };
}
/** A splayed leg lifts its foot by this many degrees at mid swing. */
const YAW_LIFT = 24;
/** Nominal cycle seconds: how fast a clip runs when nothing drives it by distance. */
const DUR = { walk: 0.8, run: 0.5, hopping: 0.25, fluttering: 0.25 };

const add = (j: Record<string, Vec3>, part: string | undefined, i: number, deg: number): void => {
  if (!part) return;
  const v = j[part] ?? (j[part] = [0, 0, 0]);
  v[i] += deg;
};

/** How far each foot sweeps either side of rest, metres: one for all legs, so they all plant at one ground speed. */
const sweep = (g: Gait, p: LegParams): number => Math.min(...g.legs.map((l) => l.lever)) * Math.sin(p.amp / DEG);

/** Legs at cycle phase u (0..1): turns into `j`, slides into `t`. Returns how far a biped's root drops so the
 *  planted sole stays on the ground (0 for other plans). */
function posLegs(g: Gait, p: LegParams, D: number, u: number, j: Record<string, Vec3>, t: Record<string, Vec3>): number {
  const biped = g.plan === 'biped';
  let drop = 0;
  let planted = false;
  for (const l of g.legs) {
    const ul = frac(u + l.phase);
    const stance = ul < p.duty;
    let z: number;
    let up = 0;
    if (stance) z = D * (1 - (2 * ul) / p.duty);
    else {
      // in swing the foot leaves and meets the ground still going back at the stance's speed (so it lifts and
      // lands without a skid), and comes forward in between (a smooth Hermite curve from -D to D)
      const s = (ul - p.duty) / (1 - p.duty);
      const m = (-2 * D * (1 - p.duty)) / p.duty;
      const s2 = s * s;
      z = (-4 * s2 * s + 6 * s2 - 1) * D + m * (2 * s2 * s - 3 * s2 + s);
      up = Math.sin(Math.PI * s) ** 2;
    }
    if (l.splay) {
      // round the vertical by the angle that puts the sole at z exactly, the hip sliding across to keep its x
      const { hx, hz, ey, lat } = l.splay;
      const r = Math.hypot(hx, hz);
      const d = Math.atan2(hx, hz);
      const c = Math.acos(clamp((hz + z) / r, -0.999, 0.999));
      const w1 = wrapPi(c - d);
      const w2 = wrapPi(-c - d);
      const psi = Math.abs(w1) < Math.abs(w2) ? w1 : w2;
      add(j, l.root, l.swing.i, ey * psi * DEG);
      const dx = hx * Math.cos(psi) + hz * Math.sin(psi) - hx;
      const v = t[l.root] ?? (t[l.root] = [0, 0, 0]);
      v[0] -= lat[0] * dx;
      v[1] -= lat[1] * dx;
      v[2] -= lat[2] * dx;
      if (l.lift && up) add(j, l.root, l.lift.i, l.lift.sign * YAW_LIFT * up);
      continue;
    }
    const a = Math.asin(clamp(z / l.lever, -0.98, 0.98));
    const hip = a + (p.flex / DEG) * up;
    add(j, l.root, l.swing.i, l.swing.sign * hip * DEG);
    const bend = l.knee && l.kneeTurn ? (p.knee / DEG) * up : 0;
    if (bend) add(j, l.knee, l.kneeTurn!.i, l.kneeTurn!.sign * bend * DEG);
    // the sole stays level: the ankle takes back the hip's and knee's tilt, toes up a little in swing
    if (l.ankle) add(j, l.ankle, l.swing.i, l.swing.sign * (-(hip - bend) * DEG + 8 * up));
    if (biped) {
      if (stance) {
        drop = l.lever * (Math.cos(a) - 1);
        planted = true;
      }
      continue;
    }
    // its foot stays level and goes where the point under the hip goes
    if (l.feet) {
      const k = l.axis!;
      const c = Math.cos(-hip);
      const sn = Math.sin(-hip);
      for (const f of l.feet) {
        add(j, f.part, f.turn.i, -f.turn.sign * hip * DEG);
        // the joint's offset from the pivot, turned back by the leg's turn: t = pivot + Rot(k, -hip)(at - pivot) - at
        const vx = f.at[0] - l.pivot![0], vy = f.at[1] - l.pivot![1], vz = f.at[2] - l.pivot![2];
        const kd = (k[0] * vx + k[1] * vy + k[2] * vz) * (1 - c);
        const rx = vx * c + (k[1] * vz - k[2] * vy) * sn + k[0] * kd;
        const ry = vy * c + (k[2] * vx - k[0] * vz) * sn + k[1] * kd;
        const rz = vz * c + (k[0] * vy - k[1] * vx) * sn + k[2] * kd;
        const v = t[f.part] ?? (t[f.part] = [0, 0, 0]);
        v[0] += rx - vx;
        v[1] += ry - vy;
        v[2] += rz - vz;
      }
    }
    // a level body: the stance leg's top slides down by what its tilt lifts the foot; a swinging leg with no knee
    // slides up to clear the ground
    const m = (l.knee ? 0 : p.lift * l.len * up) - (stance ? l.lever * (1 - Math.cos(a)) : 0);
    if (Math.abs(m) > 1e-9) {
      const v = t[l.root] ?? (t[l.root] = [0, 0, 0]);
      v[0] += l.up[0] * m;
      v[1] += l.up[1] * m;
      v[2] += l.up[2] * m;
    }
  }
  if (biped && !planted) {
    // a run's flight: the body arcs from one stance to the next
    const lever = g.legs[0].lever;
    const end = lever * (Math.sqrt(1 - Math.min(0.96, (D / lever) ** 2)) - 1);
    const s = clamp((frac(2 * u) - 2 * p.duty) / (1 - 2 * p.duty), 0, 1);
    drop = end + 0.05 * g.len * 4 * s * (1 - s);
  }
  return drop;
}

/** Joints for the body's motion on top of the legs, by canonical name through the joint map. */
interface BodyJoints {
  armL?: string;
  armR?: string;
  foreL?: string;
  foreR?: string;
  torso?: string;
  head?: string;
  earL?: string;
  earR?: string;
  /** Tail parts (not a hair tail on a head), root first. */
  tails: string[];
}
function bodyJoints(fig: Figure): BodyJoints {
  const jm = jointMap(fig);
  const kinds = partKinds(fig);
  const byName = new Map(fig.parts.map((p) => [p.name, p]));
  const depth = (n: string): number => {
    let d = 0;
    for (let p = byName.get(n)?.parent; p; p = byName.get(p)?.parent) d++;
    return d;
  };
  const tails = fig.parts.filter((p) => kinds.get(p.name)?.kind === 'tail' && kinds.get(p.parent ?? '')?.kind !== 'head').map((p) => p.name);
  tails.sort((a, b) => depth(a) - depth(b));
  return { armL: jm.upper_armL, armR: jm.upper_armR, foreL: jm.forearmL, foreR: jm.forearmR, torso: jm.torso, head: jm.head, earL: jm.earL, earR: jm.earR, tails };
}

/** Dragon wings folded along the back while it walks (its rig's resting fold). */
const FOLDED: Record<string, Vec3> = { wingL: [0, 62, -46], wingR: [0, -62, 46], wingTipL: [0, 70, -10], wingTipR: [0, -70, 10] };

/** The body's own motion over a cycle at phase u. */
function bodyMotion(fig: Figure, g: Gait, b: BodyJoints, kind: Kind, u: number, j: Record<string, Vec3>): void {
  const c = Math.cos(PI2 * u);
  const s2 = S(PI2 * 2 * u);
  const run = kind === 'run';
  switch (g.plan) {
    case 'biped': {
      // arms swing against the legs on their side, the chest turns with the arms, the head keeps facing forward
      const arm = run ? 42 : 24;
      add(j, b.armL, 0, arm * c);
      add(j, b.armR, 0, -arm * c);
      add(j, b.armL, 2, run ? 8 : 4);
      add(j, b.armR, 2, run ? -8 : -4);
      add(j, b.foreL, 0, run ? -85 : -16);
      add(j, b.foreR, 0, run ? -85 : -16);
      add(j, b.torso, 0, run ? 12 : 2);
      add(j, b.torso, 1, (run ? 8 : 5) * c);
      add(j, b.head, 0, run ? -8 : -2);
      add(j, b.head, 1, (run ? -6 : -4) * c);
      break;
    }
    // (a level body carries its legs: it does not pitch or roll, or the planted feet would move)
    case 'quad':
      add(j, b.head, 0, (run ? 6 : 4) * s2);
      b.tails.forEach((n, i) => add(j, n, 1, (run ? 6 : 10) * (1 + 0.2 * i) * S(PI2 * u - 0.7 * i)));
      if (run) {
        add(j, b.tails[0], 0, -20);
        add(j, b.earL, 0, -15);
        add(j, b.earR, 0, -15);
      }
      if (fig.rig === 'dragon') for (const [n, v] of Object.entries(FOLDED)) if (fig.parts.some((q) => q.name === n)) for (let i = 0; i < 3; i++) add(j, n, i, v[i]);
      break;
    case 'bird':
      // the head bobs twice a cycle; running, the wings come up for balance
      add(j, b.head, 0, 8 * s2);
      add(j, b.head, 2, 4 * c);
      if (run) for (const w of g.wings) add(j, w.part, w.flap.i, (w.side === 'l' ? 1 : -1) * w.flap.sign * (25 + 10 * s2));
      break;
    default:
      add(j, b.head, 2, 3 * c);
  }
}

function legClip(fig: Figure, g: Gait, kind: Kind): Clip {
  const p = paramsFor(g, kind);
  const D = sweep(g, p);
  const b = bodyJoints(fig);
  const dur = DUR[kind];
  const determined = kind === 'run' && g.plan === 'biped';
  return {
    name: kind,
    dur,
    loop: true,
    ...(determined ? { expr: ['determined'] } : {}),
    fn: (time) => {
      const u = frac(time / dur);
      const j: Record<string, Vec3> = {};
      const t: Record<string, Vec3> = {};
      const drop = posLegs(g, p, D, u, j, t);
      bodyMotion(fig, g, b, kind, u, j);
      const out: Partial<Pose> = { j, t, root: [0, drop, 0] };
      if (determined) out.expr = 'determined';
      return out;
    },
  };
}

/** Hopping: a walker too small to step fast enough, with no wings (decision 4), bounds along. */
function hopClip(fig: Figure, g: Gait): Clip {
  const dur = DUR.hopping;
  const b = bodyJoints(fig);
  return {
    name: 'hopping',
    dur,
    loop: true,
    fn: (time, k) => {
      const u = frac(time / dur);
      const j: Record<string, Vec3> = {};
      // in the air for most of the cycle, a crouch to land and push off again
      const air = u < 0.75 ? S((Math.PI * u) / 0.75) : 0;
      const crouch = u >= 0.75 ? S((Math.PI * (u - 0.75)) / 0.25) : 0;
      for (const l of g.legs) {
        add(j, l.root, l.swing.i, l.swing.sign * 20 * (air - 0.6 * crouch));
        if (l.knee && l.kneeTurn) add(j, l.knee, l.kneeTurn.i, l.kneeTurn.sign * (30 * air + 50 * crouch));
        if (l.yaw && l.lift) add(j, l.root, l.lift.i, l.lift.sign * 14 * air);
      }
      if (g.plan === 'biped') {
        add(j, b.armL, 2, 30 * air);
        add(j, b.armR, 2, -30 * air);
        add(j, b.torso, 0, 10 * crouch);
      } else add(j, b.torso, 0, -8 * air + 6 * crouch);
      return { j, root: [0, k.H * (0.22 * air - 0.04 * crouch), 0] };
    },
  };
}

/** Fish swim and snakes slither: one tail beat or one body wave per cycle. */
function swimClip(g: Gait, kind: Kind): Clip {
  const dur = kind === 'run' ? 0.35 : 0.7;
  const amp = kind === 'run' ? 1.3 : 1;
  const n = g.spine.length;
  return {
    name: kind,
    dur,
    loop: true,
    fn: (time) => {
      const f = PI2 * frac(time / dur);
      if (g.plan === 'fish') return { j: { tail: [0, 32 * amp * S(f), 0], body: [0, 8 * amp * S(f + 1.5), 0], finL: [0, 0, 25 * S(2 * f)], finR: [0, 0, -25 * S(2 * f)] } };
      // the wave runs from head to tail, one body length long
      const j: Record<string, Vec3> = {};
      g.spine.forEach((name, i) => (j[name] = [0, 0, 16 * amp * S(f + ((n - 1 - i) * PI2) / Math.max(1, n))]));
      return { j, sc: { tongue: 0.25 } };
    },
  };
}

/* ----- wings ----- */

const beat = (g: Gait, j: Record<string, Vec3>, deg: number): void => {
  for (const w of g.wings) add(j, w.part, w.flap.i, (w.side === 'l' ? 1 : -1) * w.flap.sign * deg);
};

/** Wing clips by kind and side for every winged figure (design §7.2): a flap (one-shot), hover and fly (loops),
 *  and the fluttering run of a winged walker too small to step fast enough. */
function wingClips(fig: Figure, g: Gait): Clip[] {
  const upright = fig.rig === 'biped';
  const b = bodyJoints(fig);
  // legs hang and trail a little while the wings work
  const dangle = (j: Record<string, Vec3>, k: number) => {
    for (const l of g.legs) {
      add(j, l.root, l.swing.i, -l.swing.sign * 12 * k);
      if (l.knee && l.kneeTurn) add(j, l.knee, l.kneeTurn.i, l.kneeTurn.sign * 25 * k);
      if (l.yaw && l.lift) add(j, l.root, l.lift.i, l.lift.sign * 20 * k);
    }
  };
  const env = (t: number, d: number, e: number) => smooth(0, e, t) * (1 - smooth(d - e, d, t));
  return [
    {
      name: 'flap',
      dur: 1.4,
      expr: ['happy', 'laugh'],
      fn: (t, k) => {
        const e = env(t, 1.4, 0.15);
        const j: Record<string, Vec3> = {};
        beat(g, j, e * (20 + 35 * S(t * PI2 * 5)));
        dangle(j, e);
        if (upright) add(j, b.head, 0, -8 * e);
        return { j, root: [0, k.H * 0.15 * S(clamp(t / 1.4, 0, 1) * Math.PI) * e, 0] };
      },
    },
    {
      name: 'hover',
      dur: 1 / 3,
      loop: true,
      fn: (t, k) => {
        const f = t * PI2 * 3;
        const j: Record<string, Vec3> = {};
        beat(g, j, 18 + 30 * S(f));
        dangle(j, 1);
        return { j, root: [0, -k.H * 0.03 * Math.cos(f), 0] };
      },
    },
    {
      name: 'fly',
      dur: 1 / 3.5,
      loop: true,
      fn: (t, k) => {
        const f = t * PI2 * 3.5;
        const j: Record<string, Vec3> = {};
        beat(g, j, 15 + 35 * S(f));
        dangle(j, 1.4);
        if (upright) add(j, b.torso, 0, 14);
        return { j, root: [0, -k.H * 0.025 * Math.cos(f), 0], rootRot: [upright ? 10 : 4, 0, 0] };
      },
    },
    {
      name: 'fluttering',
      dur: DUR.fluttering,
      loop: true,
      fn: (t, k) => {
        // two beats a cycle, skimming just off the ground
        const f = frac(t / DUR.fluttering) * PI2;
        const j: Record<string, Vec3> = {};
        beat(g, j, 20 + 32 * S(2 * f));
        dangle(j, 1);
        if (upright) add(j, b.torso, 0, 8);
        return { j, root: [0, k.H * (0.12 + 0.03 * S(f)), 0] };
      },
    },
  ];
}

const clipMemo = new WeakMap<Figure, Map<string, Clip>>();

/** The clips a figure's body plan gives it, by name: walk and run (legs, fins or coils), hopping, and the wing
 *  clips when it has wings. */
export function planClips(fig: Figure): Map<string, Clip> {
  let m = clipMemo.get(fig);
  if (m) return m;
  m = new Map();
  const g = gaitOf(fig);
  if (g) {
    if (g.legs.length >= 2) {
      m.set('walk', legClip(fig, g, 'walk'));
      m.set('run', legClip(fig, g, 'run'));
      m.set('hopping', hopClip(fig, g));
    } else if (g.plan === 'fish' || g.plan === 'snake') {
      m.set('walk', swimClip(g, 'walk'));
      m.set('run', swimClip(g, 'run'));
    }
    if (g.wings.length) for (const c of wingClips(fig, g)) m.set(c.name, c);
  }
  clipMemo.set(fig, m);
  return m;
}

export const hasWings = (fig: Figure): boolean => !!gaitOf(fig)?.wings.length;

/** Leg length for Froude speeds at scale 1 (§7.5): the hip's drop to the soles; half the body's length without
 *  legs; for anything with no body plan, a man's share of its height. */
export function legLength(fig: Figure): number {
  return gaitOf(fig)?.len ?? Math.max(0.05, fig.heightM * 0.37);
}
