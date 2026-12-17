/**
 * One figure in the world: a paper or 3D rendering of a code-drawn figure, its shadow, and the animator that picks
 * idle / walk / run from how fast the entity moves and plays reactions when it is poked or talks.
 *
 * Orientation follows the cutout rules: a paper figure stands in its entity's yaw plane and mirrors with `flip`.
 * A 3D figure faces where it walks; standing still it adopts the entity's yaw whenever a command or idle turn
 * changes it (front-view figures face the paper normal, profile figures the way their cutout would look).
 */
import * as THREE from 'three';
import type { Entity, Vec3 } from '../../../shared/types';
import type { Figure } from '../../../shared/figure/types';
import { Animator, type Expr, type Pose } from '../../../shared/figure/anim';
import { faceViewer, flipFor, lerpAngle, visibleYaw, yawAlong } from '../../../shared/engine/facing';
import { hash32, makeRng } from '../../../shared/engine/math';
import { PaperFigure } from './paper';
import type { GroundView } from '../sprites';
import { ToonFigure } from './toon';
import { CelFigure, sculptFor, unwantSculpt } from './cel';
import { celShadowTexture } from '../textures';
import { applyEngineTerms, restFacing } from '../../../shared/figure/pose';
import { crownHeight } from '../../../shared/engine/sizing';
import { rotPlacement } from '../../../shared/props/units';
import type { Transient } from '../../../shared/engine/world';
import { addWheelTurns } from '../../../shared/engine/wheels';
import { StateLook } from '../looks';
import { partKinds } from '../../../shared/figure/kinds';

export type FigureStyle = 'paper' | 'origami' | 'toon' | 'cel';
const DEG = Math.PI / 180;
const SHADOW = new THREE.CircleGeometry(0.5, 28).rotateX(-Math.PI / 2);
const UP = new THREE.Vector3(0, 1, 0);
const TURN = new THREE.Euler();
const QTURN = new THREE.Quaternion();
const HELD_M = new THREE.Matrix4();
/** No clip at all: the rest pose. */
const STILL: Pose = { j: {}, root: [0, 0, 0], rootRot: [0, 0, 0] };

/** Screen pixels a thing one metre across covers one metre away (the viewport's height over the view's angle);
 *  the scene keeps it up to date. Detail goes by how big a thing looks, not how far it is. */
let pxPerMetre = 450;
export function setLodScale(px: number): void {
  if (px > 0 && Number.isFinite(px)) pxPerMetre = px;
}

/** Where views read the engine's state for an entity's move (its locomotion clip and wheel turns); the app points
 *  it at its engine. */
let transientOf: (id: string) => Transient | undefined = () => undefined;
export function setTransientSource(fn: (id: string) => Transient | undefined): void {
  transientOf = fn;
}

/** How high above the ground a figure is drawn airborne (hovering, flying): a quarter of its height h. */
export function airborneFrom(fig: Figure, scale: number): number {
  return 0.25 * crownHeight(fig) * scale;
}

/** How high a figure's middle stands, the pivot of its tilts: half its height upright, and lower as it tips so
 *  a thing on the ground that falls over (a man knocked out, a felled tree) lies on the ground rather than across
 *  the air at half its height. A thing in a hand or a socket turns about its middle as before (a poured kettle). */
export function restLift(e: Entity, h: number, halfW: number): number {
  if (e.parent || !e.tilt) return h / 2;
  const t = (e.tilt * Math.PI) / 180;
  return Math.min(h / 2, (h / 2) * Math.abs(Math.cos(t)) + halfW * Math.abs(Math.sin(t)));
}

/** A figure's size for its level of detail: its height or its footprint, whichever is bigger, as drawn. */
export function figureSize(fig: Figure, scale = 1): number {
  return Math.max(fig.heightM, 2 * Math.max(fig.halfW, fig.halfD)) * scale;
}

/** Beyond this distance a cel model shows its coarse version: once it is under about 36 pixels across (a person
 *  some 20 m away, a car 55 m, a cup at arm's length), never nearer than 6 m. Past 60 m, where things far off pile
 *  up by the hundred, it goes coarse a little sooner, under about 64 pixels; what looks bigger than that (an airship
 *  or a balloon over the town, a clock tower) stays smooth however far off it is. */
export function coarseFrom(sizeM: number): number {
  const px = sizeM * pxPerMetre;
  return Math.max(6, Math.min(px / 36, Math.max(60, px / 64)));
}

/** Beyond this distance the outline, the face and the tiny details go (under about 45 pixels across: a person
 *  some 16 m away), never nearer than 8 m. */
export function inkFrom(sizeM: number): number {
  return Math.max(8, (sizeM * pxPerMetre) / 45);
}

export class FigureView {
  readonly root = new THREE.Group();
  /** Paper: yaw + lean; 3D: facing. */
  private readonly pivot = new THREE.Group();
  private readonly inner = new THREE.Group();
  private readonly shadow: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  readonly animator: Animator;
  private readonly paper: PaperFigure | null = null;
  /** The second, crossed cutout of a round thing. */
  private readonly paper2: PaperFigure | null = null;
  /** The solid styles (origami, 3D, cel). A cel figure starts as the 3D one until its sculpted model is ready. */
  private toon: ToonFigure | CelFigure | null = null;
  private celPending = false;
  /** Set by the scene each frame: nearer figures get their sculpted models first. */
  camDistance = 0;
  /** Set by the scene each frame: how wanted its next model is (its distance, more when it is off screen). */
  priority = 0;
  /** Set by the scene each frame: where the entity itself is, without the transient shakes and nudges of the
   *  rendered position. Walking is read from this, or a wobble would look like steps and turn the figure. */
  basePos: Vec3 | null = null;
  /** The yaw to draw it at (its own, turned between the last two logic steps); its entity's when unset. */
  drawYaw: number | undefined = undefined;
  /** Set by the scene for a thing sitting in another's socket: it turns with its owner (degrees), else null. */
  heldFacing: number | null = null;
  /** Face `heldFacing` at once rather than turning to it (a thing whirled round in a hand). */
  snapFacing = false;
  /**
   * Set by the scene for a thing held by its handle (figure/hold.ts): its turn from figure space to world axes
   * (row-major 3x3) and the figure-space point (its grip) that goes on the position it is drawn at. It overrides
   * the facing, the tilt and the lift; null for everything else.
   */
  held: { R: number[]; pivot: Vec3 } | null = null;
  /** In a seat socket: it does not walk (the engine poses it sitting, figure/seated.ts). */
  seated = false;
  /** The engine is walking it: 'face' turns the model to where it goes, 'keep' holds its facing (a step aside). */
  walk: 'face' | 'keep' | undefined = undefined;
  /** Set by the scene each frame for a thing the engine simulates as a solid model but the paper look draws: where
   *  the camera is, so its cutout can turn to read from there (null: stand in the entity's own plane). */
  camPos: Vec3 | null = null;
  /** The paper look: the plane a solid-simulated thing's cutout stands in, and the yaw it was worked out for. */
  private plane: { yaw: number; flip: boolean; from: number | undefined; fromFlip: boolean } | null = null;
  private wasTurned = false;

  /** The way the 3D model faces now, in degrees (null for paper, which stands in its plane). */
  get shownFacing(): number | null {
    return this.paper ? null : this.facing;
  }
  /** Seconds since the view was made (spinning parts turn by it). */
  private clock = 0;
  private last: Vec3 | null = null;
  private speed = 0;
  private dir: [number, number] | null = null;
  /** 3D facing in degrees (spec +z turned by this). */
  private facing: number | null = null;
  private wantFacing = 0;
  private seenYaw: number | undefined;
  private seenFlip: boolean | undefined;
  private alpha = 1;
  private orbitT = 0;
  private bank = 0;
  /** 3D: adopt the entity's yaw whenever it changes (off for the player's own character, which faces where it
   *  last walked). */
  followYaw = true;
  /** No ground shadow (the first-person arms, which ride the camera). */
  noShadow = false;
  /** Plays no animation (the first-person arms): it stands exactly in its part poses, so what is drawn is what
   *  their stance was checked in. */
  still = false;
  /** The oval shadow sits in this holder, which tilts with the ground's slope. */
  private readonly shadowTilt = new THREE.Group();
  /** Toast, char, wet, frost and melt, as uniforms on every material it draws with (design §2.5). */
  readonly looks = new StateLook();

  constructor(
    readonly id: string,
    readonly fig: Figure,
    readonly style: FigureStyle,
    shadowTex: THREE.Texture,
    /** Where it first appears from the camera, and its drawn scale: a far one starts with its coarse model. */
    distance = 0,
    scale = 1,
    /** Its outlines' thickness, times this (the first-person arms, a hand's breadth from the eye, draw them thin). */
    readonly inkScale = 1,
    /** Near, a cel figure also asks for its quicker coarse model, to show until the full one comes. Off for one never
     *  seen far off (the first-person arms): it keeps its stand-in until then, and no coarse model is made for it. */
    coarseFallback = true,
  ) {
    // its idle loop and blinks start where its id says: the same on every screen
    this.animator = new Animator(fig, makeRng(hash32(id, 'animator')));
    if (style === 'paper') {
      this.paper = new PaperFigure(fig, id);
      this.inner.add(this.paper.group);
      if (fig.paperCross) {
        this.paper2 = new PaperFigure(fig, id);
        this.paper2.group.rotation.y = Math.PI / 2;
        this.inner.add(this.paper2.group);
      }
    } else {
      let coarse = style === 'cel' && distance > coarseFrom(figureSize(fig, scale));
      let s = style === 'cel' ? sculptFor(fig.key, distance, coarse, true) : null;
      // near but only the coarse level ready yet: show that until the full one comes
      if (style === 'cel' && !s && !coarse && coarseFallback) {
        s = sculptFor(fig.key, distance, true, true);
        if (s) coarse = true;
      }
      this.toon = s ? new CelFigure(fig, id, s, coarse, inkScale) : new ToonFigure(fig, id, style === 'origami' ? 'origami' : 'toon', inkScale);
      this.celPending = style === 'cel' && !s;
      this.inner.add(this.toon.group);
    }
    this.pivot.add(this.inner);
    for (const look of [this.paper, this.paper2]) if (look) this.looks.add(look.materials());
    if (this.toon) this.looks.add(this.toon.materials);
    // the cel look's shadow is a flat, hard-edged pool, the others' a soft blur
    this.shadow = new THREE.Mesh(SHADOW, new THREE.MeshBasicMaterial({ map: style === 'cel' ? celShadowTexture() : shadowTex, transparent: true, depthWrite: false, opacity: 0.9, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    this.shadow.renderOrder = -1;
    this.shadowTilt.add(this.shadow);
    this.root.add(this.pivot, this.shadowTilt);
  }

  get pickables(): THREE.Object3D[] {
    return this.paper ? [...this.paper.pickables, ...(this.paper2?.pickables ?? [])] : this.toon!.pickables;
  }

  react(name?: string, expr?: Expr): string {
    return this.animator.play(name, expr);
  }

  talk(seconds: number): void {
    this.animator.talk(seconds);
  }

  /**
   * The paper look draws a thing the engine simulates as a solid model (its yaw is the way it faces) as a cutout
   * that reads from the camera: walking, its plane holds the way it goes, turned just enough to be seen and
   * mirrored to face ahead; otherwise it stands across the way it faces, turned just enough to be seen, and keeps
   * that plane until the engine turns it (so you can walk round a cutout and see its edge).
   */
  private flatPlane(e: Entity, pos: Vec3, cam: Vec3, dt: number): [number, boolean] {
    if (this.walk === 'face' && this.speed > 0.15 && this.dir) {
      const l = Math.hypot(this.dir[0], this.dir[1]);
      const dx = this.dir[0] / l, dz = this.dir[1] / l;
      const want = faceViewer(visibleYaw(yawAlong(dx, dz), pos, cam, 0.6), pos, cam);
      const yaw = this.plane ? lerpAngle(this.plane.yaw, want, Math.min(1, dt * 8)) : want;
      this.plane = { yaw, flip: flipFor(yaw, dx, dz), from: e.yaw, fromFlip: e.flip };
    } else if (!this.plane || this.plane.from !== e.yaw || this.plane.fromFlip !== e.flip) {
      const f = restFacing(e, this.fig);
      const yaw = faceViewer(visibleYaw(this.fig.view === 'side' ? f + 90 : f, pos, cam, 0.6), pos, cam);
      this.plane = { yaw, flip: this.fig.view === 'side' ? flipFor(yaw, Math.sin(f * DEG), Math.cos(f * DEG)) : e.flip, from: e.yaw, fromFlip: e.flip };
    }
    return [this.plane.yaw, this.plane.flip];
  }

  /** Display scale: the entity's size multiplier (the figure is drawn at its own height). */
  private scaleOf(e: Entity): number {
    return e.scale;
  }

  /** A turn to fit an opening (Entity.rot, design §2.7): where it pivots and how high that is, or null. */
  private turn(e: Entity): { centre: Vec3; lift: number } | null {
    return e.rot ? rotPlacement(this.fig, e.rot) : null;
  }

  /** Turn `inner` by a held thing's turn (figure space to world axes, row-major). */
  private heldTurn(R: number[]): void {
    HELD_M.set(R[0], R[1], R[2], 0, R[3], R[4], R[5], 0, R[6], R[7], R[8], 0, 0, 0, 0, 1);
    this.inner.quaternion.setFromRotationMatrix(HELD_M);
  }

  /** Apply Entity.rot inside the tilt already on `inner` (yaw is the pivot's). */
  private turnInner(rot: Vec3 | undefined): void {
    if (!rot) return;
    TURN.set(rot[0] * DEG, rot[1] * DEG, rot[2] * DEG, 'XYZ');
    this.inner.quaternion.multiply(QTURN.setFromEuler(TURN));
  }

  update(e: Entity, pos: Vec3, camYaw: number, camPitch: number, flip: boolean, sq: number, dt: number, lookAt: [number, number] | null, ground?: GroundView): void {
    void camYaw;
    void camPitch;
    // a figure set to orbit (state.orbit = radius) flies circles around its spot: a display piece, drawn here
    // only, so it costs the engine nothing
    const orbit = typeof e.state.orbit === 'number' && e.state.orbit > 0 ? e.state.orbit : 0;
    let flyDir: [number, number] | null = null;
    if (orbit) {
      this.orbitT += dt;
      const speed = typeof e.state.orbitSpeed === 'number' ? e.state.orbitSpeed : 4;
      const a = (typeof e.state.orbitPhase === 'number' ? e.state.orbitPhase : 0) + (this.orbitT * speed) / orbit;
      pos = [pos[0] + Math.cos(a) * orbit, pos[1] + Math.sin(this.orbitT * 0.8) * 0.6, pos[2] - Math.sin(a) * orbit];
      flyDir = [-Math.sin(a), -Math.cos(a)];
    }
    this.root.position.set(pos[0], pos[1], pos[2]);
    this.root.visible = !e.hidden;
    // ground speed from how far the entity moved since last frame (smoothed so a stop does not flicker)
    const at: Vec3 = orbit ? pos : (this.basePos ?? pos);
    if (this.last && dt > 0) {
      const dx = at[0] - this.last[0];
      const dz = at[2] - this.last[2];
      const v = Math.hypot(dx, dz) / dt;
      this.speed += (Math.min(v, 12) - this.speed) * Math.min(1, dt * 10);
      if (Math.hypot(dx, dz) > 1e-4) this.dir = [dx, dz];
    }
    this.last = [...at];
    // off the ground (a dragon in the sky) flying figures hover and fly instead of standing and walking: above a
    // quarter of their height, so a fairy 5.5 cm up hovers as a dragon 0.65 m up does (§8.1)
    const groundY = ground ? ground.height(pos[0], pos[2]) : 0;
    this.animator.setAirborne(pos[1] - groundY > airborneFrom(this.fig, this.scaleOf(e)));
    // only a walk the engine is doing animates the legs and turns the model: a shove, a teleport or a ride in
    // something else does not
    const walking = !!this.walk || !!orbit;
    // a move the engine makes drives the walk cycle by the distance it went (no feet sliding); anything else
    // (the player's own walking, a display orbit) picks one from its speed
    const tr = transientOf(this.id);
    if (!this.animator.follow(this.seated || !walking ? undefined : tr?.clip)) this.animator.setSpeed(this.seated || !walking ? 0 : this.speed, this.scaleOf(e));
    this.animator.update(dt);
    this.clock += dt;
    // the engine's terms on top of the clip (design §7.3): the seated pose, the entity's own part poses (a door
    // left open, a spinning propeller, a piece taken off) and a pose a reach holds
    this.animator.held = e.pose ? Object.keys(e.pose) : null;
    // the dead, and a piece taken off something, lie still: no idle loop, no breathing, no blinking (death.ts)
    const piece = typeof e.state.piece_of === 'string';
    const lifeless = e.state.dead === true || piece;
    const clip = this.still || lifeless ? STILL : this.animator.pose();
    const pose = { ...clip, j: { ...clip.j }, t: clip.t ? { ...clip.t } : undefined, sc: clip.sc ? { ...clip.sc } : undefined };
    applyEngineTerms(pose, e, this.fig, this.clock);
    addWheelTurns(this.fig, tr?.wheels, pose.j);
    // zapped (a fork in a live toaster, sim/appliances.ts): the hair stands on end and fizzes
    if (e.state.frazzled === true) {
      const sc = (pose.sc ??= {});
      for (const name of hairParts(this.fig)) sc[name] = (sc[name] ?? 1) * (1.45 + 0.12 * Math.sin(this.clock * 47 + name.length));
    }
    // switchable lights, in every look
    for (const look of [this.toon, this.paper, this.paper2]) if (look) for (const name of look.lightParts) {
      const st = e.state[`op_${name}`];
      look.setLit(name, typeof st === 'boolean' ? st : !!this.fig.parts.find((p) => p.name === name)?.mover?.on);
    }
    // a head taken off keeps the look it had then; a dead body's eyes are shut
    const expr: Expr = lifeless ? (piece ? 'surprised' : 'sleepy') : this.animator.expression();
    const s = this.scaleOf(e);
    this.looks.update(e, pos, this.fig.heightM * s, dt);
    const alpha = e.alpha ?? 1;
    if (alpha !== this.alpha) {
      this.alpha = alpha;
      this.paper?.setOpacity(alpha);
      this.paper2?.setOpacity(alpha);
      this.toon?.setOpacity(alpha);
    }
    let yawDeg = this.drawYaw ?? e.yaw ?? 0;
    if (flyDir) {
      // on paper the cutout stands along its flight path, mirrored to face the way it flies
      yawDeg = yawAlong(flyDir[0], flyDir[1]);
      flip = flipFor(yawDeg, flyDir[0], flyDir[1]);
    } else if (this.paper && this.camPos) [yawDeg, flip] = this.flatPlane(e, pos, this.camPos, dt);
    // bank into turns: lean toward the centre of the circle
    this.bank += ((orbit ? -18 : 0) - this.bank) * Math.min(1, dt * 3);
    if (this.paper) {
      this.paper.update(pose, expr);
      this.paper2?.update(pose, expr);
      // stand upright in the entity's paper plane, like every cutout; scripted tilts rotate about the middle
      const h = this.fig.heightM * s;
      const turn = this.turn(e);
      this.pivot.rotation.set(0, yawDeg * DEG, 0, 'YXZ');
      this.pivot.position.y = turn ? turn.lift * s : restLift(e, h, this.fig.halfW * s);
      this.inner.rotation.set(0, 0, (e.tilt * Math.PI) / 180, 'YXZ');
      this.turnInner(e.rot);
      this.inner.position.set(0, 0, 0);
      if (this.held) {
        const c = this.held.pivot;
        this.pivot.rotation.set(0, 0, 0);
        this.pivot.position.y = 0;
        this.heldTurn(this.held.R);
        this.paper.group.position.set(-c[0], -c[1], -c[2]);
        this.paper2?.group.position.set(-c[2], -c[1], c[0]);
      } else if (turn) {
        const c = turn.centre;
        this.paper.group.position.set(-c[0], -c[1], -c[2]);
        // the cross cutout is turned a quarter about y: its own frame's centre
        this.paper2?.group.position.set(-c[2], -c[1], c[0]);
      } else {
        this.paper.group.position.set(0, -this.fig.heightM / 2, 0);
        this.paper2?.group.position.set(0, -this.fig.heightM / 2, 0);
      }
      this.inner.scale.set(flip ? -s : s, s * sq, s);
    } else if (this.toon) {
      if (this.style === 'cel') {
        // near: the full model; beyond a distance that grows with its size: the coarse one (with a margin, so it
        // does not flick back and forth). The other level is asked for only when it is wanted, and swapped in
        // when it arrives; until then the one showing stays
        const from = coarseFrom(figureSize(this.fig, s));
        const showing = this.toon instanceof CelFigure ? this.toon.coarse : null;
        const want = showing === null ? this.camDistance > from : showing ? this.camDistance > from * 0.85 : this.camDistance > from;
        if (showing !== want) {
          const sc = sculptFor(this.fig.key, this.priority, want, true);
          if (sc) {
            // the new level is built (and so held) before the old one lets go, which could evict it
            const next = new CelFigure(this.fig, this.id, sc, want, this.inkScale);
            this.inner.remove(this.toon.group);
            this.toon.dispose();
            this.toon = next;
            this.looks.add(next.materials);
            this.inner.add(next.group);
            if (this.alpha !== 1) this.toon.setOpacity(this.alpha);
            this.celPending = false;
          }
        }
      }
      this.toon.update(pose, expr);
      if (this.toon instanceof CelFigure) this.toon.setFar(this.camDistance > inkFrom(figureSize(this.fig, s)));
      const moving = (this.walk === 'face' || !!orbit) && this.speed > 0.15 && this.dir;
      if (this.heldFacing !== null) this.wantFacing = this.heldFacing;
      else if (moving) this.wantFacing = Math.atan2(this.dir![0], this.dir![1]) / DEG;
      else if (lookAt) this.wantFacing = Math.atan2(lookAt[0] - pos[0], lookAt[1] - pos[2]) / DEG;
      else if (this.facing === null || this.wasTurned || (this.followYaw && (yawDeg !== this.seenYaw || flip !== this.seenFlip))) {
        // back to how it stands once a look at someone or a walk is over, even if its yaw never changed
        this.wantFacing = this.fig.view === 'front' ? yawDeg : yawDeg + (flip ? 90 : -90);
      }
      this.wasTurned = this.heldFacing === null && !!(moving || lookAt);
      this.seenYaw = yawDeg;
      this.seenFlip = flip;
      this.facing = this.facing === null || this.snapFacing ? this.wantFacing : lerpAngle(this.facing, this.wantFacing, Math.min(1, dt * 7));
      this.pivot.rotation.set(0, this.facing * DEG, 0);
      this.pivot.position.y = 0;
      // tilts (pouring, falling over) rotate about the middle
      const h = this.fig.heightM * s;
      const turn = this.turn(e);
      this.inner.position.set(0, turn ? turn.lift * s : restLift(e, h, this.fig.halfW * s), 0);
      this.inner.rotation.set(0, 0, ((e.tilt + this.bank) * Math.PI) / 180);
      this.turnInner(e.rot);
      this.inner.scale.set(s, s * sq, s);
      if (this.held) {
        // held by its handle: turned as it is held, its grip on the point it is drawn at
        const c = this.held.pivot;
        this.pivot.rotation.set(0, 0, 0);
        this.inner.position.set(0, 0, 0);
        this.heldTurn(this.held.R);
        this.toon.group.position.x -= c[0];
        this.toon.group.position.y -= c[1];
        this.toon.group.position.z -= c[2];
      } else if (turn) {
        const c = turn.centre;
        this.toon.group.position.x -= c[0];
        this.toon.group.position.y -= c[1];
        this.toon.group.position.z -= c[2];
      } else this.toon.group.position.y += -this.fig.heightM / 2;
    }
    // shadow: an oval the size of the footprint on the ground under the thing, tilted with the slope, fading as
    // the thing rises
    const g = groundY;
    const rw = Math.max(0.15, this.fig.halfW * 2.2) * s;
    const rd = Math.max(0.15, this.fig.halfD * 2.2) * s;
    const lift = Math.max(0, pos[1] - g);
    const k = 1 / (1 + lift * 0.6);
    const along = this.style !== 'paper' ? (this.facing ?? 0) * DEG : yawDeg * DEG + (this.fig.view === 'side' ? Math.PI / 2 : 0);
    this.shadow.rotation.y = along;
    this.shadow.scale.set(rw * k, 1, rd * k);
    this.shadow.material.opacity = 0.9 * k * alpha;
    // the shadow goes only where nobody would miss it: under something raised (a cup on a shelf, whose shadow
    // would land on the floor under it) once it is past the outline distance, or under something a few pixels
    // across. A cat or a bin on the ground keeps its contact shadow, or it would seem to float
    const size = figureSize(this.fig, s);
    const px = (size * pxPerMetre) / Math.max(0.01, this.camDistance);
    this.shadow.visible = !this.noShadow && px >= 6 && !(lift > 0.3 && this.camDistance > inkFrom(size));
    this.shadowTilt.position.y = 0.03 - pos[1] + g;
    if (ground) {
      const [nx, ny, nz] = ground.normal(pos[0], pos[2]);
      this.shadowTilt.quaternion.setFromUnitVectors(UP, new THREE.Vector3(nx, ny, nz));
    }
  }

  dispose(): void {
    if (this.style === 'cel') unwantSculpt(this.fig.key);
    this.paper?.dispose();
    this.paper2?.dispose();
    this.toon?.dispose();
    this.shadow.material.dispose();
  }
}

/** A figure's hair parts (memoised per figure). */
const HAIR = new WeakMap<Figure, string[]>();
function hairParts(fig: Figure): string[] {
  let list = HAIR.get(fig);
  if (!list) {
    const kinds = partKinds(fig);
    list = fig.parts.filter((p) => kinds.get(p.name)?.kind === 'hair').map((p) => p.name);
    HAIR.set(fig, list);
  }
  return list;
}
