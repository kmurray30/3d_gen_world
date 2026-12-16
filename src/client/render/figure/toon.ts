/**
 * Solid styles: each part becomes its solid, posed by real joints, so the clips that drive the paper cutouts pose
 * these too.
 *
 * - toon (3D): smooth solids with a soft three-band toon ramp, a little rim light, an outline drawn as a slightly
 *   larger back-facing copy in a darker shade of the part's colour, and the face painted onto the head.
 * - origami (2.5D): the same solids folded from paper: a handful of flat facets each (a ball is an icosahedron, a
 *   rod a five-sided spindle), flat-shaded so every fold catches the light differently, faint crease lines, a
 *   slight tone change per facet like real paper, and the face as a drawn paper sticker on the head.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { loftPower, loftSection, superCircle } from '../../../shared/figure/math';
import type { Expr, Pose } from '../../../shared/figure/anim';
import type { FigPart, Figure, Vec3 } from '../../../shared/figure/types';
import { drawFace, drawOrigamiFace } from './face';
import { FACE_WRAP, ORIGAMI, ORIGAMI_BALL, ORIGAMI_FRONT, origamiEyes, origamiParts } from '../../../shared/figure/face-layout';
import { chainShaderHook, tinted } from '../tint';
import { labelFace } from './label';

const DEG = Math.PI / 180;
export type SolidMode = 'toon' | 'origami';

let ramp: THREE.DataTexture | null = null;
function gradientMap(): THREE.DataTexture {
  if (ramp) return ramp;
  const data = new Uint8Array([150, 150, 150, 255, 205, 205, 205, 255, 255, 255, 255, 255]);
  ramp = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
  ramp.minFilter = THREE.NearestFilter;
  ramp.magFilter = THREE.NearestFilter;
  ramp.needsUpdate = true;
  return ramp;
}

export function toonMaterial(color: string, map?: THREE.Texture): THREE.MeshToonMaterial {
  const mat = new THREE.MeshToonMaterial({ color: map ? '#ffffff' : color, map: map ?? null, gradientMap: gradientMap() });
  // a soft rim of light on edges facing away from the camera, like painted highlights; then the time-of-day tint
  chainShaderHook(mat, 'toon-rim', (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      'float rimK = 1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0);\n outgoingLight += diffuseColor.rgb * 0.35 * pow(rimK, 3.0);\n#include <opaque_fragment>',
    );
  });
  return tinted(mat);
}

export function shadeOf(hex: string, l: number, s = 0.9): THREE.Color {
  const c = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  return new THREE.Color().setHSL(hsl.h, Math.min(1, hsl.s * s), Math.max(0.05, Math.min(0.95, hsl.l * l)));
}

/** A gable prism: triangle across x (base w at y = -h/2, apex at +h/2), along z. */
function wedgeGeometry(w: number, h: number, d: number, apex = 0): THREE.BufferGeometry {
  const x = w / 2, y = h / 2, z = d / 2, ax = apex * w;
  const A: Vec3 = [-x, -y, z], B: Vec3 = [x, -y, z], C: Vec3 = [ax, y, z];
  const A2: Vec3 = [-x, -y, -z], B2: Vec3 = [x, -y, -z], C2: Vec3 = [ax, y, -z];
  const tris: Vec3[] = [A, B, C, B2, A2, C2, A, C, C2, A, C2, A2, B, B2, C2, B, C2, C, A, A2, B2, A, B2, B];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(tris.flat(), 3));
  g.computeVertexNormals();
  return g;
}

/** The top half of a unit ball (diameter 1), flat base at y = -0.25, top at +0.25 (scale y by twice the height). */
function domeGeometry(segs: number, rings: number): THREE.BufferGeometry {
  const top = new THREE.SphereGeometry(0.5, segs, rings, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, -0.25, 0);
  const base = new THREE.CircleGeometry(0.5, segs).rotateX(Math.PI / 2).translate(0, -0.25, 0);
  const g = mergeGeometries([top.toNonIndexed(), base.toNonIndexed()])!;
  top.dispose();
  base.dispose();
  return g;
}

/** Part of a torus centred on +y, with rounded ends. */
function arcGeometry(p: FigPart, radial: number, tubular: number): { geo: THREE.BufferGeometry; scale: Vec3 } {
  const [w, h, d] = p.size;
  const r = (p.tube ?? 0.25) * (w / 2);
  const R = w / 2 - r;
  const arc = (Math.min(359, Math.max(10, p.arc ?? 180)) * Math.PI) / 180;
  const ring = new THREE.TorusGeometry(R, r, radial, tubular, arc).rotateZ(Math.PI / 2 - arc / 2);
  const ends = [Math.PI / 2 - arc / 2, Math.PI / 2 + arc / 2].map((a) => new THREE.SphereGeometry(r, radial, Math.max(3, radial - 2)).translate(Math.cos(a) * R, Math.sin(a) * R, 0).toNonIndexed());
  const g = mergeGeometries([ring.toNonIndexed(), ...ends])!;
  ring.dispose();
  return { geo: g, scale: [1, h / w, d / (2 * r)] };
}

/** A loft: rings of superellipse sections along z, closed at both ends. */
function loftGeometry(p: FigPart, stations: number, around: number): THREE.BufferGeometry {
  const d = p.size[2];
  const n = loftPower(p);
  const pos: number[] = [];
  for (let i = 0; i <= stations; i++) {
    const t = i / stations;
    const s = loftSection(p, t);
    const z = (t - 0.5) * d;
    for (let k = 0; k < around; k++) {
      const a = (k / around) * Math.PI * 2;
      const [cx, cy] = superCircle(Math.cos(a), Math.sin(a), n);
      let y = s.y + cy * s.h;
      if (p.cut === 'bottom') y = Math.min(y, s.y);
      if (p.cut === 'top') y = Math.max(y, s.y);
      pos.push(cx * s.w, y, z);
    }
  }
  const idx: number[] = [];
  for (let i = 0; i < stations; i++)
    for (let k = 0; k < around; k++) {
      const a = i * around + k, b = i * around + ((k + 1) % around), c = (i + 1) * around + k, e = (i + 1) * around + ((k + 1) % around);
      // counter-clockwise seen from outside, so the faces point out (the cel look culls back faces and draws
      // its ink outline from them: an inside-out loft showed as a black wing)
      idx.push(a, b, c, b, e, c);
    }
  // end caps: a fan to each end section's centre
  for (const [ring, t, flip] of [[0, 0, true], [stations, 1, false]] as Array<[number, number, boolean]>) {
    const s = loftSection(p, t);
    const ci = pos.length / 3;
    pos.push(0, p.cut === 'bottom' ? s.y - s.h / 2 : p.cut === 'top' ? s.y + s.h / 2 : s.y, (t - 0.5) * d);
    for (let k = 0; k < around; k++) {
      const a = ring * around + k, b = ring * around + ((k + 1) % around);
      if (flip) idx.push(ci, b, a);
      else idx.push(ci, a, b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Geometry for a part at its actual size, plus the extra scale that sizes it. */
export function smoothGeometry(p: FigPart, lod = 1): { geo: THREE.BufferGeometry; scale: Vec3 } {
  const [w, h, d] = p.size;
  // `lod` below 1 is the far-away version: fewer segments round every curve
  const q = (n: number, min: number) => Math.max(min, Math.round(n * lod));
  switch (p.shape) {
    case 'ball':
      return { geo: new THREE.SphereGeometry(0.5, q(28, 8), q(18, 5)), scale: [w, h, d] };
    case 'capsule': {
      if (h <= w) return { geo: new THREE.SphereGeometry(0.5, q(24, 8), q(16, 5)), scale: [w, h, d] };
      return { geo: new THREE.CapsuleGeometry(w / 2, h - w, q(6, 2), q(16, 6)), scale: [1, 1, d / w] };
    }
    case 'box': {
      const r = Math.min(w, h, d) * 0.5 * Math.min(0.98, p.round ?? 0);
      return { geo: r > 0.001 ? new RoundedBoxGeometry(w, h, d, q(3, 1), r) : new THREE.BoxGeometry(w, h, d), scale: [1, 1, 1] };
    }
    case 'cyl': {
      const n = p.segs ?? q(24, 6);
      return { geo: new THREE.CylinderGeometry((w / 2) * (p.taper ?? 1), w / 2, h, n, 1, false, p.segs ? Math.PI / 2 - Math.PI / n : 0), scale: [1, 1, d / w] };
    }
    case 'torus': {
      const r = (p.tube ?? 0.25) * (w / 2);
      return { geo: new THREE.TorusGeometry(w / 2 - r, r, q(10, 4), q(32, 8)), scale: [1, h / w, d / (2 * r)] };
    }
    case 'wedge':
      return { geo: wedgeGeometry(w, h, d, p.apex), scale: [1, 1, 1] };
    case 'dome':
      return { geo: domeGeometry(q(28, 8), q(10, 3)), scale: [w, h * 2, d] };
    case 'arc':
      return arcGeometry(p, q(10, 4), q(28, 8));
    case 'loft':
      return { geo: loftGeometry(p, q(32, 10), q(24, 6)), scale: [1, 1, 1] };
  }
}

/** The folded-paper version: few facets, every triangle its own flat face. */
function foldedGeometry(p: FigPart): { geo: THREE.BufferGeometry; scale: Vec3 } {
  const [w, h, d] = p.size;
  let geo: THREE.BufferGeometry;
  let scale: Vec3 = [1, 1, 1];
  switch (p.shape) {
    case 'ball':
      geo = new THREE.IcosahedronGeometry(0.5, 0);
      scale = [w, h, d];
      break;
    case 'capsule': {
      // a five-sided spindle: pointed ends, straight sides
      const r = Math.min(w / 2, h / 2);
      const half = h / 2;
      const prof = [new THREE.Vector2(0, -half), new THREE.Vector2(r * 0.9, -half + r * 0.7), new THREE.Vector2(r, 0), new THREE.Vector2(r * 0.9, half - r * 0.7), new THREE.Vector2(0, half)];
      geo = new THREE.LatheGeometry(prof, 5);
      scale = [1, 1, d / w];
      break;
    }
    case 'box':
      geo = new THREE.BoxGeometry(w, h, d);
      break;
    case 'cyl': {
      const n = Math.min(p.segs ?? 6, 8);
      geo = new THREE.CylinderGeometry((w / 2) * (p.taper ?? 1), w / 2, h, n, 1, false, Math.PI / 2 - Math.PI / n);
      scale = [1, 1, d / w];
      break;
    }
    case 'torus': {
      const r = (p.tube ?? 0.25) * (w / 2);
      geo = new THREE.TorusGeometry(w / 2 - r, r, 3, 8);
      scale = [1, h / w, d / (2 * r)];
      break;
    }
    case 'wedge':
      geo = wedgeGeometry(w, h, d, p.apex);
      break;
    case 'dome':
      geo = domeGeometry(7, 2);
      scale = [w, h * 2, d];
      break;
    case 'arc': {
      const a = arcGeometry(p, 3, 7);
      geo = a.geo;
      scale = a.scale;
      break;
    }
    case 'loft':
      geo = loftGeometry(p, 6, 6);
      break;
  }
  const flat = geo.index ? geo.toNonIndexed() : geo;
  if (flat !== geo) geo.dispose();
  flat.computeVertexNormals();
  // each facet a slightly different tone of the same paper
  let seed = 7;
  for (let i = 0; i < p.name.length; i++) seed = (seed * 31 + p.name.charCodeAt(i)) | 0;
  const rnd = () => ((seed = (seed * 16807 + 11) % 2147483647) & 0xffff) / 0xffff;
  const n = flat.attributes.position.count;
  const colors = new Float32Array(n * 3);
  for (let t = 0; t < n; t += 3) {
    const k = 0.93 + rnd() * 0.1;
    for (let v = 0; v < 3 && t + v < n; v++) colors.set([k, k, k], (t + v) * 3);
  }
  flat.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return { geo: flat, scale };
}

/** Paint a face onto an equirectangular head texture (the front of a Three sphere is at u = 0.25). */
function headTexture(fig: Figure, skin: string, expr: Expr, cache: Map<string, THREE.Texture>): THREE.Texture {
  const key = `${fig.key}|${expr}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const W = 512, H = 256;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = skin;
  ctx.fillRect(0, 0, W, H);
  // the face spans ~110 degrees across and down the front
  // as in the cel look: a face big enough for the head it is on
  const fw = W * FACE_WRAP.uw;
  const fh = H * FACE_WRAP.vh;
  if (fig.face) drawFace(ctx, W * FACE_WRAP.u - fw / 2, H * FACE_WRAP.v0, fw, fh, fig.face, expr);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  cache.set(key, tex);
  return tex;
}

/** The face alone on transparent paper, for the origami head: the head's outline seen from the front, `cover` of it
 *  across, centred. */
function stickerTexture(fig: Figure, aspect: number, expr: Expr, cache: Map<string, THREE.Texture>): THREE.Texture {
  const key = `${fig.key}|${expr}|sticker`;
  const hit = cache.get(key);
  if (hit) return hit;
  const W = 256;
  const H = Math.round(W * aspect);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  // the face where origami's accessories expect it, small enough for the folded head
  if (fig.face) drawOrigamiFace(canvas.getContext('2d')!, W, H, fig.face, expr, origamiEyes(origamiParts(fig.parts)));
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  cache.set(key, tex);
  return tex;
}

const faceCache = new Map<string, THREE.Texture>();

/** The origami head's forward facets (a unit ball, scaled to the head), mapped with the face drawing as seen from the
 *  front: the face is drawn on the folded paper itself, so from above or the side it stays on the head (a flat
 *  sticker in front of it slid off the chin onto the shirt). */
let stickerGeo: THREE.BufferGeometry | null = null;
function stickerGeometry(): THREE.BufferGeometry {
  if (stickerGeo) return stickerGeo;
  const pos: number[] = [];
  const uv: number[] = [];
  for (const tri of ORIGAMI_FRONT)
    for (const i of tri) {
      const [x, y, z] = ORIGAMI_BALL.v[i];
      pos.push(x, y, z);
      uv.push(0.5 + x / ORIGAMI.cover, 0.5 + y / ORIGAMI.cover);
    }
  stickerGeo = new THREE.BufferGeometry();
  stickerGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  stickerGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  stickerGeo.computeVertexNormals();
  return stickerGeo;
}

interface Joint {
  part: FigPart;
  node: THREE.Object3D;
  holder: THREE.Object3D;
  rest: Vec3;
  at: Vec3;
}

export class ToonFigure {
  /** Figure space: feet at 0, +z is the front. */
  readonly group = new THREE.Group();
  private readonly joints: Joint[] = [];
  private readonly solids: THREE.Mesh[] = [];
  private readonly mats: THREE.Material[] = [];
  private readonly geos: THREE.BufferGeometry[] = [];
  private readonly eyes: THREE.Mesh[] = [];
  /** Switchable lights: their mesh and its lit and unlit materials. */
  private readonly lights = new Map<string, { mesh: THREE.Mesh; on: THREE.Material; off: THREE.Material }>();
  private head: { mat: THREE.MeshToonMaterial; skin: string } | null = null;
  private sticker: { mat: THREE.MeshBasicMaterial; aspect: number } | null = null;
  private expr: Expr = 'neutral';

  constructor(
    readonly fig: Figure,
    entityId: string,
    readonly mode: SolidMode = 'toon',
    /** Its outline's thickness, times this (the first-person arms, a hand's breadth from the eye, draw it thin). */
    inkScale = 1,
  ) {
    const origami = mode === 'origami';
    const nodes = new Map<string, THREE.Object3D>();
    const outline = Math.min(0.025, Math.max(0.003, fig.heightM * 0.0085)) * inkScale;
    // origami's folded head is smaller than the round one: what is worn on the face shrinks onto its smaller face
    const parts = (origami ? origamiParts(fig.parts) : fig.parts).filter((p) => p.only !== 'paper' || (origami && p.role === 'face'));
    const byName = new Map(parts.map((p) => [p.name, p]));
    const build = (p: FigPart): THREE.Object3D => {
      const have = nodes.get(p.name);
      if (have) return have;
      const parent = p.parent && byName.has(p.parent) ? build(byName.get(p.parent)!) : this.group;
      const node = new THREE.Object3D();
      node.position.set(...p.at);
      const rest: Vec3 = p.rot ?? [0, 0, 0];
      node.rotation.set(rest[0] * DEG, rest[1] * DEG, rest[2] * DEG, 'XYZ');
      parent.add(node);
      nodes.set(p.name, node);
      const holder = new THREE.Object3D();
      if (p.off) holder.position.set(...p.off);
      if (p.srot) holder.rotation.set(p.srot[0] * DEG, p.srot[1] * DEG, p.srot[2] * DEG, 'XYZ');
      node.add(holder);
      this.joints.push({ part: p, node, holder, rest, at: p.at });

      if (p.role === 'face') {
        // origami: the face is drawn on the folded head's front facets, a hair over them
        const aspect = p.size[1] / p.size[0];
        const mat = tinted(new THREE.MeshBasicMaterial({ map: stickerTexture(fig, aspect, 'neutral', faceCache), transparent: true, alphaTest: 0.3, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }));
        mat.userData.keepTransparent = true;
        this.mats.push(mat);
        this.sticker = { mat, aspect };
        const mesh = new THREE.Mesh(stickerGeometry(), mat);
        mesh.scale.set(p.size[0] * 1.004, p.size[1] * 1.004, p.size[2] * 1.004);
        mesh.renderOrder = 2;
        holder.add(mesh);
        return node;
      }

      const { geo, scale } = origami ? foldedGeometry(p) : smoothGeometry(p);
      this.geos.push(geo);
      let mat: THREE.Material;
      // a switchable light (a lamp's bulb, a lantern's flame) glows only while on; off, it is drawn like any part
      const light = p.mover?.kind === 'light';
      const glowing = () => tinted(new THREE.MeshBasicMaterial({ color: p.color, vertexColors: origami }), true);
      if (p.role === 'glow' && !light) mat = glowing();
      else if (origami) mat = tinted(new THREE.MeshLambertMaterial({ color: p.color, vertexColors: true, flatShading: true }));
      else if (p.role === 'head' && fig.face) {
        const m = toonMaterial(p.color, headTexture(fig, p.color, 'neutral', faceCache));
        this.head = { mat: m, skin: p.color };
        mat = m;
      } else mat = toonMaterial(p.color);
      // windows: see-through, so the people inside show
      if (p.glass && !origami) {
        mat.transparent = true;
        mat.depthWrite = false;
        mat.opacity = 0.32;
        mat.userData.keepTransparent = true;
        mat.userData.opacity = 0.32;
      }
      this.mats.push(mat);
      const on = light ? glowing() : null;
      if (on) this.mats.push(on);
      const mesh = new THREE.Mesh(geo, on && p.mover?.on ? on : mat);
      if (on) this.lights.set(p.name, { mesh, on, off: mat });
      mesh.scale.set(...scale);
      mesh.userData.entityId = entityId;
      holder.add(mesh);
      this.solids.push(mesh);
      if (p.role === 'eye') {
        mesh.userData.baseY = mesh.scale.y;
        this.eyes.push(mesh);
      }
      if (p.role === 'label' && p.text) {
        const face = labelFace(p.text, p.color, p.size);
        this.mats.push(face.material as THREE.Material);
        holder.add(face);
      }
      if (origami) {
        // creases: every fold drawn as a faint darker line
        if (!p.noInk && p.role !== 'glow') {
          const edges = new THREE.EdgesGeometry(geo, 10);
          this.geos.push(edges);
          const lmat = tinted(new THREE.LineBasicMaterial({ color: shadeOf(p.color, 0.62), transparent: true, opacity: 0.75 }));
          this.mats.push(lmat);
          const lines = new THREE.LineSegments(edges, lmat);
          lines.scale.copy(mesh.scale);
          holder.add(lines);
        }
      } else if (!p.noInk) {
        const omat = tinted(new THREE.MeshBasicMaterial({ color: shadeOf(p.color, 0.32), side: THREE.BackSide }));
        this.mats.push(omat);
        const shell = new THREE.Mesh(geo, omat);
        shell.scale.set(scale[0] * (1 + (2 * outline) / Math.max(0.01, p.size[0])), scale[1] * (1 + (2 * outline) / Math.max(0.01, p.size[1])), scale[2] * (1 + (2 * outline) / Math.max(0.01, p.size[2])));
        holder.add(shell);
      }
      if (p.scale !== undefined) {
        holder.scale.setScalar(Math.max(1e-4, p.scale));
        holder.visible = p.scale > 0.001;
      }
      return node;
    };
    for (const p of parts) build(p);
  }

  /** Every material it draws with (lights' lit and unlit ones both). */
  get materials(): readonly THREE.Material[] {
    return this.mats;
  }

  get pickables(): THREE.Object3D[] {
    return this.solids;
  }

  /** Switch a light part on or off (lamps, screens, headlights). */
  setLit(part: string, on: boolean): void {
    const l = this.lights.get(part);
    if (l) l.mesh.material = on ? l.on : l.off;
  }

  /** Which light parts it has. */
  get lightParts(): string[] {
    return [...this.lights.keys()];
  }

  setOpacity(alpha: number): void {
    for (const m of this.mats) {
      m.transparent = alpha < 1 || m.userData.keepTransparent === true;
      m.opacity = alpha * ((m.userData.opacity as number | undefined) ?? 1);
    }
  }

  update(pose: Pose, expr: Expr): void {
    this.group.position.set(...pose.root);
    this.group.rotation.set(pose.rootRot[0] * DEG, pose.rootRot[1] * DEG, pose.rootRot[2] * DEG, 'XYZ');
    for (const j of this.joints) {
      const d = pose.j[j.part.name];
      j.node.rotation.set((j.rest[0] + (d?.[0] ?? 0)) * DEG, (j.rest[1] + (d?.[1] ?? 0)) * DEG, (j.rest[2] + (d?.[2] ?? 0)) * DEG, 'XYZ');
      const t = pose.t?.[j.part.name];
      j.node.position.set(j.at[0] + (t?.[0] ?? 0), j.at[1] + (t?.[1] ?? 0), j.at[2] + (t?.[2] ?? 0));
      // a part's size scales it and what hangs off it, as in the cel look and the sculpt (a hidden lid hides its
      // handle too; a flame grown from nothing brings its glow)
      const k = pose.sc?.[j.part.name];
      if (k !== undefined || j.part.scale !== undefined) {
        const size = k ?? j.part.scale ?? 1;
        j.node.scale.setScalar(Math.max(1e-4, size));
        j.node.visible = size > 0.001;
      }
    }
    if (expr !== this.expr) {
      this.expr = expr;
      if (this.head) {
        this.head.mat.map = headTexture(this.fig, this.head.skin, expr, faceCache);
        this.head.mat.needsUpdate = true;
      }
      if (this.sticker) {
        this.sticker.mat.map = stickerTexture(this.fig, this.sticker.aspect, expr, faceCache);
        this.sticker.mat.needsUpdate = true;
      }
      const blink = expr === 'blink';
      for (const e of this.eyes) e.scale.y = (e.userData.baseY as number) * (blink ? 0.15 : 1);
    }
  }

  dispose(): void {
    for (const m of this.mats) m.dispose();
    for (const g of this.geos) g.dispose();
  }
}
