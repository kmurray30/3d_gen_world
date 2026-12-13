/**
 * Face accessories sit on the drawn face: glasses, sunglasses, goggles, a monocle and an eyepatch over the eyes, a
 * moustache on the lip, a clown nose on the nose, a mask over nose and mouth, a beard under the mouth.
 *
 * The eyes are found the way the solid looks draw them: the face painter's layout in its box, the box laid on a
 * 512 x 256 equirectangular texture, and that texture on a real Three sphere scaled to the face part (cel lifts it a
 * little over the head). The accessories are placed by their own code; this checks the two agree for every person
 * in the catalog who wears one.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import '../../src/shared/figure/catalog/index';
import { catalog } from '../../src/shared/figure/catalog/registry';
import { FACE, FACE_ASPECT, FACE_LIFT, FACE_WRAP, ellipsoidRadius, facePoint } from '../../src/shared/figure/face-layout';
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
    const parts = fig.parts.filter((p) => /^face_[a-z]+(_lens)?_\d+$/.test(p.name) && p.parent === 'head');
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

  it('nose, lip, mask and beard pieces sit on their features', () => {
    const inBall = (p: FigPart, q: Vec3, k = 1) => ellipsoidRadius(sub(q, p.at), p.size.map((v) => v / 2) as Vec3) < k;
    let n = 0;
    for (const w of all) {
      const W = w.face.size[0];
      const eyes = [rendered(w.face, FACE.eyeX, FACE.eyeY).at, rendered(w.face, -FACE.eyeX, FACE.eyeY).at];
      const nose = rendered(w.face, 0, FACE.noseY + 0.02).at;
      const mouth = rendered(w.face, 0, FACE.mouthY).at;
      const chin = rendered(w.face, 0, 0.98).at;
      for (const p of w.parts) {
        const kind = kindOf(p);
        if (kind === 'clownnose') {
          n++;
          expect(len(sub(p.at, nose)), w.word).toBeLessThan(W * 0.09);
          expect(inBall(p, nose, 1.01), w.word).toBe(true);
        }
        if (kind === 'mustache') {
          n++;
          // between the nose and the mouth, never over the mouth line
          expect(p.at[1], w.word).toBeLessThan(nose[1]);
          expect(p.at[1], w.word).toBeGreaterThan(mouth[1]);
          expect(inBall(p, mouth), w.word).toBe(false);
        }
        if (kind === 'mask') {
          n++;
          expect(inBall(p, nose), w.word).toBe(true);
          expect(inBall(p, mouth), w.word).toBe(true);
          for (const e of eyes) expect(inBall(p, e), w.word).toBe(false);
        }
        if ((kind === 'beard' || kind === 'longbeard') && p.shape === 'ball') {
          n++;
          // round the chin, leaving the mouth free to talk
          expect(inBall(p, chin), w.word).toBe(true);
          expect(inBall(p, mouth), w.word).toBe(false);
        }
      }
    }
    expect(n).toBeGreaterThan(100);
  });

  it('a mask reaches up to just under the eyes', () => {
    const eyeBottom = FACE.eyeY + FACE.eyeR * 1.25 * FACE_ASPECT;
    const w = all.find((x) => x.parts.some((p) => kindOf(p) === 'mask'))!;
    const p = w.parts.find((q) => kindOf(q) === 'mask')!;
    const under = rendered(w.face, 0, eyeBottom + 0.06).at;
    expect(ellipsoidRadius(sub(under, p.at), p.size.map((v) => v / 2) as Vec3)).toBeLessThan(1);
  });
});
