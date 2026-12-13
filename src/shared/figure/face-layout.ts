/**
 * Where a person's drawn face features are, in one place. The painter (client/render/figure/face.ts) lays the eyes,
 * nose and mouth out in a box; the solid looks (cel, toon) wrap that box round the head's sphere as a texture; and the
 * accessories that must sit on a feature (glasses on the eyes, a moustache on the lip, a clown nose on the nose) ask
 * here for the spot on the head. Before this the accessories guessed their own fractions of the head, and the glasses
 * floated on the eyebrows of every face.
 */
import type { Vec3 } from './types';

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
