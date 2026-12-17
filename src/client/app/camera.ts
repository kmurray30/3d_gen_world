/**
 * Where the eye is. First person sits in the player's head; third person orbits behind the avatar at one of a few
 * preset angles (behind, high, bird, top). The view button toggles the two; the free camera (tests and screenshots
 * only) detaches and flies on its own while the avatar waits.
 */
import type { PlayerState, Vec3 } from '../../shared/types';
import { PLAYER_EYE_HEIGHT, WORLD_RADIUS } from '../../shared/types';
import { DEG, clamp, lerp } from '../../shared/engine/math';

export type ViewMode = 'first' | 'third' | 'free';
/** What the view button (V) toggles between: the free camera is for tests and screenshots (`teleport`). */
export const VIEW_MODES: ViewMode[] = ['first', 'third'];

export interface AnglePreset {
  name: string;
  /** Degrees the camera looks down. */
  down: number;
  dist: number;
}

/** Camera angles for third person, cycled by the angle button; "top" is the 2.5D overhead view. */
export const ANGLES: AnglePreset[] = [
  { name: 'behind', down: 12, dist: 4.6 },
  { name: 'high', down: 35, dist: 7.5 },
  { name: 'bird', down: 58, dist: 11 },
  { name: 'top', down: 84, dist: 15 },
];

export interface CameraPose {
  pos: Vec3;
  yaw: number;
  pitch: number;
}

export interface FlyInput {
  /** [strafe, forward] in -1..1 */
  move: [number, number];
  up: number;
  fast: boolean;
}

const FLY_SPEED = 7;
const FLY_FAST = 18;
const MIN_Y = 0.35;
const PITCH_LIMIT_FIRST = 70 * DEG;
const ORBIT_SMOOTH = 10;
/** Seconds a glide takes (eased in and out, never past where it goes). */
const GLIDE_S = 0.45;
/** Glides longer than this (metres) jump instead. */
const GLIDE_MAX = 30;

export class CameraRig {
  mode: ViewMode = 'first';
  angle = 1;
  /** Ground height under a point, so the camera never dips into a hill. */
  ground: (x: number, z: number) => number = () => 0;
  /** How far from the centre the world goes (the free camera may fly 20 m past it). */
  radius: () => number = () => WORLD_RADIUS;
  /** Pitch the third-person camera is easing toward after an angle change (null = the player steers it). */
  private pitchGoal: number | null = null;
  readonly pose: CameraPose = { pos: [0, PLAYER_EYE_HEIGHT, 0], yaw: 0, pitch: 0 };
  /** The free camera's own state, kept between visits. */
  private readonly free: CameraPose = { pos: [0, 3, 6], yaw: 0, pitch: -0.3 };
  private dist = ANGLES[1].dist;
  /** How far the eye (first person) or what it orbits (third) still is from where it should be, easing away: the
   *  player put on a seat or a ride, or off it, glides there instead of jumping (`glide`). */
  private settle: Vec3 = [0, 0, 0];
  /** Seconds into the glide that eases `settle` away. */
  private glideT = GLIDE_S;
  /** Where the eye or what it orbits was last drawn, and whether the next update glides from there. */
  private shown: Vec3 | null = null;
  private gliding = false;
  /** First person: where the eye is instead of the player's head (seated: app/body-eye.ts), or null. */
  eye: Vec3 | null = null;
  /** First person: a pitch the view tilts back to by itself, until the player looks up or down. */
  pitchBack: number | null = null;
  private down = ANGLES[1].down * DEG;

  /** Pitch limits the player controller should apply in the current mode (radians). */
  get pitchLimits(): [number, number] {
    return this.mode === 'third' ? [-88 * DEG, 25 * DEG] : [-PITCH_LIMIT_FIRST, PITCH_LIMIT_FIRST];
  }

  /** Whether player input should walk the avatar (false while flying). */
  get drivesPlayer(): boolean {
    return this.mode !== 'free';
  }

  get showsAvatar(): boolean {
    return this.mode !== 'first';
  }

  setMode(mode: ViewMode, player: PlayerState): void {
    if (mode === this.mode) return;
    if (mode === 'free') {
      // start the free camera where the eye currently is, so the switch does not jump
      this.free.pos = [...this.pose.pos];
      this.free.yaw = this.pose.yaw;
      this.free.pitch = this.pose.pitch;
    }
    if (mode === 'third' && this.mode === 'first') {
      // swing out from the head and ease down to the preset angle
      this.pitchGoal = -this.down;
      this.dist = 0.5;
    }
    if (mode === 'first') player.pitch = clamp(player.pitch, -PITCH_LIMIT_FIRST, PITCH_LIMIT_FIRST);
    this.pitchBack = null;
    this.mode = mode;
  }

  /** The player was just put somewhere (onto a seat, off it): the next update glides the view there from where it
   *  was drawn (in about GLIDE_S, easing in, never past it). */
  glide(): void {
    this.gliding = true;
  }

  /** Ease what the view follows (`to`) on from where it was drawn when a glide was asked for; returns where it is
   *  drawn now. */
  private follow(to: Vec3, dt: number): Vec3 {
    if (this.gliding && this.shown) {
      const d: Vec3 = [this.shown[0] - to[0], this.shown[1] - to[1], this.shown[2] - to[2]];
      // a teleport far off (a new world, an undo across the map) goes at once
      this.settle = Math.hypot(...d) < GLIDE_MAX ? d : [0, 0, 0];
      this.glideT = 0;
    }
    this.gliding = false;
    this.glideT = Math.min(GLIDE_S, this.glideT + dt);
    const k = this.glideT / GLIDE_S;
    const left = 1 - k * k * (3 - 2 * k);
    this.shown = [to[0] + this.settle[0] * left, to[1] + this.settle[1] * left, to[2] + this.settle[2] * left];
    return this.shown;
  }

  /** Put the free camera somewhere (tests and screenshots): switches to free mode. */
  teleport(pos: Vec3, yaw: number, pitch: number, player: PlayerState): void {
    this.setMode('free', player);
    this.free.pos = [...pos];
    this.free.yaw = yaw;
    this.free.pitch = pitch;
  }

  cycleMode(player: PlayerState): ViewMode {
    const next = this.mode === 'first' ? 'third' : 'first';
    this.setMode(next, player);
    return next;
  }

  setAngle(index: number, player: PlayerState): AnglePreset {
    this.angle = ((index % ANGLES.length) + ANGLES.length) % ANGLES.length;
    const a = ANGLES[this.angle];
    this.down = a.down * DEG;
    if (this.mode === 'third') this.pitchGoal = -this.down;
    void player;
    return a;
  }

  cycleAngle(player: PlayerState): AnglePreset {
    if (this.mode === 'first') this.setMode('third', player);
    return this.setAngle(this.angle + 1, player);
  }

  /**
   * Advance the camera. `look` is this frame's mouse/touch delta: the free camera steers with it; in third person
   * the player already turned with it, and any vertical look cancels an angle change still easing in.
   */
  update(dt: number, player: PlayerState, look: [number, number], lookSens: number, fly: FlyInput): CameraPose {
    const p = this.pose;
    if (this.mode === 'first') {
      this.pitchGoal = null;
      if (this.pitchBack !== null) {
        if (look[1] !== 0) this.pitchBack = null;
        else {
          player.pitch += (this.pitchBack - player.pitch) * Math.min(1, dt * 3);
          if (Math.abs(this.pitchBack - player.pitch) < 0.002) this.pitchBack = null;
        }
      }
      p.pos = this.follow(this.eye ?? [player.pos[0], player.pos[1] + PLAYER_EYE_HEIGHT, player.pos[2]], dt);
      p.yaw = player.yaw;
      p.pitch = player.pitch;
      return p;
    }
    if (this.mode === 'third') {
      if (this.pitchGoal !== null) {
        if (look[1] !== 0) this.pitchGoal = null;
        else {
          player.pitch += (this.pitchGoal - player.pitch) * Math.min(1, dt * 6);
          if (Math.abs(this.pitchGoal - player.pitch) < 0.002) {
            player.pitch = this.pitchGoal;
            this.pitchGoal = null;
          }
        }
      }
      const target = this.follow([player.pos[0], player.pos[1] + 1.25, player.pos[2]], dt);
      const want = ANGLES[this.angle].dist;
      this.dist = lerp(this.dist, want, Math.min(1, dt * ORBIT_SMOOTH));
      const yaw = player.yaw;
      const pitch = player.pitch;
      const fx = -Math.sin(yaw) * Math.cos(pitch);
      const fy = Math.sin(pitch);
      const fz = -Math.cos(yaw) * Math.cos(pitch);
      const cx = target[0] - fx * this.dist;
      const cz = target[2] - fz * this.dist;
      p.pos = [cx, Math.max(this.ground(cx, cz) + MIN_Y, target[1] - fy * this.dist), cz];
      p.yaw = yaw;
      p.pitch = pitch;
      return p;
    }
    // free flight
    this.shown = null;
    const f = this.free;
    f.yaw -= look[0] * lookSens;
    f.pitch = clamp(f.pitch - look[1] * lookSens, -89 * DEG, 89 * DEG);
    const speed = fly.fast ? FLY_FAST : FLY_SPEED;
    let [ax, ay] = fly.move;
    const len = Math.hypot(ax, ay);
    if (len > 1) {
      ax /= len;
      ay /= len;
    }
    const fx = -Math.sin(f.yaw) * Math.cos(f.pitch);
    const fy = Math.sin(f.pitch);
    const fz = -Math.cos(f.yaw) * Math.cos(f.pitch);
    const rx = Math.cos(f.yaw);
    const rz = -Math.sin(f.yaw);
    f.pos[0] += (rx * ax + fx * ay) * speed * dt;
    f.pos[1] += (fy * ay + fly.up) * speed * dt;
    f.pos[2] += (rz * ax + fz * ay) * speed * dt;
    f.pos[1] = clamp(f.pos[1], this.ground(f.pos[0], f.pos[2]) + MIN_Y, 90);
    const r = Math.hypot(f.pos[0], f.pos[2]);
    const lim = this.radius() + 20;
    if (r > lim) {
      f.pos[0] *= lim / r;
      f.pos[2] *= lim / r;
    }
    p.pos = [...f.pos];
    p.yaw = f.yaw;
    p.pitch = f.pitch;
    return p;
  }
}

export type LookSetting = 'sprites' | 'paper' | 'origami' | 'toon' | 'cel';
export const LOOKS: LookSetting[] = ['sprites', 'paper', 'origami', 'toon', 'cel'];

export interface ViewSettings {
  mode: ViewMode;
  angle: number;
  fade: boolean;
  /** How code-drawn things show: original sprites, paper cutouts, folded origami, 3D or sculpted cel models. */
  look: LookSetting;
}

const KEY = 'pw.view';

export function loadViewSettings(): ViewSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const v = JSON.parse(raw) as Partial<ViewSettings>;
      return { mode: v.mode === 'free' ? 'third' : VIEW_MODES.includes(v.mode as ViewMode) ? (v.mode as ViewMode) : 'first', angle: clamp(Number(v.angle ?? 1), 0, ANGLES.length - 1) | 0, fade: v.fade !== false, look: LOOKS.includes(v.look as LookSetting) ? (v.look as LookSetting) : 'sprites' };
    }
  } catch {
    /* ignore */
  }
  // every word has a sculpted model (with a part that moves and an act), so new visitors see those first
  return { mode: 'first', angle: 1, fade: true, look: 'cel' };
}

export function saveViewSettings(v: ViewSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    /* ignore */
  }
}
