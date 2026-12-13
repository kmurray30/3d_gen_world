/**
 * Where a person's drawn face features are, in one place. The painter (client/render/figure/face.ts) lays the eyes,
 * nose and mouth out in a box; the solid looks (cel, toon) wrap that box round the head's sphere as a texture; and the
 * accessories that must sit on a feature (glasses on the eyes, a moustache on the lip, a clown nose on the nose) ask
 * here for the spot on the head. Before this the accessories guessed their own fractions of the head, and the glasses
 * floated on the eyebrows of every face. The flat looks paint the face where the solid looks show it from the front
 * (flatFaceBox); origami, whose folded head is smaller, paints a smaller face on its facets and shrinks the
 * accessories onto it (origamiFace, origamiParts, origamiEyes).
 */
import type { Vec3 } from './types';
import { apply, euler } from './math';

const TO_DEG = 180 / Math.PI;

/** The features in the face box: x as a fraction of the box width from the centre line, y of the box height from
 *  the top. The eye radius `eyeR` is a fraction of the box width (eyes are `eyeR` * 0.82 wide and * 1.25 tall). */
export const FACE = {
  eyeX: 0.19,
  eyeY: 0.56,
  eyeR: 0.062,
  noseY: 0.66,
  mouthY: 0.78,
} as const;

/** How the face box is laid on an equirectangular head texture (2:1; a Three sphere's front is at u = 0.25): centred
 *  on u = 0.25, `uw` of the width wide (144 degrees round the head), from `v0` to `v0 + vh` of the height down. */
export const FACE_WRAP = { u: 0.25, uw: 0.4, v0: 0.152, vh: 0.74 } as const;

/** The cel look paints the face on a ball this much bigger than the head, just over the sculpted skin. */
export const FACE_LIFT = 1.035;

/** Height over width of a pixel step in the wrapped face box (so an eye's height, given in box widths, can be put in
 *  box heights): the texture is twice as wide as it is tall. */
export const FACE_ASPECT = (2 * FACE_WRAP.uw) / FACE_WRAP.vh;

/**
 * The spot on the head's face sphere at face-box fractions (fx right of the centre line in box widths, as the viewer
 * sees it, so +x on the figure; fy down from the top in box heights), relative to the head solid's centre, with the
 * sphere's outward normal there. `size` is the head solid's size; `lift` the face sphere's size over it.
 */
export function facePoint(size: Vec3, fx: number, fy: number, lift = FACE_LIFT): { at: Vec3; n: Vec3 } {
  // Three's SphereGeometry: u = phi / 2pi, v = 1 - theta / pi, and a vertex at
  // (-cos phi sin theta, cos theta, sin phi sin theta) times the radius; the canvas's top row is v = 1
  const phi = (FACE_WRAP.u + fx * FACE_WRAP.uw) * Math.PI * 2;
  const theta = (FACE_WRAP.v0 + fy * FACE_WRAP.vh) * Math.PI;
  const unit: Vec3 = [-Math.cos(phi) * Math.sin(theta), Math.cos(theta), Math.sin(phi) * Math.sin(theta)];
  const r = size.map((v) => (v / 2) * lift) as Vec3;
  const at = unit.map((v, i) => v * r[i]) as Vec3;
  const g = at.map((v, i) => v / (r[i] * r[i])) as Vec3;
  const k = Math.hypot(...g);
  return { at, n: g.map((v) => v / k) as Vec3 };
}

/** The centre of each eye ([+x, -x]) on the face sphere, with the normal there. */
export function eyeSpots(size: Vec3, lift = FACE_LIFT): [{ at: Vec3; n: Vec3 }, { at: Vec3; n: Vec3 }] {
  return [facePoint(size, FACE.eyeX, FACE.eyeY, lift), facePoint(size, -FACE.eyeX, FACE.eyeY, lift)];
}

/** How far a point is out of an ellipsoid of radii `r` round the origin: 1 on its surface, more outside. */
export function ellipsoidRadius(p: Vec3, r: Vec3): number {
  return Math.hypot(p[0] / r[0], p[1] / r[1], p[2] / r[2]);
}

/**
 * Where to paint the face box on a flat face (the paper look's face cutout, the origami head's sticker) so that the
 * features land where the solid looks put them seen from the front: the eyes and mouth on the front view of
 * facePoint(), so the same glasses, moustache and clown nose fit every look. In fractions of the head's front
 * outline (its width and height), from its centre, y down: the box's left, top, width and height.
 */
export function flatFaceBox(): { x: number; y: number; w: number; h: number } {
  const eye = facePoint([1, 1, 1], FACE.eyeX, FACE.eyeY).at;
  const mouth = facePoint([1, 1, 1], 0, FACE.mouthY).at;
  const w = eye[0] / FACE.eyeX;
  const h = (eye[1] - mouth[1]) / (FACE.mouthY - FACE.eyeY);
  return { x: -w / 2, y: -eye[1] - FACE.eyeY * h, w, h };
}

/**
 * How far up from the face's normal a lens is aimed, in degrees: its centre is on the line from the eye toward a
 * viewer this much above the face's own tilt, so the eye shows centred in the frame from straight ahead and from the
 * game camera up above alike (a lens stands a little off the face, so a lens on the plain normal looked low from
 * above, the eye at the top of its rim).
 */
export const LENS_AIM = 15;

/** The direction a lens over a spot with outward normal `n` stands off along: n, tipped up to LENS_AIM degrees above
 *  level in the side view (its sideways lean kept). */
export function lensAim(n: Vec3): Vec3 {
  const m = Math.hypot(n[1], n[2]);
  const a = (LENS_AIM * Math.PI) / 180;
  return [n[0], m * Math.sin(a), m * Math.cos(a)];
}

/** The origami look's folded head: Three's IcosahedronGeometry(0.5, 0), the ball every origami ball is folded as,
 *  scaled to the head's size. Its corners, and its faces as Three builds them. */
export const ORIGAMI_BALL: { v: Vec3[]; f: Array<[number, number, number]> } = (() => {
  const t = (1 + Math.sqrt(5)) / 2;
  const k = 0.5 / Math.hypot(1, t);
  const v: Vec3[] = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  const f: Array<[number, number, number]> = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  return { v: v.map((q) => q.map((x) => x * k) as Vec3), f };
})();

/** The folded head's faces that look forward: the face is drawn on these (a paper face folded with the head). */
export const ORIGAMI_FRONT = ORIGAMI_BALL.f.filter((t) => t.reduce((z, i) => z + ORIGAMI_BALL.v[i][2], 0) > 0.05);

/** The front of the folded head at (x, y) seen from straight ahead (fractions of the head's width and height from its
 *  centre, y up): how far forward its surface is there, in fractions of its depth (null off the head). */
export function origamiFrontZ(x: number, y: number): number | null {
  let best: number | null = null;
  for (const [i, j, k] of ORIGAMI_FRONT) {
    const [a, b, c] = [ORIGAMI_BALL.v[i], ORIGAMI_BALL.v[j], ORIGAMI_BALL.v[k]];
    // barycentric coordinates of (x, y) in the triangle seen from the front
    const det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (Math.abs(det) < 1e-9) continue;
    const u = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / det;
    const w = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / det;
    if (u < -1e-9 || w < -1e-9 || u + w > 1 + 1e-9) continue;
    const z = a[2] + u * (b[2] - a[2]) + w * (c[2] - a[2]);
    if (best === null || z > best) best = z;
  }
  return best;
}

/** Whether a point (fractions of the head's size from its centre) is inside the folded head. */
export function insideOrigamiHead(p: Vec3): boolean {
  for (const [i, j, k] of ORIGAMI_BALL.f) {
    const [a, b, c] = [ORIGAMI_BALL.v[i], ORIGAMI_BALL.v[j], ORIGAMI_BALL.v[k]];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    // outward: away from the centre
    const out = Math.sign(n[0] * a[0] + n[1] * a[1] + n[2] * a[2]) || 1;
    if (out * (n[0] * (p[0] - a[0]) + n[1] * (p[1] - a[1]) + n[2] * (p[2] - a[2])) > 0) return false;
  }
  return true;
}

/**
 * The origami face: the folded head is a smaller solid than the round head the other looks draw (its front outline a
 * hexagon 0.85 of the head across and tall, its chin a facet sloping away under the face), so its face is the solid
 * looks' face (flatFaceBox, as seen from the front) shrunk by `s` about the point `a` (fractions of the head's size
 * from its centre; y up, z forward): `cover` of the head's width wide, its eye row `eyeY` of the head's height below
 * the centre, high enough that the mouth (even a big smile) stays on the forward facets above the chin. The
 * accessories on the features (glasses, a moustache, a clown nose) shrink the same way (origamiParts), so they keep
 * their places on it; the shrunk face ball's front stands `front` of the head's depth ahead of its centre, just over
 * the folded head's front ridge (0.425), so a glasses bridge or a moustache is never buried in the paper.
 *
 * The face is painted on the folded facets themselves, a little behind the glasses: the painted eyes go where a
 * lens's line of sight from `aim` degrees above meets the paper (origamiEyes), between straight ahead and the game
 * camera up above, and a little smaller (`eyeScale`), so each eye shows in its frame from both. `box` is the face box
 * to paint, as flatFaceBox's, and `eyeR` the painted eyes' radius.
 */
export const ORIGAMI = { cover: 0.92, eyeY: 0.04, front: 0.44, aim: 15, eyeScale: 0.85 } as const;

export function origamiFace(): { s: number; a: Vec3; box: { x: number; y: number; w: number; h: number }; eyeR: number } {
  const flat = flatFaceBox();
  const eye = facePoint([1, 1, 1], FACE.eyeX, FACE.eyeY).at;
  const s = ORIGAMI.cover / flat.w;
  // the round face's front at the eye row, carried to just over the folded head's ridge
  const r = FACE_LIFT / 2;
  const front = r * Math.sqrt(1 - (eye[1] / r) ** 2);
  const a: Vec3 = [0, (-ORIGAMI.eyeY - s * eye[1]) / (1 - s), (ORIGAMI.front - s * front) / (1 - s)];
  const map = (y: number) => -a[1] + s * (y + a[1]);
  return { s, a, box: { x: flat.x * s, y: map(flat.y), w: flat.w * s, h: flat.h * s }, eyeR: FACE.eyeR * ORIGAMI.eyeScale };
}

type FacePart = { name: string; parent?: string; role?: string; shape?: string; at: Vec3; size: Vec3; off?: Vec3; srot?: Vec3; onFace?: true | 'lens' | 'reach' };

/**
 * The parts as origami builds them: the accessories worn on the face's features (`onFace`) shrunk onto its smaller
 * face (origamiFace), everything else as it is. A lens then turns upright and sits back toward the folded paper
 * until its rim nearly touches it (the round head bulges forward round the eyes where the folded one falls away to
 * the sides), so the painted eye behind it is not far behind.
 */
export function origamiParts<P extends FacePart>(parts: P[]): P[] {
  const face = parts.find((p) => p.role === 'face' && p.parent === 'head');
  if (!face || !parts.some((p) => p.onFace)) return parts;
  const { s, a } = origamiFace();
  const c = face.off ?? [0, 0, 0];
  const size = face.size;
  const A = a.map((v, i) => c[i] + v * size[i]) as Vec3;
  /** A rod from a feature out round the head (a glasses arm to the ear, a snorkel from the mouth): its front end
   *  moves with the face and back onto the paper, as the lens it hangs from does, and its far end stays where it was
   *  (outside the folded head). Straight between the two it would cut through the folded head's front corner, so it
   *  bends once: out to the first point of its old line it can reach without going inside, then on along that line. */
  const reach = (p: P): P[] => {
    const half = (p.size[1] - p.size[0]) / 2;
    const d = apply(euler(p.srot ?? [0, 0, 0]), [0, 1, 0]);
    const ends: Vec3[] = [1, -1].map((k) => p.at.map((v, i) => v + d[i] * half * k) as Vec3);
    const [front, far] = ends[0][2] >= ends[1][2] ? ends : [ends[1], ends[0]];
    const f = front.map((v, i) => A[i] + (v - A[i]) * s) as Vec3;
    const z = origamiFrontZ((f[0] - c[0]) / size[0], (f[1] - c[1]) / size[1]);
    if (z !== null) f[2] = c[2] + z * size[2] + p.size[0] * 0.5 + size[0] * 0.012;
    const rod = (a: Vec3, b: Vec3, name: string): P | null => {
      const v: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const len = Math.hypot(...v);
      if (len < 1e-5) return null;
      const u = v.map((x) => x / len) as Vec3;
      // the same turn the accessories give a rod (its long axis, y, along u)
      const srot: Vec3 = [Math.atan2(u[2], u[1]) * TO_DEG, 0, Math.asin(Math.max(-1, Math.min(1, -u[0]))) * TO_DEG];
      return { ...p, name, at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], size: [p.size[0], len + p.size[0], p.size[2]], srot };
    };
    const lerp = (a: Vec3, b: Vec3, t: number) => a.map((x, i) => x + (b[i] - x) * t) as Vec3;
    const clear = (a: Vec3, b: Vec3) => {
      for (let i = 1; i < 12; i++) {
        const q = lerp(a, b, i / 12);
        if (insideOrigamiHead([(q[0] - c[0]) / size[0], (q[1] - c[1]) / size[1], (q[2] - c[2]) / size[2]])) return false;
      }
      return true;
    };
    let pieces: Array<P | null> = [rod(f, far, p.name)];
    if (!clear(f, far))
      for (let t = 0.1; t < 0.9; t += 0.05) {
        const bend = lerp(front, far, t);
        if (!clear(f, bend)) continue;
        pieces = [rod(f, bend, p.name), rod(bend, far, `${p.name}_back`)];
        break;
      }
    const out = pieces.filter((q): q is P => q !== null);
    return out.length ? out : [p];
  };
  return parts.flatMap((p) => {
    if (!p.onFace || p.parent !== 'head') return [p];
    if (p.onFace === 'reach') return reach(p);
    const q: P = { ...p, at: p.at.map((v, i) => A[i] + (v - A[i]) * s) as Vec3, size: p.size.map((v) => v * s) as Vec3, off: p.off ? (p.off.map((v) => v * s) as Vec3) : undefined };
    if (p.onFace !== 'lens') {
      // a moustache pressed onto the round face would sink into the paper where the folded face is flat: it stands
      // just proud of the paper instead (a clown nose stands well out already)
      const z = q.shape === 'ball' ? origamiFrontZ((q.at[0] - c[0]) / size[0], (q.at[1] - c[1]) / size[1]) : null;
      if (z !== null) q.at = [q.at[0], q.at[1], Math.max(q.at[2], c[2] + z * size[2] + q.size[2] * 0.3)];
      return q;
    }
    // the folded face is upright where the round one leans back under the eyes: the lens faces the way the eye is seen
    // from (ORIGAMI.aim degrees up), so its frame shows as open from straight ahead as from the game camera
    q.srot = [-ORIGAMI.aim, p.srot?.[1] ?? 0, p.srot?.[2] ?? 0];
    // the lens's back (its rim and its middle) over the paper: how far it could come back
    const R = euler(q.srot);
    let room = Infinity;
    for (const k of [1, 0.6, 0])
      for (let i = 0; i < 24; i++) {
        const t = (i / 24) * Math.PI * 2;
        const b = apply(R, [Math.cos(t) * (q.size[0] / 2) * k, Math.sin(t) * (q.size[1] / 2) * k, -q.size[2] / 2]);
        const pt = [q.at[0] + b[0] - c[0], q.at[1] + b[1] - c[1], q.at[2] + b[2] - c[2]];
        const z = origamiFrontZ(pt[0] / size[0], pt[1] / size[1]);
        if (z !== null) room = Math.min(room, pt[2] - z * size[2]);
      }
    const back = room - size[0] * 0.012;
    if (back > 0 && back < Infinity) q.at = [q.at[0], q.at[1], q.at[2] - back];
    return q;
  });
}

/**
 * Where origami paints the eyes (in the face box, as FACE.eyeX and FACE.eyeY) for a figure whose parts are `parts`
 * (as origamiParts gives them): behind its lenses, where each lens's line of sight from ORIGAMI.aim degrees up meets
 * the folded paper, so seen from straight ahead the lens is a little high on the eye and from the game camera a
 * little low, never off it. Both eyes alike (the mean of the lenses); without lenses, the shared layout's place.
 */
export function origamiEyes<P extends FacePart>(parts: P[]): { x: number; y: number } {
  const face = parts.find((p) => p.role === 'face' && p.parent === 'head');
  const lenses = parts.filter((p) => p.onFace === 'lens' && p.parent === 'head');
  if (!face || !lenses.length) return { x: FACE.eyeX, y: FACE.eyeY };
  const { box } = origamiFace();
  const c = face.off ?? [0, 0, 0];
  const [w, h, d] = face.size;
  const k = (d / h) * Math.tan((ORIGAMI.aim * Math.PI) / 180);
  let sx = 0, sy = 0;
  for (const p of lenses) {
    const L = [(p.at[0] - c[0]) / w, (p.at[1] - c[1]) / h, (p.at[2] - c[2]) / d];
    let y = L[1];
    for (let i = 0; i < 8; i++) y = L[1] - (L[2] - (origamiFrontZ(L[0], y) ?? 0)) * k;
    sx += Math.abs(L[0]) / box.w;
    sy += (-y - box.y) / box.h;
  }
  return { x: sx / lenses.length, y: sy / lenses.length };
}
