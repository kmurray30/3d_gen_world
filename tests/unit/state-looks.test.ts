import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { easeLevels, isBare, lookLevels, noLook } from '../../src/client/render/look-levels';
import { addLooks, makeLookUniforms, StateLook } from '../../src/client/render/looks';
import { tinted } from '../../src/client/render/tint';
import { budgetShare, fadeAt, particleAt, sourceRate, sourceScale, thinnedSize } from '../../src/client/render/particle-math';

describe('state look levels (design §2.5)', () => {
  it('reads the meters, clamped to 0..1', () => {
    const l = lookLevels({ sim: { brown: 0.5, char: 1.4, wet: -1, frost: 0.25, melt: 0.8 }, state: {} }, true);
    expect(l).toMatchObject({ brown: 0.5, char: 1, wet: 0, frost: 0.25, melt: 0.8 });
  });

  it('takes mirrored states as a floor, so a thing made wet without the kernel still looks wet', () => {
    const l = lookLevels({ state: { wet: true, frozen: true, toasted: true } }, true);
    expect(l.wet).toBeGreaterThan(0.5);
    expect(l.frost).toBe(1);
    expect(l.brown).toBe(0.5);
    // a meter above the floor wins
    expect(lookLevels({ sim: { wet: 0.9 }, state: { wet: true } }, true).wet).toBe(0.9);
  });

  it('glows embers in the char only while it burns', () => {
    expect(lookLevels({ sim: { char: 0.5 }, state: { on_fire: true } }, true).ember).toBe(1);
    expect(lookLevels({ sim: { char: 0.5 }, state: {} }, true).ember).toBe(0);
    expect(lookLevels({ sim: {}, state: { on_fire: true } }, true).ember).toBe(0);
  });

  it('the kernel switch off turns every look to nothing', () => {
    const l = lookLevels({ sim: { brown: 1, char: 1, wet: 1, frost: 1, melt: 1 }, state: { on_fire: true, wet: true } }, false);
    expect(isBare(l)).toBe(true);
  });

  it('eases toward the wanted levels and settles on them', () => {
    const shown = noLook();
    const want = { ...noLook(), melt: 1 };
    expect(easeLevels(shown, want, 1 / 60)).toBe(true);
    expect(shown.melt).toBeGreaterThan(0);
    expect(shown.melt).toBeLessThan(1);
    for (let i = 0; i < 200; i++) easeLevels(shown, want, 1 / 60);
    expect(shown.melt).toBe(1);
    expect(easeLevels(shown, want, 1 / 60)).toBe(false);
  });
});

describe('state look shader step', () => {
  const compile = (m: THREE.Material) => {
    const lib = m instanceof THREE.MeshToonMaterial ? THREE.ShaderLib.toon : m instanceof THREE.MeshLambertMaterial ? THREE.ShaderLib.lambert : THREE.ShaderLib.basic;
    const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader };
    m.onBeforeCompile(shader as never, null as never);
    return shader;
  };

  it('adds the uniforms and the code to every kind of material the looks draw with', () => {
    for (const m of [tinted(new THREE.MeshBasicMaterial()), tinted(new THREE.MeshToonMaterial()), tinted(new THREE.MeshLambertMaterial()), tinted(new THREE.LineBasicMaterial())]) {
      const u = makeLookUniforms();
      addLooks(m, u);
      const s = compile(m);
      for (const k of ['uBrown', 'uChar', 'uWet', 'uFrost', 'uMelt', 'uTime']) expect(s.uniforms[k]).toBe(u[k as keyof typeof u]);
      expect(s.vertexShader).not.toContain('#include <project_vertex>');
      expect(s.vertexShader).toContain('uMelt * 0.60');
      expect(s.fragmentShader).toContain('uChar');
      // the time-of-day tint is still there, after the looks
      expect(s.fragmentShader).toContain('uTint');
      expect(s.fragmentShader.indexOf('uBrown > 0.0')).toBeLessThan(s.fragmentShader.indexOf('gl_FragColor.rgb *= uTint'));
    }
  });

  it('keeps one program cache key whatever the levels, so no new shader programs', () => {
    const a = tinted(new THREE.MeshBasicMaterial());
    const b = tinted(new THREE.MeshBasicMaterial());
    const la = new StateLook();
    const lb = new StateLook();
    la.add([a]);
    lb.add([b]);
    la.update({ sim: { char: 0.7 }, state: { on_fire: true } }, [0, 0, 0], 2, 1);
    lb.update({ sim: { melt: 0.8, wet: 0.3 }, state: {} }, [0, 0, 0], 2, 1);
    expect(a.customProgramCacheKey()).toBe(b.customProgramCacheKey());
    expect(la.uniforms.uChar.value).toBeCloseTo(0.7);
    expect(lb.uniforms.uMelt.value).toBeCloseTo(0.8);
    expect(la.uniforms.uMelt.value).toBe(0);
  });

  it('adding the looks twice is harmless', () => {
    const m = tinted(new THREE.MeshBasicMaterial());
    const look = new StateLook();
    look.add([m]);
    const key = m.customProgramCacheKey();
    look.add([m]);
    expect(m.customProgramCacheKey()).toBe(key);
    expect(key.split('+').filter((k) => k === 'looks')).toHaveLength(1);
  });
});

describe('particle arithmetic', () => {
  it('scales a source: a slice of bread burns small, a house big and fast', () => {
    const bread = sourceScale({ h: 0.12, w: 0.11, d: 0.02 });
    const person = sourceScale({ h: 1.7, w: 0.5, d: 0.3 });
    const house = sourceScale({ h: 5, w: 8, d: 6 });
    expect(bread.size).toBeLessThan(person.size);
    expect(person.size).toBeLessThan(house.size);
    expect(house.rate).toBeGreaterThan(person.rate * 5);
    expect(bread.size).toBeLessThan(0.5);
  });

  it('shares one budget evenly when many things burn, and never drops a source', () => {
    expect(budgetShare(1000, 12288)).toBe(1);
    const share = budgetShare(100000, 12288);
    expect(share).toBeLessThan(0.2);
    expect(share).toBeGreaterThan(0);
    // a source's rate under a thin budget keeps a floor
    expect(sourceRate(22, share, 3)).toBe(3);
    expect(sourceRate(22, 1, 3)).toBe(22);
    // a floor never raises a source above its own full rate
    expect(sourceRate(2, 0.01, 3)).toBe(2);
    // thinned-out particles grow, a little
    expect(thinnedSize(1)).toBe(1);
    expect(thinnedSize(0.25)).toBeCloseTo(1.8);
  });

  it('a particle rises, slows with drag, falls with gravity and rests on its floor', () => {
    const smoke = { start: [0, 1, 0] as [number, number, number], vel: [0, 1, 0] as [number, number, number], gravity: 0, drag: 0.5, phase: 0, sway: false, floor: null };
    const [, y1] = particleAt(smoke, 1);
    const [, y2] = particleAt(smoke, 2);
    expect(y1).toBeGreaterThan(1);
    expect(y2 - y1).toBeLessThan(y1 - 1);
    const drop = { start: [0, 2, 0] as [number, number, number], vel: [1, 0, 0] as [number, number, number], gravity: 6, drag: 0, phase: 0, sway: false, floor: 0.02 };
    expect(particleAt(drop, 0.5)[1]).toBeCloseTo(2 - 0.75);
    expect(particleAt(drop, 3)[1]).toBe(0.02);
    expect(particleAt(drop, 0.5)[0]).toBeCloseTo(0.5);
  });

  it('fades over the last 30% of its life', () => {
    expect(fadeAt(0)).toBe(1);
    expect(fadeAt(0.7)).toBe(1);
    expect(fadeAt(0.85)).toBeCloseTo(0.5);
    expect(fadeAt(1)).toBe(0);
  });
});
