import { describe, expect, it } from 'vitest';
import { sculpt, type Sculpt } from '../../src/shared/figure/sculpt';
import '../../src/shared/figure/catalog/index';
import { getFigure } from '../../src/shared/figure/items';
import { apply, euler, measure } from '../../src/shared/figure/math';
import type { Figure, Vec3 } from '../../src/shared/figure/types';

// A skirt with a thin belt across its front, slung at a slant on the hips and barely proud of the skirt (2 mm, a
// fraction of a grid cell, like a sash on a vest): where the two are about equally near, the seam used to step
// along the grid in a zig-zag instead of following the belt's straight edges.
const TILT = 18;
const BELT: { at: Vec3; h: number } = { at: [0, 0.32, 0], h: 0.06 };
const fig: Figure = measure({
  key: 'belted skirt',
  view: 'front',
  rig: 'prop',
  group: 'things',
  parts: [
    { name: 'skirt', at: [0, 0, 0], shape: 'box', size: [0.3, 0.5, 0.2], off: [0, 0.25, 0], color: '#8a5fc4' },
    { name: 'belt', parent: 'skirt', at: BELT.at, shape: 'box', size: [0.5, BELT.h, 0.204], srot: [0, 0, TILT], color: '#7a7f85' },
  ],
});

const lin = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : Math.pow((c / 255 + 0.055) / 1.055, 2.4)));
};

/** The seam between two colours: welded points, their neighbours along the seam. */
function seam(s: Sculpt, a: string, b: string) {
  const A = lin(a), B = lin(b);
  const colOf = (v: number) => {
    const near = (q: number[]) => Math.abs(s.colors[v * 3] - q[0]) + Math.abs(s.colors[v * 3 + 1] - q[1]) + Math.abs(s.colors[v * 3 + 2] - q[2]) < 1e-4;
    return near(A) ? 0 : near(B) ? 1 : 2;
  };
  const weld = new Map<string, number>();
  const pts: Vec3[] = [];
  const W = (v: number) => {
    const k = `${s.positions[v * 3].toFixed(5)},${s.positions[v * 3 + 1].toFixed(5)},${s.positions[v * 3 + 2].toFixed(5)}`;
    let w = weld.get(k);
    if (w === undefined) weld.set(k, (w = pts.push([s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]]) - 1));
    return w;
  };
  const sides = new Map<string, Set<number>>();
  for (let t = 0; t < s.indices.length; t += 3) {
    const c = colOf(s.indices[t]);
    for (let e = 0; e < 3; e++) {
      const p = W(s.indices[t + e]), q = W(s.indices[t + ((e + 1) % 3)]);
      if (p === q) continue;
      const k = p < q ? `${p}_${q}` : `${q}_${p}`;
      (sides.get(k) ?? sides.set(k, new Set()).get(k)!).add(c);
    }
  }
  const nb = new Map<number, number[]>();
  for (const [k, set] of sides) {
    if (!set.has(0) || !set.has(1)) continue;
    const [p, q] = k.split('_').map(Number);
    (nb.get(p) ?? nb.set(p, []).get(p)!).push(q);
    (nb.get(q) ?? nb.set(q, []).get(q)!).push(p);
  }
  return { pts, nb };
}

describe('colour seams on a thin part', () => {
  const s = sculpt(fig, { resolution: 40 });

  it('a thin belt barely proud of a skirt meets it in a straight seam, not one that steps along the grid', () => {
    const { pts, nb: all } = seam(s, '#7a7f85', '#8a5fc4');
    // the seam across the skirt's front face (its sides and the belt's ends sticking out are other seams)
    const front = (p: Vec3) => p[2] > 0.09 && Math.abs(p[0]) < 0.12;
    const nb = new Map([...all].filter(([p]) => front(pts[p])));
    expect(nb.size).toBeGreaterThan(30);
    // bounded turning from one seam segment to the next
    const turns: number[] = [];
    for (const [p, list] of nb) {
      if (list.length !== 2) continue;
      const a = pts[list[0]], b = pts[p], c = pts[list[1]];
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
      const cos = (u[0] * w[0] + u[1] * w[1] + u[2] * w[2]) / (Math.hypot(u[0], u[1], u[2]) * Math.hypot(w[0], w[1], w[2]) || 1);
      turns.push((Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI);
    }
    expect(turns.length).toBeGreaterThan(nb.size * 0.9);
    turns.sort((x, y) => x - y);
    const mean = turns.reduce((x, y) => x + y, 0) / turns.length;
    // (the stepped seam turned 45 degrees at every other point: a mean of 26 degrees)
    expect(mean).toBeLessThan(10);
    expect(turns[Math.floor(turns.length * 0.95)]).toBeLessThan(32);
    // and every seam point lies on one of the belt's two straight edges (to well under a grid cell)
    const n = apply(euler([0, 0, TILT]), [0, 1, 0]);
    const off = (p: Vec3) => (p[0] - BELT.at[0]) * n[0] + (p[1] - BELT.at[1]) * n[1] + (p[2] - BELT.at[2]) * n[2];
    let worst = 0;
    for (const p of nb.keys()) worst = Math.max(worst, Math.abs(Math.abs(off(pts[p])) - BELT.h / 2));
    expect(worst).toBeLessThan(s.cell * 0.3);
  });

  it('no vertex is a speck of a colour none of its neighbours share', () => {
    const hull = s.hull!;
    const n0 = hull.reduce((m, v) => Math.max(m, v), 0) + 1;
    const nbrs: number[][] = Array.from({ length: n0 }, () => []);
    for (let t = 0; t < hull.length; t += 3)
      for (let e = 0; e < 3; e++) {
        const a = hull[t + e], b = hull[t + ((e + 1) % 3)];
        nbrs[a].push(b);
        nbrs[b].push(a);
      }
    const same = (a: number, b: number) => s.colors[a * 3] === s.colors[b * 3] && s.colors[a * 3 + 1] === s.colors[b * 3 + 1] && s.colors[a * 3 + 2] === s.colors[b * 3 + 2];
    let specks = 0;
    for (let v = 0; v < n0; v++) if (nbrs[v].length && !nbrs[v].some((u) => same(u, v))) specks++;
    expect(specks).toBe(0);
  });
});

/** Welded points on the edge between colour `a` and every other colour. */
function edgeOf(s: Sculpt, a: string) {
  const A = lin(a);
  const isA = (v: number) => Math.abs(s.colors[v * 3] - A[0]) + Math.abs(s.colors[v * 3 + 1] - A[1]) + Math.abs(s.colors[v * 3 + 2] - A[2]) < 1e-4;
  const weld = new Map<string, number>();
  const pts: Vec3[] = [];
  const W = (v: number) => {
    const k = `${s.positions[v * 3].toFixed(5)},${s.positions[v * 3 + 1].toFixed(5)},${s.positions[v * 3 + 2].toFixed(5)}`;
    let w = weld.get(k);
    if (w === undefined) weld.set(k, (w = pts.push([s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]]) - 1));
    return w;
  };
  const sides = new Map<string, Set<boolean>>();
  for (let t = 0; t < s.indices.length; t += 3) {
    const c = isA(s.indices[t]);
    for (let e = 0; e < 3; e++) {
      const p = W(s.indices[t + e]), q = W(s.indices[t + ((e + 1) % 3)]);
      if (p === q) continue;
      const k = p < q ? `${p}_${q}` : `${q}_${p}`;
      (sides.get(k) ?? sides.set(k, new Set()).get(k)!).add(c);
    }
  }
  const on = new Set<number>();
  for (const [k, set] of sides) if (set.size === 2) for (const p of k.split('_').map(Number)) on.add(p);
  return [...on].map((p) => pts[p]);
}

describe('a part poking through the one over it', () => {
  // The woman in 'people': grey hips (a rounded box) inside a wider purple skirt (a tapered cylinder) under a pink
  // shirt. The box's corners poke through the skirt by a couple of centimetres, and used to show as a row of
  // ragged grey wedges up to three grid cells tall; the skirt should meet the shirt in one level ring.
  const people = getFigure('people')!;
  const woman = people.parts.find((p) => p.name === 'skirt~1')!;
  const at = people.parts.find((p) => p.name === 'hips~1')!.at;
  for (const detail of [0.45, 0.6]) {
    it(`the skirt's top is a level ring, with no scraps of the hips (detail ${detail})`, () => {
      const s = sculpt(people, { detail });
      const waist = edgeOf(s, woman.color).filter((p) => Math.hypot(p[0] - at[0], p[2] - at[2]) < 0.3 && p[1] > 0.5 && p[1] < 0.8);
      expect(waist.length).toBeGreaterThan(12);
      const ys = waist.map((p) => p[1]).sort((x, y) => x - y);
      expect(ys[ys.length - 1] - ys[0]).toBeLessThan(s.cell);
      // no grey left at the waist at all
      const grey = lin('#7a7f85');
      let scraps = 0;
      for (let v = 0; v < s.positions.length / 3; v++) {
        const y = s.positions[v * 3 + 1];
        if (y < 0.5 || Math.hypot(s.positions[v * 3] - at[0], s.positions[v * 3 + 2] - at[2]) > 0.3) continue;
        if (Math.abs(s.colors[v * 3] - grey[0]) + Math.abs(s.colors[v * 3 + 1] - grey[1]) + Math.abs(s.colors[v * 3 + 2] - grey[2]) < 1e-4) scraps++;
      }
      expect(scraps).toBe(0);
    });
  }

  it('a band of shirt between a vest over it and the hips under it stays', () => {
    const boy = getFigure('paperboy')!;
    const shirt = boy.parts.find((p) => p.name === 'torso')!.color;
    for (const detail of [0.45, 0.6]) {
      const s = sculpt(boy, { detail });
      const band = edgeOf(s, shirt).filter((p) => p[1] > 0.45 && p[1] < 0.62);
      expect(band.length).toBeGreaterThan(20);
    }
  });
});

describe('lighter seams', () => {
  it('cut seams add few triangles and points, and alike colours are not cut at all', () => {
    for (const key of ['people', 'man', 'tree']) {
      const s = sculpt(getFigure(key)!, { detail: 0.6 });
      const hullVerts = new Set(s.hull!).size;
      expect(s.indices.length / s.hull!.length).toBeLessThan(key === 'tree' ? 1.03 : 1.12);
      expect(s.positions.length / 3 / hullVerts).toBeLessThan(key === 'tree' ? 1.12 : 1.28);
      // still one colour per triangle
      for (let t = 0; t < s.indices.length; t += 3) {
        const [a, b, c] = [s.indices[t], s.indices[t + 1], s.indices[t + 2]];
        for (const k of [0, 1, 2]) expect(s.colors[a * 3 + k] === s.colors[b * 3 + k] && s.colors[a * 3 + k] === s.colors[c * 3 + k]).toBe(true);
      }
    }
  });
});

describe('far-away models', () => {
  it('a coarse model is never left without a skin when the near one has one (people far off on a phone)', () => {
    const people = getFigure('people')!;
    // phones: near 0.45, far 0.38 of that; at that detail nothing in the group was thick enough to melt in
    const far = sculpt(people, { detail: 0.45 * 0.38 });
    expect(far.indices.length).toBeGreaterThan(100);
    // still a light, snapped model: no seam cuts, far fewer triangles than the near one
    expect(far.indices.length).toBe(far.hull!.length);
    expect(far.indices.length).toBeLessThan(sculpt(people, { detail: 0.45 }).indices.length / 4);
  });
});
