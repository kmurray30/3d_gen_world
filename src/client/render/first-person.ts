import * as THREE from 'three';
import type { Entity, Vec3 } from '../../shared/types';
import type { Figure } from '../../shared/figure/types';
import { figureFor, registerFigure } from '../../shared/figure/items';
import type { CameraPose } from '../app/camera';
import { FigureView } from './figure/view';
import { ARM_SWAY, armStance, armsFigure, hasArms, stanceHold, type ArmStance } from '../../shared/figure/arm-stance';
import { ArmsViewmodel, type Side } from '../../shared/engine/viewmodel';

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
 * First person: the player's own arms, and whatever their hands hold, as a viewmodel (engine/viewmodel.ts, the one
 * model for every moment, with a body or without): the avatar's arms as a figure of their own (arm-stance.ts) at a
 * fixed size and place in the camera's space, each hand at the spot the viewmodel works out (an empty hand at rest
 * down out of sight, a hand that holds something low at its side, a hand that does something up in the view),
 * moving there smoothly by IK. They ride the camera in a little scene of their own drawn over the world after its
 * depth is cleared, as any game's viewmodel is: they never reach further than an arm's length ahead of the eye, so
 * nothing in the world is in front of them, and a hand never goes into a wall. `rig` turns and places the figure
 * for the stance; `bob` sways it as the player walks and lags it a little as they turn (by ARM_SWAY); `holder`
 * follows the camera exactly.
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
  private stance: ArmStance | null = null;
  /** Where the hands are and are going (engine/viewmodel.ts). */
  private readonly vm = new ArmsViewmodel();
  private clock = 0;
  private phase = 0;
  private walk = 0;
  private sway = 0;
  private lastYaw: number | null = null;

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
   * sprites looks use folded paper), swaying with the walk while `moving`. `acting`: what the player's body's hands
   * do (`actingHands`); `held`: what the hands hold, and whether in both.
   */
  update(avatar: Entity | null, look: string, show: boolean, moving: boolean, cam: CameraPose, dt: number, acting: Partial<Record<Side, Vec3>> = {}, held: { item: Entity; both: boolean; tip?: number } | null = null): void {
    // the screen's shape is watched while the arms are hidden too, so they come back in the stance for it
    const shape = `${this.camera.aspect}|${this.camera.fov}`;
    this.steady = shape === this.shape ? this.steady + dt : 0;
    this.shape = shape;
    const person = show && avatar ? figureFor(avatar.word) : null;
    if (!avatar || !person || !hasArms(person)) {
      this.holder.visible = false;
      this.lastYaw = null;
      this.vm.reset();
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
    // the stance for the screen's exact shape and field of view: at once when there is none, else once a new shape
    // has held for SETTLE (see there)
    if (shape !== this.stanceFor && (!this.stanceFor || this.steady >= SETTLE)) {
      this.stanceFor = shape;
      const stance = armStance(person, { aspect: this.camera.aspect, fov: this.camera.fov, near: this.camera.near });
      this.stance = stance;
      this.rig.scale.setScalar(stance.scale);
      this.stanceScale = stance.scale;
      this.rig.rotation.set(0, Math.PI, 0);
      this.rig.position.set(...stance.at);
    }
    // each hand where the viewmodel has it now, at the rig's origin (with no state of their own, so their movers
    // start as the stance was checked with): the sway is ours
    // (and without the avatar's meters: a melt or shrink would squash them toward a base at the rig's origin)
    const view = { aspect: this.camera.aspect, fov: this.camera.fov, near: this.camera.near };
    const now = this.vm.step(this.stance!, view, acting, { R: !!held, L: !!held?.both }, dt);
    const e: Entity = { ...avatar, id: 'player-arms', word: fig.key, pose: now.pose, state: {}, sim: undefined, yaw: 0, flip: false, scale: 1, hidden: false, alpha: 1 };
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

  /** Something is done to the player themselves: both hands jolt up into the view and shake for `s` seconds. */
  jolt(s: number): void {
    this.vm.jolt(s);
  }

  /**
   * Draw what the hands hold (or nothing): in the right hand, by its handle and pointing the way it is held (a blade
   * up out of the fist, a cup upright), else resting against the hand as it stands; a thing carried in both arms
   * between the hands. Tipped with the hand when it turns of its own (`tip`: a pour). It rides the rig, so it is the arms' size and sways with them; its own size is its size in
   * the world (the rig is scaled to the eye height, so it is scaled back).
   */
  private hold(h: { item: Entity; both: boolean; tip?: number; arms: Entity; fig: Figure } | null, style: string, dt: number): void {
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
    const { at, turn, facing } = stanceHold(h.arms, h.fig, item, fig, h.both, this.stanceScale, h.tip ?? 0);
    this.item.held = turn ? { R: turn.R, pivot: turn.pivot } : null;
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
    if (!this.holder.visible) return false;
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
    this.ride();
    this.scene.fog = fog;
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    // over everything: they are never more than an arm's length ahead of the eye (engine/viewmodel.ts ACT_BOX)
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.autoClear = auto;
  }

  /** Bring the arms to where the camera is now. */
  private ride(): void {
    this.holder.position.copy(this.camera.position);
    this.holder.quaternion.copy(this.camera.quaternion);
  }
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
