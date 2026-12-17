/**
 * The first-person arms as the app drives them (first-person.ts):
 *
 * - A click or a tap is on the arms only where they are drawn, as they are drawn, in every look: riding the camera
 *   as it is at the tap, not where they were last drawn; on the cel look's ink round them; not on the cel figure's
 *   pick box (a box round the whole figure, never drawn, which on a phone stands in front of the eye), nor near
 *   origami's crease lines; never while they are hidden.
 * - Their stance is worked out for the screen's exact shape, but not on every frame of a window being dragged to a
 *   new size: once, when it has settled, for the shape it ended at.
 * - Their cel model is made, and never the coarse one for far away (they are never far away).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import '../../src/shared/figure/catalog/index';
import { figureFor } from '../../src/shared/figure/items';
import { sculpt } from '../../src/shared/figure/sculpt';
import type { Figure } from '../../src/shared/figure/types';
import type { Entity } from '../../src/shared/types';
import { armStance } from '../../src/shared/figure/arm-stance';
import { FigureView } from '../../src/client/render/figure/view';
import { FirstPersonArms, SETTLE } from '../../src/client/render/first-person';

// every stance worked out, counted (and still worked out)
vi.mock('../../src/shared/figure/arm-stance', async (importOriginal) => {
  const m = await importOriginal<typeof import('../../src/shared/figure/arm-stance')>();
  return { ...m, armStance: vi.fn(m.armStance) };
});

/** The sculpt workers, here: what each is asked to make, made as a worker makes it and answered on a later turn. */
class SculptWorker {
  static asked: string[] = [];
  static busy = 0;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  postMessage(m: { fig: Figure; detail: number; id: string }): void {
    SculptWorker.asked.push(m.id);
    SculptWorker.busy++;
    setTimeout(() => {
      SculptWorker.busy--;
      this.onmessage?.({ data: { key: m.id, sculpt: sculpt(m.fig, { detail: m.detail }), ms: 0 } });
    });
  }
}

/** Every model asked for made (and what was waiting for a worker asked for and made too). */
async function sculpted(): Promise<void> {
  do await new Promise((r) => setTimeout(r, 5));
  while (SculptWorker.busy);
}

beforeAll(() => {
  vi.stubGlobal('Worker', SculptWorker);
  // the cel look's ground shadow is painted on a canvas (the arms go without it): a canvas that draws nothing
  const paint = new Proxy({}, { get: () => () => {} });
  vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => paint }) });
});
afterAll(() => vi.unstubAllGlobals());

const you = (word: string): Entity => ({ id: 'player', word, label: 'you', sprite: { file: `${word}.webp`, w: 100, h: 300 }, pos: [0, 0, 0], flip: false, scale: 1, heightM: 1.5, tilt: 0, state: {}, effects: [], kind: 'human', solid: true, massClass: 'medium', huge: false, createdAt: 0 });

/** The camera where the scene leaves it after drawing a frame. */
function place(c: THREE.PerspectiveCamera, pos: [number, number, number], yaw: number, pitch: number): void {
  c.position.set(...pos);
  c.rotation.set(pitch, yaw, 0, 'YXZ');
  c.updateProjectionMatrix();
  c.updateMatrixWorld();
}

/** The world's camera, somewhere in the world and turned: a laptop's screen, or a phone's held upright. */
function camera(phone = false): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(phone ? 80 : 70, phone ? 390 / 844 : 16 / 9, 0.05, 400);
  place(c, [4, 1.6, -3], 2.1, -0.2);
  return c;
}

const firstPerson = (c: THREE.PerspectiveCamera) => new FirstPersonArms(c, new THREE.Texture(), [new THREE.AmbientLight()]);

/** A slice of bread, carried in both hands: both hands up in their spots (empty, they rest out of sight). */
const bread: Entity = { ...you('slice of bread'), id: 'bread', label: 'bread', kind: 'object', heightM: 0.02, solid: false, massClass: 'light' };

/** A frame of first person: the arms of `word` in `look`, carrying a slice of bread in both hands, shown or not,
 *  `dt` seconds after the last. */
function frame(arms: FirstPersonArms, c: THREE.PerspectiveCamera, word: string, look: string, show = true, dt = 1 / 60): void {
  arms.update(you(word), look, show, false, { pos: [c.position.x, c.position.y, c.position.z], yaw: c.rotation.y, pitch: c.rotation.x }, dt, {}, { item: bread, both: true });
}

describe('first-person arms', () => {
  it('a tap is on them only where they are drawn, as they are drawn', async () => {
    const c = camera(true);
    const arms = firstPerson(c);
    const drawing = (arms as unknown as { scene: THREE.Scene }).scene;
    // the cel look: the 3D figure stands in until the sculpted model comes, then that
    frame(arms, c, 'boy', 'cel');
    await sculpted();
    frame(arms, c, 'boy', 'cel');
    let skins = 0;
    drawing.traverse((o) => (skins += (o as THREE.SkinnedMesh).isSkinnedMesh ? 1 : 0));
    expect(skins, 'the sculpted model is in').toBeGreaterThan(0);

    // the middle of the view is clear of them, though a ray taking in everything finds there the pick box round the
    // whole figure, never drawn (on a phone it stands in front of the eye)
    expect(arms.covers(0, 0)).toBe(false);
    const naive = new THREE.Raycaster();
    naive.setFromCamera(new THREE.Vector2(0, 0), c);
    expect(naive.intersectObject(drawing, true).length).toBeGreaterThan(0);
    for (const [x, y] of [[-0.95, 0.95], [0.95, 0.95], [0, 0.6], [0.95, 0]]) expect(arms.covers(x, y), `${x}, ${y}`).toBe(false);

    // the wrists, where they are drawn: low on either side
    const wrists = ['handL', 'handR'].map((name) => {
      const p = drawing.getObjectByName(name)!.getWorldPosition(new THREE.Vector3()).project(c);
      return [p.x, p.y] as const;
    });
    for (const [x, y] of wrists) {
      expect(Math.abs(x)).toBeGreaterThan(0.1);
      expect(y).toBeLessThan(-0.1);
      expect(y).toBeGreaterThan(-1);
      expect(arms.covers(x, y), `${x}, ${y}`).toBe(true);
    }

    // the player turns and steps between frames: a tap before the next frame finds the hands where they will be
    // drawn, riding the camera, not where they were
    place(c, [-7, 2.4, 11], -0.9, 0.3);
    for (const [x, y] of wrists) expect(arms.covers(x, y), `${x}, ${y}`).toBe(true);

    // hidden (the view out of first person): not there at all
    frame(arms, c, 'boy', 'cel', false);
    for (const [x, y] of wrists) expect(arms.covers(x, y)).toBe(false);
  });

  it('a tap is on them only where they are drawn in the toon and origami looks too', async () => {
    const c = camera(true);
    // the wrists, where the cel look draws them (its skin's bones are named for the parts; every look stands the
    // arms the same)
    const cel = firstPerson(c);
    frame(cel, c, 'boy', 'cel');
    await sculpted();
    frame(cel, c, 'boy', 'cel');
    cel.covers(0, 0);
    const drawing = (cel as unknown as { scene: THREE.Scene }).scene;
    const wrists = ['handL', 'handR'].map((name) => drawing.getObjectByName(name)!.getWorldPosition(new THREE.Vector3()).project(c));
    for (const look of ['toon', 'origami']) {
      const arms = firstPerson(c);
      frame(arms, c, 'boy', look);
      // the middle and the top corners are clear (origami's crease lines, which a ray takes in from a metre away, do
      // not count); the wrists are on the arms
      for (const [x, y] of [[0, 0], [-0.95, 0.95], [0.95, 0.95]]) expect(arms.covers(x, y), `${look} ${x}, ${y}`).toBe(false);
      for (const w of wrists) expect(arms.covers(w.x, w.y), `${look} ${w.x}, ${w.y}`).toBe(true);
    }
  });

  it("a tap on the ink round the cel look's arms is on them", async () => {
    const c = camera();
    const arms = firstPerson(c);
    const drawing = (arms as unknown as { scene: THREE.Scene }).scene;
    frame(arms, c, 'boy', 'cel');
    await sculpted();
    frame(arms, c, 'boy', 'cel');
    // what a ray finds at the meshes themselves, drawn ones only: the skin, and the outline's mesh as it is before its
    // shader pushes it out into ink
    const ray = new THREE.Raycaster();
    const bare = (x: number, y: number) => {
      arms.covers(x, y);
      ray.setFromCamera(new THREE.Vector2(x, y), c);
      return ray.intersectObject(drawing, true).some(({ object: o }) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || !(mesh.material as THREE.Material).visible) return false;
        for (let up: THREE.Object3D | null = o; up; up = up.parent) if (!up.visible) return false;
        return true;
      });
    };
    // from the right wrist out to the right, the edge of the arm as those meshes have it (to a ten-thousandth of the
    // view's half-width)
    expect(bare(0, 0)).toBe(false);
    const wrist = drawing.getObjectByName('handR')!.getWorldPosition(new THREE.Vector3()).project(c);
    expect(bare(wrist.x, wrist.y)).toBe(true);
    let lo = wrist.x, hi = wrist.x;
    while (bare(hi, wrist.y)) hi += 0.02;
    while (hi - lo > 1e-4) if (bare((lo + hi) / 2, wrist.y)) lo = (lo + hi) / 2; else hi = (lo + hi) / 2;
    // just past it is the ink (about 3 pixels wide here, 3 thousandths of the half-width): a tap there is on the arm;
    // well past it, on nothing
    expect(bare(hi + 2e-4, wrist.y)).toBe(false);
    expect(arms.covers(hi + 2e-4, wrist.y)).toBe(true);
    expect(arms.covers(hi + 0.05, wrist.y)).toBe(false);
  });

  it('works the stance out for the exact shape of the screen, once a resize has settled', () => {
    const stances = vi.mocked(armStance).mock.calls;
    const aspects = (from: number) => stances.slice(from).map(([, view]) => view.aspect);
    const c = camera();
    const arms = firstPerson(c);
    // the first: at once
    let n = stances.length;
    frame(arms, c, 'boy', 'toon');
    expect(aspects(n)).toEqual([16 / 9]);

    // a window dragged wider over two seconds, a new shape every frame and then every third (its resizes slower than
    // the frames): no stance on the way (the last one is drawn meanwhile)
    n = stances.length;
    for (let i = 1; i <= 120; i++) {
      if (i <= 60 || i % 3 === 0) c.aspect = 16 / 9 + i * 0.005;
      frame(arms, c, 'boy', 'toon');
    }
    expect(aspects(n)).toEqual([]);
    // let go: one stance, for the shape it ended at, once that has held SETTLE
    let waited = 0;
    while (stances.length === n && waited < 1) {
      frame(arms, c, 'boy', 'toon');
      waited += 1 / 60;
    }
    expect(aspects(n)).toEqual([16 / 9 + 0.6]);
    expect(waited).toBeGreaterThanOrEqual(SETTLE);
    expect(waited).toBeLessThan(SETTLE + 2 / 60);
    for (let i = 0; i < 30; i++) frame(arms, c, 'boy', 'toon');
    expect(aspects(n)).toEqual([16 / 9 + 0.6]);

    // the phone turned while out of first person: back in it, the stance is for the new shape at once
    n = stances.length;
    c.aspect = 390 / 844;
    c.fov = 80;
    for (let i = 0; i < 30; i++) frame(arms, c, 'boy', 'toon', false);
    frame(arms, c, 'boy', 'toon');
    expect(aspects(n)).toEqual([390 / 844]);

    // another avatar mid-drag: its stance at once, for the screen as it is
    n = stances.length;
    c.aspect = 0.5;
    frame(arms, c, 'boy', 'toon');
    frame(arms, c, 'girl', 'toon');
    expect(aspects(n)).toEqual([0.5]);
  });

  it('has their cel model made, and never the coarse one', async () => {
    const asked = SculptWorker.asked.length;
    // a thing seen near asks for its coarse model too, to stand in until the full one comes
    const cat = new FigureView('cat_1', figureFor('cat')!, 'cel', new THREE.Texture(), 0);
    const c = camera();
    const arms = firstPerson(c);
    for (let i = 0; i < 3; i++) {
      frame(arms, c, 'girl', 'cel');
      await sculpted();
    }
    const jobs = SculptWorker.asked.slice(asked);
    expect(jobs).toContain('cat');
    expect(jobs).toContain('cat|far');
    expect(jobs).toContain('girl~arms');
    expect(jobs).not.toContain('girl~arms|far');
    expect(SculptWorker.asked).not.toContain('boy~arms|far');
    cat.dispose();
  });
});
