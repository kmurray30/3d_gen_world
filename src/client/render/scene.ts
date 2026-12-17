import { clipForGesture } from '../../shared/figure/anim';
import { anchorWorld, bindPoseHost, poseStateOf, restFacing, type IkHold } from '../../shared/figure/pose';
import { anchorByName, authorSocket } from '../../shared/figure/anchors';
import * as THREE from 'three';
import type { Entity, PlayerState, SpriteRef, Vec3 } from '../../shared/types';
import { anchorOffset, figureOfEntity, worldPos } from '../../shared/engine/transform';
import { carryPose } from '../../shared/engine/ik';
import { itemExtents } from '../../shared/program/rel';
import type { WorldModel } from '../../shared/engine/world';
import { SpriteView, origamiKind, type GroundView, type LifeInput } from './sprites';
import { RigStore, paintedAt, type PuppetAsset } from './rig-cut';
import { renderHeight } from '../../shared/engine/sizing';
import { applyCrayon, crayonTexture, CRAYON_METRES } from './crayon';
import { flipFor } from '../../shared/engine/facing';
import { StructureView } from './structures';
import { MaterialTiles } from './materials';
import { TextureStore, makeGroundTexture, makeShadowTexture } from './textures';
import { ParticleSystem, shapeOfEntity } from './effects';
import { BubbleLayer, NameTags } from './labels';
import { TERRAIN_CEL, TerrainView } from './terrain';
import { SkyView, haloTexture } from './sky';
import { tinted } from './tint';
import { LOOK_TIME, setLooksEnabled } from './looks';
import type { TerrainField } from '../../shared/terrain/field';
import type { CameraPose } from '../app/camera';
import { FigureView, coarseFrom, figureSize, setLodScale } from './figure/view';
import { sculptFor, sculptFrame, sculptPending } from './figure/cel';
import { Interiors } from './interiors';
import { FirstPersonArms } from './first-person';
import { figureFor } from '../../shared/figure/items';
import { flightTurn, heldPlacement, holdSpec, yawM } from '../../shared/figure/hold';
import { apply, mul } from '../../shared/figure/math';
import { ARMS_AHEAD, PLAYER_BODY, firstPersonAt, gestureBody } from '../../shared/engine/body';

/** How things with a code-drawn figure are shown: the original sprite, layered paper, folded origami, or 3D. */
export type Look = 'sprites' | 'paper' | 'origami' | 'toon' | 'cel';

export const SKY_TOP = '#6db3ff';
export const SKY_HORIZON = '#d9efff';

export interface AvatarSpec {
  word: string;
  sprite: SpriteRef;
  heightM: number;
}

/** Adaptive resolution waits this long after the scene starts, and this long with nothing left to sculpt. */
const LOAD_SECONDS = 4;
const SETTLE_SECONDS = 1.5;
/** Quick frames in a row (a second or two) before the pixel ratio steps back up. */
const UP_AFTER = 90;
/** First person: the view's dip for a whole-body act of the player's own (bodyBeat): how long, how far down (m) and
 *  how far it tips down (radians). */
const BEAT_SECONDS = 0.45;
const BEAT_DROP = 0.05;
const BEAT_PITCH = 0.09;

export class SceneView {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly textures: TextureStore;
  /** Which drawings come apart into paper pieces, and their cut-up atlases. */
  readonly rigs = new RigStore();
  readonly tiles = new MaterialTiles();
  readonly views = new Map<string, SpriteView>();
  readonly structures = new Map<string, StructureView>();
  readonly figures = new Map<string, FigureView>();
  /** Crowded worlds (the Atlas) only draw things within this many metres of the camera. */
  /**
   * How far things are drawn in a crowded world (Infinity: everything). A thing's own distance grows with its
   * size: small things within about `cullRadius`, `cullPerMetre` more for every metre of size, never past
   * `cullFar`; structures out to `cullStructures`.
   */
  cullRadius = Infinity;
  cullPerMetre = 0;
  cullFar = Infinity;
  cullStructures = Infinity;
  /** Each thing's size for culling (height or footprint, scaled), kept until its word or scale changes. */
  private readonly sizeOf = new Map<string, { word: string; scale: number; size: number }>();
  /** Labels over the nearest things (the Atlas). */
  nameTags: NameTags | null = null;
  /** Closed buildings: what is inside one is drawn only while the camera is in it or near it. */
  readonly interiors = new Interiors();
  /** Things left undrawn last frame because they were shut away inside a building. */
  hiddenIndoors = 0;
  private readonly frustum = new THREE.Frustum();
  private readonly projView = new THREE.Matrix4();
  private readonly probe = new THREE.Sphere();
  private readonly buildingList: Entity[] = [];
  /** Device pixels per CSS pixel: the screen's, capped at 1.5 (past that the eye cannot tell, the GPU can), times
   *  `resScale`, which drops while frames are slow and comes back when they are quick again, but never below one
   *  device pixel per CSS pixel (under that everything goes soft: signs and the map board stop being readable). */
  private readonly basePixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
  resScale = 1;
  /** Adaptive resolution: off in the animation viewer (looks are judged there at full sharpness) and for tests
   *  that measure frames. */
  adaptive = location.pathname !== '/anim';
  private slowFrames = 0;
  private quickFrames = 0;
  /** Quick frames in a row it takes to step back up; doubles when a step up is soon undone (no see-sawing). */
  private upAfter = UP_AFTER;
  private lastUp = -Infinity;
  private frameMs = 16;
  /** Seconds the scene has been settled (nothing waiting to be sculpted), and whether the first load is over. */
  private settledFor = 0;
  private loaded = false;
  private labelModel: WorldModel | null = null;
  /** The viewer's Look setting; entities with their own `look` ignore it. */
  look: Look = 'sprites';
  private avatarFigure: FigureView | null = null;
  /** First person: a whole-body act of the player's own body (a nod, a stomp, a spin), which is not drawn: 1 as it
   *  starts, down to 0 as the view's dip for it is over (render). */
  bodyBeat = 0;
  /** First person: the player's own arms, and whatever their hands hold. */
  private readonly arms: FirstPersonArms;
  /** First person in the body a command moves (engine/body.ts): the eye is in it, so it is not drawn (its arms are,
   *  by `updateHands`). */
  hideBody = false;
  readonly effects: ParticleSystem;
  readonly bubbles: BubbleLayer;
  /** Fade structures standing between the camera and the avatar (third person and free camera only). */
  fadeWalls = true;
  private clock = 0;
  private readonly shadowTex = makeShadowTexture();
  private readonly raycaster = new THREE.Raycaster();
  private readonly coarse = matchMedia('(pointer: coarse)').matches;
  private avatar: SpriteView | null = null;
  private avatarEntity: Entity | null = null;
  private avatarPhase = 0;
  /** The avatar's paper turn: 1 facing left as drawn, -1 mirrored to face right, in between mid-turn. */
  private avatarTurn = 1;
  /** The third-person avatar's arms round what the player carries (`carryPose`, as a carrier's), by the thing. */
  private avatarHold: { id: string; word: string; hold: IkHold; both: boolean } | null = null;
  private lastCam: CameraPose = { pos: [0, 1.6, 0], yaw: 0, pitch: 0 };
  readonly sky: SkyView;
  private readonly haloTex = haloTexture();
  private readonly flatGround: THREE.Mesh;
  private terrain: TerrainView | null = null;
  private groundView: GroundView | undefined;

  constructor(
    public readonly canvas: HTMLCanvasElement,
    spriteVersion = 'dev',
    hudRoot?: HTMLElement,
  ) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: !this.coarse,
      powerPreference: 'high-performance',
    });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.setPixelRatio(this.basePixelRatio);
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.05, 400);
    this.camera.rotation.order = 'YXZ';
    this.scene.fog = new THREE.Fog(new THREE.Color(SKY_HORIZON), 30, 170);

    const size = this.coarse ? 256 : 512;
    const budget = this.coarse ? 40 * 1024 * 1024 : 96 * 1024 * 1024;
    this.textures = new TextureStore(budget, `/sprites/${spriteVersion}/${size}`);

    const groundMat = tinted(new THREE.MeshBasicMaterial({ map: makeGroundTexture() }));
    applyCrayon(groundMat, () => 1, 0.45);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400).rotateX(-Math.PI / 2), groundMat);
    // the ground plane's UVs span 0..1; the crayon shader expects metres, so hand it metre UVs
    const guv = ground.geometry.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < guv.count; i++) guv.setXY(i, guv.getX(i) * 400, guv.getY(i) * 400);
    (groundMat.map as THREE.Texture).repeat.set(1 / 6, 1 / 6);
    void crayonTexture;
    void CRAYON_METRES;
    ground.name = 'ground';
    this.scene.add(ground);
    this.flatGround = ground;
    this.sky = new SkyView(this.scene, canvas.parentElement ?? document.body);
    // only the 3D figures are lit (everything else is unlit paper): a bright sky fill and a warm sun; the time of
    // day reaches them through the shared tint like everything else
    const fill = new THREE.HemisphereLight('#ffffff', '#b9c98f', 1.9);
    const sun = new THREE.DirectionalLight('#fff1d6', 2.3);
    sun.position.set(-6, 10, 7);
    this.scene.add(fill, sun);
    // the first-person arms get the same two lights (a directional light shines the same way wherever it is)
    this.arms = new FirstPersonArms(this.camera, this.shadowTex, [fill.clone(), sun.clone()]);
    // particles land on the terrain where there is one
    this.effects = new ParticleSystem(this.scene, (x, z) => this.groundView?.height(x, z) ?? 0);
    this.bubbles = new BubbleLayer(hudRoot ?? document.body);

    this.resize();
    window.addEventListener('resize', () => this.resize());
    window.visualViewport?.addEventListener('resize', () => this.resize());
  }

  resize(): void {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.fov = w < h ? 80 : 70;
    this.camera.updateProjectionMatrix();
    const pr = this.renderer.getPixelRatio();
    for (const s of this.structures.values()) s.setResolution(w * pr, h * pr);
    setLodScale(h / (2 * Math.tan((this.camera.fov * Math.PI) / 360)));
  }

  /**
   * Adaptive resolution: once the scene has settled (past loading, nothing waiting to be sculpted), a run of slow
   * frames (under ~30 a second) lowers the pixel ratio a step and a run of quick ones (over ~36 a second) raises it
   * back; never below one device pixel per CSS pixel nor above the capped screen ratio.
   */
  private adapt(dt: number): void {
    if (!this.adaptive || dt <= 0) return;
    // a lone hitch (a model arriving, a texture upload) counts for little; a run of slow frames for a lot
    this.frameMs += (Math.min(dt * 1000, Math.max(50, this.frameMs * 2)) - this.frameMs) * 0.1;
    // loading (models still being sculpted and swapped in) is slow for a while and then over: not a reason to blur.
    // Nothing is judged until the first load is done, and later a frame with models on their way (a car driving
    // into view) neither counts as slow nor as quick
    const pending = sculptPending() > 0;
    this.settledFor = pending ? 0 : this.settledFor + Math.min(dt, 0.25);
    if (!this.loaded) {
      this.loaded = this.clock >= LOAD_SECONDS && this.settledFor >= SETTLE_SECONDS;
      if (!this.loaded) return;
    }
    if (pending) return;
    const floor = Math.min(1, 1 / this.basePixelRatio);
    if (this.frameMs > 34 && this.resScale > floor + 1e-3) {
      this.quickFrames = 0;
      if (++this.slowFrames > 45) {
        // a step up undone within a few seconds: wait longer before the next one
        if (this.clock - this.lastUp < 8) this.upAfter = Math.min(UP_AFTER * 8, this.upAfter * 2);
        this.setResScale(Math.max(floor, this.resScale - 0.15));
      }
    } else if (this.frameMs < 28 && this.resScale < 1) {
      this.slowFrames = 0;
      if (++this.quickFrames > this.upAfter) {
        this.lastUp = this.clock;
        this.setResScale(Math.min(1, this.resScale + 0.15));
      }
    } else {
      this.slowFrames = Math.max(0, this.slowFrames - 1);
      this.quickFrames = Math.max(0, this.quickFrames - 1);
    }
  }

  private setResScale(k: number): void {
    this.slowFrames = this.quickFrames = 0;
    if (Math.abs(k - this.resScale) < 1e-3) return;
    this.resScale = k;
    this.renderer.setPixelRatio(this.basePixelRatio * k);
    this.resize();
  }

  /** Show this world's terrain (or the flat meadow when null). Cheap to call every frame: rebuilds only on change. */
  setTerrain(field: TerrainField | null): void {
    if ((this.terrain?.field ?? null) === field) return;
    if (this.terrain) {
      this.scene.remove(this.terrain.group);
      this.terrain.dispose();
      this.terrain = null;
    }
    this.flatGround.visible = !field;
    this.groundView = undefined;
    if (field) {
      // the ground is painted for the look it is first seen in (set before the first sync, or a cel world would
      // paint its big map twice: paper, then cel)
      TERRAIN_CEL.value = this.look === 'cel' ? 1 : 0;
      this.terrain = new TerrainView(field, this.coarse);
      this.scene.add(this.terrain.group);
      this.groundView = { height: (x, z) => field.height(x, z), normal: (x, z) => field.normal(x, z) };
    }
  }

  /** The player's own cutout, shown in third person and free camera. */
  setAvatar(spec: AvatarSpec | null): void {
    if (this.avatar) {
      this.scene.remove(this.avatar.root);
      this.avatar.dispose();
      this.avatar = null;
      this.avatarEntity = null;
    }
    if (!spec) return;
    this.avatarEntity = {
      id: 'player',
      word: spec.word,
      label: 'you',
      sprite: { ...spec.sprite },
      pos: [0, 0, 0],
      flip: false,
      scale: 1,
      heightM: spec.heightM,
      tilt: 0,
      state: {},
      effects: [],
      kind: 'human',
      solid: true,
      massClass: 'person',
      huge: false,
      createdAt: 0,
    };
    this.avatar = new SpriteView('player', this.shadowTex, this.haloTex);
    this.scene.add(this.avatar.root);
  }

  /** Create, update and remove views so the scene mirrors the world's entity list. */
  sync(model: WorldModel, dt = 0, cam: CameraPose = this.lastCam): void {
    this.clock += dt;
    this.labelModel = model;
    // state looks (toast, char, wet, frost, melt) follow the kernel's switch for this world
    setLooksEnabled(model.rules.kernel !== false);
    LOOK_TIME.value = this.clock;
    // the cel look's ground is shaded in flat tones like its figures
    TERRAIN_CEL.value = this.look === 'cel' ? 1 : 0;
    this.lastCam = cam;
    const byId = model.entities;
    const seen = new Set<string>();
    const camState: PlayerState = { pos: cam.pos, yaw: cam.yaw, pitch: cam.pitch };
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    const pr = this.renderer.getPixelRatio();
    const cull = this.cullRadius;
    sculptFrame();
    // closed buildings first: what is inside them is skipped below unless the camera is near
    this.buildingList.length = 0;
    for (const e of byId.values()) if (e.structure && !e.parent) this.buildingList.push(e);
    this.interiors.setBuildings(this.buildingList);
    this.interiors.update(cam.pos);
    const indoors = this.interiors.count > 0;
    let hiddenIndoors = 0;
    // this frame's view, to put models on screen ahead of those behind the camera
    this.camera.position.set(cam.pos[0], cam.pos[1], cam.pos[2]);
    this.camera.rotation.set(cam.pitch, cam.yaw, 0, 'YXZ');
    this.camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.projView.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse));
    for (const e of byId.values()) {
      // most of a crowded world is far away: drop it on its stored position before working out where it is drawn
      // (a thing on its own stands where it is stored, give or take a wobble)
      if (cull < Infinity && !e.parent) {
        const dx = e.pos[0] - cam.pos[0], dz = e.pos[2] - cam.pos[2];
        const lim = (e.structure ? this.cullStructures : Math.min(this.cullFar, cull + this.sizeFor(e) * this.cullPerMetre)) + 9;
        if (dx * dx + dz * dz > lim * lim && !this.views.has(e.id) && !this.figures.has(e.id) && !this.structures.has(e.id)) continue;
      }
      const pos = model.renderPos(e);
      let camDist = 0;
      if (cull < Infinity) {
        // crowded worlds draw small things near and big things far (a cup is a dot at 60 m, a house is not); a
        // little slack before dropping a view stops flicker at the edge
        const dx = pos[0] - cam.pos[0], dz = pos[2] - cam.pos[2];
        camDist = Math.sqrt(dx * dx + dz * dz);
        const lim = e.structure ? this.cullStructures : Math.min(this.cullFar, cull + this.sizeFor(e) * this.cullPerMetre);
        if (camDist > lim + 6) continue;
        if (camDist > lim && !this.views.has(e.id) && !this.figures.has(e.id) && !this.structures.has(e.id)) continue;
      }
      if (indoors && (e.structure ? this.interiors.hidesStructure(e, pos) : this.interiors.hides(pos, e.id))) {
        hiddenIndoors++;
        continue;
      }
      seen.add(e.id);
      if (e.structure) {
        const spriteView = this.views.get(e.id);
        if (spriteView) {
          this.scene.remove(spriteView.root);
          spriteView.dispose();
          this.views.delete(e.id);
        }
        let view = this.structures.get(e.id);
        if (!view) {
          view = new StructureView(e.id, { tiles: this.tiles, textures: this.textures, halo: this.haloTex });
          this.structures.set(e.id, view);
          this.scene.add(view.root);
          view.setResolution(w * pr, h * pr);
        }
        // far off, a structure is drawn merged into a few meshes (it decides, with a margin, from its nearest side)
        view.setDistance(cull < Infinity ? camDist : Math.hypot(pos[0] - cam.pos[0], pos[2] - cam.pos[2]));
        view.update(e, pos, dt, model.transient.get(e.id)?.gesture);
        continue;
      }
      const structView = this.structures.get(e.id);
      if (structView) {
        this.scene.remove(structView.root);
        structView.dispose();
        this.structures.delete(e.id);
      }
      const style = e.look ?? (this.look === 'sprites' ? 'sprite' : this.look);
      const fig = style === 'sprite' ? null : figureFor(e.word);
      if (fig && style !== 'sprite') {
        const spriteView = this.views.get(e.id);
        if (spriteView) {
          this.scene.remove(spriteView.root);
          spriteView.dispose();
          this.views.delete(e.id);
        }
        let fv = this.figures.get(e.id);
        if (fv && (fv.style !== style || fv.fig !== fig)) {
          this.scene.remove(fv.root);
          fv.dispose();
          // gone from the map at once: the new view may wait for its model, and this one must not be disposed again
          this.figures.delete(e.id);
          fv = undefined;
        }
        if (!fv) {
          // a sculpted model appears once one of its levels is ready (asked for now): near, the full one or the
          // quick coarse one until the full one comes; far, the coarse one. Never the stand-in of separate parts
          // (a mesh and a draw call per part: a street of them at once halves the frame rate)
          if (style === 'cel') {
            const far = camDist > coarseFrom(figureSize(fig, e.scale));
            const pri = this.priorityOf(e, pos, camDist);
            if (!(far ? null : sculptFor(fig.key, pri, false, true)) && !sculptFor(fig.key, pri, true, true)) continue;
          }
          fv = new FigureView(e.id, fig, style, this.shadowTex, camDist, e.scale);
          this.figures.set(e.id, fv);
          this.scene.add(fv.root);
        }
        let lookAt: [number, number] | null = null;
        // a solid model never turns to follow the camera or another thing (a command turns it once, in the
        // engine); only a paper cutout keeps a target to mirror toward
        const solidView = style !== 'paper';
        if (solidView) lookAt = null;
        else if (e.facing === 'player') lookAt = [cam.pos[0], cam.pos[2]];
        else if (e.facing) {
          const t = byId.get(e.facing);
          if (t) {
            const tp = worldPos(t, (id) => byId.get(id));
            lookAt = [tp[0], tp[2]];
          }
        }
        fv.camDistance = camDist;
        // the engine simulates it as a solid model unless it has a paper look of its own: the paper look turns
        // its cutout to read from the camera
        fv.camPos = style === 'paper' && e.look !== 'paper' ? cam.pos : null;
        fv.priority = this.priorityOf(e, pos, camDist);
        fv.basePos = model.worldPos(e);
        fv.drawYaw = model.renderYaw(e);
        // in another thing's socket (bread in a toaster): turn with the owner
        fv.heldFacing = null;
        fv.snapFacing = false;
        fv.held = null;
        fv.seated = false;
        fv.walk = model.transient.get(e.id)?.walk;
        let shownPos = pos;
        if (e.parent && e.anchor?.startsWith('@')) {
          const owner = byId.get(e.parent);
          const of = owner ? figureFor(owner.word) : null;
          const held = of ? anchorByName(of, e.anchor.slice(1)) : undefined;
          const sock = of ? authorSocket(of, e.anchor.slice(1)) : undefined;
          if (owner && of) {
            // the engine places it by how the owner stands; the owner may be drawn turned (walking, looking at
            // you), so turn it round the owner by the difference, and face it the way the owner faces
            const rest = restFacing(owner, of);
            const shown = this.figures.get(owner.id)?.shownFacing ?? rest;
            const d = ((shown - rest) * Math.PI) / 180;
            if (Math.abs(d) > 1e-4) {
              const o = model.renderPos(owner);
              const dx = pos[0] - o[0], dz = pos[2] - o[2];
              shownPos = [o[0] + dx * Math.cos(d) + dz * Math.sin(d), pos[1], o[2] - dx * Math.sin(d) + dz * Math.cos(d)];
            }
            // (a thing on its top keeps its own facing, as it did on the plain top)
            if (held?.type !== 'top') fv.heldFacing = shown + (sock?.yaw ?? 0);
            const whirl = model.transient.get(e.id)?.whirl;
            // held by its handle: pointing the way it is held (a blade out of the top of the fist, a cup upright),
            // its grip on the hand, turned round the owner as the owner is drawn turned, and whirled about the hand
            const efig = held ? figureFor(e.word) : null;
            const hp = held && efig ? heldPlacement(owner, of, held, e, efig) : null;
            if (hp) {
              const o = model.renderPos(owner);
              const turn = yawM((shown - rest) + (whirl ?? 0));
              const at = apply(yawM(shown - rest), hp.at);
              shownPos = [o[0] + at[0], o[1] + at[1], o[2] + at[2]];
              fv.held = { R: mul(turn, hp.R), pivot: hp.grip };
            }
            // whirled round in a hand (`anim whirl`): turned about the hand by the whirl's angle, at once
            if (whirl && held && fv.heldFacing !== null && !hp) {
              const o = model.renderPos(owner);
              const at = anchorWorld(owner, of, held).at;
              let hx = o[0] + at[0], hz = o[2] + at[2];
              if (Math.abs(d) > 1e-4) {
                const dx = hx - o[0], dz = hz - o[2];
                hx = o[0] + dx * Math.cos(d) + dz * Math.sin(d);
                hz = o[2] - dx * Math.sin(d) + dz * Math.cos(d);
              }
              const w = (whirl * Math.PI) / 180;
              const dx = shownPos[0] - hx, dz = shownPos[2] - hz;
              shownPos = [hx + dx * Math.cos(w) + dz * Math.sin(w), shownPos[1], hz - dx * Math.sin(w) + dz * Math.cos(w)];
              fv.heldFacing += whirl;
              fv.snapFacing = true;
            }
          }
          // a person in a seat (a chair, a saddle, a car's driving seat) sits in it
          fv.seated = held?.type === 'seat';
        }
        // thrown: a blade or a tool flies business end first, turned about its middle
        const flight = !e.parent ? model.transient.get(e.id)?.flight : undefined;
        const flying = flight ? flightTurn(fig, flight) : null;
        if (flying) {
          const c = apply(yawM(restFacing(e, fig)), flying.pivot);
          shownPos = [pos[0] + c[0] * e.scale, pos[1] + c[1] * e.scale, pos[2] + c[2] * e.scale];
          fv.held = flying;
        }
        fv.update(e, shownPos, cam.yaw, cam.pitch, solidView ? e.flip : this.resolveFlip(e, pos, byId, camState), model.transient.get(e.id)?.sq ?? 1, dt, lookAt, this.groundView);
        if (this.hideBody && e.id === PLAYER_BODY) fv.root.visible = false;
        continue;
      }
      const oldFigure = this.figures.get(e.id);
      if (oldFigure) {
        this.scene.remove(oldFigure.root);
        oldFigure.dispose();
        this.figures.delete(e.id);
      }
      let view = this.views.get(e.id);
      if (!view) {
        view = new SpriteView(e.id, this.shadowTex, this.haloTex, this.rigs);
        this.views.set(e.id, view);
        this.scene.add(view.root);
      }
      let sq = model.transient.get(e.id)?.sq ?? 1;
      const living = e.kind === 'animal' || e.kind === 'human' || e.kind === 'humanoid';
      const phase = hashPhase(e.id);
      if (living) sq *= 1 + 0.015 * Math.sin(this.clock * 2.2 + phase);
      if (living && !e.parent && pos[1] - model.ground(pos[0], pos[2]) > 0.3) pos[1] += 0.08 * Math.sin(this.clock * 1.8 + phase);
      view.update(e, pos, cam.yaw, this.textures, this.resolveFlip(e, pos, byId, camState), sq, e.parent ? null : origamiKind(e.word), this.groundView, this.lifeOf(e, pos, model, dt, cam));
      if (this.hideBody && e.id === PLAYER_BODY) view.root.visible = false;
    }
    this.hiddenIndoors = hiddenIndoors;
    this.terrain?.update(dt);
    this.effects.syncPersistent(model);
    this.effects.update(dt, (id) => shapeOfEntity(model, id));
    for (const [id, view] of this.views) {
      if (!seen.has(id)) {
        this.scene.remove(view.root);
        view.dispose();
        this.views.delete(id);
      }
    }
    for (const [id, view] of this.figures) {
      if (!seen.has(id)) {
        this.scene.remove(view.root);
        view.dispose();
        this.figures.delete(id);
      }
    }
    for (const [id, view] of this.structures) {
      if (!seen.has(id)) {
        this.scene.remove(view.root);
        view.dispose();
        this.structures.delete(id);
      }
    }
  }

  /**
   * Draw the avatar at the player's feet (or hide it in first person). `moving` adds the walk bob; `faceRight` is
   * decided on screen by the caller (which way the player last walked across the view), so turning the camera never
   * flips the character.
   */
  /** A thing's size for how far it is drawn: its height or its footprint, whichever is bigger, as drawn. */
  private sizeFor(e: Entity): number {
    const hit = this.sizeOf.get(e.id);
    if (hit && hit.word === e.word && hit.scale === e.scale) return hit.size;
    const fig = figureFor(e.word);
    const size = fig ? Math.max(fig.heightM, 2 * Math.max(fig.halfW, fig.halfD)) * e.scale : renderHeight(e);
    this.sizeOf.set(e.id, { word: e.word, scale: e.scale, size });
    return size;
  }

  /** How soon a thing's model should be sculpted (lower sooner): its distance, much later when it is off screen. */
  private priorityOf(e: Entity, pos: Vec3, camDist: number): number {
    const size = this.sizeFor(e);
    this.probe.center.set(pos[0], pos[1] + size / 2, pos[2]);
    this.probe.radius = size * 0.75 + 0.5;
    return this.frustum.intersectsSphere(this.probe) ? camDist : camDist * 3 + 40;
  }

  updateAvatar(player: PlayerState, visible: boolean, moving: boolean, faceDir: [number, number] | null, cam: CameraPose, dt: number): void {
    if (!this.avatar || !this.avatarEntity) return;
    const e = this.avatarEntity;
    e.hidden = !visible;
    if (!visible) {
      this.avatar.root.visible = false;
      if (this.avatarFigure) this.avatarFigure.root.visible = false;
      return;
    }
    const pos: Vec3 = [player.pos[0], player.pos[1], player.pos[2]];
    // Like Paper Mario, the player's paper always lies flat to the camera. Walking across the screen flips it to
    // face that way with a quick paper turn; walking toward or away from the camera, standing still or turning
    // the camera keeps the way it last faced.
    e.yaw = undefined;
    if (moving && faceDir) {
      e.faceDir = faceDir;
      const across = (faceDir[0] * Math.cos(cam.yaw) - faceDir[1] * Math.sin(cam.yaw)) / Math.max(1e-6, Math.hypot(faceDir[0], faceDir[1]));
      if (Math.abs(across) > 0.3) e.flip = across > 0;
    }
    const want = e.flip ? -1 : 1;
    const step = dt * 9;
    this.avatarTurn = Math.abs(want - this.avatarTurn) <= step ? want : this.avatarTurn + Math.sign(want - this.avatarTurn) * step;
    // never quite edge-on, so the paper does not vanish mid-turn
    this.avatar.turn = Math.abs(this.avatarTurn) < 0.08 ? Math.sign(want) * 0.08 : this.avatarTurn;
    let sq = 1;
    if (moving) {
      this.avatarPhase += dt;
      pos[1] += Math.abs(Math.sin(this.avatarPhase * 9)) * 0.06;
      sq = 1 + Math.sin(this.avatarPhase * 18) * 0.02;
    }
    const camState: PlayerState = { pos: cam.pos, yaw: cam.yaw, pitch: cam.pitch };
    const fig = this.look === 'sprites' ? null : figureFor(e.word);
    if (fig) {
      if (this.avatarFigure && (this.avatarFigure.style !== this.look || this.avatarFigure.fig !== fig)) {
        this.scene.remove(this.avatarFigure.root);
        this.avatarFigure.dispose();
        this.avatarFigure = null;
      }
      if (!this.avatarFigure) {
        this.avatarFigure = new FigureView('player', fig, this.look as 'paper' | 'origami' | 'toon' | 'cel', this.shadowTex);
        this.avatarFigure.followYaw = false;
        this.scene.add(this.avatarFigure.root);
      }
      this.avatar.root.visible = false;
      this.avatarFigure.root.visible = true;
      // paper lies flat to the camera like the sprite avatar; 3D faces where it walks. The figure animates its own
      // walk, so it gets the feet position without the sprite bob.
      const shown: Entity = { ...e, yaw: (cam.yaw * 180) / Math.PI };
      // the player walks by themselves (not by the engine), so the model is always free to walk and turn
      this.avatarFigure.walk = 'face';
      // what they carry is in their hands, the arms held round it as a carrier's
      const held = this.holdPose(fig, player);
      if (held) bindPoseHost(shown, { get: () => undefined, transient: { get: (id) => (id === 'player' ? { ik: held.hold } : undefined) }, figureOf: () => fig });
      this.avatarFigure.update(shown, [player.pos[0], player.pos[1], player.pos[2]], cam.yaw, cam.pitch, e.flip, 1, dt, null, this.groundView);
      if (held) this.drawHeld(held, shown, player, cam);
      return;
    }
    if (this.avatarFigure) this.avatarFigure.root.visible = false;
    this.avatar.update(e, pos, cam.yaw, this.textures, this.resolveFlip(e, pos, new Map(), camState), sq, null, this.groundView, { dt, time: this.clock, talking: false, look: null });
  }

  /** The avatar's arms for what the player carries now (made once per thing), or null when they carry nothing. */
  private holdPose(fig: NonNullable<ReturnType<typeof figureFor>>, player: PlayerState): NonNullable<typeof this.avatarHold> | null {
    const id = player.held;
    const item = id ? this.labelModel?.get(id) : undefined;
    if (!id || !item) return (this.avatarHold = null);
    const h = this.avatarHold;
    if (h && h.id === id && h.word === item.word) return h;
    const [w, , d] = itemExtents(item);
    const k = (this.avatarEntity?.heightM ?? fig.heightM) / fig.heightM;
    // a thing with a handle is held by it in one hand however wide or heavy it is (a sword: its guard, its weight),
    // as a picker-up holds it; else as wide as it is, in both arms when heavy
    const ifig = figureFor(item.word);
    const byHandle = !!ifig && (holdSpec(ifig)?.style ?? 'up') !== 'up';
    const c = carryPose(fig, byHandle ? 0 : Math.max(w, d) / k, byHandle ? 0 : Math.min(w, d) / k, !byHandle && item.massClass === 'heavy');
    this.avatarHold = c ? { id, word: item.word, hold: { pose: c.pose, w: 1 }, both: c.both } : null;
    return this.avatarHold;
  }

  /** Draw what the player carries in the avatar's hands (both arms: against the chest), facing the way it does. */
  private drawHeld(h: NonNullable<typeof this.avatarHold>, shown: Entity, player: PlayerState, cam: CameraPose): void {
    const item = this.labelModel?.get(h.id);
    const fv = this.figures.get(h.id);
    if (!item || !fv || !this.avatarFigure) return;
    const facing = this.avatarFigure.shownFacing ?? shown.yaw ?? 0;
    const posed: Entity = { ...shown, yaw: facing };
    bindPoseHost(posed, { get: () => undefined, transient: { get: (id) => (id === 'player' ? { ik: h.hold } : undefined) }, figureOf: () => figureFor(posed.word) });
    const ifig = figureOfEntity(item);
    const turned: Entity = { ...item, parent: undefined, yaw: ifig?.view === 'side' ? facing + 90 : facing };
    const pfig = figureFor(posed.word);
    const where = pfig ? anchorByName(pfig, h.both ? 'chest' : 'handR') : undefined;
    // by its handle, pointing the way it is held (figure/hold.ts); else against the hand or the chest as it stands
    const hp = pfig && where && ifig ? heldPlacement(posed, pfig, where, turned, ifig) : null;
    const o = hp ? hp.at : anchorOffset(posed, h.both ? '@chest' : '@handR', undefined, turned);
    fv.heldFacing = facing;
    fv.snapFacing = true;
    fv.held = hp ? { R: hp.R, pivot: hp.grip } : null;
    fv.update(turned, [player.pos[0] + o[0], player.pos[1] + o[1], player.pos[2] + o[2]], cam.yaw, cam.pitch, item.flip, 1, 0, null, this.groundView);
  }

  /** A poke or a command made this thing react: code-drawn figures play a reaction clip. */
  react(id: string, clip?: string): string | null {
    return this.figures.get(id)?.react(clip) ?? null;
  }

  /** A script's gesture (wave, nod, shrug...): a code-drawn figure plays the matching clip if it has one. */
  gesture(id: string, name: string): void {
    const fv = this.figures.get(id);
    if (!fv) return;
    const clip = clipForGesture(fv.fig, name);
    if (clip) fv.react(clip);
  }

  /** Move a figure's mouth while its speech bubble is up. */
  talk(id: string, seconds: number): void {
    this.figures.get(id)?.talk(seconds);
  }


  /** Fade structures between the eye and the avatar (feet, chest, head); nothing fades in first person. */
  updateFades(cam: CameraPose, player: PlayerState, thirdPerson: boolean): void {
    const enabled = this.fadeWalls && thirdPerson;
    const eye = enabled ? new THREE.Vector3(cam.pos[0], cam.pos[1], cam.pos[2]) : null;
    const [x, y, z] = player.pos;
    const targets = enabled ? [new THREE.Vector3(x, y + 0.2, z), new THREE.Vector3(x, y + 0.9, z), new THREE.Vector3(x, y + 1.5, z)] : [];
    for (const s of this.structures.values()) s.setFade(enabled, eye, targets);
  }

  /** Mirror so the sprite looks toward its facing target along its own paper plane (art faces left by default). */
  private resolveFlip(e: Entity, pos: [number, number, number], byId: Map<string, Entity>, cam: PlayerState): boolean {
    if (!e.facing) return e.flip;
    const yaw = e.yaw ?? (cam.yaw * 180) / Math.PI;
    let tx: number;
    let tz: number;
    if (e.facing === 'player') {
      [tx, , tz] = cam.pos;
    } else {
      const t = byId.get(e.facing);
      if (!t) return e.flip;
      [tx, , tz] = worldPos(t, (id) => byId.get(id));
    }
    return flipFor(yaw, tx - pos[0], tz - pos[2]);
  }

  render(cam: CameraPose, dt = 0): void {
    this.adapt(dt);
    const k = this.effects.shake;
    const sx = k ? (Math.random() - 0.5) * k * 0.14 : 0;
    const sy = k ? (Math.random() - 0.5) * k * 0.1 : 0;
    // the player's own body's beat (first person): the view dips and comes back up once
    this.bodyBeat = Math.max(0, this.bodyBeat - dt / BEAT_SECONDS);
    const dip = Math.sin(Math.PI * this.bodyBeat);
    this.camera.position.set(cam.pos[0] + sx, cam.pos[1] + sy - dip * BEAT_DROP, cam.pos[2]);
    this.sky.update(dt, this.camera.position);
    this.camera.rotation.set(cam.pitch - dip * BEAT_PITCH, cam.yaw, k ? (Math.random() - 0.5) * k * 0.02 : 0, 'YXZ');
    // labels follow this frame's camera (after a teleport, last frame's would pin old tags over the new view)
    if (this.labelModel) {
      const w = this.canvas.clientWidth || window.innerWidth;
      const h = this.canvas.clientHeight || window.innerHeight;
      this.camera.updateMatrixWorld();
      this.bubbles.update(this.camera, this.labelModel, w, h);
      this.nameTags?.update(this.camera, this.labelModel, [...this.figures.keys(), ...this.views.keys()], w, h);
    }
    this.renderer.render(this.scene, this.camera);
    this.arms.render(this.renderer, this.scene.fog);
  }

  /**
   * First person: show the player's own arms, and whatever their hands hold, at the bottom of the view like any
   * game. Only for an avatar with a person's arms; hidden in third person, the free camera and while driving.
   * `moving` sways them with the walk.
   */
  updateHands(show: boolean, moving: boolean, cam: CameraPose, dt: number): void {
    // in the body a command moves, its arms as it holds them, where they are (first-person.ts)
    // (as it acts out a gesture: the body drawn in the world plays its clip itself, its pose knows nothing of it)
    const seen = this.labelModel?.get(PLAYER_BODY);
    const body = seen ? gestureBody(seen) : undefined;
    const at = seen && this.labelModel ? this.labelModel.renderPos(seen) : null;
    const fig = body ? figureFor(body.word) : null;
    const facing = body ? (this.figures.get(PLAYER_BODY)?.shownFacing ?? (fig ? restFacing(body, fig) : (body.yaw ?? 0))) : 0;
    // the eye is the camera; a hand that does something (a reach, a wave) is brought into the view (body.ts)
    const drawnAt = body && at ? firstPersonAt(body, at, { ...cam, fov: this.camera.fov, aspect: this.camera.aspect }, ARMS_AHEAD, !!poseStateOf(body)) : null;
    // what the player carries is drawn in the arms' right hand (as it is held), not floating where the engine
    // carries it before the eyes; in a body, the body's hands hold it in the world
    const id = this.labelModel?.player.held;
    const item = id && !body ? this.labelModel?.get(id) : undefined;
    const person = this.avatarEntity ? figureFor(this.avatarEntity.word) : null;
    const carried = item && person && show ? this.holdPose(person, this.labelModel!.player) : null;
    this.arms.update(body ?? this.avatarEntity, this.look, show, moving, cam, dt, drawnAt ? { at: drawnAt, facing } : null, item && carried ? { item, both: carried.both } : null);
    const fv = id ? this.figures.get(id) : undefined;
    if (fv && item && carried && this.arms.holding) fv.root.visible = false;
  }

  /**
   * Whether the player's own arms (first person), or what their hands hold, are drawn at a screen point
   * (normalised device coords): they are drawn over everything, so a click or a tap there is on them, and must not
   * reach what they hide (pickPart looks only at the world).
   */
  handsCover(ndcX: number, ndcY: number): boolean {
    return this.arms.covers(ndcX, ndcY);
  }

  /** Entity under a screen point (normalised device coords), nearest first. */
  pick(ndcX: number, ndcY: number): string | null {
    return this.pickPart(ndcX, ndcY)?.id ?? null;
  }

  /** What the player carries: picking looks past it (it rides in front of the camera). */
  private carried(id: string): boolean {
    return id === this.labelModel?.player.held;
  }

  /** What is under a screen point: the entity, on a paper puppet which of its pieces, and where the ray meets it
   *  (world coords: the evil button reads someone's behind from it). */
  pickPart(ndcX: number, ndcY: number): { id: string; piece?: string; point: Vec3 } | null {
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const bodies: THREE.Object3D[] = [];
    for (const v of this.views.values()) if (v.root.visible) bodies.push(...v.pickables);
    for (const v of this.figures.values()) if (v.root.visible) bodies.push(...v.pickables);
    for (const s of this.structures.values()) if (s.root.visible) bodies.push(...s.pickables);
    const hits = this.raycaster.intersectObjects(bodies, false);
    for (const hit of hits) {
      if (hit.distance > 40) break;
      const id = hit.object.userData.entityId as string | undefined;
      // (nor the bits a prank flies at someone: mischief.ts's spawns, there for a second)
      if (!id || this.carried(id) || id === PLAYER_BODY || id.startsWith('mischief_')) continue;
      const piece = hit.object.userData.piece as string | undefined;
      if (piece && hit.uv) {
        // only where the piece is painted: its card is a rectangle, the piece inside it is not
        const mat = (hit.object as THREE.Mesh).material as THREE.MeshBasicMaterial;
        const asset = (hit.object as THREE.Mesh).userData.asset as PuppetAsset | undefined;
        if (asset && mat.map === asset.texture && !paintedAt(asset, hit.uv.x, hit.uv.y)) continue;
      }
      return { id, ...(piece ? { piece } : {}), point: [hit.point.x, hit.point.y, hit.point.z] };
    }
    return null;
  }

  /** A sprite's life this frame: the clock, whether it is speaking, its gesture, and what it would look at. */
  private lifeOf(e: Entity, pos: Vec3, model: WorldModel, dt: number, cam: CameraPose): LifeInput {
    const tr = model.transient.get(e.id);
    let look: [number, number] | null = null;
    if (e.kind === 'human' || e.kind === 'humanoid' || e.kind === 'animal') {
      // the player catches the eye when near: across the paper's own right axis, and up or down
      const p = model.player.pos;
      const h = renderHeight(e);
      const dx = p[0] - pos[0];
      const dy = p[1] + 1.4 - (pos[1] + h * 0.85);
      const dz = p[2] - pos[2];
      const d = Math.hypot(dx, dz);
      if (d < 9 && d > 0.2) {
        const yaw = e.yaw === undefined ? cam.yaw : (e.yaw * Math.PI) / 180;
        const across = (dx * Math.cos(yaw) - dz * Math.sin(yaw)) / d;
        look = [Math.max(-1, Math.min(1, across * 1.4)), Math.max(-1, Math.min(1, (dy / Math.max(1, d)) * 1.5))];
      }
    }
    return { dt, time: this.clock, talking: this.bubbles.talking(e.id), look, gesture: tr?.gesture };
  }
}

function hashPhase(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return (h & 0xffff) / 0xffff * 6.28;
}
