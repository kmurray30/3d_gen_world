import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../src/shared/figure/catalog/index';
import { buildRoadGraph, distToPolyline, pathAt, reachableLanes, rightOf, type RoadGraph } from '../../src/shared/city/roads';
import { townWorld } from '../../src/shared/city/town';
import { extraWords, type Tag, type TownWord } from '../../src/shared/city/items';
import type { PathSpec } from '../../src/shared/terrain/field';

const nodeAt = (g: RoadGraph, x: number, z: number) => g.nodes.find((n) => n.edges.length && Math.hypot(n.x - x, n.z - z) < 2.5);

/** Every lane runs a quarter of its street's width right of the street's middle line. */
function expectLanesOnTheRight(g: RoadGraph) {
  for (const l of g.lanes) {
    const e = g.edges[l.edge];
    for (const s of [l.len * 0.25, l.len * 0.5, l.len * 0.75]) {
      const p = pathAt(l, s);
      // the nearest point of the middle line, and which side of the way the lane goes it is on
      let best = Infinity, bx = 0, bz = 0;
      for (let i = 0; i + 1 < e.pts.length; i++) {
        const [ax, az] = e.pts[i], [cx, cz] = e.pts[i + 1];
        const dx = cx - ax, dz = cz - az;
        const t = Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.z - az) * dz) / (dx * dx + dz * dz || 1)));
        const d = Math.hypot(p.x - (ax + t * dx), p.z - (az + t * dz));
        if (d < best) [best, bx, bz] = [d, ax + t * dx, az + t * dz];
      }
      expect(best).toBeGreaterThan(l.width / 4 - 0.2);
      expect(best).toBeLessThan(l.width / 4 + 0.2);
      const [rx, rz] = rightOf([p.dx, p.dz]);
      expect((p.x - bx) * rx + (p.z - bz) * rz).toBeGreaterThan(0);
    }
  }
}

describe('road graph', () => {
  // two avenues crossing; a street stopping short of one (carried on to it); a street with a short stub past the
  // corner it turns; a dead end
  const streets: PathSpec[] = [
    { pts: [[-100, 0], [100, 0]], width: 11 },
    { pts: [[0, -100], [0, 100]], width: 11 },
    { pts: [[60, 8], [60, 80]], width: 6 },
    { pts: [[0, 80], [62, 80]], width: 6 },
    { pts: [[0, -50], [40, -50]], width: 6 },
  ];
  const g = buildRoadGraph(streets);

  it('finds the junctions: crossings, tees, a gap closed, a stub dropped, dead ends', () => {
    expect(nodeAt(g, 0, 0)?.edges.length).toBe(4);
    expect(nodeAt(g, 60, 0)?.edges.length).toBe(3);
    expect(nodeAt(g, 0, 80)?.edges.length).toBe(3);
    expect(nodeAt(g, 60, 80)?.edges.length).toBe(2);
    expect(g.nodes.some((n) => n.edges.length === 1 && Math.hypot(n.x - 62, n.z - 80) < 1)).toBe(false);
    expect(nodeAt(g, 0, -50)?.edges.length).toBe(3);
    for (const [x, z] of [[40, -50], [100, 0], [-100, 0], [0, 100], [0, -100]]) expect(nodeAt(g, x, z)?.edges.length).toBe(1);
  });

  it('has a lane each way on the right of every street, faster on the avenues', () => {
    expect(g.lanes.length).toBe(g.edges.length * 2);
    expectLanesOnTheRight(g);
    for (const l of g.lanes) expect(g.lanes[l.opposite].opposite).toBe(l.id);
    const avenue = g.lanes.find((l) => l.width === 11)!;
    const street = g.lanes.find((l) => l.width === 6)!;
    expect(avenue.speed).toBeGreaterThan(street.speed);
  });

  it('connects every lane to every other, with smooth turns', () => {
    for (const l of g.lanes) expect(l.turns.length).toBeGreaterThan(0);
    expect(reachableLanes(g, 0).size).toBe(g.lanes.length);
    expect(reachableLanes(g, 0, true).size).toBe(g.lanes.length);
    for (const t of g.turns) {
      const a = g.lanes[t.from], b = g.lanes[t.to];
      // from the end of one lane to the start of the next, without kinks
      expect(Math.hypot(t.pts[0][0] - a.pts[a.pts.length - 1][0], t.pts[0][1] - a.pts[a.pts.length - 1][1])).toBeLessThan(0.01);
      expect(Math.hypot(t.pts[t.pts.length - 1][0] - b.pts[0][0], t.pts[t.pts.length - 1][1] - b.pts[0][1])).toBeLessThan(0.01);
      for (let i = 1; i + 1 < t.pts.length; i++) {
        const h0 = Math.atan2(t.pts[i][0] - t.pts[i - 1][0], t.pts[i][1] - t.pts[i - 1][1]);
        const h1 = Math.atan2(t.pts[i + 1][0] - t.pts[i][0], t.pts[i + 1][1] - t.pts[i][1]);
        expect(Math.abs(Math.atan2(Math.sin(h1 - h0), Math.cos(h1 - h0)))).toBeLessThan(0.7);
      }
    }
    // right turns go right, left turns left
    const n = nodeAt(g, 0, 0)!;
    const angles = g.turns.filter((t) => t.node === n.id).map((t) => Math.round(t.angle));
    expect(angles.filter((a) => a === 90).length).toBe(4);
    expect(angles.filter((a) => a === -90).length).toBe(4);
    expect(angles.filter((a) => a === 0).length).toBe(4);
  });

  it('drives every street of Everytown', () => {
    const root = path.resolve('.');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'assets/manifest.json'), 'utf8')).words as Record<string, { t: TownWord['kind']; hm: number }>;
    const vocab: TownWord[] = Object.entries(manifest).map(([word, e]) => ({ word, kind: e.t, hm: e.hm }));
    const words: TownWord[] = [...vocab, ...extraWords(new Set(vocab.map((w) => w.word)))];
    const tags = JSON.parse(fs.readFileSync(path.join(root, 'src/shared/city/tags.json'), 'utf8')) as Record<string, Tag>;
    const town = townWorld(words, tags, () => null, () => null, 0).town;
    const tg = buildRoadGraph(town.streets);
    expect(tg.lanes.length).toBeGreaterThan(50);
    // one network: from any lane you can drive to any other and back
    expect(reachableLanes(tg, 0).size).toBe(tg.lanes.length);
    expect(reachableLanes(tg, 0, true).size).toBe(tg.lanes.length);
    expectLanesOnTheRight(tg);
    // and the lanes stay on the streets as drawn
    for (const l of tg.lanes)
      for (const [x, z] of l.pts) expect(Math.min(...town.streets.map((s) => distToPolyline(x, z, s.pts) - s.width / 2))).toBeLessThan(0.3);
  });
});
