import * as THREE from 'three';
import type { Entity, PartPose, Vec3 } from '../../shared/types';
import type { Figure } from '../../shared/figure/types';
import { figureFor, registerFigure } from '../../shared/figure/items';
import { framesOf } from '../../shared/figure/pose';
import { apply, mul, toEuler, transpose } from '../../shared/figure/math';
import type { CameraPose } from '../app/camera';
import { FigureView } from './figure/view';
import { ARM_SWAY, armStance, armsFigure, hasArms, stanceHold } from './figure/arm-stance';

/** Their outlines a fifth as thick as the figure's own: about 3 pixels a hand's breadth from the eye. */
const INK = 0.2;
/**
 * Seconds a new screen shape (aspect and field of view) must hold before the stance is worked out again for it. The
 * stance is checked clear only at the shape it was worked out for, so it is worked out for the exact shape; but a
 * window being dragged to a new size changes shape every frame, and only the shape it ends at needs a stance (each
 * is milliseconds of work).
 */
export const SETTLE = 0.2;

/**
 * First person: the player's own arms, and whatever their hands hold, at the bottom of the view like any game's.
 * The avatar's arms as a figure of their own (arm-stance.ts), in the ready stance and playing no animation, ride
 * the camera in a little scene of their own that is drawn over the world after the world's depth is cleared, so a
 * hand never goes into a wall. `rig` turns and places the figure for the stance; `bob` sways it as the player walks
 * and lags it a little as they turn (by ARM_SWAY); `holder` follows the camera exactly.
 *
 * In the body a command moves (engine/body.ts) the arms are its arms instead: each part turned as the body's is
 * (its reach, its walk, its seat: `mirrorPose`), standing where the body stands and drawn among the world (not over
 * it), so a hand that reaches for the cheese goes out to the cheese and takes it, as seen from the body's eyes.
 */
export class FirstPersonArms {
  private readonly scene = new THREE.Scene();
  private readonly holder = new THREE.Group();
  private readonly bob = new THREE.Group();
  private readonly rig = new THREE.Group();
  private readonly ray = new THREE.Raycaster();
  private readonly ahead = new THREE.Vector3();
  private view: FigureView | null = null;
  /** What the hands hold, drawn in the right hand as it is held (figure/hold.ts), riding the arms. */
  private item: FigureView | null = null;
  /** Whether the arms are drawing what the hands hold (the world then leaves it out). */
  get holding(): boolean {
    return !!this.item && this.holder.visible;
  }
  private stanceScale = 1;
  /** The screen shape and field of view the stance was worked out for ('' none yet). */
  private stanceFor = '';
  /** The screen shape and field of view at the last update, and how long (seconds) the screen has kept them. */
  private shape = '';
  private steady = 0;
  private stancePose: Entity['pose'] = {};
  private clock = 0;
  private phase = 0;
  private walk = 0;
  private sway = 0;
  private lastYaw: number | null = null;
  /** Drawn as the body's own arms, where they are (see the class note), rather than in the stance. */
  private inBody = false;

  /** `camera`: the world's, which the arms ride; `lights`: copies of the world's lights on the 3D figures, so the
   *  arms are lit like the rest of the avatar. */
  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly shadowTex: THREE.Texture,
    lights: THREE.Light[],
  ) {
    this.scene.add(...lights);
    this.bob.add(this.rig);
    this.holder.add(this.bob);
    this.holder.visible = false;
    this.scene.add(this.holder);
  }

  /**
   * Show the arms of `avatar` (when `show`, and it has a person's arms) in the look of the world (the paper and the
   * sprites looks use folded paper), swaying with the walk while `moving`.
   */
  update(avatar: Entity | null, look: string, show: boolean, moving: boolean, cam: CameraPose, dt: number, body: { at: Vec3; facing: number } | null = null, held: { item: Entity; both: boolean } | null = null): void {
    // the screen's shape is watched while the arms are hidden too, so they come back in the stance for it
    const shape = `${this.camera.aspect}|${this.camera.fov}`;
    this.steady = shape === this.shape ? this.steady + dt : 0;
    this.shape = shape;
    const person = show && avatar ? figureFor(avatar.word) : null;
    if (!avatar || !person || !hasArms(person)) {
      this.holder.visible = false;
      this.lastYaw = null;
      this.hold(null, '', 0);
      return;
    }
    this.clock += dt;
    const fig = armsFigure(person);
    const style = look === 'origami' || look === 'toon' || look === 'cel' ? look : 'origami';
    if (this.view && (this.view.fig !== fig || this.view.style !== style)) {
      this.rig.remove(this.view.root);
      this.view.dispose();
      this.view = null;
    }
    if (!this.view) {
      // the cel look's sculptor looks a figure up by its key
      registerFigure(fig);
      // never far off, so never in its coarse cel model (not even while the full one is made: it would be
      // sculpted for nothing)
      this.view = new FigureView('player-arms', fig, style, this.shadowTex, 0, 1, INK, false);
      this.view.noShadow = true;
      this.view.still = true;
      this.rig.add(this.view.root);
      this.stanceFor = '';
    }
    if (body) {
      // the body's arms as it holds them, at its feet point, turned the way it is drawn facing
      this.inBody = true;
      this.stanceFor = '';
      this.holder.position.set(body.at[0], body.at[1], body.at[2]);
      this.holder.rotation.set(0, (body.facing * Math.PI) / 180, 0);
      this.bob.position.set(0, 0, 0);
      this.rig.position.set(0, 0, 0);
      this.rig.rotation.set(0, 0, 0);
      this.rig.scale.setScalar(1);
      const e: Entity = { ...avatar, id: 'player-arms', word: fig.key, pose: mirrorPose(avatar, person, fig), state: {}, sim: undefined, yaw: 0, flip: false, hidden: false, alpha: 1 };
      this.view.camDistance = 0;
      this.view.priority = 0;
      this.view.update(e, [0, 0, 0], cam.yaw, cam.pitch, false, 1, dt, null);
      this.lastYaw = null;
      this.holder.visible = true;
      // what the body holds is in the world, in its hand
      this.hold(null, style, dt);
      return;
    }
    this.inBody = false;
    // the stance for the screen's exact shape and field of view: at once when there is none, else once a new shape
    // has held for SETTLE (see there)
    if (shape !== this.stanceFor && (!this.stanceFor || this.steady >= SETTLE)) {
      this.stanceFor = shape;
      const stance = armStance(person, { aspect: this.camera.aspect, fov: this.camera.fov, near: this.camera.near });
      this.stancePose = stance.pose;
      this.rig.scale.setScalar(stance.scale);
      this.stanceScale = stance.scale;
      this.rig.rotation.set(0, Math.PI, 0);
      this.rig.position.set(...stance.at);
    }
    // the arms stand exactly in the stance at the rig's origin (with no state of their own, so their movers start
    // as the stance was checked with): the sway is ours
    // (and without the avatar's meters: a melt or shrink would squash them toward a base at the rig's origin)
    const e: Entity = { ...avatar, id: 'player-arms', word: fig.key, pose: this.stancePose, state: {}, sim: undefined, yaw: 0, flip: false, scale: 1, hidden: false, alpha: 1 };
    this.view.camDistance = 0;
    this.view.priority = 0;
    this.view.update(e, [0, 0, 0], cam.yaw, cam.pitch, false, 1, dt, null);
    this.hold(held && { ...held, arms: e, fig }, style, dt);
    // walking: the arms bob down and side to side with each step; turning: they lag a little behind the view
    this.walk += ((moving ? 1 : 0) - this.walk) * Math.min(1, dt * 8);
    if (moving) this.phase += dt;
    const step = this.phase * 9;
    const turn = this.lastYaw === null || dt <= 0 ? 0 : Math.atan2(Math.sin(cam.yaw - this.lastYaw), Math.cos(cam.yaw - this.lastYaw)) / dt;
    this.lastYaw = cam.yaw;
    this.sway += (Math.max(-ARM_SWAY.turn, Math.min(ARM_SWAY.turn, turn * 0.006)) - this.sway) * Math.min(1, dt * 10);
    this.bob.position.set(
      Math.sin(step) * ARM_SWAY.step * this.walk + this.sway,
      -Math.abs(Math.cos(step)) * ARM_SWAY.dip * this.walk + Math.sin(this.clock * 1.7) * ARM_SWAY.breath,
      0,
    );
    this.holder.visible = true;
  }

  /**
   * Draw what the hands hold (or nothing): in the right hand, by its handle and pointing the way it is held (a blade
   * up out of the fist, a cup upright), else resting against the hand as it stands; a thing carried in both arms
   * between the hands. It rides the rig, so it is the arms' size and sways with them; its own size is its size in
   * the world (the rig is scaled to the eye height, so it is scaled back).
   */
  private hold(h: { item: Entity; both: boolean; arms: Entity; fig: Figure } | null, style: string, dt: number): void {
    const fig = h ? figureFor(h.item.word) : null;
    if (this.item && (!h || !fig || this.item.fig !== fig || this.item.style !== style)) {
      this.rig.remove(this.item.root);
      this.item.dispose();
      this.item = null;
    }
    if (!h || !fig || (style !== 'origami' && style !== 'toon' && style !== 'cel')) return;
    if (!this.item) {
      this.item = new FigureView('player-held', fig, style, this.shadowTex, 0, 1, INK, false);
      this.item.noShadow = true;
      this.rig.add(this.item.root);
    }
    const k = (h.item.scale || 1) / Math.max(1e-6, this.stanceScale);
    const item: Entity = { ...h.item, id: 'player-held', parent: undefined, anchor: undefined, yaw: 0, flip: false, scale: k, hidden: false, alpha: 1, tilt: 0, rot: undefined };
    const { at, held: hp, facing } = stanceHold(h.arms, h.fig, item, fig, h.both, this.stanceScale);
    this.item.held = hp ? { R: hp.R, pivot: hp.grip } : null;
    this.item.heldFacing = facing;
    this.item.snapFacing = true;
    this.item.camDistance = 0;
    this.item.priority = 0;
    this.item.update(item, at, 0, 0, false, 1, dt, null);
  }

  /**
   * Whether the arms, or what their hands hold, are drawn at a point of the screen (normalised device coords): a
   * click or a tap there is on them, not on what they hide. Looked for where they are drawn: riding the camera as
   * it is now, swaying as they are now, their ink outline taken in. A ray at the cel look's skin bends each of its
   * thousands of corners by their bones, milliseconds of work: fine for a click, too slow to do every frame.
   */
  covers(ndcX: number, ndcY: number): boolean {
    // the body's arms are among the world, so a click there is on what they reach for
    if (!this.holder.visible || this.inBody) return false;
    this.ride();
    this.scene.updateMatrixWorld();
    this.ray.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    // nothing nearer than the near plane is drawn (a long handle reaching back past the eye is cut off there)
    const ahead = this.ray.ray.direction.dot(this.camera.getWorldDirection(this.ahead));
    const hits = this.ray.intersectObject(this.scene, true).filter((h) => drawn(h.object, h.face?.materialIndex));
    this.scene.traverse((o) => {
      const ink = inkOf(o);
      if (ink && drawn(o)) ink.raycast(this.ray, hits);
    });
    return hits.some((h) => h.distance * ahead >= this.camera.near);
  }

  /** Draw the arms over what is already drawn, riding the camera exactly (its shake included). */
  render(renderer: THREE.WebGLRenderer, fog: THREE.Scene['fog']): void {
    if (!this.holder.visible) return;
    if (!this.inBody) this.ride();
    this.scene.fog = fog;
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    // over everything, the body's arms too: a hand that reaches for something touches it, and a touch lands a
    // little inside (a hip, a shoulder: the anchor is in the body), so drawn among the world it would vanish into
    // what it reaches for, and the player would see only the other's reaction and never their own act
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.autoClear = auto;
  }

  /** Bring the arms to where the camera is now (in the stance; the body's arms stand where the body does). */
  private ride(): void {
    this.holder.position.copy(this.camera.position);
    this.holder.quaternion.copy(this.camera.quaternion);
  }
}

/**
 * The part poses that turn the arms figure's parts (armsFigure: the arms re-hung from the shoulders, in a pose of
 * their own) to exactly where the body's are as the engine poses it now (its reach, its clip, its seat): each part's
 * turn from its parent, and its place on it, made the body's. Solving the arms with them gives the body's arm frames.
 */
export function mirrorPose(body: Entity, person: Figure, arms: Figure): Record<string, PartPose> {
  const frames = framesOf(body, person);
  const out: Record<string, PartPose> = {};
  for (const p of arms.parts) {
    const f = frames.get(p.name);
    if (!f) continue;
    const pf = p.parent ? frames.get(p.parent) : undefined;
    const inv = pf ? transpose(pf.R) : null;
    const R = inv ? mul(inv, f.R) : f.R;
    const T = inv && pf ? apply(inv, [f.T[0] - pf.T[0], f.T[1] - pf.T[1], f.T[2] - pf.T[2]]) : f.T;
    const e = toEuler(R);
    const rot = p.rot ?? [0, 0, 0];
    out[p.name] = { r: [e[0] - rot[0], e[1] - rot[1], e[2] - rot[2]], t: [T[0] - p.at[0], T[1] - p.at[1], T[2] - p.at[2]] };
  }
  return out;
}

/**
 * Whether what a ray hit (in the material at `index`) is drawn. three's raycaster also hits what is not: the ground
 * shadow the arms go without (hidden by its own `visible`), a hidden part, and the cel figure's pick box (a box round
 * the whole figure in a material that never draws); and it takes in a metre round every line, so only meshes count
 * (origami's creases lie on the folds they crease).
 */
function drawn(object: THREE.Object3D, index = 0): boolean {
  const mesh = object as THREE.Mesh;
  if (!mesh.isMesh) return false;
  const mat = Array.isArray(mesh.material) ? mesh.material[index] : mesh.material;
  if (!mat?.visible) return false;
  for (let o: THREE.Object3D | null = mesh; o; o = o.parent) if (!o.visible) return false;
  return true;
}

/** The ink outlines a ray has been cast at, as it sees them (see inkOf). */
const inks = new WeakMap<THREE.SkinnedMesh, THREE.SkinnedMesh>();

/**
 * The cel look's ink outline as a ray sees it, where the object is one (else null). The outline is drawn from a
 * skinned mesh whose shader, once a corner is skinned, pushes it out along its skinned normal by the ink's width: a
 * ray at the mesh itself finds only the skin under the ink, and passes through the ink round its edge. Skinning moves
 * a corner and its normal by the same matrices, so the corner pushed out before skinning lands where the shader draws
 * it: the stand-in is the mesh's own corners pushed out so, bound to its bones, made the first time a ray is cast at
 * it and placed where the mesh is each time.
 */
function inkOf(object: THREE.Object3D): THREE.SkinnedMesh | null {
  const mesh = object as THREE.SkinnedMesh;
  if (!mesh.isSkinnedMesh || Array.isArray(mesh.material)) return null;
  // the ink's width is only in the shader hook that hands it to the shader (cel.ts's outline material)
  const hooks = mesh.material.userData.shaderHooks as { key: string; hook: (shader: unknown) => void }[] | undefined;
  const outline = hooks?.find((h) => h.key === 'cel-outline');
  if (!outline) return null;
  let ink = inks.get(mesh);
  if (!ink) {
    const shader = { uniforms: {} as Record<string, { value: number }>, vertexShader: '', fragmentShader: '' };
    outline.hook(shader);
    const width = shader.uniforms.uOutline.value;
    const src = mesh.geometry;
    const pos = src.getAttribute('position'), normal = src.getAttribute('normal');
    const out = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) for (let k = 0; k < 3; k++) out[i * 3 + k] = pos.getComponent(i, k) + normal.getComponent(i, k) * width;
    const geo = new THREE.BufferGeometry();
    geo.setIndex(src.index);
    geo.setAttribute('position', new THREE.BufferAttribute(out, 3));
    geo.setAttribute('skinIndex', src.getAttribute('skinIndex'));
    geo.setAttribute('skinWeight', src.getAttribute('skinWeight'));
    // seen from either side: the outline is drawn from its back faces
    ink = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    ink.bind(mesh.skeleton, mesh.bindMatrix);
    // the mesh's own sphere round everything it can reach (with room for the ink), or one made for the stand-in
    ink.boundingSphere = mesh.boundingSphere;
    inks.set(mesh, ink);
  }
  ink.matrixWorld.copy(mesh.matrixWorld);
  ink.bindMatrixInverse.copy(mesh.bindMatrixInverse);
  return ink;
}
