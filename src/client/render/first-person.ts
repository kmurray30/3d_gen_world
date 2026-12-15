import * as THREE from 'three';
import type { Entity } from '../../shared/types';
import { figureFor, registerFigure } from '../../shared/figure/items';
import type { CameraPose } from '../app/camera';
import { FigureView } from './figure/view';
import { ARM_SWAY, armStance, armsFigure, hasArms } from './figure/arm-stance';

/** Their outlines a fifth as thick as the figure's own: about 3 pixels a hand's breadth from the eye. */
const INK = 0.2;

/**
 * First person: the player's own arms, and whatever their hands hold, at the bottom of the view like any game's.
 * The avatar's arms as a figure of their own (arm-stance.ts), in the ready stance and playing no animation, ride
 * the camera in a little scene of their own that is drawn over the world after the world's depth is cleared, so a
 * hand never goes into a wall. `rig` turns and places the figure for the stance; `bob` sways it as the player walks
 * and lags it a little as they turn (by ARM_SWAY); `holder` follows the camera exactly.
 */
export class FirstPersonArms {
  private readonly scene = new THREE.Scene();
  private readonly holder = new THREE.Group();
  private readonly bob = new THREE.Group();
  private readonly rig = new THREE.Group();
  private view: FigureView | null = null;
  /** The screen shape and field of view the stance was worked out for ('' none yet). */
  private stanceFor = '';
  private stancePose: Entity['pose'] = {};
  private clock = 0;
  private phase = 0;
  private walk = 0;
  private sway = 0;
  private lastYaw: number | null = null;

  /** `lights`: copies of the world's lights on the 3D figures, so the arms are lit like the rest of the avatar. */
  constructor(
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
  update(avatar: Entity | null, look: string, show: boolean, moving: boolean, cam: CameraPose, camera: THREE.PerspectiveCamera, dt: number): void {
    const person = show && avatar ? figureFor(avatar.word) : null;
    if (!avatar || !person || !hasArms(person)) {
      this.holder.visible = false;
      this.lastYaw = null;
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
      this.view = new FigureView('player-arms', fig, style, this.shadowTex, 0, 1, INK);
      this.view.noShadow = true;
      this.view.still = true;
      this.rig.add(this.view.root);
      this.stanceFor = '';
    }
    // the stance for this screen's shape (in twentieths, so a window being dragged wider does not rework it every
    // frame) and field of view
    const shape = `${Math.round(camera.aspect * 20)}|${camera.fov}`;
    if (shape !== this.stanceFor) {
      this.stanceFor = shape;
      const stance = armStance(person, { aspect: camera.aspect, fov: camera.fov, near: camera.near });
      this.stancePose = stance.pose;
      this.rig.scale.setScalar(stance.scale);
      this.rig.rotation.set(0, Math.PI, 0);
      this.rig.position.set(...stance.at);
    }
    // the arms stand exactly in the stance at the rig's origin (with no state of their own, so their movers start
    // as the stance was checked with): the sway is ours
    const e: Entity = { ...avatar, id: 'player-arms', word: fig.key, pose: this.stancePose, state: {}, yaw: 0, flip: false, scale: 1, hidden: false, alpha: 1 };
    this.view.camDistance = 0;
    this.view.priority = 0;
    this.view.update(e, [0, 0, 0], cam.yaw, cam.pitch, false, 1, dt, null);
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

  /** Draw the arms over what is already drawn, riding the camera exactly (its shake included). */
  render(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, fog: THREE.Scene['fog']): void {
    if (!this.holder.visible) return;
    this.holder.position.copy(camera.position);
    this.holder.quaternion.copy(camera.quaternion);
    this.scene.fog = fog;
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.scene, camera);
    renderer.autoClear = auto;
  }
}
