import { describe, expect, it } from 'vitest';
import { contours } from '../../src/client/render/terrain';

/** Signed area of a ring of [x, y, x, y, ...] points. */
function area(r: number[]): number {
  let a = 0;
  for (let q = 0; q < r.length; q += 2) {
    const x1 = r[(q + 2) % r.length], y1 = r[(q + 3) % r.length];
    a += r[q] * y1 - x1 * r[q + 1];
  }
  return a / 2;
}

function field(n: number, f: (i: number, j: number) => number): Float32Array {
  const out = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) out[j * n + i] = f(i, j);
  return out;
}

describe('ground contours (cel paint)', () => {
  it('traces a disc as one closed ring on its edge', () => {
    const n = 40;
    const rings = contours(field(n, (i, j) => 10 - Math.hypot(i - 20, j - 20)), n, 0, 1);
    expect(rings.length).toBe(1);
    expect(Math.abs(area(rings[0]))).toBeGreaterThan(Math.PI * 100 * 0.97);
    expect(Math.abs(area(rings[0]))).toBeLessThan(Math.PI * 100 * 1.01);
    for (let q = 0; q < rings[0].length; q += 2) expect(Math.abs(Math.hypot(rings[0][q] - 20, rings[0][q + 1] - 20) - 10)).toBeLessThan(0.1);
  });

  it('gives a hole the opposite winding, so one nonzero fill leaves it empty', () => {
    const n = 40;
    const rings = contours(field(n, (i, j) => { const d = Math.hypot(i - 20, j - 20); return Math.min(10 - d, d - 4); }), n, 0, 1);
    expect(rings.length).toBe(2);
    const [a, b] = rings.map(area);
    expect(Math.sign(a)).toBe(-Math.sign(b));
    expect(Math.abs(a + b)).toBeGreaterThan(Math.PI * 84 * 0.95);
    expect(Math.abs(a + b)).toBeLessThan(Math.PI * 84 * 1.03);
  });

  it('closes shapes that run off the map, and traces the other side with sign -1', () => {
    const n = 30;
    const f = field(n, (i) => i - 10.5); // the right part of the map is "inside"
    const pos = contours(f, n, 0, 1);
    expect(pos.length).toBe(1);
    expect(Math.abs(area(pos[0]))).toBeGreaterThan(18 * 29);
    const neg = contours(f, n, 0, -1);
    expect(neg.length).toBe(1);
    expect(Math.abs(area(neg[0]))).toBeGreaterThan(10 * 29);
  });
});
