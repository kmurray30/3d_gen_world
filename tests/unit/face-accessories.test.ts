/**
 * Face accessories sit on the drawn face: glasses, sunglasses, goggles, a monocle and an eyepatch over the eyes, a
 * moustache on the upper lip that leaves the smile showing (from the front and from the game camera above), a clown
 * nose on the nose, a mask over nose and mouth under the eyes, a beard as a big volume of its own round the chin.
 *
 * The eyes are found the way the solid looks draw them: the face painter's layout in its box, the box laid on a
 * 512 x 256 equirectangular texture, and that texture on a real Three sphere scaled to the face part (cel lifts it a
 * little over the head). The accessories are placed by their own code; this checks the two agree for every person
 * in the catalog who wears one. The flat looks (the paper cutout and the origami sticker) paint the face on the head's
 * front outline; their painter is run on a recording canvas and its eyes, nose and mouth checked against the same
 * accessories seen from the front.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import '../../src/shared/figure/catalog/index';
import { catalog } from '../../src/shared/figure/catalog/registry';
import { FACE, FACE_ASPECT, FACE_LIFT, FACE_WRAP, ellipsoidRadius, facePoint } from '../../src/shared/figure/face-layout';
import { drawFlatFace } from '../../src/client/render/figure/face';
import { apply, euler } from '../../src/shared/figure/math';
import type { FigPart, Figure, Vec3 } from '../../src/shared/figure/types';

const TEX_W = 512, TEX_H = 256;
const SEG_W = 720, SEG_H = 360;
const sphere = new THREE.SphereGeometry(0.5, SEG_W, SEG_H);
const pos = sphere.attributes.position;

/** The point of the unit-diameter Three sphere at texture uv, by interpolating its own vertices. */
function spherePoint(u: number, v: number): Vec3 {
  const fx = u * SEG_W, fy = (1 - v) * SEG_H;
  const ix = Math.min(SEG_W - 1, Math.floor(fx)), iy = Math.min(SEG_H - 1, Math.floor(fy));
  const tx = fx - ix, ty = fy - iy;
  const at = (x: number, y: number) => new THREE.Vector3().fromBufferAttribute(pos, y * (SEG_W + 1) + x);
  const p = at(ix, iy).multiplyScalar((1 - tx) * (1 - ty)).add(at(ix + 1, iy).multiplyScalar(tx * (1 - ty))).add(at(ix, iy + 1).multiplyScalar((1 - tx) * ty)).add(at(ix + 1, iy + 1).multiplyScalar(tx * ty));
  return [p.x, p.y, p.z];
}

/** Where the painter puts a face-box point on the cel face ball, in the head joint's frame (with its normal). */
function rendered(face: FigPart, bx: number, by: number): { at: Vec3; n: Vec3 } {
  // the box as cel.ts lays it on the canvas, and the painter's point inside it
  const fw = TEX_W * FACE_WRAP.uw, fh = TEX_H * FACE_WRAP.vh;
  const x0 = TEX_W * FACE_WRAP.u - fw / 2, y0 = TEX_H * FACE_WRAP.v0;
  const px = x0 + fw / 2 + bx * fw, py = y0 + by * fh;
  const s = spherePoint(px / TEX_W, 1 - py / TEX_H);
  const r = face.size.map((v) => v * FACE_LIFT) as Vec3;
  const off = face.off ?? [0, 0, 0];
  const at = s.map((v, i) => v * r[i] + off[i]) as Vec3;
  const g = s.map((v, i) => v / r[i]) as Vec3;
  const k = Math.hypot(...g);
  return { at, n: g.map((v) => v / k) as Vec3 };
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3) => Math.hypot(...a);

interface Wearer {
  word: string;
  fig: Figure;
  face: FigPart;
  parts: FigPart[];
}

function wearers(): Wearer[] {
  const out: Wearer[] = [];
  for (const [word, en] of catalog()) {
    const fig = en.f();
    const face = fig.parts.find((p) => p.role === 'face' && p.parent === 'head');
    const parts = fig.parts.filter((p) => /^face_[a-z]+(_lens|_strap)?_\d+$/.test(p.name) && p.parent === 'head');
    if (face && parts.length) out.push({ word, fig, face, parts });
  }
  return out;
}

const all = wearers();
const kindOf = (p: FigPart) => /^face_([a-z]+)/.exec(p.name)![1];
const EYE_KINDS = ['glasses', 'sunglasses', 'goggles', 'monocle', 'eyepatch'];

describe('face accessories on the drawn face', () => {
  it('the shared layout is where the renderer draws (cel face ball on a Three sphere)', () => {
    const face = all[0].face;
    for (const [bx, by] of [[FACE.eyeX, FACE.eyeY], [-FACE.eyeX, FACE.eyeY], [0, FACE.noseY], [0.1, FACE.mouthY]]) {
      const a = rendered(face, bx, by).at;
      const b = facePoint(face.size, bx, by).at.map((v, i) => v + (face.off ?? [0, 0, 0])[i]);
      expect(len(sub(a, b as Vec3))).toBeLessThan(face.size[0] * 0.003);
    }
  });

  it('every lens is centred on an eye and rests just in front of the face', () => {
    let lenses = 0;
    const kinds = new Set<string>();
    const bad: string[] = [];
    for (const w of all) {
      const W = w.face.size[0];
      const eyes = [rendered(w.face, FACE.eyeX, FACE.eyeY), rendered(w.face, -FACE.eyeX, FACE.eyeY)];
      const r = w.face.size.map((v) => (v / 2) * FACE_LIFT) as Vec3;
      const c = w.face.off ?? [0, 0, 0];
      for (const p of w.parts.filter((q) => q.name.includes('_lens_'))) {
        lenses++;
        kinds.add(kindOf(p));
        // the nearer eye; the lens centre must be on its line of sight (the face's normal there)
        const eye = eyes.reduce((a, b) => (len(sub(p.at, a.at)) < len(sub(p.at, b.at)) ? a : b));
        const d = sub(p.at, eye.at);
        const gap = dot(d, eye.n);
        const off = len(sub(d, eye.n.map((v) => v * gap) as Vec3));
        // seen straight from the front (x and y only) it is over the eye as well
        const front = Math.hypot(d[0], d[1]);
        // and its back (the rim, with the lens's thickness) is outside the face
        const R = euler(p.srot);
        const back = p.size[2] / 2;
        let inside = 0;
        for (let i = 0; i < 16; i++) {
          const a = (i / 16) * Math.PI * 2;
          const q = apply(R, [(Math.cos(a) * p.size[0]) / 2, (Math.sin(a) * p.size[1]) / 2, -back]);
          if (ellipsoidRadius(sub([p.at[0] + q[0], p.at[1] + q[1], p.at[2] + q[2]], c as Vec3), r) < 1) inside++;
        }
        if (off > W * 0.01 || gap < 0 || gap > W * 0.12 || front > W * 0.06 || inside) bad.push(`${w.word} ${p.name}: off ${(off / W).toFixed(3)}W gap ${(gap / W).toFixed(3)}W front ${(front / W).toFixed(3)}W rim inside ${inside}`);
      }
    }
    expect(bad).toEqual([]);
    expect(lenses).toBeGreaterThan(150);
    expect([...kinds].sort()).toEqual([...EYE_KINDS].sort());
  });

  it('pairs of lenses sit on both eyes, as far apart as the eyes', () => {
    for (const w of all) {
      const W = w.face.size[0];
      const eyeDX = Math.abs(rendered(w.face, FACE.eyeX, FACE.eyeY).at[0]);
      for (const kind of ['glasses', 'sunglasses', 'goggles']) {
        const ls = w.parts.filter((p) => p.name.startsWith(`face_${kind}_lens_`));
        if (!ls.length) continue;
        expect(ls.length).toBe(2);
        const [a, b] = ls;
        expect(Math.sign(a.at[0])).toBe(-Math.sign(b.at[0]));
        expect(Math.abs(Math.abs(a.at[0]) - eyeDX)).toBeLessThan(W * 0.05);
        expect(Math.abs(a.at[1] - b.at[1])).toBeLessThan(1e-6);
      }
    }
  });

  it('the clown nose sits on the nose', () => {
    let n = 0;
    for (const w of all) {
      const W = w.face.size[0];
      const nose = rendered(w.face, 0, FACE.noseY + 0.02).at;
      for (const p of w.parts.filter((q) => kindOf(q) === 'clownnose')) {
        n++;
        expect(len(sub(p.at, nose)), w.word).toBeLessThan(W * 0.09);
        expect(inBall(p, nose, 1.01), w.word).toBe(true);
      }
    }
    expect(n).toBeGreaterThan(1);
  });

  it('a moustache sits on the upper lip and never hides the smile, from the front or the game camera above', () => {
    let n = 0;
    const bad: string[] = [];
    for (const w of all) {
      const ms = w.parts.filter((q) => kindOf(q) === 'mustache');
      if (!ms.length) continue;
      n++;
      const nose = rendered(w.face, 0, FACE.noseY).at;
      const mouth = rendered(w.face, 0, FACE.mouthY).at;
      for (const p of ms) {
        // between the nose and the mouth
        if (!(p.at[1] < nose[1] && p.at[1] > mouth[1])) bad.push(`${w.word}: ${p.name} not between nose and mouth`);
      }
      // the drawn smile: its ends (narrow and wide smiles, the top of the ink line) and its middle
      const smile: Array<[number, number]> = [[-0.12, FACE.mouthY - 0.012], [0.12, FACE.mouthY - 0.012], [-0.07, FACE.mouthY - 0.012], [0.07, FACE.mouthY - 0.012], [0, FACE.mouthY + 0.01]];
      for (const deg of [0, 25, 30, 35]) {
        const a = (deg * Math.PI) / 180;
        const toCam: Vec3 = [0, Math.sin(a), Math.cos(a)];
        for (const [bx, by] of smile) {
          const q = rendered(w.face, bx, by).at;
          // a little bigger than the part, for the sculpt's soft blend into the head and the ink round it
          const hit = ms.find((p) => rayHitsBall(p, q, toCam, 1.12, p.noInk ? 0 : inkOf(w.fig)));
          if (hit) bad.push(`${w.word}: smile (${bx}, ${by}) hidden by ${hit.name} from ${deg} degrees up`);
        }
      }
    }
    expect(bad).toEqual([]);
    expect(n).toBeGreaterThan(20);
  });

  it('a mask covers nose and mouth and leaves the eyes clear', () => {
    let n = 0;
    for (const w of all) {
      for (const p of w.parts.filter((q) => kindOf(q) === 'mask')) {
        n++;
        // seen from the front it covers the nose and the mouth
        for (const [bx, by] of [[0, FACE.noseY + 0.02], [0, FACE.mouthY], [0.1, FACE.mouthY]]) expect(rayHitsBall(p, rendered(w.face, bx, by).at, [0, 0, 1]), `${w.word} ${bx} ${by}`).toBe(true);
        // and both eyes show, from the front and from above (its ink line may graze the bottom of an eye)
        const eyeH = FACE.eyeR * 1.25 * FACE_ASPECT;
        for (const s of [1, -1])
          for (const [dx, dy] of [[0, 0], [0, eyeH * 0.6], [FACE.eyeR * 0.82, 0], [-FACE.eyeR * 0.82, 0]])
            for (const deg of [0, 30]) {
              const a = (deg * Math.PI) / 180;
              expect(rayHitsBall(p, rendered(w.face, s * FACE.eyeX + dx, FACE.eyeY + dy).at, [0, Math.sin(a), Math.cos(a)], 1.03, inkOf(w.fig)), `${w.word} eye ${s} ${dx} ${dy} ${deg}`).toBe(false);
            }
      }
    }
    expect(n).toBeGreaterThan(5);
  });

  it('beards and masks are big volumes with their own outline, not smudges on the skin', () => {
    let n = 0;
    for (const w of all) {
      const [W, H, D] = w.face.size;
      const chin = rendered(w.face, 0, 0.98).at;
      for (const p of w.parts) {
        const kind = kindOf(p);
        if (kind !== 'beard' && kind !== 'longbeard' && kind !== 'mask') continue;
        n++;
        // as big as they always were: a good share of the head's front, standing out from the face
        expect(p.size[0], w.word).toBeGreaterThan(W * 0.69);
        expect(p.size[1], w.word).toBeGreaterThan(H * 0.37);
        // its front stands well out of the head's skin at its height
        const c = w.face.off ?? [0, 0, 0];
        const skin = (D / 2) * Math.sqrt(Math.max(0, 1 - ((p.at[1] - c[1]) / (H / 2)) ** 2));
        expect(p.at[2] + p.size[2] / 2 - skin, `${w.word} ${kind} stands out`).toBeGreaterThan(D * 0.08);
        expect(p.noInk, w.word).toBeFalsy();
        if (kind !== 'mask') expect(inBall(p, chin, 1.05), w.word).toBe(true);
      }
    }
    expect(n).toBeGreaterThan(40);
  });

  it('frames, straps and bridges stay out of the head', () => {
    const bad: string[] = [];
    for (const w of all) {
      const r = w.face.size.map((v) => (v / 2) * FACE_LIFT) as Vec3;
      const c = (w.face.off ?? [0, 0, 0]) as Vec3;
      for (const p of w.parts) {
        const kind = kindOf(p);
        if (!EYE_KINDS.includes(kind) || p.name.includes('_lens_')) continue;
        // the centre line of the piece
        const R = euler(p.srot);
        const pts: Vec3[] = [];
        if (p.shape === 'capsule') for (let i = 0; i <= 8; i++) pts.push(apply(R, [0, (i / 8 - 0.5) * (p.size[1] - p.size[0]), 0]));
        else {
          const tubeR = (p.tube ?? 0.25) * (p.size[0] / 2);
          const Rr = p.size[0] / 2 - tubeR;
          const half = p.shape === 'arc' ? ((p.arc ?? 180) * Math.PI) / 360 : Math.PI;
          for (let i = 0; i <= 24; i++) {
            const a = -half + (i / 24) * half * 2;
            pts.push(apply(R, [Math.sin(a) * Rr, Math.cos(a) * Rr * (p.size[1] / p.size[0]), 0]));
          }
        }
        const inside = pts.filter((q) => ellipsoidRadius(sub([p.at[0] + q[0], p.at[1] + q[1], p.at[2] + q[2]], c), r) < 1.0).length;
        if (inside) bad.push(`${w.word} ${p.name}: ${inside} of ${pts.length} points inside the head`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("an eyepatch's strap crosses the patch and passes over the other eye's brow", () => {
    let n = 0;
    for (const w of all) {
      const strap = w.parts.find((p) => p.name.startsWith('face_eyepatch_strap_'));
      if (!strap) continue;
      n++;
      const W = w.face.size[0];
      const R = euler(strap.srot);
      const tubeR = (strap.tube ?? 0.25) * (strap.size[0] / 2);
      const Rr = strap.size[0] / 2 - tubeR;
      const front: Vec3[] = [];
      for (let i = 0; i < 96; i++) {
        const a = (i / 96) * Math.PI * 2;
        const q = apply(R, [Math.sin(a) * Rr, Math.cos(a) * Rr * (strap.size[1] / strap.size[0]), 0]);
        const at: Vec3 = [strap.at[0] + q[0], strap.at[1] + q[1], strap.at[2] + q[2]];
        if (at[2] > (w.face.off ?? [0, 0, 0])[2]) front.push(at);
      }
      // seen from the front: the open eye (+x) and its brow-to-eye gap are clear of the band
      const eye = rendered(w.face, FACE.eyeX, FACE.eyeY).at;
      const eyeTop = rendered(w.face, FACE.eyeX, FACE.eyeY - FACE.eyeR * 1.25 * FACE_ASPECT).at;
      const near = Math.min(...front.map((q) => Math.hypot(q[0] - eye[0], q[1] - eye[1])));
      expect(near, w.word).toBeGreaterThan(Math.abs(eyeTop[1] - eye[1]) + tubeR + W * 0.04);
      // and the band runs across the patch
      const patch = w.parts.find((p) => p.name.startsWith('face_eyepatch_lens_'))!;
      expect(Math.min(...front.map((q) => Math.hypot(q[0] - patch.at[0], q[1] - patch.at[1]))), w.word).toBeLessThan(W * 0.04);
    }
    expect(n).toBeGreaterThan(1);
  });

  it('face accessories are built from few pieces (glasses <= 5, goggles <= 6, eyepatch <= 4)', () => {
    const most: Record<string, number> = { glasses: 5, sunglasses: 5, goggles: 6, eyepatch: 4, monocle: 1, mustache: 2, beard: 1, longbeard: 1, mask: 1, clownnose: 1, snorkel: 2 };
    let total = 0;
    for (const w of all) {
      const per = new Map<string, number>();
      for (const p of w.parts) per.set(kindOf(p), (per.get(kindOf(p)) ?? 0) + 1);
      for (const [kind, k] of per) {
        // a person can wear two of a kind (rare): count per wearing
        const wearings = w.parts.filter((p) => kindOf(p) === kind && (p.name.includes('_lens_') || !EYE_KINDS.includes(kind))).length / (EYE_KINDS.includes(kind) ? (kind === 'monocle' || kind === 'eyepatch' ? 1 : 2) : most[kind] ?? 1);
        expect(k / Math.max(1, Math.round(wearings)), `${w.word} ${kind}`).toBeLessThanOrEqual(most[kind] ?? 2);
      }
      total += w.parts.length;
    }
    // 870 pieces when every arm and strap was a chain of rods (403 before glasses had arms at all)
    expect(total).toBeLessThan(560);
  });

  it('the flat looks paint the eyes, nose and mouth where the accessories expect them', () => {
    const bad: string[] = [];
    let lenses = 0;
    for (const w of all) {
      const [W, H] = w.face.size;
      const c = (w.face.off ?? [0, 0, 0]) as Vec3;
      // the painter on a recording canvas: the head's outline 1000 x 1000 * H / W, centred
      const PX = 1000;
      const flat = paintFlat(PX, (PX * H) / W, w.fig.face!);
      // canvas pixels to the head joint's frame, seen from the front
      const X = (px: number) => c[0] + ((px - PX / 2) / PX) * W;
      const Y = (py: number) => c[1] - ((py - (PX * H) / W / 2) / ((PX * H) / W)) * H;
      for (const p of w.parts.filter((q) => q.name.includes('_lens_'))) {
        lenses++;
        const eye = flat.eyes.reduce((a, b) => (Math.hypot(X(a[0]) - p.at[0], Y(a[1]) - p.at[1]) < Math.hypot(X(b[0]) - p.at[0], Y(b[1]) - p.at[1]) ? a : b));
        const dx = (X(eye[0]) - p.at[0]) / W, dy = (Y(eye[1]) - p.at[1]) / H;
        if (Math.abs(dx) > 0.03 || Math.abs(dy) > 0.03) bad.push(`${w.word} ${p.name}: flat eye off the lens by ${dx.toFixed(3)}W, ${dy.toFixed(3)}H`);
      }
      for (const p of w.parts) {
        const kind = kindOf(p);
        if (kind === 'clownnose') {
          // seen from the front the red ball covers the flat nose
          if (!rayHitsBall(p, [X(flat.nose[0]), Y(flat.nose[1]), p.at[2] - 10], [0, 0, 1])) bad.push(`${w.word}: the clown nose misses the flat nose`);
        }
        if (kind === 'mustache') {
          // seen from the front the moustache leaves the flat smile's ends and middle showing
          for (const [px, py] of flat.smile) {
            const q: Vec3 = [X(px), Y(py), p.at[2] - 10];
            if (rayHitsBall(p, q, [0, 0, 1], 1.12, p.noInk ? 0 : inkOf(w.fig))) bad.push(`${w.word} ${p.name} hides the flat smile at ${px.toFixed(0)}, ${py.toFixed(0)}`);
          }
        }
      }
    }
    expect(bad).toEqual([]);
    expect(lenses).toBeGreaterThan(150);
  });
});

/** Whether a point is inside a part's ellipsoid (scaled by k). */
function inBall(p: FigPart, q: Vec3, k = 1): boolean {
  return ellipsoidRadius(sub(q, p.at), p.size.map((v) => v / 2) as Vec3) < k;
}

/** The cel look's ink outline width for a figure (cel.ts): a piece with ink shows that much bigger all round. */
const inkOf = (fig: Figure) => Math.min(0.03, Math.max(Math.min(0.004, fig.heightM * 0.04), fig.heightM * 0.009));

/** Whether the ray from q along unit `dir` passes through a ball part (turned by its srot, scaled by k, grown by
 *  `grow` all round). */
function rayHitsBall(p: FigPart, q: Vec3, dir: Vec3, k = 1, grow = 0): boolean {
  const R = euler(p.srot);
  // into the part's own frame (R is a rotation: its transpose undoes it), then onto the unit ball
  const RT = (v: Vec3): Vec3 => [R[0] * v[0] + R[3] * v[1] + R[6] * v[2], R[1] * v[0] + R[4] * v[1] + R[7] * v[2], R[2] * v[0] + R[5] * v[1] + R[8] * v[2]];
  const half = p.size.map((v) => (v / 2) * k + grow);
  const o = RT(sub(q, p.at)).map((v, i) => v / half[i]) as Vec3;
  const d = RT(dir).map((v, i) => v / half[i]) as Vec3;
  const A = dot(d, d), B = 2 * dot(o, d), C = dot(o, o) - 1;
  const disc = B * B - 4 * A * C;
  if (disc < 0) return false;
  const t1 = (-B + Math.sqrt(disc)) / (2 * A);
  return t1 > 0;
}

/** Run the flat looks' painter (neutral face) on a canvas that records what it draws: the eye centres, the nose and
 *  the smile's ends and middle, in canvas pixels. */
function paintFlat(w: number, h: number, face: NonNullable<Figure['face']>): { eyes: Array<[number, number]>; nose: [number, number]; smile: Array<[number, number]> } {
  const eyes: Array<[number, number]> = [];
  let nose: [number, number] = [NaN, NaN];
  const smile: Array<[number, number]> = [];
  let last: [number, number] = [0, 0];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    ellipse(x: number, y: number) {
      if (this.fillStyle === face.eyes || this.fillStyle === '#2b2118') eyes.push([x, y]);
    },
    arc(x: number, y: number) {
      nose = [x, y];
    },
    moveTo(x: number, y: number) {
      last = [x, y];
    },
    quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
      smile.push(last, [(last[0] + 2 * cx + x) / 4, (last[1] + 2 * cy + y) / 4], [x, y]);
    },
  };
  const noop = () => {};
  const rec = new Proxy(ctx as Record<string, unknown>, { get: (t, k) => (k in t ? t[k as string] : noop), set: (t, k, v) => ((t[k as string] = v), true) });
  drawFlatFace(rec as unknown as CanvasRenderingContext2D, w / 2, h / 2, w, h, face, 'neutral');
  return { eyes: eyes.slice(0, 2), nose, smile };
}
