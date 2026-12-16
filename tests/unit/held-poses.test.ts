/**
 * What a person holds stays out of their own body as they move: a tool carried at the side; a scroll, phone, book
 * (clipboard, map, letter) or mic held in front of the fist; a shield, flag, skateboard, bow or cane. In either hand,
 * on a grown-up, a child, a tall and a heavy-set person: standing still, idling, with hands on hips, through every
 * reaction a poke can play and the gestures (salute, thumbs up, cry), and in every arm pose who() makes people in.
 *
 * Depth is measured on the solids as they are sculpted: each held piece is filled with points in its own solid's frame
 * (kept where the solid is), and the deepest of them inside the head (or the hair and ears on it), the trunk, the legs,
 * the other arm and the holding arm itself (its forearm and upper arm) is read off each body solid's distance function.
 * What is inside the holding fist is left out: it goes wherever the fist goes, and where the fist goes is the arms'
 * business. With hands on hips the fist is pressed into the hip, and how much of a thing held in front or at the side
 * is in the body at once is measured too: depth alone does not tell one sunk in the hip from one with only its foot in.
 */
import { describe, expect, it } from 'vitest';
import { held, who, type HeldKind, type WhoOpts } from '../../src/shared/figure/accessories';
import { clipForGesture, reactionsFor, samplePose } from '../../src/shared/figure/anim';
import { apply, euler, mul, solve, transpose, type Frame } from '../../src/shared/figure/math';
import type { FigPart, Figure, Vec3 } from '../../src/shared/figure/types';

const CARRIED: HeldKind[] = ['sword', 'knife', 'hammer', 'gavel', 'axe', 'pickaxe', 'wrench', 'club', 'bat', 'spatula', 'pan', 'racket', 'magnifier'];
// a clipboard, a map and a letter are the book's box in another colour
const UP_FRONT: HeldKind[] = ['scroll', 'phone', 'book', 'mic'];
const AT_SIDE: HeldKind[] = ['shield', 'flag', 'skateboard', 'bow', 'cane'];
type Group = 'carried' | 'upFront' | 'atSide';
const groupOf = (k: HeldKind): Group => (CARRIED.includes(k) ? 'carried' : UP_FRONT.includes(k) ? 'upFront' : 'atSide');
/** The holder's head, trunk, legs and other arm, and their own arm: the holding forearm and upper arm. */
const PARTS = ['head', 'trunk', 'legs', 'other', 'own'] as const;
type Part = (typeof PARTS)[number];
type Depths = Record<Part, number>;
/** How deep a thing goes into each part (cm), and how much of it is in the body at once (%). */
type Into = Depths & { hidden: number };
type Situation = 'still' | 'onHips' | 'moving';

/** The people, and how deep (cm, as LIMIT) a tool carried at the side may go into each one's head as the hand is
 *  raised beside it (wave): a sword 4.7 into a grown-up's or a tall person's, 7.6 into a heavy-set person's (leaning
 *  out 10 degrees more, it went 7.6 and 11.4: see CARRY), and 15.5 into a child's, whose arm is short for their head
 *  (the blade goes in whatever the lean). */
const BUILDS: [string, WhoOpts, number][] = [['a grown-up', {}, 5], ['a child', { h: 'kid' }, 16], ['a tall person', { h: 'tall' }, 5], ['a heavy-set person', { build: 1.25 }, 8]];
/** The arm poses who() makes people in (hips is the hands-on-hips one). */
const POSES = ['wave', 'arms_up', 'point', 'hold', 'reach', 'cross', 'salute'] as const;

/** How deep (cm, on a person 1.7 m tall) a held thing may go into each part of its holder: moving or posed otherwise,
 *  and with hands on hips. Set from measurement: in the comments, the deepest the things here go (but those FURTHER
 *  names). */
const LIMIT: Record<Group, Record<Exclude<Situation, 'still'>, Depths>> = {
  carried: {
    // into the head, as each person's BUILDS has it. Arms folded across a heavy-set person, a sword 9.3 into the trunk
    // and a spatula 5.7 into the other arm; a pickaxe cheering 3.7 into the legs; a sword's top corner 0.9 into the
    // wrist above the fist
    moving: { head: 16, trunk: 10, legs: 4, other: 6, own: 1 },
    // hands on hips press the fist itself into the hip, and what hangs from it goes in with it: a heavy-set person's
    // pan 12.2 into the hip, a hammer 4.0 into the leg, a pan 2.4 into the other arm
    onHips: { head: 1, trunk: 12.5, legs: 4.5, other: 2.5, own: 1 },
  },
  upFront: {
    // waved beside a child's head, a book 15.7 (a scroll 14.3, a phone 11.2); held to a heavy-set person's face
    // (think), a book 12.8 into the trunk and 5.8 into the other arm under it, and a scroll, a phone or a mic 6.3 to
    // 6.4 into the upper arm the forearm is folded up against; a book 5.2 into the leg jumping
    moving: { head: 16, trunk: 13, legs: 5.5, other: 6, own: 7 },
    // hands on hips, a phone's foot 6.4 into a heavy-set person's hip
    onHips: { head: 1, trunk: 7, legs: 1, other: 1, own: 1 },
  },
  atSide: {
    // waved beside a child's head, a flag's pole 23.7 into it (a skateboard 19.2 stretching in a yawn, a shield 17.1
    // held to the face); on a heavy-set person, a flag's foot through the trunk as the hand is raised (12.9), 8.2
    // into the legs dancing and 6.9 into the other arm, and with the elbow bent (stomp, salute, think, scared) a flag,
    // a shield, a bow or a cane 6.2 to 6.4 into the upper arm
    moving: { head: 24, trunk: 13, legs: 8.5, other: 7, own: 7 },
    // hands on hips, on a heavy-set person a shield and a skateboard 12.9 into the hip; a shield 2.5 into a child's leg
    onHips: { head: 1, trunk: 13, legs: 3, other: 1, own: 1 },
  },
};
/** Standing still or idling, nothing goes more than 1 cm into its holder, its own arm included (but what FURTHER
 *  names). */
const STILL: Depths = { head: 1, trunk: 1, legs: 1, other: 1, own: 1 };
/** Things that go further than the rest standing still, and than the rest of their group with hands on hips (cm, as
 *  LIMIT), and why. */
const FURTHER: Partial<Record<HeldKind, { still?: Partial<Depths>; onHips?: Partial<Depths> }>> = {
  // a flag's pole stands straight up out of the fist, and a hanging fist is turned in a little toward the body: on a
  // child, whose head is big for their arm, the pole goes 12.1 into the side of the head and hair even standing still
  // (9.2 with hands on hips). It runs up the front of the arm, 3.3 into a heavy-set person's forearm and 6.0 into the
  // upper arm idling (4.2 with hands on hips)
  flag: { still: { head: 12.5, own: 6.5 }, onHips: { head: 9.5, own: 4.5 } },
  // a bow stands upright in front of the fist, and its upper limb runs up the front of the arm the same way: 3.3 into
  // a heavy-set person's upper arm idling (2.3 with hands on hips)
  bow: { still: { own: 3.5 }, onHips: { own: 2.5 } },
  // the top of a cane's shaft and its crook, 1.8 into a heavy-set person's wrist above the fist
  cane: { still: { own: 2 }, onHips: { own: 2 } },
  // a book hangs against a heavy-set person's hip, 1.6 into it
  book: { still: { trunk: 2 } },
  // a skateboard stands against a heavy-set person's hip, 1.6 into it; with hands on hips, 8.2 into the leg, and its
  // top 2.2 into a child's head
  skateboard: { still: { trunk: 2 }, onHips: { head: 2.5, legs: 8.5 } },
};
/** With hands on hips, how much of a thing held in front of the fist or at the side may be in the body at once (%):
 *  a few points over the most each is, on any of the people, in either hand. (A tool carried at the side hangs from
 *  the fist into the hip and leg, two thirds of it or more.) */
const HIDDEN_ON_HIPS: Partial<Record<HeldKind, number>> = { scroll: 32, phone: 45, book: 53, mic: 16, shield: 41, flag: 19, skateboard: 66, bow: 40, cane: 59 };

/** How far a kind may go into its holder in a situation, and how much of it may be in the body (as Into). `head` is
 *  how deep a tool carried at the side may go into this person's head as they move (as BUILDS has it). */
function limit(k: HeldKind, at: Situation, head: number): Into {
  const g = groupOf(k);
  if (at === 'still') return { ...STILL, ...FURTHER[k]?.still, hidden: 100 };
  if (at === 'onHips') return { ...LIMIT[g].onHips, ...FURTHER[k]?.onHips, hidden: HIDDEN_ON_HIPS[k] ?? 100 };
  return { ...LIMIT[g].moving, ...(g === 'carried' && { head }), hidden: 100 };
}
/** Seconds between the moments sampled through a clip: a waving hand swings back and forth beside the head nearly
 *  twice a second, and its deepest moment is short. */
const DT = 0.02;
/** Seconds of idling sampled: its breathing comes round in 3. */
const IDLE = 3;
/** Seconds no reaction runs past. */
const LONGEST = 10;
/** How far apart the points filling a held piece are, metres on a person 1.7 m tall. */
const STEP = 0.02;

/** Whether a point (in a part's own solid frame) is inside the part as sculpt.ts shapes it. */
function inside(p: FigPart, x: number, y: number, z: number): boolean {
  const [w, h, d] = p.size;
  const inBall = (rx: number, ry: number, rz: number, yy = y) => (x / rx) ** 2 + (yy / ry) ** 2 + (z / rz) ** 2 <= 1;
  switch (p.shape) {
    case 'capsule': {
      if (h <= w) return inBall(w / 2, h / 2, d / 2);
      const r = w / 2, half = h / 2 - r;
      return x * x + (y - Math.max(-half, Math.min(half, y))) ** 2 + ((z * w) / d) ** 2 <= r * r;
    }
    case 'box': {
      const rr = Math.min(w, h, d) * 0.5 * Math.min(0.98, p.round ?? 0);
      const q = [Math.abs(x) - (w / 2 - rr), Math.abs(y) - (h / 2 - rr), Math.abs(z) - (d / 2 - rr)].map((v) => Math.max(v, 0));
      return Math.abs(x) <= w / 2 && Math.abs(y) <= h / 2 && Math.abs(z) <= d / 2 && q[0] ** 2 + q[1] ** 2 + q[2] ** 2 <= rr * rr + 1e-12;
    }
    case 'cyl': {
      // tapered from its foot (1) to its top (taper); a prism of `segs` sides has corners where shapePoints puts them
      const k = 1 + ((p.taper ?? 1) - 1) * ((y + h / 2) / h);
      if (Math.abs(y) > h / 2 || k <= 1e-6) return false;
      const xx = x / ((w / 2) * k), zz = z / ((d / 2) * k);
      if (!p.segs || p.segs > 16) return xx * xx + zz * zz <= 1;
      const sector = (2 * Math.PI) / p.segs;
      const a = ((((Math.atan2(zz, xx) - Math.PI / p.segs) % sector) + sector) % sector) - sector / 2;
      return Math.hypot(xx, zz) * Math.cos(a) <= Math.cos(Math.PI / p.segs);
    }
    case 'torus': {
      const r = (p.tube ?? 0.25) * (w / 2);
      return Math.hypot(Math.hypot(x, (y * w) / h) - (w / 2 - r), (z * 2 * r) / d) <= r;
    }
    case 'wedge': {
      if (Math.abs(z) > d / 2) return false;
      const P = [[-w / 2, -h / 2], [w / 2, -h / 2], [(p.apex ?? 0) * w, h / 2]];
      const c = P.map((a, i) => { const b = P[(i + 1) % 3]; return (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]); });
      return c.every((v) => v >= 0) || c.every((v) => v <= 0);
    }
    case 'dome':
      return y >= -h / 2 && inBall(w / 2, h, d / 2, y + h / 2);
    default:
      return inBall(w / 2, h / 2, d / 2);
  }
}

/** Points filling a part's solid, in its own solid frame: a grid along its own axes, its middle and outer planes
 *  among them, kept where the solid is. */
function fill(p: FigPart, step: number): Vec3[] {
  const n = p.size.map((v) => Math.max(2, 2 * Math.ceil(v / step / 2)));
  const out: Vec3[] = [];
  for (let i = 0; i <= n[0]; i++)
    for (let j = 0; j <= n[1]; j++)
      for (let k = 0; k <= n[2]; k++) {
        const q = [i / n[0], j / n[1], k / n[2]].map((f, a) => (f - 0.5) * p.size[a]) as Vec3;
        // tested a hair inside: points on the far faces come out a rounding error past them
        if (inside(p, q[0] * (1 - 1e-9), q[1] * (1 - 1e-9), q[2] * (1 - 1e-9))) out.push(q);
      }
  return out;
}

/** A body part's distance function in its own solid's frame, as sculpt.ts shapes it (negative inside). */
function sdf(p: FigPart): (x: number, y: number, z: number) => number {
  const [w, h, d] = p.size;
  if (p.shape === 'ball' || (p.shape === 'capsule' && h <= w)) {
    const rx = w / 2, ry = h / 2, rz = d / 2;
    return (x, y, z) => {
      const k0 = Math.hypot(x / rx, y / ry, z / rz), k1 = Math.hypot(x / (rx * rx), y / (ry * ry), z / (rz * rz));
      return k1 < 1e-9 ? -Math.min(rx, ry, rz) : (k0 * (k0 - 1)) / k1;
    };
  }
  if (p.shape === 'capsule') {
    const r = w / 2, half = h / 2 - r;
    return (x, y, z) => (Math.hypot(x, y - Math.max(-half, Math.min(half, y)), (z * w) / d) - r) * Math.min(1, d / w);
  }
  if (p.shape === 'box') {
    const rr = Math.min(w, h, d) * 0.5 * Math.min(0.98, p.round ?? 0);
    return (px, py, pz) => {
      const x = Math.abs(px) - (w / 2 - rr), y = Math.abs(py) - (h / 2 - rr), z = Math.abs(pz) - (d / 2 - rr);
      return Math.hypot(Math.max(x, 0), Math.max(y, 0), Math.max(z, 0)) + Math.min(Math.max(x, y, z), 0) - rr;
    };
  }
  throw new Error(`no distance function for a ${p.shape} (${p.name})`);
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
/** Where a part's solid is in a pose: its middle, and its turn (solid frame to world, and back). */
const placeOf = (p: FigPart, fr: Frame) => {
  const R = mul(fr.R, euler(p.srot));
  return { o: add(fr.T, apply(fr.R, p.off ?? [0, 0, 0])), R, Rt: transpose(R) };
};

/** One person holding every kind here in one hand (the things do not touch each other's measure), and for each kind
 *  the deepest it goes into each body part in the poses given, and the most of it in the body at once. */
function measure(o: WhoOpts, side: 'L' | 'R', kinds: HeldKind[]) {
  const make = (pose?: WhoOpts['pose']) => who('held test', { ...o, pose, acc: kinds.map((k) => held(k, undefined, side)) });
  const fig = make();
  // measured on the person alone: a flag's pole above their head makes them taller
  const scale = 1.7 / who('held test', o).heightM;
  const parent = new Map(fig.parts.map((p) => [p.name, p.parent]));
  const under = (n: string, top: string) => {
    for (let p: string | undefined = n; p; p = parent.get(p)) if (p === top) return true;
    return false;
  };
  const other = side === 'L' ? 'R' : 'L';
  const partOf = (p: FigPart): Part | null =>
    p.only === 'paper' || p.role === 'eye' || p.name.startsWith('held_')
      ? null
      : under(p.name, 'head')
        ? 'head'
        : under(p.name, `arm${other}`)
          ? 'other'
          : p.name === `arm${side}` || p.name === `fore${side}`
            ? 'own'
            : /^(leg|shin|foot)[LR]$/.test(p.name)
              ? 'legs'
              : p.name === 'torso' || p.name === 'hips'
                ? 'trunk'
                : null;
  // each body solid, and a line down its middle (a capsule's axis; a point for the rest) it is all within r of
  const body = fig.parts.flatMap((p) => {
    const part = partOf(p);
    const long = p.shape === 'capsule' && p.size[1] > p.size[0];
    return part ? [{ p, part, f: sdf(p), half: long ? (p.size[1] - p.size[0]) / 2 : 0, r: long ? Math.max(p.size[0], p.size[2]) / 2 : Math.hypot(...p.size) / 2 }] : [];
  });
  const hand = fig.parts.find((p) => p.name === `hand${side}`)!;
  const fist = sdf(hand);
  const rest = solve(fig);
  const restFist = placeOf(hand, rest.get(hand.name)!);
  // each held piece's filling points outside the fist (fixed to the hand, so the same in every pose), and a ball
  // around them
  const pieces = fig.parts
    .filter((p) => p.name.startsWith('held_'))
    .map((p) => {
      const kind = kinds.find((k) => p.name.replace(/_\d+$/, '') === `held_${k.replace(/\s+/g, '_')}`)!;
      const at = placeOf(p, rest.get(p.name)!);
      const pts = fill(p, STEP / scale).filter((q) => {
        const l = apply(restFist.Rt, sub(add(at.o, apply(at.R, q)), restFist.o));
        return fist(l[0], l[1], l[2]) > 0;
      });
      const c = pts.reduce((s, q) => add(s, q), [0, 0, 0] as Vec3).map((v) => v / Math.max(1, pts.length)) as Vec3;
      return { p, kind, pts, c, r: Math.max(0, ...pts.map((q) => Math.hypot(...sub(q, c)))) };
    });
  /** The deepest each kind goes into each body part in the poses given (frames of the figure), and the most of it in
   *  the body at once. */
  const deepest = (poses: Iterable<ReturnType<typeof solve>>) => {
    const deep = new Map(kinds.map((k): [HeldKind, Into] => [k, { head: 0, trunk: 0, legs: 0, other: 0, own: 0, hidden: 0 }]));
    for (const frames of poses) {
      const placed = body.map((b) => ({ b, ...placeOf(b.p, frames.get(b.p.name)!) }));
      // each kind's points in the body in this pose, and all its points
      const count = new Map(kinds.map((k) => [k, [0, 0]]));
      for (const pc of pieces) {
        const at = placeOf(pc.p, frames.get(pc.p.name)!);
        const centre = add(at.o, apply(at.R, pc.c));
        const d = deep.get(pc.kind)!;
        const inBody = new Uint8Array(pc.pts.length);
        let pts: Vec3[] | undefined;
        for (const { b, o, Rt } of placed) {
          const m = apply(Rt, sub(centre, o));
          if (Math.hypot(m[0], m[1] - Math.max(-b.half, Math.min(b.half, m[1])), m[2]) > pc.r + b.r) continue;
          pts ??= pc.pts.map((q) => add(at.o, apply(at.R, q)));
          let most = 0;
          const [ox, oy, oz] = o;
          for (let i = 0; i < pts.length; i++) {
            // the point in the solid's frame, apply(Rt, sub(q, o)) written out: this loop is most of the test's time
            const x = pts[i][0] - ox, y = pts[i][1] - oy, z = pts[i][2] - oz;
            const v = -b.f(Rt[0] * x + Rt[1] * y + Rt[2] * z, Rt[3] * x + Rt[4] * y + Rt[5] * z, Rt[6] * x + Rt[7] * y + Rt[8] * z);
            if (v > 0) inBody[i] = 1;
            if (v > most) most = v;
          }
          d[b.part] = Math.max(d[b.part], most * scale * 100);
        }
        const n = count.get(pc.kind)!;
        n[0] += inBody.reduce((s, v) => s + v, 0);
        n[1] += pc.pts.length;
      }
      for (const [k, [n, of]] of count) deep.get(k)!.hidden = Math.max(deep.get(k)!.hidden, (100 * n) / Math.max(1, of));
    }
    return deep;
  };
  return {
    fig,
    /** through a clip, at the times given (none: standing still) */
    clip: (clip: string | undefined, times: number[]) => deepest(times.map((t) => (clip ? solve(fig, samplePose(fig, clip, t)) : rest))),
    /** standing still in one of who()'s arm poses (the same person, the same things in the same hand) */
    pose: (pose: WhoOpts['pose']) => {
      const posed = make(pose);
      return deepest([solve(posed)]);
    },
  };
}

/** A turn for the test runner between clips: a minute of measuring without one, and it stops hearing from the
 *  worker running it. */
const breathe = () => new Promise((r) => setImmediate(r));

/** Moments DT apart through a one-shot clip, to its end. samplePose holds a clip's last pose once it is over, and
 *  many clips start in that pose too, so it ends just after the last moment its pose is another, looking back from
 *  LONGEST. */
function through(fig: Figure, clip: string): number[] {
  const end = JSON.stringify(samplePose(fig, clip, 1e6));
  let n = Math.round(LONGEST / DT);
  if (JSON.stringify(samplePose(fig, clip, n * DT)) !== end) throw new Error(`${clip} runs on past ${LONGEST} s`);
  while (n > 0 && JSON.stringify(samplePose(fig, clip, n * DT)) === end) n--;
  return Array.from({ length: n + 2 }, (_, i) => i * DT);
}

describe('held things in the holder’s own moves', () => {
  for (const [name, o, carriedHead] of BUILDS)
    it(`keep out of the body of ${name}, whatever they do`, async () => {
      const kinds = [...CARRIED, ...UP_FRONT, ...AT_SIDE];
      const fig = who('held test', o);
      // facepalm puts the hand on the face on purpose, and what it holds goes in with it
      const clips = [...reactionsFor(fig).filter((c) => c !== 'facepalm'), ...['salute', 'thumbs_up', 'cry'].map((g) => clipForGesture(fig, g)!)];
      const onHips = clipForGesture(fig, 'hands_on_hips')!;
      const idle = Array.from({ length: Math.round(IDLE / DT) + 1 }, (_, i) => i * DT);
      const deep: string[] = [];
      for (const side of ['R', 'L'] as const) {
        const reach = measure(o, side, kinds);
        const report = (what: string, got: Map<HeldKind, Into>, at: Situation) => {
          for (const [kind, d] of got) {
            const l = limit(kind, at, carriedHead);
            const over = PARTS.filter((p) => d[p] > l[p]).map((p) => `${d[p].toFixed(1)} cm into ${p === 'own' ? 'its own arm' : `the ${p === 'other' ? 'other arm' : p}`}`);
            if (d.hidden > l.hidden) over.push(`${d.hidden.toFixed(1)}% of it in the body`);
            if (over.length) deep.push(`${kind} (${side}) ${what}: ${over.join(', ')}`);
          }
        };
        report('at rest', reach.clip(undefined, [0]), 'still');
        report('idle', reach.clip('idle', idle), 'still');
        report(onHips, reach.clip(onHips, through(fig, onHips)), 'onHips');
        report('posed hands on hips', reach.pose('hips'), 'onHips');
        for (const clip of clips) {
          report(clip, reach.clip(clip, through(fig, clip)), 'moving');
          await breathe();
        }
        for (const pose of POSES) report(`posed ${pose}`, reach.pose(pose), 'moving');
      }
      expect(deep).toEqual([]);
    }, 120_000);
});
