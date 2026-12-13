import { describe, expect, it } from 'vitest';
import { getFigure } from '../../src/shared/figure/items';
import { cutSeams, sculpt, smin, triangleSdf } from '../../src/shared/figure/sculpt';

describe('sculpted models', () => {
  it('distance helpers: a triangle is negative inside and positive outside; smin blends below the plain min', () => {
    const tri: Array<[number, number]> = [[-1, -1], [1, -1], [0, 1]];
    expect(triangleSdf(0, -0.3, tri)).toBeLessThan(0);
    expect(triangleSdf(0, 2, tri)).toBeGreaterThan(0);
    expect(triangleSdf(0, -1, tri)).toBeCloseTo(0, 6);
    expect(smin(1, 1, 0.5)).toBeLessThan(1);
    expect(smin(1, 3, 0.5)).toBe(1);
  });

  for (const key of ['man', 'dog', 'dragon', 'house', 'tree']) {
    it(`${key}: one closed skin, weights that sum to one, the figure's size`, () => {
      const f = getFigure(key)!;
      const s = sculpt(f);
      const nv = s.positions.length / 3;
      expect(nv).toBeGreaterThan(300);
      expect(s.indices.length % 3).toBe(0);
      // closed surface: every edge is shared by exactly two triangles (colour seams have one copy of each point
      // per colour, so points are matched by where they are)
      const at = new Map<string, number>();
      const weld = (v: number) => {
        const k = `${s.positions[v * 3].toFixed(6)},${s.positions[v * 3 + 1].toFixed(6)},${s.positions[v * 3 + 2].toFixed(6)}`;
        if (!at.has(k)) at.set(k, v);
        return at.get(k)!;
      };
      const edges = new Map<string, number>();
      for (let t = 0; t < s.indices.length; t += 3)
        for (let e = 0; e < 3; e++) {
          const a = weld(s.indices[t + e]), b = weld(s.indices[t + ((e + 1) % 3)]);
          const k = a < b ? `${a}_${b}` : `${b}_${a}`;
          edges.set(k, (edges.get(k) ?? 0) + 1);
        }
      const bad = [...edges.values()].filter((n) => n !== 2).length;
      expect(bad / edges.size).toBeLessThan(0.002);
      // skin weights
      for (let v = 0; v < nv; v++) {
        const w = s.skinWeight[v * 4] + s.skinWeight[v * 4 + 1] + s.skinWeight[v * 4 + 2] + s.skinWeight[v * 4 + 3];
        expect(Math.abs(w - 1)).toBeLessThan(1e-4);
      }
      // the model is as tall as the figure (within a couple of grid cells), ignoring the separate details
      let top = -Infinity;
      for (let v = 0; v < nv; v++) top = Math.max(top, s.positions[v * 3 + 1]);
      expect(top).toBeLessThanOrEqual(f.heightM + s.cell * 2);
      expect(top).toBeGreaterThan(f.heightM * (key === 'dragon' ? 0.5 : 0.85));
    });
  }

  it('the house keeps its roof, and thin or glowing details stay separate pieces', () => {
    const house = sculpt(getFigure('house')!);
    let top = -Infinity;
    for (let v = 0; v < house.positions.length / 3; v++) top = Math.max(top, house.positions[v * 3 + 1]);
    expect(top).toBeGreaterThan(3.5); // walls are 2.4 m; the roof ridge is near 3.9 m
    const dragon = sculpt(getFigure('dragon')!);
    for (const p of ['membraneL', 'membraneTipR', 'flame', 'eyeL']) expect(dragon.separate).toContain(p);
    expect(dragon.separate).not.toContain('body');
  });

  it('a joint is shared between the two parts that meet there, so the skin bends there', () => {
    const f = getFigure('man')!;
    const s = sculpt(f);
    const fore = s.bones.indexOf('foreL'), arm = s.bones.indexOf('armL');
    let shared = 0;
    for (let v = 0; v < s.positions.length / 3; v++) {
      const ids = [s.skinIndex[v * 4], s.skinIndex[v * 4 + 1]];
      const ws = [s.skinWeight[v * 4], s.skinWeight[v * 4 + 1]];
      if (ids.includes(fore) && ids.includes(arm) && Math.min(...ws) > 0.15) shared++;
    }
    expect(shared).toBeGreaterThan(10);
  });

  it('colours do not blend: every vertex is exactly one part colour, and a shirt meets the skin in a clean edge', () => {
    const f = getFigure('man')!;
    const s = sculpt(f);
    const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    const palette = f.parts.map((p) => {
      const n = parseInt(p.color.replace('#', '').padEnd(6, '0').slice(0, 6), 16);
      return [lin(((n >> 16) & 255) / 255), lin(((n >> 8) & 255) / 255), lin((n & 255) / 255)];
    });
    const colours = new Set<string>();
    for (let v = 0; v < s.positions.length / 3; v++) {
      const c = [s.colors[v * 3], s.colors[v * 3 + 1], s.colors[v * 3 + 2]];
      const hit = palette.some((q) => Math.abs(q[0] - c[0]) + Math.abs(q[1] - c[1]) + Math.abs(q[2] - c[2]) < 1e-5);
      expect(hit).toBe(true);
      colours.add(c.map((x) => x.toFixed(4)).join());
    }
    // more than one colour, and every triangle is a single colour (no gradient across a triangle)
    expect(colours.size).toBeGreaterThan(2);
    for (let t = 0; t < s.indices.length; t += 3) {
      const [a, b, c] = [s.indices[t], s.indices[t + 1], s.indices[t + 2]];
      for (const k of [0, 1, 2]) {
        expect(s.colors[a * 3 + k]).toBe(s.colors[b * 3 + k]);
        expect(s.colors[a * 3 + k]).toBe(s.colors[c * 3 + k]);
      }
    }
  });

  it('a triangle across two parts is cut where they are equally near, sharing the cut points', () => {
    // two triangles sharing an edge (0-2): vertex 0 and 1 on part 0 (red), vertex 2 and 3 on part 1 (blue);
    // the parts are equally near at x = 0.25
    const positions = new Float32Array([0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0]);
    const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const colors = new Float32Array([1, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1]);
    const skinIndex = new Uint16Array([0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
    const skinWeight = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
    const owner = new Int32Array([0, 0, 1, 1]);
    const dist = (x: number, _y: number, _z: number, part: number) => Math.abs(x - (part === 0 ? -0.5 : 1));
    const out = cutSeams({ positions, normals, colors, skinIndex, skinWeight, indices: [0, 2, 1, 1, 2, 3] }, owner, dist, [[1, 0, 0], [0, 0, 1]]);
    const nv = out.positions.length / 3;
    // edges 0-2 and 1-2 cut (one shared by both triangles), 1-3 too: three points, each in red and blue
    expect(nv).toBe(4 + 6);
    for (let v = 4; v < nv; v++) {
      expect(out.positions[v * 3]).toBeCloseTo(0.25, 5);
      // halfway skin between the bones of the two sides
      expect(out.skinWeight[v * 4] + out.skinWeight[v * 4 + 1]).toBeCloseTo(1, 5);
    }
    for (let t = 0; t < out.indices.length; t += 3) {
      const [a, b, c] = [out.indices[t], out.indices[t + 1], out.indices[t + 2]];
      expect(out.colors[a * 3]).toBe(out.colors[b * 3]);
      expect(out.colors[a * 3]).toBe(out.colors[c * 3]);
      // winding kept: every piece still faces +z, as the two input triangles do
      const ax = out.positions[a * 3], ay = out.positions[a * 3 + 1];
      const cross = (out.positions[b * 3] - ax) * (out.positions[c * 3 + 1] - ay) - (out.positions[b * 3 + 1] - ay) * (out.positions[c * 3] - ax);
      expect(cross).toBeGreaterThan(0);
    }
  });

  it('far-away models snap seams to whole triangles (no new triangles), and the outline skips the seam copies', () => {
    const f = getFigure('man')!;
    const near = sculpt(f);
    const far = sculpt(f, { detail: 0.38 });
    const plain = sculpt(f, { detail: 0.38, seams: 'cut' });
    // snapping adds no triangles: the far model has exactly the uncut skin's triangles
    expect(far.indices.length).toBe(far.hull!.length);
    expect(plain.indices.length).toBeGreaterThan(far.indices.length);
    expect(far.positions.length).toBeLessThan(plain.positions.length);
    // still one colour per triangle
    for (let t = 0; t < far.indices.length; t += 3) {
      const [a, b, c] = [far.indices[t], far.indices[t + 1], far.indices[t + 2]];
      for (const k of [0, 1, 2]) expect(far.colors[a * 3 + k] === far.colors[b * 3 + k] && far.colors[a * 3 + k] === far.colors[c * 3 + k]).toBe(true);
    }
    // the outline's triangles use only the skin's own vertices (no seam copies)
    for (const s of [near, far]) {
      const n0 = s.hull!.reduce((m, v) => Math.max(m, v), 0) + 1;
      expect(n0).toBeLessThan(s.positions.length / 3);
      expect(s.hull!.length).toBeLessThan(s.indices.length + 1);
    }
  });
});
