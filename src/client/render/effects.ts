/**
 * The named effects (fire, smoke, steam, rain, spray, sparks, drips and the rest) as one GPU particle system
 * (design §7.7): every particle is an instance of one quad in a single draw call. The CPU only writes a new
 * particle's start, velocity, birth time and looks into a ring buffer; the vertex shader works out where it is,
 * how big, what colour and how faded from its age, so nothing is moved by JavaScript each frame and any number of
 * things can burn at once (decision 6). All particles use ordinary alpha blending (they are inked paper shapes,
 * not glows), so one draw call does them all.
 */
import * as THREE from 'three';
import type { Vec3 } from '../../shared/types';
import type { WorldModel } from '../../shared/engine/world';
import { renderHeight, renderWidth } from '../../shared/engine/sizing';
import { entityProps } from '../../shared/props/figureProps';
import { shrinkOf } from '../../shared/sim/reactions';
import { figureFor } from '../../shared/figure/items';
import { budgetShare, sourceRate, sourceScale, thinnedSize } from './particle-math';

type Shape = 'drop' | 'flame' | 'puff' | 'star' | 'heart' | 'flake' | 'dust' | 'flash' | 'spark';
type Dir = 'up' | 'down' | 'out' | 'spray';
type Origin = 'base' | 'low' | 'mid' | 'top' | 'above' | 'area';

/** Where each shape sits in the atlas (a 4 × 4 grid of 64-pixel cells). */
const SHAPES: Shape[] = ['drop', 'flame', 'puff', 'star', 'heart', 'flake', 'dust', 'flash', 'spark'];
const GRID = 4;
const CELL = 64;

interface Spec {
  shape: Shape;
  colors: string[];
  /** Colours it fades toward over its life (fire reddens as it rises); the start colour when absent. */
  end?: string[];
  rate: number;
  burst?: number;
  life: [number, number];
  size: [number, number];
  speed: [number, number];
  dir: Dir;
  spread: number;
  gravity: number;
  /** Air drag: the velocity falls off as e^(−drag·t), so smoke slows as it rises. */
  drag?: number;
  grow: number;
  drift: number;
  origin: Origin;
  areaR: number;
  sway?: boolean;
  twinkle?: boolean;
  scaleWithEntity?: boolean;
  /** Lands on the ground instead of falling through it. */
  floor?: boolean;
  /** Particles a second a source keeps however thin the budget runs (so no fire is ever left undrawn). */
  min?: number;
}

const SPECS: Record<string, Spec> = {
  fire: { shape: 'flame', colors: ['#ff9a1f', '#ffd23f', '#ff7a1f'], end: ['#ff5a1f', '#e8401a'], rate: 22, life: [0.5, 0.9], size: [0.25, 0.5], speed: [0.8, 1.6], dir: 'up', spread: 0.3, gravity: 0, drag: 0.3, grow: -0.6, drift: 0.1, origin: 'mid', areaR: 0, scaleWithEntity: true, min: 3 },
  smoke: { shape: 'puff', colors: ['#8d8d8d', '#b5b5b5', '#6f6f6f'], end: ['#c4c4c4'], rate: 4, life: [1.8, 2.6], size: [0.3, 0.55], speed: [0.6, 1.2], dir: 'up', spread: 0.4, gravity: 0, drag: 0.5, grow: 0.9, drift: 0.3, origin: 'top', areaR: 0, scaleWithEntity: true, min: 0.7 },
  steam: { shape: 'puff', colors: ['#ffffff', '#eef6ff'], rate: 14, life: [0.8, 1.4], size: [0.3, 0.5], speed: [1.2, 2], dir: 'up', spread: 0.5, gravity: 0, drag: 0.8, grow: 1, drift: 0.2, origin: 'mid', areaR: 0, scaleWithEntity: true, min: 2 },
  rain: { shape: 'drop', colors: ['#5fb7ff', '#8ad0ff'], rate: 45, life: [1.2, 1.4], size: [0.12, 0.2], speed: [6, 7], dir: 'down', spread: 0.05, gravity: 0, grow: 0, drift: 0, origin: 'above', areaR: 3, floor: true, min: 10 },
  water_spray: { shape: 'drop', colors: ['#5fb7ff', '#9ad8ff'], rate: 36, life: [0.7, 1], size: [0.1, 0.18], speed: [1.5, 2.5], dir: 'spray', spread: 0.5, gravity: 6, grow: 0, drift: 0, origin: 'mid', areaR: 0, floor: true, min: 8 },
  sparkle: { shape: 'star', colors: ['#fff7a8', '#ffffff', '#ffd84d'], rate: 16, life: [0.5, 0.9], size: [0.15, 0.35], speed: [0.3, 0.9], dir: 'out', spread: 1, gravity: -0.5, grow: 0, drift: 0, origin: 'mid', areaR: 0, twinkle: true, scaleWithEntity: true },
  explosion: { shape: 'dust', colors: ['#c9a86a', '#8b6f47', '#ff9a1f', '#ffd23f'], rate: 0, burst: 36, life: [0.6, 1.1], size: [0.3, 0.7], speed: [3, 7], dir: 'out', spread: 1, gravity: 5, drag: 0.6, grow: 0.4, drift: 0, origin: 'mid', areaR: 0, floor: true },
  snow: { shape: 'flake', colors: ['#ffffff', '#eaf6ff'], rate: 24, life: [3.5, 5], size: [0.12, 0.22], speed: [0.8, 1.2], dir: 'down', spread: 0.1, gravity: 0, grow: 0, drift: 0, origin: 'above', areaR: 4, sway: true, floor: true },
  hearts: { shape: 'heart', colors: ['#ff6b9d', '#ff9ec4'], rate: 4, life: [1.4, 1.8], size: [0.2, 0.3], speed: [0.6, 1], dir: 'up', spread: 0.3, gravity: 0, grow: 0.2, drift: 0, origin: 'top', areaR: 0, sway: true, scaleWithEntity: true },
  dust: { shape: 'dust', colors: ['#d8c39a', '#bfa97a'], rate: 0, burst: 10, life: [0.4, 0.7], size: [0.2, 0.4], speed: [0.8, 1.6], dir: 'out', spread: 0.2, gravity: 3, grow: 0.8, drift: 0, origin: 'base', areaR: 0, floor: true },
  // a short crackle of hot bits (a shock, an electric thing breaking): quick, falling, flickering
  sparks: { shape: 'spark', colors: ['#fff6b0', '#ffd23f', '#ffffff'], end: ['#ff8a1f'], rate: 40, life: [0.3, 0.6], size: [0.06, 0.14], speed: [1.5, 3.2], dir: 'out', spread: 1.2, gravity: 7, drag: 0.8, grow: -0.4, drift: 0, origin: 'mid', areaR: 0, twinkle: true, scaleWithEntity: true, floor: true, min: 6 },
  // a microwave's arcs on metal: quick blue-white flashes crackling all round the thing
  arcs: { shape: 'flash', colors: ['#bfe6ff', '#ffffff', '#8fd0ff'], end: ['#6fa8ff'], rate: 30, life: [0.08, 0.2], size: [0.08, 0.2], speed: [0.2, 0.8], dir: 'out', spread: 1.5, gravity: 0, grow: 0.6, drift: 0, origin: 'mid', areaR: 0, twinkle: true, scaleWithEntity: true, min: 10 },
  // a burst egg: yolk and white thrown about
  splat: { shape: 'drop', colors: ['#ffd23f', '#fff4c2', '#ffffff'], rate: 0, burst: 28, life: [0.4, 0.8], size: [0.05, 0.12], speed: [1.2, 2.8], dir: 'out', spread: 1, gravity: 6, drag: 0.4, grow: 0.3, drift: 0, origin: 'mid', areaR: 0, scaleWithEntity: true, floor: true },
  // popping corn: white puffs jumping
  popcorn: { shape: 'puff', colors: ['#fffdf2', '#fff2c4', '#ffffff'], rate: 14, life: [0.4, 0.7], size: [0.05, 0.1], speed: [1, 2], dir: 'up', spread: 0.9, gravity: 6, grow: 0.2, drift: 0, origin: 'mid', areaR: 0, scaleWithEntity: true, floor: true, min: 4 },
  // a melting thing's drops: from its lower half, falling to the ground
  // water poured onto a thing (a watering can, a bucket): a stream of drops falling onto its top
  pour: { shape: 'drop', colors: ['#5fb7ff', '#9ad8ff', '#cfe9ff'], rate: 48, life: [0.35, 0.55], size: [0.07, 0.13], speed: [1.2, 2], dir: 'down', spread: 0.12, gravity: 6, grow: 0, drift: 0, origin: 'top', areaR: 0, floor: true, min: 10 },
  drip: { shape: 'drop', colors: ['#cfe9ff', '#e8f6ff', '#b8dcf5'], rate: 8, life: [0.6, 1], size: [0.06, 0.12], speed: [0.1, 0.4], dir: 'down', spread: 0.3, gravity: 6, grow: 0, drift: 0, origin: 'low', areaR: 0, scaleWithEntity: true, floor: true, min: 2 },
};

/** Room for this many particles at once: enough for a burning town (a house keeps about 250 alive, a person 15). */
export const CAPACITY = 12288;
/** At most this many new particles a frame (a burst of thousands of sources stays a bounded amount of JS). */
const MAX_SPAWN_PER_FRAME = 3000;

interface Emitter {
  key: string;
  name: string;
  spec: Spec;
  entityId?: string;
  pos?: Vec3;
  loop: boolean;
  remaining: number;
  acc: number;
  done: boolean;
  persistent: boolean;
}

/** How a source is drawn: its feet, height, width, depth and yaw (radians). `block`: a structure, whose fire
 *  comes from its walls and roof, not from a point in its middle. */
export interface EntityShape {
  pos: Vec3;
  h: number;
  w: number;
  d?: number;
  yaw?: number;
  block?: boolean;
}

const VERT = /* glsl */ `
attribute vec4 aStart;
attribute vec4 aVel;
attribute vec4 aShape;
attribute vec4 aLook;
attribute vec3 aCol0;
attribute vec3 aCol1;
uniform float uNow;
varying vec2 vUv;
varying vec4 vColor;
#include <fog_pars_vertex>
void main() {
	float age = uNow - aStart.w;
	float life = aVel.w;
	if ( age < 0.0 || age >= life ) {
		// not born yet or gone: outside the clip volume, so nothing is drawn
		gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 );
		vUv = vec2( 0.0 );
		vColor = vec4( 0.0 );
		return;
	}
	float t = age / life;
	float drag = aShape.w;
	float travel = drag > 0.0 ? ( 1.0 - exp( -drag * age ) ) / drag : age;
	vec3 p = aStart.xyz + aVel.xyz * travel;
	p.y -= 0.5 * aShape.z * age * age;
	float flags = aLook.y;
	float sway = mod( flags, 2.0 );
	float twinkle = mod( floor( flags / 2.0 ), 2.0 );
	float phase = aLook.x;
	p.x += sway * ( cos( phase ) - cos( age * 3.0 + phase ) ) * ( 0.4 / 3.0 );
	if ( flags >= 4.0 ) p.y = max( p.y, aLook.w );
	float size = aShape.x * ( 1.0 + aShape.y * t );
	size *= mix( 1.0, 0.7 + 0.5 * abs( sin( age * 14.0 + phase ) ), twinkle );
	float rot = phase + age * ( phase - 3.0 ) * 0.5;
	vec4 mvPosition = modelViewMatrix * vec4( p, 1.0 );
	vec2 corner = position.xy * size;
	float cr = cos( rot );
	float sr = sin( rot );
	mvPosition.xy += vec2( cr * corner.x - sr * corner.y, sr * corner.x + cr * corner.y );
	gl_Position = projectionMatrix * mvPosition;
	float cell = aLook.z;
	vec2 inCell = position.xy + 0.5;
	vUv = vec2( ( mod( cell, ${GRID}.0 ) + inCell.x ) / ${GRID}.0, ( ${GRID - 1}.0 - floor( cell / ${GRID}.0 ) + inCell.y ) / ${GRID}.0 );
	vColor = vec4( mix( aCol0, aCol1, t ), t < 0.7 ? 1.0 : 1.0 - ( t - 0.7 ) / 0.3 );
	#include <fog_vertex>
}
`;

const FRAG = /* glsl */ `
uniform sampler2D uAtlas;
varying vec2 vUv;
varying vec4 vColor;
#include <fog_pars_fragment>
void main() {
	vec4 tex = texture2D( uAtlas, vUv );
	float a = tex.a * vColor.a;
	if ( a < 0.02 ) discard;
	gl_FragColor = vec4( tex.rgb * vColor.rgb, a );
	#include <colorspace_fragment>
	#include <fog_fragment>
}
`;

/** The per-particle attributes, four floats each unless noted. */
interface Buffers {
  start: THREE.InstancedBufferAttribute; // x, y, z, birth time
  vel: THREE.InstancedBufferAttribute; // vx, vy, vz, life
  shape: THREE.InstancedBufferAttribute; // size, grow, gravity, drag
  look: THREE.InstancedBufferAttribute; // phase, flags (1 sway, 2 twinkle, 4 floor), atlas cell, floor height
  col0: THREE.InstancedBufferAttribute; // r, g, b (linear)
  col1: THREE.InstancedBufferAttribute;
}

/** Instanced GPU particles for the named effects. Emitters follow entities or sit at a position. */
export class ParticleSystem {
  private readonly emitters = new Map<string, Emitter>();
  private readonly buf: Buffers;
  private readonly geo = new THREE.InstancedBufferGeometry();
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly uNow = { value: 0 };
  /** The ring's next slot, how many were ever written, and the ranges written since the last upload. */
  private head = 0;
  private written = 0;
  private dirty: Array<[number, number]> = [];
  /** When the last living particle dies: nothing to draw after it (and no draw call). */
  private lastDeath = -Infinity;
  /** The share of their full rate sources got last frame (1 unless many burn at once), for tests and tuning. */
  share = 1;
  private readonly colors = new Map<string, THREE.Color>();
  private readonly ground: (x: number, z: number) => number;
  shake = 0;

  constructor(scene: THREE.Scene, ground: (x: number, z: number) => number = () => 0) {
    this.ground = ground;
    const quad = new THREE.PlaneGeometry(1, 1);
    this.geo.index = quad.index;
    this.geo.setAttribute('position', quad.getAttribute('position'));
    const attr = (size: number) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * size), size);
      a.setUsage(THREE.DynamicDrawUsage);
      return a;
    };
    this.buf = { start: attr(4), vel: attr(4), shape: attr(4), look: attr(4), col0: attr(3), col1: attr(3) };
    // every slot starts long dead
    for (let i = 0; i < CAPACITY; i++) this.buf.start.array[i * 4 + 3] = -1e9;
    this.geo.setAttribute('aStart', this.buf.start);
    this.geo.setAttribute('aVel', this.buf.vel);
    this.geo.setAttribute('aShape', this.buf.shape);
    this.geo.setAttribute('aLook', this.buf.look);
    this.geo.setAttribute('aCol0', this.buf.col0);
    this.geo.setAttribute('aCol1', this.buf.col1);
    this.geo.instanceCount = 0;
    const mat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uAtlas: { value: null } }]),
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      fog: true,
    });
    mat.uniforms.uNow = this.uNow;
    mat.uniforms.uAtlas.value = atlasTexture();
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.name = 'particles';
    // the particles are everywhere: never culled as one box, and drawn after the other see-through things
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  start(key: string, name: string, opts: { entityId?: string; pos?: Vec3; dur?: number; loop?: boolean; persistent?: boolean }): void {
    const spec = SPECS[name];
    if (!spec) return;
    if (this.emitters.has(key)) return;
    const loop = opts.loop ?? (opts.persistent ? true : false);
    this.emitters.set(key, {
      key,
      name,
      spec,
      entityId: opts.entityId,
      pos: opts.pos ? [...opts.pos] : undefined,
      loop,
      remaining: loop ? Infinity : (opts.dur ?? 2),
      acc: 0,
      done: false,
      persistent: !!opts.persistent,
    });
    if (name === 'explosion') this.shake = Math.max(this.shake, 0.7);
  }

  stop(key: string): void {
    this.emitters.delete(key);
  }

  stopEntity(entityId: string): void {
    for (const [k, em] of this.emitters) if (em.entityId === entityId) this.emitters.delete(k);
  }

  /** Keep looping emitters in step with each entity's persistent `effects` list. */
  syncPersistent(model: WorldModel): void {
    const wanted = new Set<string>();
    for (const e of model.entities.values()) {
      if (e.hidden || !e.effects.length) continue;
      for (const name of e.effects) {
        const key = `p:${e.id}:${name}`;
        wanted.add(key);
        if (!this.emitters.has(key)) this.start(key, name, { entityId: e.id, loop: true, persistent: true });
      }
    }
    for (const [k, em] of this.emitters) if (em.persistent && !wanted.has(k)) this.emitters.delete(k);
  }

  /** How many emitters are running (tests). */
  get emitterCount(): number {
    return this.emitters.size;
  }

  /** How many particles are alive now (tests and the dev tools; counts the ring, so call it sparingly). */
  liveCount(): number {
    const now = this.uNow.value;
    const s = this.buf.start.array;
    const v = this.buf.vel.array;
    let n = 0;
    for (let i = 0; i < Math.min(this.written, CAPACITY); i++) if (now - s[i * 4 + 3] < v[i * 4 + 3] && now >= s[i * 4 + 3]) n++;
    return n;
  }

  private readonly anchors = new Map<Emitter, { anchor: EntityShape; size: number; rate: number }>();
  private readonly shapes = new Map<string, EntityShape | null>();

  update(dt: number, shapeOf: (id: string) => EntityShape | null): void {
    this.shake = Math.max(0, this.shake - dt * 1.6);
    this.uNow.value += dt;
    // the ring is first in, first out: a slot comes round again after CAPACITY / (all the sources' rate) seconds,
    // whatever its particle's life, so the longest-lived running spec sets what the ring must hold. When that is
    // more than it holds, every source thins by the same share (and its particles grow a little to cover the gap)
    let totalRate = 0;
    let maxLife = 0;
    const anchors = this.anchors;
    anchors.clear();
    const shapes = this.shapes;
    shapes.clear();
    for (const [key, em] of this.emitters) {
      let anchor: EntityShape | null = null;
      if (em.entityId) {
        // fire and smoke on one thing share its shape this frame
        if (shapes.has(em.entityId)) anchor = shapes.get(em.entityId)!;
        else {
          anchor = shapeOf(em.entityId);
          shapes.set(em.entityId, anchor);
        }
      } else if (em.pos) anchor = { pos: em.pos, h: 1, w: 1 };
      if (!anchor) {
        this.emitters.delete(key);
        continue;
      }
      // how big its particles are drawn and how many it wants a second (effects like fire grow with their source)
      const k = em.spec.scaleWithEntity ? sourceScale(sizeOf(anchor)) : { size: 1, rate: 1 };
      const rate = em.spec.rate * k.rate;
      anchors.set(em, { anchor, size: k.size, rate });
      if (em.spec.rate > 0) {
        totalRate += rate;
        maxLife = Math.max(maxLife, em.spec.life[1]);
      }
    }
    const share = budgetShare(totalRate * maxLife, CAPACITY);
    this.share = share;
    const grow = thinnedSize(share);
    let budget = MAX_SPAWN_PER_FRAME;
    for (const [em, { anchor, size, rate: full }] of anchors) {
      const spec = em.spec;
      if (spec.burst && !em.done) {
        for (let i = 0; i < spec.burst; i++) this.spawn(em, anchor, size);
        budget -= spec.burst;
        em.done = true;
        em.remaining = Math.min(em.remaining, 0.05);
      } else if (spec.rate > 0) {
        const rate = sourceRate(full, share, spec.min ?? 1);
        em.acc += dt * rate;
        while (em.acc >= 1 && budget > 0) {
          em.acc -= 1;
          budget--;
          this.spawn(em, anchor, size * grow);
        }
        // a frame over the spawn budget drops the rest of its backlog rather than piling it into the next
        if (em.acc > 1) em.acc = 1;
      }
      em.remaining -= dt;
      if (em.remaining <= 0) this.emitters.delete(em.key);
    }
    this.flush();
    this.mesh.visible = this.uNow.value < this.lastDeath;
  }

  /** Write one new particle into the ring. `scaled` multiplies its size (its source's size, and thinning). */
  private spawn(em: Emitter, anchor: EntityShape, scaled: number): void {
    const spec = em.spec;
    const rnd = (a: number, b: number) => a + Math.random() * (b - a);
    const [x0, y0, z0] = anchor.pos;
    const w = anchor.w;
    const d = anchor.d ?? w;
    const yaw = anchor.yaw ?? 0;
    // a point across the thing, in its own frame (u across its width, v across its depth), turned by its yaw
    let u = rnd(-0.35, 0.35) * w;
    let v = rnd(-0.35, 0.35) * (anchor.d === undefined ? w * 0.4 : d);
    let y = y0;
    if (anchor.block && (spec.origin === 'mid' || spec.origin === 'top' || spec.origin === 'low')) {
      // a structure burns from its walls and roof: a point on its outside, more often on the walls
      if (spec.origin === 'top' || Math.random() < 0.35) {
        u = rnd(-0.45, 0.45) * w;
        v = rnd(-0.45, 0.45) * d;
        y = y0 + anchor.h * (spec.origin === 'top' ? rnd(0.85, 1.05) : rnd(0.6, 1));
      } else {
        const side = Math.random() * (w + d) * 2;
        if (side < w * 2) {
          u = rnd(-0.5, 0.5) * w;
          v = (side < w ? 0.5 : -0.5) * d;
        } else {
          u = (side < w * 2 + d ? 0.5 : -0.5) * w;
          v = rnd(-0.5, 0.5) * d;
        }
        y = y0 + anchor.h * rnd(spec.origin === 'low' ? 0.02 : 0.05, spec.origin === 'low' ? 0.3 : 0.75);
      }
    } else {
      switch (spec.origin) {
        case 'low':
          y = y0 + anchor.h * rnd(0.05, 0.35);
          break;
        case 'mid':
          y = y0 + anchor.h * rnd(0.25, 0.6);
          break;
        case 'top':
          y = y0 + anchor.h * rnd(0.9, 1.05);
          break;
        case 'above':
          y = y0 + anchor.h + 5 + rnd(0, 1.5);
          u = rnd(-spec.areaR, spec.areaR);
          v = rnd(-spec.areaR, spec.areaR);
          break;
        case 'area':
          u = rnd(-spec.areaR, spec.areaR);
          v = rnd(-spec.areaR, spec.areaR);
          break;
        case 'base':
        default:
          y = y0 + 0.05;
          break;
      }
    }
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const x = x0 + u * cy + v * sy;
    const z = z0 - u * sy + v * cy;
    const speed = rnd(spec.speed[0], spec.speed[1]);
    const a = Math.random() * Math.PI * 2;
    const sp = spec.spread;
    let vx: number, vy: number, vz: number;
    switch (spec.dir) {
      case 'down':
        [vx, vy, vz] = [Math.cos(a) * speed * sp, -speed, Math.sin(a) * speed * sp];
        break;
      case 'out': {
        const up = Math.random() * sp;
        [vx, vy, vz] = [Math.cos(a) * speed, speed * up * 0.8, Math.sin(a) * speed];
        break;
      }
      case 'spray':
        [vx, vy, vz] = [Math.cos(a) * speed * sp, -speed * 0.5, Math.sin(a) * speed * sp];
        break;
      case 'up':
      default:
        [vx, vy, vz] = [Math.cos(a) * speed * sp + rnd(-spec.drift, spec.drift), speed, Math.sin(a) * speed * sp];
        break;
    }
    // fire on something big rises faster (its flames are taller)
    if (spec.scaleWithEntity && spec.dir === 'up') vy *= Math.sqrt(scaled);
    const life = rnd(spec.life[0], spec.life[1]);
    const i = this.head;
    this.head = (this.head + 1) % CAPACITY;
    this.written++;
    this.mark(i);
    const now = this.uNow.value;
    this.lastDeath = Math.max(this.lastDeath, now + life);
    const b = this.buf;
    const phase = Math.random() * 6.28;
    const flags = (spec.sway ? 1 : 0) + (spec.twinkle ? 2 : 0) + (spec.floor ? 4 : 0);
    set4(b.start.array as Float32Array, i, x, y, z, now);
    set4(b.vel.array as Float32Array, i, vx, vy, vz, life);
    set4(b.shape.array as Float32Array, i, rnd(spec.size[0], spec.size[1]) * scaled, spec.grow, spec.gravity, spec.drag ?? 0);
    set4(b.look.array as Float32Array, i, phase, flags, SHAPES.indexOf(spec.shape), this.ground(x, z) + 0.02);
    const c0 = this.color(pick(spec.colors));
    const c1 = spec.end ? this.color(pick(spec.end)) : c0;
    set3(b.col0.array as Float32Array, i, c0.r, c0.g, c0.b);
    set3(b.col1.array as Float32Array, i, c1.r, c1.g, c1.b);
  }

  private color(hex: string): THREE.Color {
    let c = this.colors.get(hex);
    if (!c) {
      c = new THREE.Color(hex);
      this.colors.set(hex, c);
    }
    return c;
  }

  /** Note a written slot, growing the last range when it follows on. */
  private mark(i: number): void {
    const last = this.dirty[this.dirty.length - 1];
    if (last && last[0] + last[1] === i) last[1]++;
    else this.dirty.push([i, 1]);
  }

  /** Upload just the slots written this frame. */
  private flush(): void {
    if (!this.dirty.length) return;
    this.geo.instanceCount = Math.min(CAPACITY, this.written);
    for (const a of Object.values(this.buf) as THREE.InstancedBufferAttribute[]) {
      for (const [from, n] of this.dirty) a.addUpdateRange(from * a.itemSize, n * a.itemSize);
      a.needsUpdate = true;
    }
    this.dirty = [];
  }
}

function set4(a: Float32Array, i: number, x: number, y: number, z: number, w: number): void {
  a[i * 4] = x;
  a[i * 4 + 1] = y;
  a[i * 4 + 2] = z;
  a[i * 4 + 3] = w;
}

function set3(a: Float32Array, i: number, x: number, y: number, z: number): void {
  a[i * 3] = x;
  a[i * 3 + 1] = y;
  a[i * 3 + 2] = z;
}

function pick<T>(list: T[]): T {
  return list[Math.floor(Math.random() * list.length)];
}

function sizeOf(a: EntityShape): { h: number; w: number; d: number } {
  return { h: a.h, w: a.w, d: a.d ?? a.w };
}

/** Every shape drawn once into a 4 × 4 atlas: white paper with a dark ink outline, coloured per particle. */
let atlas: THREE.Texture | null = null;
function atlasTexture(): THREE.Texture {
  if (atlas) return atlas;
  const c = document.createElement('canvas');
  c.width = CELL * GRID;
  c.height = CELL * GRID;
  const ctx = c.getContext('2d')!;
  SHAPES.forEach((shape, n) => {
    ctx.save();
    ctx.translate((n % GRID) * CELL, Math.floor(n / GRID) * CELL);
    drawShape(ctx, shape);
    ctx.restore();
  });
  atlas = new THREE.CanvasTexture(c);
  atlas.colorSpace = THREE.SRGBColorSpace;
  return atlas;
}

function drawShape(ctx: CanvasRenderingContext2D, shape: Shape): void {
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#2b2b2b';
  ctx.lineWidth = 5;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  switch (shape) {
    case 'drop':
      ctx.moveTo(32, 6);
      ctx.bezierCurveTo(44, 24, 54, 34, 54, 42);
      ctx.arc(32, 42, 22, 0, Math.PI, false);
      ctx.bezierCurveTo(10, 34, 20, 24, 32, 6);
      break;
    case 'flame':
      ctx.moveTo(32, 4);
      ctx.bezierCurveTo(50, 22, 58, 34, 54, 46);
      ctx.bezierCurveTo(50, 60, 14, 60, 10, 46);
      ctx.bezierCurveTo(6, 34, 20, 26, 32, 4);
      break;
    case 'star':
      for (let i = 0; i < 10; i++) {
        const r = i % 2 ? 12 : 28;
        const ang = (i / 10) * Math.PI * 2 - Math.PI / 2;
        ctx.lineTo(32 + Math.cos(ang) * r, 32 + Math.sin(ang) * r);
      }
      ctx.closePath();
      break;
    case 'spark':
      // a small four-pointed glint
      for (let i = 0; i < 8; i++) {
        const r = i % 2 ? 7 : 26;
        const ang = (i / 8) * Math.PI * 2 - Math.PI / 2;
        ctx.lineTo(32 + Math.cos(ang) * r, 32 + Math.sin(ang) * r);
      }
      ctx.closePath();
      ctx.lineWidth = 3;
      break;
    case 'heart':
      ctx.moveTo(32, 56);
      ctx.bezierCurveTo(4, 36, 8, 10, 32, 20);
      ctx.bezierCurveTo(56, 10, 60, 36, 32, 56);
      break;
    case 'flake':
      for (let i = 0; i < 6; i++) {
        const ang = (i / 6) * Math.PI * 2;
        ctx.moveTo(32, 32);
        ctx.lineTo(32 + Math.cos(ang) * 26, 32 + Math.sin(ang) * 26);
      }
      ctx.lineWidth = 6;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#2b2b2b';
      ctx.stroke();
      return;
    case 'flash':
      ctx.arc(32, 32, 28, 0, Math.PI * 2);
      break;
    case 'puff':
    case 'dust':
    default:
      ctx.arc(22, 36, 14, 0, Math.PI * 2);
      ctx.arc(34, 26, 16, 0, Math.PI * 2);
      ctx.arc(44, 38, 13, 0, Math.PI * 2);
      break;
  }
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
}

/** How an entity is drawn, for its effects: a structure by its bounds (and its yaw), anything else by its size. */
export function shapeOfEntity(model: WorldModel, id: string): EntityShape | null {
  const e = model.get(id);
  if (!e || e.hidden) return null;
  const pos = model.renderPos(e);
  if (e.structure) {
    const b = e.structure.bounds;
    return { pos, h: b.h * e.scale, w: b.w * e.scale, d: b.d * e.scale, yaw: ((e.yaw ?? 0) * Math.PI) / 180, block: true };
  }
  const fig = figureFor(e.word);
  // a burning candle's flame sits on what is left of it
  const shrink = e.sim?.used ? shrinkOf(e, entityProps(e)) : 0;
  return { pos, h: renderHeight(e) * (1 - shrink), w: renderWidth(e), ...(fig ? { d: 2 * fig.halfD * e.scale, yaw: ((model.renderYaw(e) ?? 0) * Math.PI) / 180 } : {}) };
}
