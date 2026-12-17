/**
 * Looks for states (design §2.5): toast colour, char, wetness, frost and melt drawn by the materials a thing
 * already owns. Every material of a figure, a cutout or a structure gets the same shader step, with one constant
 * program cache key, so a level changing never builds a shader program or adds a draw call: only uniforms move.
 * Each view keeps one set of uniforms shared by all its materials, so a level is set once per thing, not per mesh.
 */
import * as THREE from 'three';
import type { Entity, Vec3 } from '../../shared/types';
import { chainShaderHook } from './tint';
import { easeLevels, isBare, lookLevels, noLook, type LookLevels } from './look-levels';

/** Seconds, for the embers' flicker; the scene moves it each frame (one uniform shared by every material). */
export const LOOK_TIME = { value: 0 };

/** The world's kernel switch (rules.kernel); the scene sets it each frame. Off, every look goes to nothing. */
let looksOn = true;
export function setLooksEnabled(on: boolean): void {
  looksOn = on;
}

/** How much a melt squashes a thing toward its base (design §2.5: y' = y − uMelt·k·(y − yBase)). */
export const MELT_SAG = 0.6;
/** And how much it spreads at the base (x' = x·(1 + 0.6·uMelt·(1 − y/H))). */
export const MELT_SPREAD = 0.6;

export interface LookUniforms {
  uBrown: { value: number };
  uChar: { value: number };
  uWet: { value: number };
  uFrost: { value: number };
  uMelt: { value: number };
  uEmber: { value: number };
  uShrink: { value: number };
  uCrack: { value: number };
  uTime: { value: number };
  /** The thing's base (its feet, in world space) and its height in metres: melt sags toward the base, and the
   *  char and frost patterns are laid out in the thing's own size. */
  uLookBase: { value: THREE.Vector3 };
  uLookH: { value: number };
}

export function makeLookUniforms(): LookUniforms {
  return {
    uBrown: { value: 0 },
    uChar: { value: 0 },
    uWet: { value: 0 },
    uFrost: { value: 0 },
    uMelt: { value: 0 },
    uEmber: { value: 0 },
    uShrink: { value: 0 },
    uCrack: { value: 0 },
    uTime: LOOK_TIME,
    uLookBase: { value: new THREE.Vector3() },
    uLookH: { value: 1 },
  };
}

/** A colour as the shader sees it before output: linear, written out as a GLSL vec3. */
function lin(hex: string, k = 1): string {
  const c = new THREE.Color(hex);
  return `vec3(${(c.r * k).toFixed(4)}, ${(c.g * k).toFixed(4)}, ${(c.b * k).toFixed(4)})`;
}

const HEAD = `uniform float uBrown;
uniform float uChar;
uniform float uWet;
uniform float uFrost;
uniform float uMelt;
uniform float uEmber;
uniform float uShrink;
uniform float uCrack;
uniform float uTime;
uniform vec3 uLookBase;
uniform float uLookH;
varying vec3 vLookPos;
`;

// the vertex position in world space, sagged by the melt about the thing's base; the same steps as three's
// project_vertex otherwise (instancing and batching included)
const PROJECT = `vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
	mvPosition = batchingMatrix * mvPosition;
#endif
#ifdef USE_INSTANCING
	mvPosition = instanceMatrix * mvPosition;
#endif
vec4 lookW = modelMatrix * mvPosition;
if ( uMelt > 0.0 || uShrink > 0.0 ) {
	float lookH = max( uLookH, 1e-3 );
	float lookY = lookW.y - uLookBase.y;
	float lookT = clamp( lookY / lookH, 0.0, 1.0 );
	lookW.y = uLookBase.y + lookY * ( 1.0 - uMelt * ${MELT_SAG.toFixed(2)} ) * ( 1.0 - uShrink );
	lookW.xz = uLookBase.xz + ( lookW.xz - uLookBase.xz ) * ( 1.0 + ${MELT_SPREAD.toFixed(2)} * uMelt * ( 1.0 - lookT ) );
	mvPosition = viewMatrix * lookW;
} else {
	mvPosition = modelViewMatrix * mvPosition;
}
vLookPos = lookW.xyz;
gl_Position = projectionMatrix * mvPosition;
`;

const NOISE = `float lookHash( vec3 p ) {
	p = fract( p * 0.3183099 + 0.1 );
	p *= 17.0;
	return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) );
}
float lookNoise( vec3 x ) {
	vec3 i = floor( x );
	vec3 f = fract( x );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( mix( lookHash( i ), lookHash( i + vec3( 1, 0, 0 ) ), f.x ), mix( lookHash( i + vec3( 0, 1, 0 ) ), lookHash( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
		mix( mix( lookHash( i + vec3( 0, 0, 1 ) ), lookHash( i + vec3( 1, 0, 1 ) ), f.x ), mix( lookHash( i + vec3( 0, 1, 1 ) ), lookHash( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z );
}
`;

// sun direction (toward the light), as the scene's sun sits: the wet sheen catches it
const SUN = new THREE.Vector3(-6, 10, 7).normalize();

// after the material's own colour is worked out (linear), before the time-of-day tint and fog: a burnt thing is
// dark at noon and at night alike, but the tint still darkens it at night
const COLOUR = `if ( uBrown + uChar + uWet + uFrost + uCrack > 0.0 ) {
	vec3 c = gl_FragColor.rgb;
	float luma = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
	vec3 q = ( vLookPos - uLookBase ) / max( uLookH, 0.05 );
	float n = lookNoise( q * 5.0 );
	float n2 = lookNoise( q * 13.0 + 7.0 );
	if ( uBrown > 0.0 ) {
		// toast: golden first, then deep brown; patchy, as a toaster browns
		float b = clamp( uBrown * ( 0.8 + 0.4 * n ), 0.0, 1.2 );
		vec3 gold = ${lin('#d89a4a')} * ( 0.55 + 0.75 * luma );
		vec3 dark = ${lin('#5a3418')} * ( 0.7 + 0.5 * luma );
		vec3 toast = mix( gold, dark, smoothstep( 0.5, 1.05, b ) );
		c = mix( c, toast, smoothstep( 0.0, 0.5, b ) * 0.9 );
	}
	if ( uChar > 0.0 ) {
		// char: toward coal, unevenly, with embers creeping through it while it burns
		float k = smoothstep( 0.0, 1.0, uChar * ( 0.75 + 0.5 * n ) );
		vec3 coal = ${lin('#1c1714')} * ( 0.55 + 0.9 * n2 );
		c = mix( c, coal, k * 0.97 );
		float glow = uEmber * k * smoothstep( 0.55, 0.95, lookNoise( q * 9.0 + vec3( 0.0, -uTime * 0.35, uTime * 0.1 ) ) );
		glow *= 0.65 + 0.35 * sin( uTime * 6.0 + n2 * 12.0 );
		c += ${lin('#ff6a1a')} * glow * 1.6;
	}
	if ( uWet > 0.0 ) {
		// wet: darker and a little richer, with a sheen where the sun catches it (a facet normal from the
		// screen-space slope of the position works in every material, lit or not)
		c = mix( c, c * c * 1.15, uWet * 0.55 ) * ( 1.0 - 0.3 * uWet );
		// (lines and points have no facet: their cross product is zero, and normalize would make NaN)
		vec3 fx = cross( dFdx( vLookPos ), dFdy( vLookPos ) );
		vec3 nrm = dot( fx, fx ) > 1e-20 ? normalize( fx ) : normalize( cameraPosition - vLookPos );
		vec3 v = normalize( cameraPosition - vLookPos );
		if ( dot( nrm, v ) < 0.0 ) nrm = -nrm;
		float spec = pow( max( dot( reflect( -v, nrm ), vec3( ${SUN.x.toFixed(4)}, ${SUN.y.toFixed(4)}, ${SUN.z.toFixed(4)} ) ), 0.0 ), 18.0 );
		float rim = pow( 1.0 - abs( dot( nrm, v ) ), 4.0 );
		c += vec3( 0.85, 0.92, 1.0 ) * uWet * ( spec * 0.45 + rim * 0.12 );
	}
	if ( uFrost > 0.0 ) {
		// frost: a whitish-blue rime, thicker in patches, with a few glints
		float f = clamp( uFrost * ( 0.8 + 0.35 * n ), 0.0, 1.0 );
		c = mix( c, ${lin('#dcefff')} * ( 0.8 + 0.3 * luma ), f * 0.7 );
		c += vec3( 0.55, 0.75, 1.0 ) * f * smoothstep( 0.82, 0.9, lookNoise( q * 40.0 ) ) * 0.5;
	}
	if ( uCrack > 0.0 ) {
		// broken: a cracked look, dark where it is lit-up glass (a dead screen goes black) and pale crack lines
		// zig-zagging across it, thinner and fainter between the main ones
		c *= 1.0 - 0.35 * uCrack * smoothstep( 0.5, 0.9, luma );
		float k1 = abs( lookNoise( q * 7.0 + vec3( 3.1, 0.0, 1.7 ) ) - 0.5 );
		float k2 = abs( lookNoise( q * 19.0 + vec3( 0.0, 5.3, 2.2 ) ) - 0.5 );
		float line = max( 1.0 - smoothstep( 0.0, 0.025, k1 ), 0.6 * ( 1.0 - smoothstep( 0.0, 0.015, k2 ) ) );
		c = mix( c, vec3( 0.92, 0.95, 1.0 ), uCrack * line * 0.85 );
	}
	gl_FragColor.rgb = c;
}
`;

/** Give a material the state looks, driven by these uniforms. Once per material; before it is first drawn. */
export function addLooks(m: THREE.Material, u: LookUniforms): void {
  if (m.userData.looks === u) return;
  if (m.userData.looks) return; // already driven by another view's uniforms: a shared material keeps its first
  m.userData.looks = u;
  chainShaderHook(m, 'looks', (shader) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = HEAD + shader.vertexShader.replace('#include <project_vertex>', PROJECT);
    shader.fragmentShader = HEAD + NOISE + shader.fragmentShader.replace('#include <opaque_fragment>', `#include <opaque_fragment>\n${COLOUR}`);
  });
}

/**
 * One thing's looks: its uniforms (shared by all its materials) and the levels shown, eased toward the entity's
 * meters. A thing with no look and none wanted costs one check a frame.
 */
export class StateLook {
  readonly uniforms = makeLookUniforms();
  private readonly shown = noLook();
  private readonly want = noLook();
  private bare = true;

  /** Give these materials the looks (idempotent: safe to call again with the same ones). */
  add(mats: Iterable<THREE.Material>): void {
    for (const m of mats) addLooks(m, this.uniforms);
  }

  /** Follow the entity's meters. `base` is where its feet are drawn and `height` its drawn height in metres. */
  update(e: Pick<Entity, 'sim' | 'state'> & { word?: string }, base: Vec3, height: number, dt: number): void {
    if (this.bare && !e.sim && !hasStateLook(e.state)) return;
    lookLevels(e, looksOn, this.want);
    if (!easeLevels(this.shown, this.want, dt) && this.bare) return;
    const u = this.uniforms;
    const s = this.shown;
    u.uBrown.value = s.brown;
    u.uChar.value = s.char;
    u.uWet.value = s.wet;
    u.uFrost.value = s.frost;
    u.uMelt.value = s.melt;
    u.uEmber.value = s.ember;
    u.uShrink.value = s.shrink;
    u.uCrack.value = s.crack;
    u.uLookBase.value.set(base[0], base[1], base[2]);
    u.uLookH.value = Math.max(0.01, height);
    this.bare = isBare(s);
  }

  /** The levels shown now (tests and the dev tools read them). */
  get levels(): Readonly<LookLevels> {
    return this.shown;
  }
}

function hasStateLook(st: Entity['state']): boolean {
  return st.toasted === true || st.wet === true || st.frozen === true || st.melted === true || st.broken === true || st.charred === true || st.burst === true;
}
