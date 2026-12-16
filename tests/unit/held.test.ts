/**
 * What a person holds is in their hand: every piece of it touches the hand it hangs off, or a piece that does (a
 * sword's blade comes out of the fist, a hammer's head is on the end of its handle, a spatula's blade on the end of
 * its). Touching the forearm is not holding: a book resting on the wrist, or a rod running through it, is a few
 * centimetres off the fist. First person shows the hands big, so a tool a few centimetres off its hand shows.
 */
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { HELD_KINDS, held, who, type WhoOpts } from '../../src/shared/figure/accessories';
import { figureKeys, getFigure } from '../../src/shared/figure/items';
import { add, apply, shapePoints, solve } from '../../src/shared/figure/math';
import type { Figure, Vec3 } from '../../src/shared/figure/types';

/** Slung on the body, not held in a hand. */
const ON_BODY = new Set(['guitar', 'violin']);
/** How far apart two pieces may be and still count as touching, metres on a person 1.7 m tall. */
const TOUCH = 0.01;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/**
 * How far apart the convex hulls of two point sets are (the nearest point of their difference to the origin, by
 * Frank-Wolfe). If it has not settled it gives the most they are sure to be apart, so pieces are only ever called
 * apart when they are.
 */
function apart(A: Vec3[], B: Vec3[]): number {
  let x: Vec3 = [A[0][0] - B[0][0], A[0][1] - B[0][1], A[0][2] - B[0][2]];
  let sure = 0;
  for (let i = 0; i < 4000; i++) {
    const n = Math.hypot(...x);
    if (n < 1e-6) return 0;
    let a = A[0], b = B[0];
    for (const p of A) if (dot(p, x) < dot(a, x)) a = p;
    for (const q of B) if (dot(q, x) > dot(b, x)) b = q;
    const s: Vec3 = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    sure = Math.max(sure, dot(s, x) / n);
    if (n - sure < 1e-4) return n;
    const d: Vec3 = [s[0] - x[0], s[1] - x[1], s[2] - x[2]];
    const dd = dot(d, d);
    if (dd < 1e-12) return n;
    const g = Math.max(0, Math.min(1, -dot(x, d) / dd));
    x = [x[0] + g * d[0], x[1] + g * d[1], x[2] + g * d[2]];
  }
  return sure;
}

/** The pieces that no chain of touching pieces joins to the hand they hang off (`pieces` maps each to its hand),
 *  each with how far off it is. */
function loose(fig: Figure, pieces: Map<string, string>): { name: string; off: number }[] {
  const frames = solve(fig);
  const touch = TOUCH * ((fig.heightM ?? 1.7) / 1.7);
  const pts = new Map<string, Vec3[]>();
  for (const p of fig.parts) {
    const f = frames.get(p.name)!;
    pts.set(p.name, shapePoints(p).map((q) => add(f.T, apply(f.R, q))));
  }
  const off: { name: string; off: number }[] = [];
  for (const hand of new Set(pieces.values())) {
    const mine = [...pieces.keys()].filter((n) => pieces.get(n) === hand);
    const joined = new Set([hand]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const n of mine) {
        if (joined.has(n)) continue;
        for (const j of joined) {
          if (apart(pts.get(n)!, pts.get(j)!) < touch) {
            joined.add(n);
            grew = true;
            break;
          }
        }
      }
    }
    for (const name of mine.filter((n) => !joined.has(n))) off.push({ name, off: Math.min(...[...joined].map((j) => apart(pts.get(name)!, pts.get(j)!))) });
  }
  return off;
}

/** The parts hanging off a hand, each with the hand. */
function inHands(fig: Figure, pick: (name: string) => boolean): Map<string, string> {
  const parent = new Map(fig.parts.map((p) => [p.name, p.parent]));
  const handOf = (n: string): string | undefined => {
    for (let p = parent.get(n); p; p = parent.get(p)) if (p === 'handL' || p === 'handR') return p;
  };
  const out = new Map<string, string>();
  for (const p of fig.parts) {
    const hand = pick(p.name) ? handOf(p.name) : undefined;
    if (hand) out.set(p.name, hand);
  }
  return out;
}

describe('held things', () => {
  const BUILDS: [string, WhoOpts][] = [
    ['a grown-up', {}],
    ['a heavy-set grown-up', { build: 1.25 }],
    ['a tall grown-up', { h: 'tall' }],
    ['a child', { h: 'kid' }],
  ];
  for (const [who_, o] of BUILDS) {
    it(`are all in the hand of ${who_}, whatever they are`, () => {
      const off: string[] = [];
      for (const kind of HELD_KINDS) {
        if (ON_BODY.has(kind)) continue;
        for (const side of ['R', 'L'] as const) {
          const fig = who('held test', { ...o, acc: [held(kind, undefined, side)] });
          const pieces = inHands(fig, (n) => n.startsWith('held_'));
          expect([...pieces.values()], `${kind} in the ${side} hand`).toContain(`hand${side}`);
          for (const p of loose(fig, pieces)) off.push(`${kind} (${side}): ${p.name} ${(p.off * 100).toFixed(1)} cm off`);
        }
      }
      expect(off).toEqual([]);
    });
  }

  it("are in every person's hand in the catalog", () => {
    const off: string[] = [];
    let n = 0;
    for (const key of figureKeys()) {
      const fig = getFigure(key);
      if (!fig || fig.rig !== 'biped') continue;
      const pieces = inHands(fig, (name) => name.startsWith('held_'));
      if (!pieces.size) continue;
      n++;
      for (const p of loose(fig, pieces)) off.push(`${key}: ${p.name} ${(p.off * 100).toFixed(1)} cm off`);
    }
    expect(n).toBeGreaterThan(100);
    expect(off).toEqual([]);
  }, 120_000);
});
