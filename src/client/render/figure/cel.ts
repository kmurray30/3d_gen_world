/**
 * Cel style: a sculpted model per figure (one continuous, skinned mesh from shared/figure/sculpt) with flat,
 * hard two-tone cel shading, clean colour seams between parts, and an ink outline that follows the skin as it bends. Small, thin and
 * glowing details (eyes, claws, wing membranes, blades, a flame) ride on their bones as smooth pieces of their own.
 *
 * Sculpting takes a few dozen milliseconds per figure, so it runs in a worker; the 3D style stands in until the
 * model arrives, and each model is built once per figure and shared.
 */
import * as THREE from 'three';
import type { Expr, Pose } from '../../../shared/figure/anim';
import type { FigPart, Figure, Vec3 } from '../../../shared/figure/types';
import { getFigure } from '../../../shared/figure/items';
import { bindPose, sculpt, type Sculpt } from '../../../shared/figure/sculpt';
import { chainShaderHook, tinted } from '../tint';
import { drawFace } from './face';
import { FACE_LIFT, FACE_WRAP } from '../../../shared/figure/face-layout';
import { smoothGeometry } from './toon';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { labelFace } from './label';

const DEG = Math.PI / 180;

/* ----- the sculpt cache and its workers ----- */

/**
 * Models are sculpted on demand by a couple of workers, most wanted first (each asker says how far away it is,
 * weighted by whether it is on screen), and kept in a small LRU: a model nobody is showing is dropped once the
 * cache is over budget, so walking through the thousands of things in the Atlas keeps memory flat.
 *
 * The scene asks again every frame for what it still wants; an ask that is not renewed for a while lapses (the
 * thing was walked past, culled or shut away indoors before its turn came), so nothing is sculpted for nobody.
 */
const ready = new Map<string, Sculpt>();
const lastUse = new Map<string, number>();
const inUse = new Map<string, number>();
/** Asks waiting for a worker: how wanted (lower first), the frame it was last asked for, and whether it lapses. */
const wanted = new Map<string, { pri: number; frame: number; lapses: boolean }>();
/** Frames (scene syncs) an ask that lapses lives without being renewed. */
const LAPSE_FRAMES = 30;
let frame = 0;
/** What the sculptor has done, for the profile overlay and tests. */
export const sculptStats = { jobs: 0, cacheHits: 0, workerMs: 0, lapsed: 0 };
const inFlight = new Set<string>();
const workers: Array<{ w: Worker; busy: boolean; key: string | null }> = [];
/** Models that could not be sculpted at all (asked for again, they would be retried every frame). */
const failed = new Set<string>();
let workersFailed = false;
let detail = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? 0.7 : 1;
const BUDGET = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? 90 : 220;
let clock = 0;

/** Lighter models (fewer triangles) for crowded worlds. Call before anything is sculpted. */
export function setSculptDetail(d: number): void {
  detail = d;
}

function startWorkers(): void {
  if (workers.length || workersFailed) return;
  const n = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
  try {
    for (let i = 0; i < n; i++) {
      const w = new Worker(new URL('./sculpt-worker.ts', import.meta.url), { type: 'module' });
      const slot: { w: Worker; busy: boolean; key: string | null } = { w, busy: false, key: null };
      w.onmessage = (ev: MessageEvent<{ key: string; sculpt?: Sculpt; ms?: number; cached?: boolean }>) => {
        inFlight.delete(ev.data.key);
        sculptStats.workerMs += ev.data.ms ?? 0;
        if (ev.data.cached) sculptStats.cacheHits++;
        if (ev.data.sculpt) {
          ready.set(ev.data.key, ev.data.sculpt);
          lastUse.set(ev.data.key, clock);
        } else {
          // the worker could not make it: try here once, and stop asking if that fails too
          try {
            sculptHere(ev.data.key);
          } catch {
            failed.add(ev.data.key);
          }
          if (ready.has(ev.data.key)) lastUse.set(ev.data.key, clock);
          else failed.add(ev.data.key);
        }
        slot.busy = false;
        slot.key = null;
        pump();
      };
      // a worker that fails (its module did not load) hands what it was making back, to be made here instead
      w.onerror = () => {
        workersFailed = true;
        if (slot.key) inFlight.delete(slot.key);
        slot.key = null;
        slot.busy = false;
      };
      workers.push(slot);
    }
  } catch {
    workersFailed = true;
  }
}

/** Hand the nearest wanted models to idle workers. */
function pump(): void {
  for (const slot of workers) {
    if (slot.busy) continue;
    let best: string | null = null;
    let bestD = Infinity;
    for (const [k, w] of wanted) if (!inFlight.has(k) && w.pri < bestD) (best = k), (bestD = w.pri);
    if (!best) return;
    wanted.delete(best);
    const far = best.endsWith(FAR);
    const fig = getFigure(far ? best.slice(0, -FAR.length) : best);
    if (!fig) continue;
    inFlight.add(best);
    sculptStats.jobs++;
    slot.busy = true;
    slot.key = best;
    // the spec travels with the request, so the worker bundle needs no catalog of its own
    slot.w.postMessage({ fig, detail: far ? detail * FAR_DETAIL : detail, id: best });
  }
}

function sculptHere(key: string): void {
  const far = key.endsWith(FAR);
  const fig = getFigure(far ? key.slice(0, -FAR.length) : key);
  if (fig && !ready.has(key)) ready.set(key, sculpt(fig, { detail: far ? detail * FAR_DETAIL : detail }));
}

/** Cache suffix and detail of the coarse version of a model drawn far away (a lighter skin), and how finely the
 *  pieces not melted into its skin (limbs, at that detail) are rounded. */
const FAR = '|far';
const FAR_DETAIL = 0.38;
const COARSE_LOD = 0.35;
/** Something big (a clock tower, an airship) is seen large even far off: the pieces of its coarse version are
 *  rounded more finely (a clock face stays round). */
const BIG_COARSE_LOD = 0.6;
const sizeOfFig = (fig: Figure) => Math.max(fig.heightM, 2 * Math.max(fig.halfW, fig.halfD));
/** Boxes rounded by less than this share of the figure's size are drawn square (near and coarse versions). */
const FLAT_NEAR = 0.004;
const FLAT_COARSE = 0.02;
/** Figures at least this big (metres) keep their outline in the coarse version. */
const INK_COARSE_FROM = 5;

/**
 * The sculpted model for a figure if it is ready; otherwise asks for it with priority `distance` (metres from the
 * camera, more for things off screen). `far` asks for the coarse version used beyond the near range. `lapses`:
 * the ask is dropped unless it is made again within a few frames (the scene renews what it still wants each
 * frame); otherwise it stands until the model is made or `unwantSculpt` withdraws it.
 */
export function sculptFor(figKey: string, distance = 0, far = false, lapses = false): Sculpt | null {
  const key = far ? figKey + FAR : figKey;
  clock++;
  const hit = ready.get(key);
  if (hit) {
    lastUse.set(key, clock);
    return hit;
  }
  if (failed.has(key)) return null;
  startWorkers();
  if (workersFailed) {
    if (!inFlight.has(key)) {
      inFlight.add(key);
      setTimeout(() => {
        try {
          sculptHere(key);
        } catch {
          failed.add(key);
        }
        inFlight.delete(key);
      }, 0);
    }
    return null;
  }
  if (!inFlight.has(key)) {
    const w = wanted.get(key);
    // several things showing one figure: the most wanted counts; a fresh frame starts the reckoning again (so a
    // thing that went further away, or behind the camera, drops back)
    if (!w) wanted.set(key, { pri: distance, frame, lapses });
    else {
      w.pri = w.frame === frame ? Math.min(w.pri, distance) : distance;
      w.frame = frame;
      w.lapses &&= lapses;
    }
  }
  pump();
  return null;
}

/** A new frame of asks: asks that lapse and were not renewed lately are dropped. Call once per scene sync. */
export function sculptFrame(): void {
  frame++;
  for (const [k, w] of wanted)
    if (w.lapses && frame - w.frame > LAPSE_FRAMES) {
      wanted.delete(k);
      sculptStats.lapsed++;
    }
}

/** Models asked for and not yet made (waiting or being sculpted): the scene is still loading while any are. */
export function sculptPending(): number {
  return wanted.size + inFlight.size;
}

/** A view stopped wanting a model (it was culled before the model arrived). */
export function unwantSculpt(key: string): void {
  wanted.delete(key);
  wanted.delete(key + FAR);
}

function retain(key: string): void {
  inUse.set(key, (inUse.get(key) ?? 0) + 1);
}

function release(key: string): void {
  const n = (inUse.get(key) ?? 1) - 1;
  if (n > 0) inUse.set(key, n);
  else inUse.delete(key);
  evict();
}

/** Drop the least recently used models nobody is showing, down to the budget. */
function evict(): void {
  if (ready.size <= BUDGET) return;
  const idle = [...ready.keys()].filter((k) => !inUse.has(k)).sort((a, b) => (lastUse.get(a) ?? 0) - (lastUse.get(b) ?? 0));
  for (const k of idle) {
    if (ready.size <= BUDGET) break;
    ready.delete(k);
    lastUse.delete(k);
    for (const cache of [geoCache, hullCache]) {
      const g = cache.get(k);
      if (g) {
        g.dispose();
        cache.delete(k);
      }
    }
    const pc = pieceCache.get(k);
    if (pc) {
      for (const x of [pc.solid, pc.line, pc.glow]) x?.dispose();
      pieceCache.delete(k);
    }
  }
}

/* ----- materials ----- */

/** The shadow side: linear colour raised to this power (a touch richer) times this (a clearly but mildly darker
 *  shade: skin #e6bea0 shades to about #c5a085, a taxi yellow #f5c518 to #d3a60e, not to a grey-violet). */
export const CEL_SHADOW = 0.72;
export const CEL_SHADOW_POW = 1.08;
/** Light wraps this far past the sun's terminator (a little more of each shape is lit than in shadow). */
const CEL_TERMINATOR = 0.08;

let ramp: THREE.DataTexture | null = null;
/** Hard cel ramp: shadow and light, nothing in between. */
function celRamp(): THREE.DataTexture {
  if (ramp) return ramp;
  ramp = new THREE.DataTexture(new Uint8Array([158, 158, 158, 255, 255, 255, 255, 255]), 2, 1, THREE.RGBAFormat);
  ramp.minFilter = ramp.magFilter = THREE.NearestFilter;
  ramp.needsUpdate = true;
  return ramp;
}

/**
 * Cel shading of its own, independent of the soft sky fill the other styles use: flat colour, each surface either
 * lit by the sun or in shadow with a hard edge between (just wide enough, a pixel, not to stair-step), and the
 * shadow a clean, mildly darker and slightly richer shade of the same colour (not a grey-blue wash over it). No
 * rim glow and no gradients: the ink outline does the edges.
 */
function celMaterial(color: string, vertexColors: boolean): THREE.MeshToonMaterial {
  const mat = new THREE.MeshToonMaterial({ color: vertexColors ? '#ffffff' : color, vertexColors, gradientMap: celRamp() });
  chainShaderHook(mat, 'cel-light', (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;',
      `#if NUM_DIR_LIGHTS > 0
  float celN = dot( normal, directionalLights[ 0 ].direction ) + ${CEL_TERMINATOR.toFixed(3)};
#else
  float celN = 1.0;
#endif
  float celLit = clamp( celN / max( fwidth( celN ), 1e-4 ) + 0.5, 0.0, 1.0 );
  vec3 celShade = pow( max( diffuseColor.rgb, vec3( 0.0 ) ), vec3( ${CEL_SHADOW_POW.toFixed(2)} ) ) * ${CEL_SHADOW.toFixed(2)};
  vec3 outgoingLight = mix( celShade, diffuseColor.rgb, celLit ) + totalEmissiveRadiance;`,
    );
  });
  return tinted(mat);
}

/** Ink outline for a skinned mesh: the back faces pushed out along the (skinned) normal, in a dark shade of the
 *  local colour. `width` is in figure metres. */
function outlineMaterial(width: number): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({ color: '#3a3330', vertexColors: true, side: THREE.BackSide });
  const uWidth = { value: width };
  chainShaderHook(mat, 'cel-outline', (shader) => {
    shader.uniforms.uOutline = uWidth;
    // the skinned normal keeps its bone's scale (bind normals are unit length), so a hidden piece's outline
    // shrinks away with it instead of leaving an ink dot
    shader.vertexShader = 'uniform float uOutline;\n' + shader.vertexShader.replace('#include <skinning_vertex>', '#include <skinning_vertex>\ntransformed += objectNormal * uOutline;');
  });
  return tinted(mat);
}

/** The face drawn on a transparent sphere texture (front at u = 0.25), laid just over the sculpted head. */
const faceCache = new Map<string, THREE.Texture>();
function faceOverlay(fig: Figure, expr: Expr): THREE.Texture {
  const key = `${fig.key}|${expr}`;
  const hit = faceCache.get(key);
  if (hit) return hit;
  const W = 512, H = 256;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  // the face wraps 144 degrees round the big chibi head and runs from the brow to the chin, so the features read
  // at a glance (drawn flat-paper size they huddled in a small patch in the middle)
  const fw = W * FACE_WRAP.uw, fh = H * FACE_WRAP.vh;
  if (fig.face) drawFace(canvas.getContext('2d')!, W * FACE_WRAP.u - fw / 2, H * FACE_WRAP.v0, fw, fh, { ...fig.face, blush: fig.face.blush }, expr);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  faceCache.set(key, tex);
  return tex;
}

/** One geometry per figure, shared by every copy of it. */
const geoCache = new Map<string, THREE.BufferGeometry>();
function skinGeometry(key: string, s: Sculpt): THREE.BufferGeometry {
  const hit = geoCache.get(key);
  if (hit) return hit;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(s.positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(s.normals, 3));
  g.setAttribute('color', new THREE.BufferAttribute(s.colors, 3));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(s.skinIndex, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(s.skinWeight, 4));
  g.setIndex(new THREE.BufferAttribute(s.indices, 1));
  g.computeBoundingSphere();
  geoCache.set(key, g);
  return g;
}

/** The outline's geometry: the skin's own vertex buffers, drawn with the triangles from before the colour seams
 *  were cut (the outline has no colours), so it skins only the original vertices. */
const hullCache = new Map<string, THREE.BufferGeometry>();
function hullGeometry(key: string, s: Sculpt): THREE.BufferGeometry {
  const skin = skinGeometry(key, s);
  if (!s.hull) return skin;
  const hit = hullCache.get(key);
  if (hit) return hit;
  const g = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'skinIndex', 'skinWeight']) g.setAttribute(name, skin.getAttribute(name));
  g.setIndex(new THREE.BufferAttribute(s.hull, 1));
  g.boundingSphere = skin.boundingSphere;
  hullCache.set(key, g);
  return g;
}

interface Joint {
  part: FigPart;
  bone: THREE.Bone;
  holder: THREE.Object3D | null;
  rest: Vec3;
  at: Vec3;
}

/** One separate piece's geometry, in its piece bone's frame, before merging. */
interface PieceGeo {
  geo: THREE.BufferGeometry;
  bone: number;
  color: THREE.Color;
  ink: boolean;
}

const CREASE = (35 * Math.PI) / 180;

/** Normals averaged over every vertex at the same spot: the outline pushes along these, so it stays closed over
 *  the crisp edges of sharp pieces. */
function weldedNormals(geo: THREE.BufferGeometry): Float32Array {
  const pos = geo.attributes.position, nor = geo.attributes.normal;
  const n = pos.count;
  // vertices at the same spot (to 0.1 mm) share a slot: found through a hash of their rounded position
  const slot = new Int32Array(n);
  const sums: number[] = [];
  const keys: number[] = [];
  const table = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const x = Math.round(pos.getX(i) * 1e4), y = Math.round(pos.getY(i) * 1e4), z = Math.round(pos.getZ(i) * 1e4);
    const h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;
    let bucket = table.get(h);
    let s = -1;
    if (bucket) {
      for (const c of bucket)
        if (keys[c * 3] === x && keys[c * 3 + 1] === y && keys[c * 3 + 2] === z) {
          s = c;
          break;
        }
    } else table.set(h, (bucket = []));
    if (s < 0) {
      s = keys.length / 3;
      keys.push(x, y, z);
      sums.push(0, 0, 0);
      bucket.push(s);
    }
    slot[i] = s;
    sums[s * 3] += nor.getX(i);
    sums[s * 3 + 1] += nor.getY(i);
    sums[s * 3 + 2] += nor.getZ(i);
  }
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const s = slot[i] * 3;
    const l = Math.hypot(sums[s], sums[s + 1], sums[s + 2]) || 1;
    out[i * 3] = sums[s] / l;
    out[i * 3 + 1] = sums[s + 1] / l;
    out[i * 3 + 2] = sums[s + 2] / l;
  }
  return out;
}

/**
 * Merge pieces into one rigidly skinned geometry (each vertex fully on its piece's bone), in model space at the
 * bind pose. With `outline`, the normals are the welded ones and only inked pieces are included.
 */
function mergePieces(list: PieceGeo[], bones: THREE.Bone[], outline: boolean): THREE.BufferGeometry | null {
  const use = outline ? list.filter((x) => x.ink) : list;
  if (!use.length) return null;
  const n = use.reduce((k, x) => k + x.geo.attributes.position.count, 0);
  const position = new Float32Array(n * 3), normal = new Float32Array(n * 3), color = new Float32Array(n * 3);
  const skinIndex = new Uint16Array(n * 4), skinWeight = new Float32Array(n * 4);
  // pieces keep their triangles: an indexed piece (a ball, a capsule) brings its index, offset; a creased one
  // (already a triangle list) gets one counting up
  const ni = use.reduce((k, x) => k + (x.geo.index ? x.geo.index.count : x.geo.attributes.position.count), 0);
  const index = n > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
  let io = 0;
  const v = new THREE.Vector3();
  const nm = new THREE.Matrix3();
  let o = 0;
  for (const x of use) {
    const idx = x.geo.index;
    if (idx) for (let i = 0; i < idx.count; i++) index[io++] = o + idx.getX(i);
    else for (let i = 0; i < x.geo.attributes.position.count; i++) index[io++] = o + i;
    const m = bones[x.bone].matrixWorld;
    nm.getNormalMatrix(m);
    const pos = x.geo.attributes.position;
    const nor = outline ? weldedNormals(x.geo) : (x.geo.attributes.normal.array as Float32Array);
    for (let i = 0; i < pos.count; i++) {
      v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(m);
      position.set([v.x, v.y, v.z], (o + i) * 3);
      v.set(nor[i * 3], nor[i * 3 + 1], nor[i * 3 + 2]).applyMatrix3(nm).normalize();
      normal.set([v.x, v.y, v.z], (o + i) * 3);
      color.set([x.color.r, x.color.g, x.color.b], (o + i) * 3);
      skinIndex[(o + i) * 4] = x.bone;
      skinWeight[(o + i) * 4] = 1;
    }
    o += pos.count;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  g.setAttribute('color', new THREE.BufferAttribute(color, 3));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4));
  g.setIndex(new THREE.BufferAttribute(index, 1));
  g.computeBoundingSphere();
  return g;
}

/** The merged pieces of a figure (they depend only on the figure), shared by every copy and evicted with its skin. */
interface MergedPieces {
  solid: THREE.BufferGeometry | null;
  line: THREE.BufferGeometry | null;
  glow: THREE.BufferGeometry | null;
  glass: THREE.BufferGeometry | null;
}
/** How much a see-through pane (a car's windows) covers what is behind it. */
const GLASS_OPACITY = 0.32;
const pieceCache = new Map<string, MergedPieces>();

/** What a click hits: an invisible box round the figure (cheap to test, and it takes in an opened door). */
const PICK_GEO = new THREE.BoxGeometry(1, 1, 1);
const PICK_MAT = new THREE.MeshBasicMaterial({ visible: false });

export class CelFigure {
  /** Figure space: feet at 0, +z is the front. */
  readonly group = new THREE.Group();
  private readonly joints: Joint[] = [];
  private readonly solids: THREE.Mesh[] = [];
  private readonly mats: THREE.Material[] = [];
  private readonly geos: THREE.BufferGeometry[] = [];
  /** Eye piece bones (blinking squashes them). */
  private readonly eyes: THREE.Bone[] = [];
  /** Switchable lights: their mesh and its lit and unlit materials. */
  private readonly lights = new Map<string, { mesh: THREE.Mesh; on: THREE.Material; off: THREE.Material }>();
  private face: THREE.MeshBasicMaterial | null = null;
  private expr: Expr = 'neutral';
  private key = '';
  /** Ink and tiny details: a few pixels when the figure is far away, but each still costs a draw call. */
  private readonly nearOnly: THREE.Object3D[] = [];
  private far = false;
  private readonly skeletons: THREE.Skeleton[] = [];
  private readonly pick: THREE.Mesh;

  constructor(
    readonly fig: Figure,
    entityId: string,
    s: Sculpt,
    /** The coarse far-away version: a lighter sculpt, no ink outline and no face (a few pixels where it is seen). */
    readonly coarse = false,
    /** Its outline's thickness, times this (the first-person arms, a hand's breadth from the eye, draw it thin). */
    inkScale = 1,
  ) {
    const H = fig.heightM;
    const figSize = sizeOfFig(fig);
    // the coarse version of something big (a building, a ship) keeps its outline: it is seen far off, but large
    const inked = !coarse || figSize >= INK_COARSE_FROM;
    // about 1% of its height, at least 4 mm on anything bigger than a hand (a thin line stays visible), never
    // more than 4% of it (an ant would be an ink blob)
    const ink = Math.min(0.03, Math.max(Math.min(0.004, H * 0.04), H * 0.009)) * inkScale;
    // a bone per part, bound in the pose the model was sculpted in (arms out), then posed like the joints of
    // the other styles
    const bind = bindPose(fig);
    const bones = new Map<string, THREE.Bone>();
    for (const p of fig.parts) {
      const bone = new THREE.Bone();
      bone.name = p.name;
      bone.position.set(...p.at);
      const rest: Vec3 = p.rot ?? [0, 0, 0];
      const b = bind[p.name] ?? [0, 0, 0];
      bone.rotation.set((rest[0] + b[0]) * DEG, (rest[1] + b[1]) * DEG, (rest[2] + b[2]) * DEG, 'XYZ');
      bones.set(p.name, bone);
      this.joints.push({ part: p, bone, holder: null, rest, at: p.at });
    }
    for (const p of fig.parts) {
      const parent = p.parent ? bones.get(p.parent) : undefined;
      (parent ?? this.group).add(bones.get(p.name)!);
    }
    // the sculpted skin and its outline (shared by every copy of this figure; the far version has its own)
    const cacheKey = coarse ? `${fig.key}|far` : fig.key;
    const geo = skinGeometry(cacheKey, s);
    retain(cacheKey);
    this.key = cacheKey;
    const skinMat = celMaterial('#ffffff', true);
    const lineMat = outlineMaterial(ink);
    this.mats.push(skinMat, lineMat);
    const skin = new THREE.SkinnedMesh(geo, skinMat);
    const line = new THREE.SkinnedMesh(inked ? hullGeometry(cacheKey, s) : geo, lineMat);
    // a fixed sphere round the whole figure (with room for its moving parts) so off-screen figures are culled
    const reach = Math.hypot(H / 2, Math.max(fig.halfW, fig.halfD)) * 1.35 + ink;
    const sphere = new THREE.Sphere(new THREE.Vector3(0, H / 2, 0), reach);
    for (const m of inked ? [skin, line] : [skin]) {
      m.boundingSphere = sphere.clone();
      this.group.add(m);
    }
    this.pick = new THREE.Mesh(PICK_GEO, PICK_MAT);
    this.pick.scale.set(Math.max(0.05, fig.halfW * 2), Math.max(0.05, H), Math.max(0.05, fig.halfD * 2));
    this.pick.position.y = H / 2;
    this.pick.userData.entityId = entityId;
    this.group.add(this.pick);
    skin.userData.entityId = entityId;
    this.solids.push(skin);
    if (inked) this.nearOnly.push(line);
    this.group.updateMatrixWorld(true);
    const skeleton = new THREE.Skeleton(s.bones.map((n) => bones.get(n)!));
    this.skeletons.push(skeleton);
    skin.bind(skeleton);
    if (inked) line.bind(skeleton);

    // details that were not melted in (thin parts, sharp parts, pieces and movers): all plain ones merged into
    // one rigidly skinned mesh with its outline (crisp creased normals on sharp parts), glowing ones into an unlit
    // one; each rides a piece bone of its own, so pieces move, hide and blink by their bones
    const separate = new Set(s.separate);
    const cached = pieceCache.get(cacheKey);
    const plain: PieceGeo[] = [];
    const glow: PieceGeo[] = [];
    const glass: PieceGeo[] = [];
    const pieceBones: THREE.Bone[] = [];
    for (const j of this.joints) {
      const p = j.part;
      if (p.only === 'paper' && p.role !== 'face') continue;
      if (p.role === 'face') {
        if (!fig.face || coarse) continue;
        const mat = tinted(new THREE.MeshBasicMaterial({ map: faceOverlay(fig, 'neutral'), transparent: true, alphaTest: 0.3, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
        mat.userData.keepTransparent = true;
        this.mats.push(mat);
        this.face = mat;
        const ball = new THREE.SphereGeometry(0.5, 40, 24);
        this.geos.push(ball);
        const mesh = new THREE.Mesh(ball, mat);
        mesh.scale.set(p.size[0] * FACE_LIFT, p.size[1] * FACE_LIFT, p.size[2] * FACE_LIFT);
        mesh.renderOrder = 2;
        this.nearOnly.push(mesh);
        const holder = new THREE.Object3D();
        if (p.off) holder.position.set(...p.off);
        holder.add(mesh);
        j.bone.add(holder);
        continue;
      }
      if (!separate.has(p.name)) continue;
      const own = (p.role === 'label' && p.text) || p.mover?.kind === 'light';
      // merged pieces another copy of this figure already built need only their bones here
      const geoOf = (): THREE.BufferGeometry => {
        // a box rounded by less than a hair of the figure's size (the 5 mm edges on a building's windows) is drawn
        // square: 12 triangles instead of 588, the same on screen
        const round = p.shape === 'box' ? Math.min(...p.size) * 0.5 * Math.min(0.98, p.round ?? 0) : 0;
        const square = round > 0 && round < (coarse ? FLAT_COARSE : FLAT_NEAR) * figSize;
        const built = smoothGeometry(square ? { ...p, round: 0 } : p, coarse ? (figSize >= INK_COARSE_FROM ? BIG_COARSE_LOD : COARSE_LOD) : 1);
        let g = built.geo;
        g.scale(...built.scale);
        if ((p.edge ?? fig.edge) === 'sharp') {
          const c = toCreasedNormals(g, CREASE);
          if (c !== g) g.dispose();
          g = c;
        }
        return g;
      };
      if (own) {
        const g = geoOf();
        // printed cards and switchable lights keep a mesh of their own (a texture; a material that changes)
        const holder = new THREE.Object3D();
        if (p.off) holder.position.set(...p.off);
        if (p.srot) holder.rotation.set(p.srot[0] * DEG, p.srot[1] * DEG, p.srot[2] * DEG, 'XYZ');
        j.bone.add(holder);
        j.holder = holder;
        this.geos.push(g);
        const lit = celMaterial(p.color, false);
        const mat = p.mover?.kind === 'light' ? tinted(new THREE.MeshBasicMaterial({ color: p.color }), true) : lit;
        this.mats.push(lit, mat);
        const mesh = new THREE.Mesh(g, p.mover?.kind === 'light' && !p.mover.on ? lit : mat);
        mesh.userData.entityId = entityId;
        holder.add(mesh);
        this.solids.push(mesh);
        if (p.mover?.kind === 'light') this.lights.set(p.name, { mesh, on: mat, off: lit });
        if (p.role === 'label' && p.text) {
          const face = labelFace(p.text, p.color, p.size);
          this.mats.push(face.material as THREE.Material);
          holder.add(face);
        }
        continue;
      }
      const pb = new THREE.Bone();
      pb.name = `${p.name}#piece`;
      if (p.off) pb.position.set(...p.off);
      if (p.srot) pb.rotation.set(p.srot[0] * DEG, p.srot[1] * DEG, p.srot[2] * DEG, 'XYZ');
      j.bone.add(pb);
      if (!cached) {
        const entry: PieceGeo = { geo: geoOf(), bone: pieceBones.length, color: new THREE.Color(p.color), ink: !p.noInk && !p.glass && p.role !== 'glow' && p.role !== 'eye' };
        (p.role === 'glow' ? glow : p.glass ? glass : plain).push(entry);
      }
      pieceBones.push(pb);
      if (p.role === 'eye') this.eyes.push(pb);
    }
    if (pieceBones.length) {
      this.group.updateMatrixWorld(true);
      const skeleton = new THREE.Skeleton(pieceBones);
      this.skeletons.push(skeleton);
      let merged = cached;
      if (!merged) {
        merged = { solid: mergePieces(plain, pieceBones, false), line: inked ? mergePieces(plain, pieceBones, true) : null, glow: mergePieces(glow, pieceBones, false), glass: mergePieces(glass, pieceBones, false) };
        for (const x of [...plain, ...glow, ...glass]) x.geo.dispose();
        pieceCache.set(cacheKey, merged);
      }
      const add = (geo: THREE.BufferGeometry | null, mat: THREE.Material, kind: 'solid' | 'line') => {
        if (!geo) return;
        this.mats.push(mat);
        const mesh = new THREE.SkinnedMesh(geo, mat);
        mesh.boundingSphere = sphere.clone();
        this.group.add(mesh);
        mesh.bind(skeleton);
        if (kind === 'solid') {
          mesh.userData.entityId = entityId;
          this.solids.push(mesh);
        } else this.nearOnly.push(mesh);
      };
      add(merged.solid, celMaterial('#ffffff', true), 'solid');
      add(merged.line, outlineMaterial(ink), 'line');
      add(merged.glow, tinted(new THREE.MeshBasicMaterial({ color: '#ffffff', vertexColors: true }), true), 'solid');
      // windows: drawn after everything solid, so the people inside show through them
      const pane = celMaterial('#ffffff', true);
      pane.transparent = true;
      pane.depthWrite = false;
      pane.opacity = GLASS_OPACITY;
      pane.userData.keepTransparent = true;
      pane.userData.opacity = GLASS_OPACITY;
      add(merged.glass, pane, 'solid');
    }
  }

  /** Every material it draws with (lights' lit and unlit ones both). */
  get materials(): readonly THREE.Material[] {
    return this.mats;
  }

  get pickables(): THREE.Object3D[] {
    return [this.pick];
  }

  /** Far away: drop the outline, the face, ink shells and tiny details (fewer draw calls where nobody can see them). */
  setFar(far: boolean): void {
    if (far === this.far) return;
    this.far = far;
    for (const o of this.nearOnly) o.visible = !far;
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
      j.bone.rotation.set((j.rest[0] + (d?.[0] ?? 0)) * DEG, (j.rest[1] + (d?.[1] ?? 0)) * DEG, (j.rest[2] + (d?.[2] ?? 0)) * DEG, 'XYZ');
      const t = pose.t?.[j.part.name];
      j.bone.position.set(j.at[0] + (t?.[0] ?? 0), j.at[1] + (t?.[1] ?? 0), j.at[2] + (t?.[2] ?? 0));
      // a part's size (and a hidden or taken-off part) scales its joint: the part and what hangs off it
      const k = pose.sc?.[j.part.name] ?? j.part.scale;
      j.bone.scale.setScalar(k === undefined ? 1 : Math.max(1e-4, k));
    }
    if (expr !== this.expr) {
      this.expr = expr;
      if (this.face) {
        this.face.map = faceOverlay(this.fig, expr);
        this.face.needsUpdate = true;
      }
      const blink = expr === 'blink';
      for (const b of this.eyes) b.scale.y = blink ? 0.15 : 1;
    }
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

  dispose(): void {
    for (const m of this.mats) m.dispose();
    for (const g of this.geos) g.dispose();
    for (const k of this.skeletons) k.dispose();
    if (this.key) release(this.key);
  }
}
