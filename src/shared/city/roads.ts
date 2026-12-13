/**
 * The road network of a town, built at runtime from its street polylines (`town.streets`): junction nodes where
 * streets cross or meet (an end that stops short of a street it points at is carried on to it), edges between
 * them, and two lanes per edge, one each way, a quarter of the street's width to the right of its middle. At
 * each node every lane coming in has turns: smooth curves onto every lane going out along another street, or a
 * U-turn at a dead end. Pure and headless: traffic drives on it, tests check it.
 */
import type { PathSpec } from '../terrain/field';

export type P2 = [number, number];

export interface RoadNode {
  id: number;
  x: number;
  z: number;
  edges: number[];
}

export interface RoadEdge {
  id: number;
  a: number;
  b: number;
  /** Middle line from node a to node b. */
  pts: P2[];
  width: number;
  len: number;
}

/** A drivable line: points, the distance along it at each point, its length and its speed (m/s). */
export interface RoadPath {
  pts: P2[];
  cum: number[];
  len: number;
  speed: number;
}

export interface Lane extends RoadPath {
  id: number;
  edge: number;
  from: number;
  to: number;
  width: number;
  /** One of the widest streets (an avenue): faster. */
  avenue: boolean;
  /** The lane the other way along the same edge. */
  opposite: number;
  /** Turns from this lane's end onto the next lanes. */
  turns: Turn[];
}

export interface Turn extends RoadPath {
  id: number;
  node: number;
  from: number;
  to: number;
  /** Degrees turned, + to the left, - to the right (about 180 for a U-turn). */
  angle: number;
}

export interface RoadGraph {
  nodes: RoadNode[];
  edges: RoadEdge[];
  lanes: Lane[];
  turns: Turn[];
  maxWidth: number;
}

/** Ends closer than this become one junction. */
const MERGE = 1.2;
const EPS = 0.05;

const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const cross = (a: P2, b: P2) => a[0] * b[1] - a[1] * b[0];
const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const norm = (a: P2): P2 => {
  const l = Math.hypot(a[0], a[1]) || 1;
  return [a[0] / l, a[1] / l];
};
/** Right of a direction (x right, z toward the viewer, y up): (-dz, dx). */
export const rightOf = (d: P2): P2 => [-d[1], d[0]];

export function makePath(pts: P2[], speed: number): RoadPath {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return { pts, cum, len: cum[cum.length - 1], speed };
}

/** Point and unit direction at distance s along a path (clamped to its ends). */
export function pathAt(p: RoadPath, s: number, out: { x: number; z: number; dx: number; dz: number } = { x: 0, z: 0, dx: 0, dz: 1 }) {
  const { pts, cum } = p;
  const n = pts.length;
  s = Math.max(0, Math.min(p.len, s));
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid;
  }
  const a = pts[lo];
  const b = pts[hi];
  const seg = cum[hi] - cum[lo];
  const t = seg > 1e-9 ? (s - cum[lo]) / seg : 0;
  out.x = a[0] + (b[0] - a[0]) * t;
  out.z = a[1] + (b[1] - a[1]) * t;
  if (seg > 1e-9) {
    out.dx = (b[0] - a[0]) / seg;
    out.dz = (b[1] - a[1]) / seg;
  }
  return out;
}

/** Closest distance from (x, z) to a polyline. */
export function distToPolyline(x: number, z: number, pts: ReadonlyArray<P2>): number {
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, az] = pts[i];
    const [bx, bz] = pts[i + 1];
    const dx = bx - ax, dz = bz - az;
    const l2 = dx * dx + dz * dz;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}

/** Whether a point is on some street (within its half width, plus a margin). */
export function onRoad(streets: ReadonlyArray<PathSpec>, x: number, z: number, margin = 0): boolean {
  return streets.some((s) => distToPolyline(x, z, s.pts as P2[]) <= s.width / 2 + margin);
}

/** A polyline moved sideways by `d` (to the right of its direction when d > 0), mitred at its corners. */
function offsetLine(pts: P2[], d: number): P2[] {
  return pts.map((p, i) => {
    const a = norm(sub(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(0, i - 1)]));
    let r = rightOf(a);
    if (i > 0 && i < pts.length - 1) {
      const r0 = rightOf(norm(sub(p, pts[i - 1])));
      const r1 = rightOf(norm(sub(pts[i + 1], p)));
      const m = norm([r0[0] + r1[0], r0[1] + r1[1]]);
      const k = Math.max(0.5, dot(m, r0));
      r = [m[0] / k, m[1] / k];
    }
    return [p[0] + r[0] * d, p[1] + r[1] * d];
  });
}

/** The part of a polyline from distance s0 to s1. */
function slice(pts: P2[], s0: number, s1: number): P2[] {
  const path = makePath(pts, 0);
  const out: P2[] = [];
  const at = (s: number): P2 => {
    const p = pathAt(path, s);
    return [p.x, p.z];
  };
  out.push(at(s0));
  for (let i = 1; i < pts.length - 1; i++) if (path.cum[i] > s0 + 1e-6 && path.cum[i] < s1 - 1e-6) out.push(pts[i]);
  out.push(at(s1));
  return out;
}

/** A cubic curve from p0 heading d0 to p3 heading d1, sampled into points. */
function curve(p0: P2, d0: P2, p3: P2, d1: P2, angle: number): P2[] {
  const chord = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]);
  const th = (Math.abs(angle) * Math.PI) / 180;
  // a circle's arc for equal ends: (2/3) tan(th/4) / sin(th/2) of the chord, a third when straight
  const k = chord * (th > 0.05 ? Math.min(1, ((2 / 3) * Math.tan(th / 4)) / Math.max(0.05, Math.sin(th / 2))) : 1 / 3);
  const p1: P2 = [p0[0] + d0[0] * k, p0[1] + d0[1] * k];
  const p2: P2 = [p3[0] - d1[0] * k, p3[1] - d1[1] * k];
  const n = Math.max(6, Math.min(40, Math.ceil((chord + k) / 0.5)));
  const out: P2[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, e = t * t * t;
    out.push([a * p0[0] + b * p1[0] + c * p2[0] + e * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + e * p3[1]]);
  }
  return out;
}

/** Speed of a lane: avenues 10 m/s, smaller streets slower the narrower they are. */
function laneSpeed(width: number, avenue: boolean): number {
  return avenue ? 10 : Math.max(4.5, Math.min(7.5, 3 + width * 0.45));
}

export function buildRoadGraph(streets: ReadonlyArray<PathSpec>): RoadGraph {
  // 1. clean polylines
  const polys: Array<{ pts: P2[]; width: number }> = [];
  for (const s of streets) {
    const pts: P2[] = [];
    for (const p of s.pts) if (!pts.length || Math.hypot(p[0] - pts[pts.length - 1][0], p[1] - pts[pts.length - 1][1]) > 1e-3) pts.push([p[0], p[1]]);
    if (pts.length >= 2 && s.width > 0) polys.push({ pts, width: s.width });
  }
  const maxWidth = Math.max(0, ...polys.map((p) => p.width));

  // 2. an end that stops short of a street it points at is carried on to it (a street meeting an avenue's kerb)
  const ext: Array<{ i: number; start: boolean; p: P2 }> = [];
  polys.forEach((poly, i) => {
    for (const start of [true, false]) {
      const n = poly.pts.length;
      const e = start ? poly.pts[0] : poly.pts[n - 1];
      const u = norm(start ? sub(poly.pts[0], poly.pts[1]) : sub(poly.pts[n - 1], poly.pts[n - 2]));
      let best = Infinity;
      polys.forEach((other, j) => {
        if (j === i) return;
        const reach = other.width / 2 + poly.width / 2 + 3;
        for (let k = 0; k + 1 < other.pts.length; k++) {
          const p = other.pts[k];
          const r = sub(other.pts[k + 1], p);
          const den = cross(u, r);
          if (Math.abs(den) < 1e-9) continue;
          const q = sub(p, e);
          const t = cross(q, r) / den;
          const v = cross(q, u) / den;
          if (v < -1e-6 || v > 1 + 1e-6 || t < -EPS || t > reach) continue;
          best = Math.min(best, t);
        }
      });
      if (best !== Infinity && best > EPS) ext.push({ i, start, p: [e[0] + u[0] * best, e[1] + u[1] * best] });
    }
  });
  for (const x of ext) {
    if (x.start) polys[x.i].pts.unshift(x.p);
    else polys[x.i].pts.push(x.p);
  }

  // 3. cut points: every end, and wherever two streets cross or touch
  type Cut = { at: number; p: P2 };
  const cuts: Cut[][] = polys.map((poly) => [
    { at: 0, p: poly.pts[0] },
    { at: poly.pts.length - 1, p: poly.pts[poly.pts.length - 1] },
  ]);
  for (let i = 0; i < polys.length; i++)
    for (let j = i + 1; j < polys.length; j++) {
      const A = polys[i].pts;
      const B = polys[j].pts;
      for (let a = 0; a + 1 < A.length; a++)
        for (let b = 0; b + 1 < B.length; b++) {
          const p = A[a];
          const r = sub(A[a + 1], p);
          const q = B[b];
          const s = sub(B[b + 1], q);
          const lr = Math.hypot(r[0], r[1]);
          const ls = Math.hypot(s[0], s[1]);
          const den = cross(r, s);
          if (Math.abs(den) < 1e-9 * lr * ls) {
            // parallel: only ends touching count
            for (const [P, Q, segA, endB] of [
              [A, B, a, b],
              [B, A, b, a],
            ] as Array<[P2[], P2[], number, number]>) {
              for (const k of [endB, endB + 1]) {
                const pt = Q[k];
                const pa = P[segA];
                const pb = P[segA + 1];
                const d = sub(pb, pa);
                const l2 = dot(d, d);
                const t = l2 > 0 ? dot(sub(pt, pa), d) / l2 : 0;
                if (t < -EPS / Math.sqrt(l2) || t > 1 + EPS / Math.sqrt(l2)) continue;
                const near: P2 = [pa[0] + d[0] * t, pa[1] + d[1] * t];
                if (Math.hypot(near[0] - pt[0], near[1] - pt[1]) > EPS) continue;
                const tc = Math.max(0, Math.min(1, t));
                if (P === A) cuts[i].push({ at: segA + tc, p: pt }), cuts[j].push({ at: k, p: pt });
                else cuts[j].push({ at: segA + tc, p: pt }), cuts[i].push({ at: k, p: pt });
              }
            }
            continue;
          }
          const w = sub(q, p);
          const t = cross(w, s) / den;
          const u = cross(w, r) / den;
          if (t < -EPS / lr || t > 1 + EPS / lr || u < -EPS / ls || u > 1 + EPS / ls) continue;
          const tc = Math.max(0, Math.min(1, t));
          const uc = Math.max(0, Math.min(1, u));
          const pt: P2 = [p[0] + r[0] * tc, p[1] + r[1] * tc];
          cuts[i].push({ at: a + tc, p: pt });
          cuts[j].push({ at: b + uc, p: pt });
        }
    }

  // 4. nodes: cut points within MERGE of each other are one junction
  const nodes: RoadNode[] = [];
  const nodeAt = (p: P2): number => {
    for (const n of nodes) if (Math.hypot(n.x - p[0], n.z - p[1]) <= MERGE) return n.id;
    nodes.push({ id: nodes.length, x: p[0], z: p[1], edges: [] });
    return nodes.length - 1;
  };

  // 5. edges between consecutive cuts along each street
  let edges: RoadEdge[] = [];
  polys.forEach((poly, i) => {
    const list = cuts[i].map((c) => ({ ...c, node: nodeAt(c.p) })).sort((x, y) => x.at - y.at);
    for (let k = 0; k + 1 < list.length; k++) {
      const c0 = list[k];
      const c1 = list[k + 1];
      if (c0.node === c1.node) continue;
      const n0 = nodes[c0.node];
      const n1 = nodes[c1.node];
      const pts: P2[] = [[n0.x, n0.z]];
      for (let v = Math.floor(c0.at) + 1; v < c1.at - 1e-6; v++) if (v > c0.at + 1e-6) pts.push(poly.pts[v]);
      pts.push([n1.x, n1.z]);
      const len = makePath(pts, 0).len;
      if (len < 0.3) continue;
      // the same stretch from two overlapping streets is kept once
      if (edges.some((e) => ((e.a === c0.node && e.b === c1.node) || (e.a === c1.node && e.b === c0.node)) && Math.abs(e.len - len) < 1)) continue;
      edges.push({ id: edges.length, a: c0.node, b: c1.node, pts, width: poly.width, len });
    }
  });

  // 6. stubs: the bit of a street poking past the junction where it ends (shorter than the junction is wide)
  const degree = () => {
    const d = new Map<number, number>();
    for (const e of edges) {
      d.set(e.a, (d.get(e.a) ?? 0) + 1);
      d.set(e.b, (d.get(e.b) ?? 0) + 1);
    }
    return d;
  };
  for (let pass = 0; pass < 4; pass++) {
    const d = degree();
    const widest = (n: number) => Math.max(0, ...edges.filter((e) => e.a === n || e.b === n).map((e) => e.width));
    const drop = edges.filter((e) => {
      const da = d.get(e.a)!, db = d.get(e.b)!;
      if (da === 1 && db >= 3) return e.len <= widest(e.b) + 1;
      if (db === 1 && da >= 3) return e.len <= widest(e.a) + 1;
      return false;
    });
    if (!drop.length) break;
    edges = edges.filter((e) => !drop.includes(e));
  }
  // junctions closer together than the streets are wide (a staggered crossroads) are one junction
  for (let pass = 0; pass < 50; pass++) {
    const widest = (n: number) => Math.max(0, ...edges.filter((e) => e.a === n || e.b === n).map((e) => e.width));
    const short = edges.find((e) => e.len < 0.8 * Math.max(widest(e.a), widest(e.b)) && degree().get(e.a)! > 1 && degree().get(e.b)! > 1);
    if (!short) break;
    const keep = nodes[short.a];
    const gone = nodes[short.b];
    keep.x = (keep.x + gone.x) / 2;
    keep.z = (keep.z + gone.z) / 2;
    edges = edges.filter((e) => !((e.a === short.a && e.b === short.b) || (e.a === short.b && e.b === short.a)));
    for (const e of edges) {
      if (e.a === gone.id) e.a = keep.id;
      if (e.b === gone.id) e.b = keep.id;
      if (e.a === keep.id) e.pts[0] = [keep.x, keep.z];
      if (e.b === keep.id) e.pts[e.pts.length - 1] = [keep.x, keep.z];
      e.len = makePath(e.pts, 0).len;
    }
    edges = edges.filter((e) => e.a !== e.b);
  }
  edges.forEach((e, i) => (e.id = i));
  for (const n of nodes) n.edges = [];
  for (const e of edges) {
    nodes[e.a].edges.push(e.id);
    nodes[e.b].edges.push(e.id);
  }

  // 7. lanes: one each way, a quarter of the width to the right, stopping short of the junction at each end
  const dirAway = (e: RoadEdge, n: number): P2 => (e.a === n ? norm(sub(e.pts[1], e.pts[0])) : norm(sub(e.pts[e.pts.length - 2], e.pts[e.pts.length - 1])));
  const trimAt = (n: number, e: RoadEdge): number => {
    const node = nodes[n];
    if (node.edges.length === 1) return e.width / 4 + 0.6;
    if (node.edges.length === 2) {
      const [e1, e2] = node.edges.map((id) => edges[id]);
      if (dot(dirAway(e1, n), dirAway(e2, n)) < -0.94) return 0.5;
    }
    return Math.max(...node.edges.map((id) => edges[id].width / 2)) + 0.4;
  };
  const lanes: Lane[] = [];
  for (const e of edges) {
    const avenue = e.width >= maxWidth * 0.9;
    for (const fwd of [true, false]) {
      const centre = fwd ? e.pts : [...e.pts].reverse();
      const from = fwd ? e.a : e.b;
      const to = fwd ? e.b : e.a;
      const line = offsetLine(centre, e.width / 4);
      const len = makePath(line, 0).len;
      const t0 = Math.min(trimAt(from, e), len * 0.42);
      const t1 = Math.min(trimAt(to, e), len * 0.42);
      const pts = slice(line, t0, len - t1);
      lanes.push({ ...makePath(pts, laneSpeed(e.width, avenue)), id: lanes.length, edge: e.id, from, to, width: e.width, avenue, opposite: lanes.length + (fwd ? 1 : -1), turns: [] });
    }
  }

  // 8. turns at every node from each lane coming in to each lane going out along another street (a U-turn at a
  // dead end)
  const turns: Turn[] = [];
  const endDir = (l: Lane): P2 => norm(sub(l.pts[l.pts.length - 1], l.pts[l.pts.length - 2]));
  const startDir = (l: Lane): P2 => norm(sub(l.pts[1], l.pts[0]));
  for (const node of nodes) {
    if (!node.edges.length) continue;
    const ins = lanes.filter((l) => l.to === node.id);
    const outs = lanes.filter((l) => l.from === node.id);
    for (const a of ins) {
      let options = outs.filter((b) => b.edge !== a.edge);
      if (!options.length) options = outs.filter((b) => b.edge === a.edge);
      for (const b of options) {
        const d0 = endDir(a);
        const d1 = startDir(b);
        // + is a left turn: the way out lies to the left of the way in
        let angle = (Math.atan2(-cross(d0, d1), dot(d0, d1)) * 180) / Math.PI;
        if (b.edge === a.edge) angle = 180;
        const p0 = a.pts[a.pts.length - 1];
        const p3 = b.pts[0];
        const pts = curve(p0, d0, p3, d1, angle);
        const chord = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]);
        const th = (Math.abs(angle) * Math.PI) / 180;
        const radius = th > 0.08 ? chord / (2 * Math.sin(Math.min(th, Math.PI) / 2)) : Infinity;
        const speed = Math.min(a.speed, b.speed, Math.max(2.5, Math.sqrt(2.6 * radius)));
        const t: Turn = { ...makePath(pts, speed), id: turns.length, node: node.id, from: a.id, to: b.id, angle };
        turns.push(t);
        a.turns.push(t);
      }
    }
  }
  return { nodes, edges, lanes, turns, maxWidth };
}

/** Lanes reachable from a lane by driving (for checks: in a connected town that is all of them). */
export function reachableLanes(g: RoadGraph, from: number, reverse = false): Set<number> {
  const into = new Map<number, number[]>();
  if (reverse) for (const t of g.turns) into.set(t.to, [...(into.get(t.to) ?? []), t.from]);
  const seen = new Set<number>([from]);
  const stack = [from];
  while (stack.length) {
    const l = stack.pop()!;
    const next = reverse ? (into.get(l) ?? []) : g.lanes[l].turns.map((t) => t.to);
    for (const n of next)
      if (!seen.has(n)) {
        seen.add(n);
        stack.push(n);
      }
  }
  return seen;
}
