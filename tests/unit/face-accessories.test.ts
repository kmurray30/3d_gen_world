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
import { FACE, FACE_ASPECT, FACE_LIFT, FACE_WRAP, LENS_AIM, ORIGAMI, ORIGAMI_BALL, ORIGAMI_FRONT, ellipsoidRadius, facePoint, insideOrigamiHead, origamiEyes, origamiParts } from '../../src/shared/figure/face-layout';
import { drawFlatFace, drawOrigamiFace } from '../../src/client/render/figure/face';
import { paperRingHole } from '../../src/client/render/figure/paper';
import { apply, euler, hull, mul, solve, viewMatrix } from '../../src/shared/figure/math';
import type { Expr } from '../../src/shared/figure/anim';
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

  it('every lens is centred on an eye (on its line of sight from a little above) and rests just in front of the face', () => {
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
        // the nearer eye; the lens centre must be on its line of sight: the face's normal there, tipped up LENS_AIM
        // degrees toward where faces are seen from (straight ahead to the game camera above)
        const eye = eyes.reduce((a, b) => (len(sub(p.at, a.at)) < len(sub(p.at, b.at)) ? a : b));
        const d = sub(p.at, eye.at);
        const m = Math.hypot(eye.n[1], eye.n[2]);
        const aim: Vec3 = [eye.n[0], m * Math.sin((LENS_AIM * Math.PI) / 180), m * Math.cos((LENS_AIM * Math.PI) / 180)];
        const gap = dot(d, aim);
        const off = len(sub(d, aim.map((v) => v * gap) as Vec3));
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

  it('seen from straight ahead and from the game camera above, the eye shows inside its frame, near its middle', () => {
    const bad: string[] = [];
    let n = 0;
    const eyeH = FACE.eyeR * 1.25 * FACE_ASPECT;
    for (const w of all) {
      const W = w.face.size[0];
      for (const p of w.parts.filter((q) => q.name.includes('_lens_'))) {
        const kind = kindOf(p);
        const s = Math.sign(p.at[0]) || 1;
        const eye = rendered(w.face, s * FACE.eyeX, FACE.eyeY).at;
        const top = rendered(w.face, s * FACE.eyeX, FACE.eyeY - eyeH).at;
        const bottom = rendered(w.face, s * FACE.eyeX, FACE.eyeY + eyeH).at;
        // the lens's opening: a frame's inside, a dark lens or a patch all of it
        const R = euler(p.srot);
        const open = (p.size[1] / 2) * (p.shape === 'torus' ? 1 - 2 * (p.tube ?? 0.25) : 1);
        const up = apply(R, [0, open, 0]);
        n++;
        for (const deg of [0, 15, 30]) {
          const y = (q: Vec3) => viewY(q, deg);
          const off = y(p.at) - y(eye);
          if (Math.abs(off) > W * 0.017) bad.push(`${w.word} ${p.name} from ${deg} degrees: lens ${(off / W).toFixed(3)}W off the eye`);
          // goggles' openings are smaller than the eye (a thick rubber frame): just centred
          if (kind === 'goggles') continue;
          const lt = y([p.at[0] + up[0], p.at[1] + up[1], p.at[2] + up[2]]), lb = y([p.at[0] - up[0], p.at[1] - up[1], p.at[2] - up[2]]);
          if (y(top) > lt || y(bottom) < lb) bad.push(`${w.word} ${p.name} from ${deg} degrees: the eye pokes out of the frame (eye ${(y(top) - lt).toFixed(4)} over the top, ${(lb - y(bottom)).toFixed(4)} under the bottom)`);
        }
      }
    }
    expect(bad).toEqual([]);
    expect(n).toBeGreaterThan(150);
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
    // 870 pieces when every arm and strap was a chain of rods (403 before glasses had arms at all); goggles carry two
    // short strap ends so origami's smaller lenses still meet the strap
    expect(total).toBeLessThan(575);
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

describe('the origami face on the folded head', () => {
  // the folded head: Three's icosahedron, as toon.ts folds every ball
  const ico = new THREE.IcosahedronGeometry(0.5, 0);
  const tris: Vec3[][] = [];
  for (let i = 0; i < ico.attributes.position.count; i += 3) tris.push([0, 1, 2].map((k) => [ico.attributes.position.getX(i + k), ico.attributes.position.getY(i + k), ico.attributes.position.getZ(i + k)] as Vec3));
  // seen from the front, in fractions of the head's width and height, y down
  const outline = hull(tris.flat().map((q) => [q[0], -q[1]] as [number, number]));
  /** The forward facet under a point seen from the front (fractions, y down) and its outward normal on a head of
   *  this size, or null off the head. */
  const facet = (size: Vec3, x: number, y: number): { z: number; n: Vec3 } | null => {
    let best: { z: number; n: Vec3 } | null = null;
    for (const [a, b, c] of tris) {
      const det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
      if (Math.abs(det) < 1e-9) continue;
      const u = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (-y - a[1])) / det;
      const v = ((b[0] - a[0]) * (-y - a[1]) - (x - a[0]) * (b[1] - a[1])) / det;
      if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue;
      const z = a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]);
      if (best && best.z >= z) continue;
      const [A, B, C] = [a, b, c].map((q) => q.map((t, i) => t * size[i]) as Vec3);
      const e1 = sub(B, A), e2 = sub(C, A);
      const nn: Vec3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      best = { z, n: nn.map((t) => t / len(nn)) as Vec3 };
    }
    return best;
  };
  const insideOutline = (x: number, y: number) => {
    for (let i = 0; i < outline.length; i++) {
      const [p, q] = [outline[i], outline[(i + 1) % outline.length]];
      if ((q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]) < 0) return false;
    }
    return true;
  };
  const faces = new Map<string, NonNullable<Figure['face']>>();
  for (const [, en] of catalog()) {
    const f = en.f().face;
    if (f) faces.set(JSON.stringify(f), f);
  }
  const EXPRS: Expr[] = ['neutral', 'happy', 'laugh', 'surprised', 'angry', 'sad', 'scared', 'sleepy', 'wink', 'thinking', 'determined', 'love', 'blink', 'talk'];

  it('the folded head is the ball toon.ts folds, and the painted facets face out', () => {
    // every Three face is one of the shared layout's faces (the same three corners)
    expect(tris.length).toBe(ORIGAMI_BALL.f.length);
    const key = (t: Vec3[]) => t.map((q) => q.map((v) => v.toFixed(4)).join(',')).sort().join(' ');
    const ours = new Set(ORIGAMI_BALL.f.map((f) => key(f.map((i) => ORIGAMI_BALL.v[i]))));
    for (const t of tris) expect(ours.has(key(t))).toBe(true);
    // the facets the face is painted on: the eight forward ones, wound counter-clockwise from outside
    expect(ORIGAMI_FRONT.length).toBe(8);
    for (const f of ORIGAMI_FRONT) {
      const [a, b, c] = f.map((i) => ORIGAMI_BALL.v[i]);
      const e1 = sub(b, a), e2 = sub(c, a);
      const nn: Vec3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      expect(dot(nn, [a[0] + b[0] + c[0], a[1] + b[1] + c[1], a[2] + b[2] + c[2]])).toBeGreaterThan(0);
      expect(nn[2]).toBeGreaterThan(0);
    }
  });

  it('everything painted is inside the folded head seen from the front, for every face and expression', () => {
    const bad = new Set<string>();
    let pts = 0;
    // every face in the catalog with its eyes where they go without lenses, and every wearer's behind their lenses
    const runs: Array<[NonNullable<Figure['face']>, { x: number; y: number } | undefined]> = [...[...faces.values()].map((f) => [f, undefined] as [NonNullable<Figure['face']>, undefined]), ...all.map((w) => [w.fig.face!, origamiEyes(origamiParts(w.fig.parts))] as [NonNullable<Figure['face']>, { x: number; y: number }])];
    for (const [f, eye] of runs)
      for (const expr of EXPRS) {
        for (const [x, y, what] of paintOrigami(f, expr, eye).all) {
          pts++;
          if (!insideOutline(x, y)) bad.add(`${expr} ${what} at (${x.toFixed(3)}, ${y.toFixed(3)})`);
        }
      }
    expect([...bad]).toEqual([]);
    expect(pts).toBeGreaterThan(10000);
  });

  it('the eyes, nose, mouth and cheeks are on facets the game camera sees, from straight ahead to 30 degrees up', () => {
    const bad: string[] = [];
    let n = 0;
    for (const w of all.slice(0, 40)) {
      const size = w.face.size;
      for (const expr of ['neutral', 'happy'] as Expr[]) {
        const pf = paintOrigami(w.fig.face!, expr, origamiEyes(origamiParts(w.fig.parts)));
        const keys: Array<[string, [number, number]]> = [...pf.eyes.map((q) => ['eye', q] as [string, [number, number]]), ['nose', pf.nose], ...pf.smile.map((q) => ['mouth', q] as [string, [number, number]]), ...pf.cheeks.map((q) => ['cheek', q] as [string, [number, number]])];
        for (const [what, [x, y]] of keys) {
          n++;
          const fc = facet(size, x, y);
          if (!fc) {
            bad.push(`${w.word} ${expr} ${what} off the head`);
            continue;
          }
          for (const deg of [0, 30]) {
            const a = (deg * Math.PI) / 180;
            const facing = fc.n[1] * Math.sin(a) + fc.n[2] * Math.cos(a);
            if (facing < 0.15) bad.push(`${w.word} ${expr} ${what} at (${x.toFixed(2)}, ${y.toFixed(2)}) on a facet turned away from ${deg} degrees up (${facing.toFixed(2)})`);
          }
        }
      }
    }
    expect(bad).toEqual([]);
    expect(n).toBeGreaterThan(500);
  });

  it('the lenses sit on the painted eyes, from straight ahead and from the game camera above', () => {
    const bad: string[] = [];
    let n = 0;
    for (const w of all) {
      const [W, H, D] = w.face.size;
      const c = (w.face.off ?? [0, 0, 0]) as Vec3;
      const parts = origamiParts(w.fig.parts);
      const pf = paintOrigami(w.fig.face!, 'neutral', origamiEyes(parts));
      /** A painted point (fractions, y down) on the folded paper, in the head joint's frame. */
      const onPaper = (x: number, y: number): Vec3 => [c[0] + x * W, c[1] - y * H, c[2] + facet(w.face.size, x, y)!.z * D];
      for (const p of parts.filter((q) => q.onFace === 'lens' && q.parent === 'head')) {
        n++;
        const kind = kindOf(p);
        const [ex, ey] = pf.eyes.reduce((a, b) => (Math.abs(c[0] + a[0] * W - p.at[0]) < Math.abs(c[0] + b[0] * W - p.at[0]) ? a : b));
        const eye = onPaper(ex, ey);
        const top = onPaper(ex, ey - pf.eyeHalf), bottom = onPaper(ex, ey + pf.eyeHalf);
        if (Math.abs(eye[0] - p.at[0]) > W * 0.02) bad.push(`${w.word} ${p.name}: ${((p.at[0] - eye[0]) / W).toFixed(3)}W beside the painted eye`);
        const R = euler(p.srot);
        const open = (p.size[1] / 2) * (p.shape === 'torus' ? 1 - 2 * (p.tube ?? 0.25) : 1);
        const up = apply(R, [0, open, 0]);
        for (const deg of [0, 15, 30]) {
          const y = (q: Vec3) => viewY(q, deg);
          const off = y(p.at) - y(eye);
          if (Math.abs(off) > W * 0.022) bad.push(`${w.word} ${p.name} from ${deg} degrees: lens ${(off / W).toFixed(3)}W off the painted eye`);
          if (kind === 'goggles') continue;
          const lt = y([p.at[0] + up[0], p.at[1] + up[1], p.at[2] + up[2]]), lb = y([p.at[0] - up[0], p.at[1] - up[1], p.at[2] - up[2]]);
          if (y(top) > lt || y(bottom) < lb) bad.push(`${w.word} ${p.name} from ${deg} degrees: the painted eye pokes out of the frame`);
        }
      }
    }
    expect(bad).toEqual([]);
    expect(n).toBeGreaterThan(150);
  });

  it('a clown nose covers the painted nose; a moustache leaves the painted smile showing; nothing on the face is buried in the paper', () => {
    const bad: string[] = [];
    let noses = 0, tashes = 0;
    for (const w of all) {
      const [W, H, D] = w.face.size;
      const c = (w.face.off ?? [0, 0, 0]) as Vec3;
      const all = origamiParts(w.fig.parts);
      const parts = all.filter((p) => p.onFace && p.parent === 'head');
      const pf = paintOrigami(w.fig.face!, 'neutral', origamiEyes(all));
      const onPaper = (x: number, y: number): Vec3 => [c[0] + x * W, c[1] - y * H, c[2] + facet(w.face.size, x, y)!.z * D];
      for (const p of parts) {
        const kind = kindOf(p);
        if (kind === 'clownnose') {
          noses++;
          if (!rayHitsBall(p, onPaper(...pf.nose), [0, 0, 1])) bad.push(`${w.word}: the clown nose misses the painted nose`);
        }
        if (kind === 'mustache') {
          tashes++;
          for (const q of pf.smile)
            for (const deg of [0, 30]) {
              const a = (deg * Math.PI) / 180;
              if (rayHitsBall(p, onPaper(...q), [0, Math.sin(a), Math.cos(a)], 1.05)) bad.push(`${w.word} ${p.name} hides the painted smile at (${q[0].toFixed(2)}, ${q[1].toFixed(2)}) from ${deg} degrees up`);
            }
        }
        // lenses, bridges, moustaches, noses stand in front of the paper (arms and straps go round the head)
        if (p.shape === 'capsule' && !/bridge/.test(p.name) && Math.abs(p.at[0] - c[0]) > W * 0.1) continue;
        if (p.name.includes('_strap_') || kind === 'snorkel') continue;
        const x = (p.at[0] - c[0]) / W, y = -(p.at[1] - c[1]) / H;
        const fc = facet(w.face.size, x, y);
        if (fc && p.at[2] - c[2] < fc.z * D) bad.push(`${w.word} ${p.name}: its middle is inside the folded head`);
      }
    }
    expect(bad).toEqual([]);
    expect(noses).toBeGreaterThan(1);
    expect(tashes).toBeGreaterThan(20);
  });

  it('glasses arms and snorkel tubes still run round the outside of the folded head; straps are not shrunk at all', () => {
    const bad: string[] = [];
    let rods = 0, straps = 0;
    for (const w of all) {
      const size = w.face.size;
      const c = (w.face.off ?? [0, 0, 0]) as Vec3;
      const before = new Map(w.fig.parts.map((p) => [p.name, p]));
      for (const p of origamiParts(w.fig.parts)) {
        if (p.parent !== 'head') continue;
        const kind = /^face_/.test(p.name) ? kindOf(p) : '';
        if (p.name.includes('_strap')) {
          straps++;
          if (p !== before.get(p.name)) bad.push(`${w.word} ${p.name}: the strap was moved`);
          continue;
        }
        const arm = (kind === 'glasses' || kind === 'sunglasses') && p.shape === 'capsule' && !/bridge/.test(p.name) && p.onFace === 'reach';
        if (!arm && !(kind === 'snorkel')) continue;
        rods++;
        // points along the rod's axis: most of it must be outside the folded head (only its front end, where it
        // meets the lens or the mouth, may touch the paper)
        const d = apply(euler(p.srot ?? [0, 0, 0]), [0, 1, 0]);
        const half = (p.size[1] - p.size[0]) / 2;
        let out = 0;
        const N = 20;
        for (let i = 0; i <= N; i++) {
          const k = -1 + (2 * i) / N;
          const q = p.at.map((v, j) => (v + d[j] * half * k - c[j]) / size[j]) as Vec3;
          if (!insideOrigamiHead(q)) out++;
        }
        if (out / (N + 1) < 0.7) bad.push(`${w.word} ${p.name}: only ${Math.round((out / (N + 1)) * 100)}% outside the folded head`);
      }
    }
    expect(bad).toEqual([]);
    expect(rods).toBeGreaterThan(10);
    expect(straps).toBeGreaterThan(3);
  });
});

describe('paper cuts the middle out of glasses frames only', () => {
  it('lens rings seen face on are open; headbands, tiaras, trims and straps stay solid', () => {
    let open = 0, solid = 0;
    const bad: string[] = [];
    for (const [word, en] of catalog()) {
      const fig = en.f();
      const V = viewMatrix(fig.view);
      const rest = solve(fig);
      for (const p of fig.parts) {
        if (p.shape !== 'torus' || p.only === 'toon') continue;
        const hole = paperRingHole(p, mul(V, rest.get(p.name)!.R));
        const lens = /^face_(glasses|goggles|monocle)_lens_\d+$/.test(p.name);
        if (hole !== undefined) open++;
        else solid++;
        if (hole !== undefined && !lens) bad.push(`${word} ${p.name} gets a hole`);
        if (lens && fig.view === 'front' && hole === undefined) bad.push(`${word} ${p.name} stays a filled disc`);
      }
    }
    expect(bad).toEqual([]);
    expect(open).toBeGreaterThan(100);
    expect(solid).toBeGreaterThan(100);
  });

  it("uses the ring's own axis: a lens ring turned edge on to the paper is not cut open", () => {
    const ring = { name: 'face_glasses_lens_0', shape: 'torus', size: [0.1, 0.1, 0.01], at: [0, 0, 0], color: '#000', tube: 0.15, onFace: 'lens' } as FigPart;
    const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    expect(paperRingHole(ring, I)).toBeCloseTo(0.7);
    expect(paperRingHole({ ...ring, srot: [90, 0, 0] }, I)).toBeUndefined();
    expect(paperRingHole({ ...ring, srot: [0, 80, 0] }, I)).toBeUndefined();
    // a joint that faces the paper does not open a ring that its shape turn lays flat (a headband)
    expect(paperRingHole({ ...ring, name: 'hat_band_3', onFace: undefined }, I)).toBeUndefined();
  });
});

/** Screen height of a point seen from `deg` degrees above straight ahead (a far camera: no perspective). */
function viewY(q: Vec3, deg: number): number {
  const a = (deg * Math.PI) / 180;
  return q[1] * Math.cos(a) - q[2] * Math.sin(a);
}

/** Run the origami painter on a recording canvas: everything it draws as points (fractions of the head's outline
 *  from its centre, y down), and its eyes, nose, smile and cheeks. */
function paintOrigami(face: NonNullable<Figure['face']>, expr: Expr, eye?: { x: number; y: number }): { all: Array<[number, number, string]>; eyes: Array<[number, number]>; nose: [number, number]; smile: Array<[number, number]>; cheeks: Array<[number, number]>; eyeHalf: number } {
  const W = 1000, H = 1000;
  const fx = (px: number) => ((px - W / 2) / W) * ORIGAMI.cover, fy = (py: number) => ((py - H / 2) / H) * ORIGAMI.cover;
  const all: Array<[number, number, string]> = [];
  const eyes: Array<[number, number]> = [];
  const cheeks: Array<[number, number]> = [];
  const smile: Array<[number, number]> = [];
  let nose: [number, number] = [NaN, NaN];
  let eyeHalf = 0;
  let last: [number, number] = [0, 0];
  const put = (x: number, y: number, what: string) => all.push([fx(x), fy(y), what]);
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    ellipse(x: number, y: number, rx: number, ry: number, _r: number, a0: number, a1: number) {
      for (let i = 0; i <= 16; i++) {
        const a = a0 + ((a1 - a0) * i) / 16;
        put(x + Math.cos(a) * rx, y + Math.sin(a) * ry, 'ellipse');
      }
      if (this.fillStyle === '#2b2118' && eyes.length < 2 && ry > rx) {
        eyes.push([fx(x), fy(y)]);
        eyeHalf = (ry / H) * ORIGAMI.cover;
      }
      if (this.fillStyle.startsWith('rgba') && cheeks.length < 2 && Math.abs(fx(x)) > 0.15) cheeks.push([fx(x), fy(y)]);
    },
    arc(x: number, y: number, r: number, a0: number, a1: number) {
      for (let i = 0; i <= 16; i++) {
        const a = a0 + ((a1 - a0) * i) / 16;
        put(x + Math.cos(a) * r, y + Math.sin(a) * r, 'arc');
      }
      if (Math.abs(fx(x)) < 1e-6) nose = [fx(x), fy(y)];
    },
    moveTo(x: number, y: number) {
      last = [x, y];
      put(x, y, 'line');
    },
    lineTo(x: number, y: number) {
      last = [x, y];
      put(x, y, 'line');
    },
    quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
      for (let i = 1; i <= 8; i++) {
        const t = i / 8;
        put((1 - t) ** 2 * last[0] + 2 * (1 - t) * t * cx + t * t * x, (1 - t) ** 2 * last[1] + 2 * (1 - t) * t * cy + t * t * y, 'curve');
      }
      if (!smile.length) smile.push([fx(last[0]), fy(last[1])], [fx((last[0] + 2 * cx + x) / 4), fy((last[1] + 2 * cy + y) / 4)], [fx(x), fy(y)]);
      last = [x, y];
    },
    bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number) {
      put(c1x, c1y, 'curve'), put(c2x, c2y, 'curve'), put(x, y, 'curve');
      last = [x, y];
    },
  };
  const noop = () => {};
  const rec = new Proxy(ctx as Record<string, unknown>, { get: (t, k) => (k in t ? t[k as string] : noop), set: (t, k, v) => ((t[k as string] = v), true) });
  drawOrigamiFace(rec as unknown as CanvasRenderingContext2D, W, H, face, expr, eye);
  return { all, eyes, nose, smile, cheeks, eyeHalf };
}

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
